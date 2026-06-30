import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  makeRequest,
  authedRequest,
  MALFORMED_BODY,
  params,
} from './helpers/request';

/**
 * PURE UNIT TESTS for the contacts API.
 *
 * Covers:
 *  - app/api/contacts/route.ts                 (GET list, POST add)
 *  - app/api/contacts/[contactId]/route.ts     (DELETE remove, PATCH update)
 *  - app/api/contacts/[contactId]/block/route.ts (POST block, DELETE unblock)
 *
 * No server, no DB, no network. `@/lib/prisma` is mocked. Auth (`@/lib/auth`)
 * is the REAL module — the helper signs valid JWTs verified by the
 * `JWT_SECRET` injected via vitest.config.ts. `console.error` is silenced so
 * the `handleRouteError` path stays quiet.
 */

// MARK: - Prisma mock

const prismaMock = vi.hoisted(() => ({
  contact: {
    findMany: vi.fn(),
    upsert: vi.fn(),
    deleteMany: vi.fn(),
    updateMany: vi.fn(),
  },
  user: {
    findUnique: vi.fn(),
  },
}));

vi.mock('@/lib/prisma', () => ({
  prisma: prismaMock,
}));

// Silence handleRouteError's console.error noise.
vi.spyOn(console, 'error').mockImplementation(() => {});

// Import handlers AFTER the mock is registered.
import { GET, POST } from '@/app/api/contacts/route';
import {
  DELETE as DELETE_CONTACT,
  PATCH as PATCH_CONTACT,
} from '@/app/api/contacts/[contactId]/route';
import {
  POST as BLOCK_CONTACT,
  DELETE as UNBLOCK_CONTACT,
} from '@/app/api/contacts/[contactId]/block/route';

const USER_ID = 'user-self-123';
const OTHER_ID = 'user-other-456';
const CONTACT_ROW_ID = 'contact-row-789';

beforeEach(() => {
  vi.clearAllMocks();
});

// MARK: - GET /api/contacts (list)

describe('GET /api/contacts', () => {
  it('401 when unauthenticated (no Bearer token)', async () => {
    const res = await GET(makeRequest('/api/contacts'));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Unauthorized' });
    expect(prismaMock.contact.findMany).not.toHaveBeenCalled();
  });

  it('401 when the Bearer token is invalid', async () => {
    const res = await GET(
      makeRequest('/api/contacts', {
        headers: { Authorization: 'Bearer not-a-real-jwt' },
      }),
    );
    expect(res.status).toBe(401);
    expect(prismaMock.contact.findMany).not.toHaveBeenCalled();
  });

  it('scopes the query to the authenticated user (tenant-scope, IDOR-safe)', async () => {
    prismaMock.contact.findMany.mockResolvedValue([]);
    await GET(authedRequest('/api/contacts', USER_ID));

    expect(prismaMock.contact.findMany).toHaveBeenCalledTimes(1);
    const arg = prismaMock.contact.findMany.mock.calls[0][0];
    expect(arg.where).toEqual({ userId: USER_ID });
    // Ordered by the related user's name ascending.
    expect(arg.orderBy).toEqual({ contact: { name: 'asc' } });
  });

  it('maps rows into the public shape and does not leak secrets', async () => {
    prismaMock.contact.findMany.mockResolvedValue([
      {
        id: CONTACT_ROW_ID,
        contactId: OTHER_ID,
        nickname: 'Annie',
        isBlocked: false,
        isFavorite: true,
        // The include selects only public fields; simulate that.
        contact: {
          id: OTHER_ID,
          name: 'Anna',
          email: 'anna@test.de',
          avatarUrl: null,
          statusText: 'hi',
          isOnline: true,
          lastSeen: null,
        },
      },
    ]);

    const res = await GET(authedRequest('/api/contacts', USER_ID));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.data).toEqual([
      {
        id: CONTACT_ROW_ID,
        contactId: OTHER_ID,
        nickname: 'Annie',
        isBlocked: false,
        isFavorite: true,
        user: {
          id: OTHER_ID,
          name: 'Anna',
          email: 'anna@test.de',
          avatarUrl: null,
          statusText: 'hi',
          isOnline: true,
          lastSeen: null,
        },
      },
    ]);

    // No password / hash / private key leakage anywhere in the response.
    const raw = JSON.stringify(body);
    expect(raw).not.toMatch(/password/i);
    expect(raw).not.toMatch(/passwordHash/i);
    expect(raw).not.toMatch(/privateKey/i);
  });

  it('only requests public columns for the related user (select whitelist)', async () => {
    prismaMock.contact.findMany.mockResolvedValue([]);
    await GET(authedRequest('/api/contacts', USER_ID));

    const arg = prismaMock.contact.findMany.mock.calls[0][0];
    const sel = arg.include.contact.select;
    expect(sel).toEqual({
      id: true,
      name: true,
      email: true,
      avatarUrl: true,
      statusText: true,
      isOnline: true,
      lastSeen: true,
    });
    // password / hash / keys must never be selected.
    expect(sel).not.toHaveProperty('password');
    expect(sel).not.toHaveProperty('passwordHash');
    expect(sel).not.toHaveProperty('publicKey');
    expect(sel).not.toHaveProperty('privateKey');
  });

  it('500 when the DB throws (handleRouteError, not masked as 401)', async () => {
    prismaMock.contact.findMany.mockRejectedValue(new Error('db down'));
    const res = await GET(authedRequest('/api/contacts', USER_ID));
    // Auth succeeded; only the DB query failed → 500.
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Kontakte konnten nicht geladen werden' });
  });
});

// MARK: - POST /api/contacts (add)

describe('POST /api/contacts', () => {
  it('401 when unauthenticated', async () => {
    const res = await POST(
      makeRequest('/api/contacts', { method: 'POST', body: { email: 'x@test.de' } }),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Unauthorized' });
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });

  it('400 when neither email nor userId is provided', async () => {
    const res = await POST(
      authedRequest('/api/contacts', USER_ID, { method: 'POST', body: {} }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Email oder userId erforderlich' });
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.contact.upsert).not.toHaveBeenCalled();
  });

  it('404 when target user (by email) is not found', async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    const res = await POST(
      authedRequest('/api/contacts', USER_ID, {
        method: 'POST',
        body: { email: 'ghost@test.de' },
      }),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Nutzer nicht gefunden' });
    expect(prismaMock.user.findUnique).toHaveBeenCalledWith({
      where: { email: 'ghost@test.de' },
      select: { id: true, name: true, email: true, avatarUrl: true, statusText: true },
    });
    expect(prismaMock.contact.upsert).not.toHaveBeenCalled();
  });

  it('404 when target user (by userId) is not found', async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    const res = await POST(
      authedRequest('/api/contacts', USER_ID, {
        method: 'POST',
        body: { userId: 'ghost-id' },
      }),
    );
    expect(res.status).toBe(404);
    expect(prismaMock.user.findUnique).toHaveBeenCalledWith({
      where: { id: 'ghost-id' },
      select: { id: true, name: true, email: true, avatarUrl: true, statusText: true },
    });
  });

  it('prefers userId over email when both are provided', async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    await POST(
      authedRequest('/api/contacts', USER_ID, {
        method: 'POST',
        body: { userId: 'prefer-id', email: 'ignored@test.de' },
      }),
    );
    // Branch order: `if (contactUserId)` wins → lookup by id, not email.
    expect(prismaMock.user.findUnique).toHaveBeenCalledTimes(1);
    expect(prismaMock.user.findUnique).toHaveBeenCalledWith({
      where: { id: 'prefer-id' },
      select: expect.anything(),
    });
  });

  it('400 when trying to add yourself as a contact', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: USER_ID,
      name: 'Me',
      email: 'me@test.de',
      avatarUrl: null,
      statusText: null,
    });
    const res = await POST(
      authedRequest('/api/contacts', USER_ID, {
        method: 'POST',
        body: { userId: USER_ID },
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'Kann sich nicht selbst als Kontakt hinzufügen',
    });
    expect(prismaMock.contact.upsert).not.toHaveBeenCalled();
  });

  it('happy path: upserts with composite key {userId, contactId} in the correct direction', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: OTHER_ID,
      name: 'Anna',
      email: 'anna@test.de',
      avatarUrl: null,
      statusText: null,
    });
    prismaMock.contact.upsert.mockResolvedValue({
      id: CONTACT_ROW_ID,
      contactId: OTHER_ID,
      contact: {
        id: OTHER_ID,
        name: 'Anna',
        email: 'anna@test.de',
        avatarUrl: null,
        statusText: null,
      },
    });

    const res = await POST(
      authedRequest('/api/contacts', USER_ID, {
        method: 'POST',
        body: { email: 'anna@test.de' },
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      data: {
        id: CONTACT_ROW_ID,
        contactId: OTHER_ID,
        user: {
          id: OTHER_ID,
          name: 'Anna',
          email: 'anna@test.de',
          avatarUrl: null,
          statusText: null,
        },
      },
    });

    // Composite-key direction: owner = auth.userId, target = OTHER_ID.
    const arg = prismaMock.contact.upsert.mock.calls[0][0];
    expect(arg.where).toEqual({
      userId_contactId: { userId: USER_ID, contactId: OTHER_ID },
    });
    expect(arg.create).toEqual({ userId: USER_ID, contactId: OTHER_ID });
    expect(arg.update).toEqual({});
  });

  it('add does not honor a body-supplied userId for the owner side (IDOR-safe): owner is always auth user', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: OTHER_ID,
      name: 'Anna',
      email: 'anna@test.de',
      avatarUrl: null,
      statusText: null,
    });
    prismaMock.contact.upsert.mockResolvedValue({
      id: CONTACT_ROW_ID,
      contactId: OTHER_ID,
      contact: { id: OTHER_ID, name: 'Anna', email: 'anna@test.de', avatarUrl: null, statusText: null },
    });

    // Body `userId` is treated as the *target*, never the owner.
    await POST(
      authedRequest('/api/contacts', USER_ID, {
        method: 'POST',
        body: { userId: OTHER_ID },
      }),
    );
    const arg = prismaMock.contact.upsert.mock.calls[0][0];
    expect(arg.create.userId).toBe(USER_ID); // owner forced to auth user
    expect(arg.create.userId).not.toBe(OTHER_ID);
  });

  it('500 with generic message when JSON body is malformed (handleRouteError path)', async () => {
    const res = await POST(
      authedRequest('/api/contacts', USER_ID, { method: 'POST', body: MALFORMED_BODY }),
    );
    // requireAuth succeeds, then request.json() throws → non-"Unauthorized"
    // error → handleRouteError → 500 with the German fallback message.
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: 'Kontakt konnte nicht hinzugefügt werden',
    });
  });

  it('500 when upsert throws (handleRouteError path, NOT masked to 401)', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: OTHER_ID,
      name: 'Anna',
      email: 'anna@test.de',
      avatarUrl: null,
      statusText: null,
    });
    prismaMock.contact.upsert.mockRejectedValue(new Error('db exploded'));
    const res = await POST(
      authedRequest('/api/contacts', USER_ID, {
        method: 'POST',
        body: { email: 'anna@test.de' },
      }),
    );
    // POST uses handleRouteError (unlike GET), so DB errors surface as 500.
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: 'Kontakt konnte nicht hinzugefügt werden',
    });
  });

  it('add response never leaks secrets', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: OTHER_ID,
      name: 'Anna',
      email: 'anna@test.de',
      avatarUrl: null,
      statusText: null,
    });
    prismaMock.contact.upsert.mockResolvedValue({
      id: CONTACT_ROW_ID,
      contactId: OTHER_ID,
      contact: { id: OTHER_ID, name: 'Anna', email: 'anna@test.de', avatarUrl: null, statusText: null },
    });
    const res = await POST(
      authedRequest('/api/contacts', USER_ID, {
        method: 'POST',
        body: { email: 'anna@test.de' },
      }),
    );
    const raw = JSON.stringify(await res.json());
    expect(raw).not.toMatch(/password/i);
    expect(raw).not.toMatch(/passwordHash/i);
    expect(raw).not.toMatch(/privateKey/i);
  });
});

// MARK: - DELETE /api/contacts/[contactId] (remove)

describe('DELETE /api/contacts/[contactId]', () => {
  it('401 when unauthenticated', async () => {
    const res = await DELETE_CONTACT(
      makeRequest(`/api/contacts/${CONTACT_ROW_ID}`, { method: 'DELETE' }),
      params({ contactId: CONTACT_ROW_ID }),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Unauthorized' });
    expect(prismaMock.contact.deleteMany).not.toHaveBeenCalled();
  });

  it('deletes scoped to {id, userId} (tenant-scope, IDOR-safe)', async () => {
    prismaMock.contact.deleteMany.mockResolvedValue({ count: 1 });
    const res = await DELETE_CONTACT(
      authedRequest(`/api/contacts/${CONTACT_ROW_ID}`, USER_ID, { method: 'DELETE' }),
      params({ contactId: CONTACT_ROW_ID }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });
    expect(prismaMock.contact.deleteMany).toHaveBeenCalledWith({
      where: { id: CONTACT_ROW_ID, userId: USER_ID },
    });
  });

  it('still returns success when nothing was deleted (deleteMany count=0)', async () => {
    // deleteMany never 404s — a non-existent / foreign id is silently a no-op.
    prismaMock.contact.deleteMany.mockResolvedValue({ count: 0 });
    const res = await DELETE_CONTACT(
      authedRequest('/api/contacts/foreign-id', USER_ID, { method: 'DELETE' }),
      params({ contactId: 'foreign-id' }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });
    // Scope still includes userId so a foreign row cannot be deleted.
    expect(prismaMock.contact.deleteMany).toHaveBeenCalledWith({
      where: { id: 'foreign-id', userId: USER_ID },
    });
  });

  it('500 when the DB throws (handleRouteError, not masked as 401)', async () => {
    prismaMock.contact.deleteMany.mockRejectedValue(new Error('db down'));
    const res = await DELETE_CONTACT(
      authedRequest(`/api/contacts/${CONTACT_ROW_ID}`, USER_ID, { method: 'DELETE' }),
      params({ contactId: CONTACT_ROW_ID }),
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Kontakt konnte nicht entfernt werden' });
  });
});

// MARK: - PATCH /api/contacts/[contactId] (update nickname / isFavorite)

describe('PATCH /api/contacts/[contactId]', () => {
  it('401 when unauthenticated', async () => {
    const res = await PATCH_CONTACT(
      makeRequest(`/api/contacts/${CONTACT_ROW_ID}`, {
        method: 'PATCH',
        body: { nickname: 'x' },
      }),
      params({ contactId: CONTACT_ROW_ID }),
    );
    expect(res.status).toBe(401);
    expect(prismaMock.contact.updateMany).not.toHaveBeenCalled();
  });

  it('404 when no row matched (updateMany count=0)', async () => {
    prismaMock.contact.updateMany.mockResolvedValue({ count: 0 });
    const res = await PATCH_CONTACT(
      authedRequest('/api/contacts/foreign-id', USER_ID, {
        method: 'PATCH',
        body: { nickname: 'x' },
      }),
      params({ contactId: 'foreign-id' }),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Kontakt nicht gefunden' });
  });

  it('happy path: updates only whitelisted fields (nickname + isFavorite), scoped to user', async () => {
    prismaMock.contact.updateMany.mockResolvedValue({ count: 1 });
    const res = await PATCH_CONTACT(
      authedRequest(`/api/contacts/${CONTACT_ROW_ID}`, USER_ID, {
        method: 'PATCH',
        body: { nickname: 'Bestie', isFavorite: true },
      }),
      params({ contactId: CONTACT_ROW_ID }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });
    expect(prismaMock.contact.updateMany).toHaveBeenCalledWith({
      where: { id: CONTACT_ROW_ID, userId: USER_ID },
      data: { nickname: 'Bestie', isFavorite: true },
    });
  });

  it('mass-assignment guard: ignores non-whitelisted fields (isBlocked, userId, contactId, id)', async () => {
    prismaMock.contact.updateMany.mockResolvedValue({ count: 1 });
    await PATCH_CONTACT(
      authedRequest(`/api/contacts/${CONTACT_ROW_ID}`, USER_ID, {
        method: 'PATCH',
        body: {
          nickname: 'ok',
          isBlocked: true, // not whitelisted — must be stripped
          userId: 'attacker', // must not change owner
          contactId: 'attacker-target',
          id: 'attacker-id',
        },
      }),
      params({ contactId: CONTACT_ROW_ID }),
    );
    const arg = prismaMock.contact.updateMany.mock.calls[0][0];
    expect(arg.data).toEqual({ nickname: 'ok' });
    expect(arg.data).not.toHaveProperty('isBlocked');
    expect(arg.data).not.toHaveProperty('userId');
    expect(arg.data).not.toHaveProperty('contactId');
    expect(arg.data).not.toHaveProperty('id');
    // Owner scope untouched.
    expect(arg.where).toEqual({ id: CONTACT_ROW_ID, userId: USER_ID });
  });

  it('empty whitelisted body → updateMany with empty data, still 200 when row matches', async () => {
    prismaMock.contact.updateMany.mockResolvedValue({ count: 1 });
    const res = await PATCH_CONTACT(
      authedRequest(`/api/contacts/${CONTACT_ROW_ID}`, USER_ID, {
        method: 'PATCH',
        body: { unrelated: 'field' },
      }),
      params({ contactId: CONTACT_ROW_ID }),
    );
    expect(res.status).toBe(200);
    expect(prismaMock.contact.updateMany.mock.calls[0][0].data).toEqual({});
  });

  it('malformed JSON body → 500 (json() throws → handleRouteError)', async () => {
    const res = await PATCH_CONTACT(
      authedRequest(`/api/contacts/${CONTACT_ROW_ID}`, USER_ID, {
        method: 'PATCH',
        body: MALFORMED_BODY,
      }),
      params({ contactId: CONTACT_ROW_ID }),
    );
    // Auth succeeded; request.json() throws a SyntaxError → 500, not 401.
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Kontakt konnte nicht aktualisiert werden' });
  });

  it('500 when the DB throws (handleRouteError, not masked as 401)', async () => {
    prismaMock.contact.updateMany.mockRejectedValue(new Error('db down'));
    const res = await PATCH_CONTACT(
      authedRequest(`/api/contacts/${CONTACT_ROW_ID}`, USER_ID, {
        method: 'PATCH',
        body: { nickname: 'x' },
      }),
      params({ contactId: CONTACT_ROW_ID }),
    );
    expect(res.status).toBe(500);
  });
});

// MARK: - POST /api/contacts/[contactId]/block

describe('POST /api/contacts/[contactId]/block', () => {
  it('401 when unauthenticated', async () => {
    const res = await BLOCK_CONTACT(
      makeRequest(`/api/contacts/${CONTACT_ROW_ID}/block`, { method: 'POST' }),
      params({ contactId: CONTACT_ROW_ID }),
    );
    expect(res.status).toBe(401);
    expect(prismaMock.contact.updateMany).not.toHaveBeenCalled();
  });

  it('happy path: sets isBlocked=true scoped to {id, userId}', async () => {
    prismaMock.contact.updateMany.mockResolvedValue({ count: 1 });
    const res = await BLOCK_CONTACT(
      authedRequest(`/api/contacts/${CONTACT_ROW_ID}/block`, USER_ID, { method: 'POST' }),
      params({ contactId: CONTACT_ROW_ID }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });
    expect(prismaMock.contact.updateMany).toHaveBeenCalledWith({
      where: { id: CONTACT_ROW_ID, userId: USER_ID },
      data: { isBlocked: true },
    });
  });

  it('404 when no matching row (count=0)', async () => {
    prismaMock.contact.updateMany.mockResolvedValue({ count: 0 });
    const res = await BLOCK_CONTACT(
      authedRequest('/api/contacts/foreign-id/block', USER_ID, { method: 'POST' }),
      params({ contactId: 'foreign-id' }),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Kontakt nicht gefunden' });
    // Scope keeps userId so a foreign contact can't be blocked.
    expect(prismaMock.contact.updateMany).toHaveBeenCalledWith({
      where: { id: 'foreign-id', userId: USER_ID },
      data: { isBlocked: true },
    });
  });

  it('500 when the DB throws (handleRouteError, not masked as 401)', async () => {
    prismaMock.contact.updateMany.mockRejectedValue(new Error('db down'));
    const res = await BLOCK_CONTACT(
      authedRequest(`/api/contacts/${CONTACT_ROW_ID}/block`, USER_ID, { method: 'POST' }),
      params({ contactId: CONTACT_ROW_ID }),
    );
    expect(res.status).toBe(500);
  });
});

// MARK: - DELETE /api/contacts/[contactId]/block (unblock)

describe('DELETE /api/contacts/[contactId]/block (unblock)', () => {
  it('401 when unauthenticated', async () => {
    const res = await UNBLOCK_CONTACT(
      makeRequest(`/api/contacts/${CONTACT_ROW_ID}/block`, { method: 'DELETE' }),
      params({ contactId: CONTACT_ROW_ID }),
    );
    expect(res.status).toBe(401);
    expect(prismaMock.contact.updateMany).not.toHaveBeenCalled();
  });

  it('happy path: sets isBlocked=false scoped to {id, userId}', async () => {
    prismaMock.contact.updateMany.mockResolvedValue({ count: 1 });
    const res = await UNBLOCK_CONTACT(
      authedRequest(`/api/contacts/${CONTACT_ROW_ID}/block`, USER_ID, { method: 'DELETE' }),
      params({ contactId: CONTACT_ROW_ID }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });
    expect(prismaMock.contact.updateMany).toHaveBeenCalledWith({
      where: { id: CONTACT_ROW_ID, userId: USER_ID },
      data: { isBlocked: false },
    });
  });

  it('returns success even when no row matched (unblock never 404s, count=0)', async () => {
    // Unlike block, unblock does NOT check result.count — always success.
    prismaMock.contact.updateMany.mockResolvedValue({ count: 0 });
    const res = await UNBLOCK_CONTACT(
      authedRequest('/api/contacts/foreign-id/block', USER_ID, { method: 'DELETE' }),
      params({ contactId: 'foreign-id' }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });
  });

  it('500 when the DB throws (handleRouteError, not masked as 401)', async () => {
    prismaMock.contact.updateMany.mockRejectedValue(new Error('db down'));
    const res = await UNBLOCK_CONTACT(
      authedRequest(`/api/contacts/${CONTACT_ROW_ID}/block`, USER_ID, { method: 'DELETE' }),
      params({ contactId: CONTACT_ROW_ID }),
    );
    expect(res.status).toBe(500);
  });
});
