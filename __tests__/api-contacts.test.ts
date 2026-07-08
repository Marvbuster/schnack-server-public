import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  makeRequest,
  authedRequest,
  MALFORMED_BODY,
  params,
  installIoSpy,
} from './helpers/request';

/**
 * PURE UNIT TESTS for the contacts API (friend-request flow).
 *
 * Covers:
 *  - app/api/contacts/route.ts                 (GET accepted list, POST friend request)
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
    findUnique: vi.fn(),
    findFirst: vi.fn(),
    upsert: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    deleteMany: vi.fn(),
    updateMany: vi.fn(),
  },
  user: {
    findUnique: vi.fn(),
  },
  // Array-form transaction: resolve each prepared op (the mocks already return
  // resolved values), preserving order.
  $transaction: vi.fn((ops: unknown[]) => Promise.all(ops as Promise<unknown>[])),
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

const TARGET_MINI = {
  id: OTHER_ID,
  name: 'Anna',
  email: 'anna@test.de',
  avatarUrl: null,
  statusText: null,
  isOnline: false,
  lastSeen: null,
};
const ME_MINI = {
  id: USER_ID,
  name: 'Robin',
  email: 'robin@test.de',
  avatarUrl: null,
  statusText: null,
  isOnline: true,
  lastSeen: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  // Default: $transaction resolves its array of ops.
  prismaMock.$transaction.mockImplementation((ops: unknown[]) =>
    Promise.all(ops as Promise<unknown>[]),
  );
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

  it('scopes the query to the authenticated user + status ACCEPTED (tenant-scope, IDOR-safe)', async () => {
    prismaMock.contact.findMany.mockResolvedValue([]);
    await GET(authedRequest('/api/contacts', USER_ID));

    expect(prismaMock.contact.findMany).toHaveBeenCalledTimes(1);
    const arg = prismaMock.contact.findMany.mock.calls[0][0];
    // Only ACCEPTED contacts are listed (pending requests live in /requests).
    expect(arg.where).toEqual({ userId: USER_ID, status: 'ACCEPTED' });
    // Ordered by the related user's name ascending.
    expect(arg.orderBy).toEqual({ contact: { name: 'asc' } });
  });

  it('maps rows into the public shape (incl. status) and does not leak secrets', async () => {
    prismaMock.contact.findMany.mockResolvedValue([
      {
        id: CONTACT_ROW_ID,
        contactId: OTHER_ID,
        status: 'ACCEPTED',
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
        status: 'ACCEPTED',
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
      // settings nur für maskPresence (Spec §B2) — wird im Mapper gestrippt.
      settings: { select: { showOnlineStatus: true, showLastSeen: true } },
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

// MARK: - Presence masking (Spec §B2) — GET list

describe('GET /api/contacts — presence masking (Spec §B2)', () => {
  function contactRow(settings: unknown) {
    return {
      id: CONTACT_ROW_ID,
      contactId: OTHER_ID,
      status: 'ACCEPTED',
      nickname: null,
      isBlocked: false,
      isFavorite: true,
      contact: {
        id: OTHER_ID,
        name: 'Anna',
        email: 'anna@test.de',
        avatarUrl: null,
        statusText: null,
        isOnline: true,
        lastSeen: new Date('2026-01-01T00:00:00Z'),
        settings,
      },
    };
  }

  it('OFF: showOnlineStatus=false → isOnline:false; showLastSeen=false → lastSeen:null', async () => {
    prismaMock.contact.findMany.mockResolvedValue([
      contactRow({ showOnlineStatus: false, showLastSeen: false }),
    ]);
    const body = await (await GET(authedRequest('/api/contacts', USER_ID))).json();
    expect(body.data[0].user.isOnline).toBe(false);
    expect(body.data[0].user.lastSeen).toBeNull();
  });

  it('ON: showOnlineStatus/showLastSeen=true → presence passes through unchanged', async () => {
    prismaMock.contact.findMany.mockResolvedValue([
      contactRow({ showOnlineStatus: true, showLastSeen: true }),
    ]);
    const body = await (await GET(authedRequest('/api/contacts', USER_ID))).json();
    expect(body.data[0].user.isOnline).toBe(true);
    expect(body.data[0].user.lastSeen).toBe('2026-01-01T00:00:00.000Z');
  });

  it('DEFAULT: no settings row → presence visible (schema-default true)', async () => {
    prismaMock.contact.findMany.mockResolvedValue([contactRow(null)]);
    const body = await (await GET(authedRequest('/api/contacts', USER_ID))).json();
    expect(body.data[0].user.isOnline).toBe(true);
    expect(body.data[0].user.lastSeen).toBe('2026-01-01T00:00:00.000Z');
  });

  it('never leaks the settings relation on the wire', async () => {
    prismaMock.contact.findMany.mockResolvedValue([
      contactRow({ showOnlineStatus: false, showLastSeen: true }),
    ]);
    const body = await (await GET(authedRequest('/api/contacts', USER_ID))).json();
    expect(body.data[0].user).not.toHaveProperty('settings');
    expect(JSON.stringify(body)).not.toMatch(/showOnlineStatus|showLastSeen/);
  });
});

// MARK: - POST /api/contacts (send friend request)

describe('POST /api/contacts (friend request)', () => {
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
    expect(prismaMock.contact.create).not.toHaveBeenCalled();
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
      select: {
        id: true,
        name: true,
        email: true,
        avatarUrl: true,
        statusText: true,
        isOnline: true,
        lastSeen: true,
        settings: { select: { showOnlineStatus: true, showLastSeen: true } },
        // Compliance §3: Tombstone-Filter (gelöschte User als "nicht gefunden").
        isDeleted: true,
      },
    });
    expect(prismaMock.contact.create).not.toHaveBeenCalled();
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
      select: expect.any(Object),
    });
  });

  it('404 when target user is tombstoned (isDeleted) — Compliance §3', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'ghost-id',
      name: 'Gelöschter Nutzer',
      email: 'deleted+ghost-id@deleted.invalid',
      isDeleted: true,
    });
    const res = await POST(
      authedRequest('/api/contacts', USER_ID, {
        method: 'POST',
        body: { userId: 'ghost-id' },
      }),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Nutzer nicht gefunden' });
    expect(prismaMock.contact.create).not.toHaveBeenCalled();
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
    prismaMock.user.findUnique.mockResolvedValue({ ...ME_MINI });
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
    expect(prismaMock.contact.create).not.toHaveBeenCalled();
  });

  it('happy path: creates a PENDING request and emits contact:request to the target', async () => {
    const io = installIoSpy();
    prismaMock.user.findUnique
      .mockResolvedValueOnce({ ...TARGET_MINI }) // target lookup
      .mockResolvedValueOnce({ ...ME_MINI }); // requester (me) for the emit payload
    prismaMock.contact.findUnique
      .mockResolvedValueOnce(null) // myRow
      .mockResolvedValueOnce(null); // theirRow
    prismaMock.contact.create.mockResolvedValue({
      id: CONTACT_ROW_ID,
      userId: USER_ID,
      contactId: OTHER_ID,
      status: 'PENDING',
      nickname: null,
      isBlocked: false,
      isFavorite: false,
      createdAt: new Date('2026-01-01T00:00:00Z'),
    });

    const res = await POST(
      authedRequest('/api/contacts', USER_ID, {
        method: 'POST',
        body: { email: 'anna@test.de' },
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual({
      id: CONTACT_ROW_ID,
      contactId: OTHER_ID,
      status: 'PENDING',
      nickname: null,
      isBlocked: false,
      isFavorite: false,
      user: TARGET_MINI,
    });

    // Created in the correct direction with PENDING status.
    expect(prismaMock.contact.create).toHaveBeenCalledWith({
      data: { userId: USER_ID, contactId: OTHER_ID, status: 'PENDING' },
    });

    // Notifies the TARGET (not me) with the requester profile.
    const events = io.emittedTo(`user:${OTHER_ID}`);
    expect(events).toHaveLength(1);
    expect(events[0].event).toBe('contact:request');
    expect(events[0].payload).toMatchObject({
      id: CONTACT_ROW_ID,
      fromUserId: USER_ID,
      user: ME_MINI,
    });
    io.restore();
  });

  it('owner side is always the auth user, never a body-supplied id (IDOR-safe)', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ ...TARGET_MINI });
    prismaMock.contact.findUnique.mockResolvedValue(null);
    prismaMock.contact.create.mockResolvedValue({
      id: CONTACT_ROW_ID,
      userId: USER_ID,
      contactId: OTHER_ID,
      status: 'PENDING',
      nickname: null,
      isBlocked: false,
      isFavorite: false,
      createdAt: new Date(),
    });

    await POST(
      authedRequest('/api/contacts', USER_ID, {
        method: 'POST',
        body: { userId: OTHER_ID },
      }),
    );
    const arg = prismaMock.contact.create.mock.calls[0][0];
    expect(arg.data.userId).toBe(USER_ID); // owner forced to auth user
    expect(arg.data.contactId).toBe(OTHER_ID);
  });

  it('idempotent: an existing outgoing PENDING returns the same row (no new create)', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ ...TARGET_MINI });
    prismaMock.contact.findUnique
      .mockResolvedValueOnce({
        id: CONTACT_ROW_ID,
        userId: USER_ID,
        contactId: OTHER_ID,
        status: 'PENDING',
        nickname: null,
        isBlocked: false,
        isFavorite: false,
      }) // myRow PENDING
      .mockResolvedValueOnce(null); // theirRow

    const res = await POST(
      authedRequest('/api/contacts', USER_ID, {
        method: 'POST',
        body: { email: 'anna@test.de' },
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.status).toBe('PENDING');
    expect(body.data.id).toBe(CONTACT_ROW_ID);
    expect(prismaMock.contact.create).not.toHaveBeenCalled();
  });

  it('409 when the contact already exists (my row is ACCEPTED)', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ ...TARGET_MINI });
    prismaMock.contact.findUnique
      .mockResolvedValueOnce({
        id: CONTACT_ROW_ID,
        userId: USER_ID,
        contactId: OTHER_ID,
        status: 'ACCEPTED',
        isBlocked: false,
        isFavorite: false,
        nickname: null,
      }) // myRow ACCEPTED
      .mockResolvedValueOnce(null);

    const res = await POST(
      authedRequest('/api/contacts', USER_ID, {
        method: 'POST',
        body: { email: 'anna@test.de' },
      }),
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'Kontakt besteht bereits' });
    expect(prismaMock.contact.create).not.toHaveBeenCalled();
  });

  it('mutual: a reverse PENDING auto-accepts BOTH rows and emits contact:accepted', async () => {
    const io = installIoSpy();
    prismaMock.user.findUnique
      .mockResolvedValueOnce({ ...TARGET_MINI }) // target lookup
      .mockResolvedValueOnce({ ...ME_MINI }); // me, for the emit payload
    prismaMock.contact.findUnique
      .mockResolvedValueOnce(null) // myRow (none)
      .mockResolvedValueOnce({
        id: 'their-pending-row',
        userId: OTHER_ID,
        contactId: USER_ID,
        status: 'PENDING',
        isBlocked: false,
        isFavorite: false,
        nickname: null,
      }); // theirRow PENDING (they already requested me)
    prismaMock.contact.update.mockResolvedValue({ id: 'their-pending-row', status: 'ACCEPTED' });
    prismaMock.contact.create.mockResolvedValue({
      id: 'my-new-row',
      userId: USER_ID,
      contactId: OTHER_ID,
      status: 'ACCEPTED',
      nickname: null,
      isBlocked: false,
      isFavorite: false,
      createdAt: new Date(),
    });

    const res = await POST(
      authedRequest('/api/contacts', USER_ID, {
        method: 'POST',
        body: { email: 'anna@test.de' },
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.status).toBe('ACCEPTED');
    expect(body.data.id).toBe('my-new-row');

    // Both rows accepted via a transaction.
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(prismaMock.contact.update).toHaveBeenCalledWith({
      where: { id: 'their-pending-row' },
      data: { status: 'ACCEPTED' },
    });
    expect(prismaMock.contact.create).toHaveBeenCalledWith({
      data: { userId: USER_ID, contactId: OTHER_ID, status: 'ACCEPTED' },
    });

    // The original requester (target) is told it's accepted.
    const events = io.emittedTo(`user:${OTHER_ID}`);
    expect(events).toHaveLength(1);
    expect(events[0].event).toBe('contact:accepted');
    expect(events[0].payload).toMatchObject({
      id: 'their-pending-row',
      contactId: USER_ID,
      user: ME_MINI,
    });
    io.restore();
  });

  it('403 when the target has blocked me (reverse row isBlocked)', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ ...TARGET_MINI });
    prismaMock.contact.findUnique
      .mockResolvedValueOnce(null) // myRow
      .mockResolvedValueOnce({
        id: 'their-row',
        userId: OTHER_ID,
        contactId: USER_ID,
        status: 'ACCEPTED',
        isBlocked: true,
        isFavorite: false,
        nickname: null,
      }); // theirRow blocked

    const res = await POST(
      authedRequest('/api/contacts', USER_ID, {
        method: 'POST',
        body: { email: 'anna@test.de' },
      }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Kontaktanfrage nicht möglich' });
    expect(prismaMock.contact.create).not.toHaveBeenCalled();
  });

  it('403 when I have blocked the target (my row isBlocked)', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ ...TARGET_MINI });
    prismaMock.contact.findUnique
      .mockResolvedValueOnce({
        id: CONTACT_ROW_ID,
        userId: USER_ID,
        contactId: OTHER_ID,
        status: 'ACCEPTED',
        isBlocked: true,
        isFavorite: false,
        nickname: null,
      }) // myRow blocked
      .mockResolvedValueOnce(null);

    const res = await POST(
      authedRequest('/api/contacts', USER_ID, {
        method: 'POST',
        body: { email: 'anna@test.de' },
      }),
    );
    expect(res.status).toBe(403);
    expect(prismaMock.contact.create).not.toHaveBeenCalled();
  });

  it('500 with generic message when JSON body is malformed (handleRouteError path)', async () => {
    const res = await POST(
      authedRequest('/api/contacts', USER_ID, { method: 'POST', body: MALFORMED_BODY }),
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: 'Kontakt konnte nicht hinzugefügt werden',
    });
  });

  it('500 when create throws (handleRouteError path, NOT masked to 401)', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ ...TARGET_MINI });
    prismaMock.contact.findUnique.mockResolvedValue(null);
    prismaMock.contact.create.mockRejectedValue(new Error('db exploded'));
    const res = await POST(
      authedRequest('/api/contacts', USER_ID, {
        method: 'POST',
        body: { email: 'anna@test.de' },
      }),
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: 'Kontakt konnte nicht hinzugefügt werden',
    });
  });

  it('add response never leaks secrets', async () => {
    prismaMock.user.findUnique
      .mockResolvedValueOnce({ ...TARGET_MINI })
      .mockResolvedValueOnce({ ...ME_MINI });
    prismaMock.contact.findUnique.mockResolvedValue(null);
    prismaMock.contact.create.mockResolvedValue({
      id: CONTACT_ROW_ID,
      userId: USER_ID,
      contactId: OTHER_ID,
      status: 'PENDING',
      nickname: null,
      isBlocked: false,
      isFavorite: false,
      createdAt: new Date(),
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

  it('masks MY OWN presence in the emitted contact:request (settings stripped, Spec §B2)', async () => {
    const io = installIoSpy();
    // clearAllMocks() does not drain the mockResolvedValueOnce queue → reset the
    // two lookups so the once-order below is deterministic regardless of run order.
    prismaMock.user.findUnique.mockReset();
    prismaMock.contact.findUnique.mockReset();
    prismaMock.user.findUnique
      .mockResolvedValueOnce({ ...TARGET_MINI }) // target lookup
      .mockResolvedValueOnce({
        ...ME_MINI,
        isOnline: true,
        lastSeen: new Date('2026-01-01T00:00:00Z'),
        settings: { showOnlineStatus: false, showLastSeen: false },
      }); // me — hidden presence
    prismaMock.contact.findUnique
      .mockResolvedValueOnce(null) // myRow
      .mockResolvedValueOnce(null); // theirRow
    prismaMock.contact.create.mockResolvedValue({
      id: CONTACT_ROW_ID,
      userId: USER_ID,
      contactId: OTHER_ID,
      status: 'PENDING',
      nickname: null,
      isBlocked: false,
      isFavorite: false,
      createdAt: new Date(),
    });

    await POST(
      authedRequest('/api/contacts', USER_ID, {
        method: 'POST',
        body: { email: 'anna@test.de' },
      }),
    );

    const events = io.emittedTo(`user:${OTHER_ID}`);
    expect(events).toHaveLength(1);
    expect(events[0].event).toBe('contact:request');
    const emittedUser = (events[0].payload as { user: Record<string, unknown> }).user;
    expect(emittedUser.isOnline).toBe(false);
    expect(emittedUser.lastSeen).toBeNull();
    expect(emittedUser).not.toHaveProperty('settings');
    io.restore();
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

  it('deletes scoped to {id, userId} and emits contact:removed to the peer', async () => {
    const io = installIoSpy();
    prismaMock.contact.findFirst.mockResolvedValue({ contactId: OTHER_ID });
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

    // Peer is notified (removal stays one-sided, peer keeps their own row).
    const events = io.emittedTo(`user:${OTHER_ID}`);
    expect(events).toHaveLength(1);
    expect(events[0].event).toBe('contact:removed');
    expect(events[0].payload).toEqual({ userId: USER_ID });
    io.restore();
  });

  it('returns success and emits nothing when the row does not belong to me (findFirst null)', async () => {
    const io = installIoSpy();
    prismaMock.contact.findFirst.mockResolvedValue(null);
    prismaMock.contact.deleteMany.mockResolvedValue({ count: 0 });
    const res = await DELETE_CONTACT(
      authedRequest('/api/contacts/foreign-id', USER_ID, { method: 'DELETE' }),
      params({ contactId: 'foreign-id' }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });
    expect(prismaMock.contact.deleteMany).toHaveBeenCalledWith({
      where: { id: 'foreign-id', userId: USER_ID },
    });
    expect(io.emitted).toHaveLength(0);
    io.restore();
  });

  it('500 when the DB throws (handleRouteError, not masked as 401)', async () => {
    prismaMock.contact.findFirst.mockResolvedValue({ contactId: OTHER_ID });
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

  it('mass-assignment guard: ignores non-whitelisted fields (isBlocked, status, userId, contactId, id)', async () => {
    prismaMock.contact.updateMany.mockResolvedValue({ count: 1 });
    await PATCH_CONTACT(
      authedRequest(`/api/contacts/${CONTACT_ROW_ID}`, USER_ID, {
        method: 'PATCH',
        body: {
          nickname: 'ok',
          isBlocked: true, // not whitelisted — must be stripped
          status: 'ACCEPTED', // not whitelisted — must be stripped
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
    expect(arg.data).not.toHaveProperty('status');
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
