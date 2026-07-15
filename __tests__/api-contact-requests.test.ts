import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeRequest, authedRequest, params, installIoSpy } from './helpers/request';

/**
 * PURE UNIT TESTS for the friend-request endpoints.
 *
 *  - app/api/contacts/requests/route.ts                  (GET incoming + outgoing)
 *  - app/api/contacts/requests/[id]/accept/route.ts      (POST accept → mirror)
 *  - app/api/contacts/requests/[id]/decline/route.ts     (POST decline incoming)
 *  - app/api/contacts/requests/[id]/route.ts             (DELETE cancel outgoing)
 *
 * No server, no DB, no network. `@/lib/prisma` is mocked; auth is the REAL
 * module (helper signs valid JWTs). Socket emits asserted via installIoSpy.
 */

const prismaMock = vi.hoisted(() => ({
  contact: {
    findMany: vi.fn(),
    findFirst: vi.fn(),
    update: vi.fn(),
    upsert: vi.fn(),
    delete: vi.fn(),
  },
  user: {
    findUnique: vi.fn(),
  },
  $transaction: vi.fn((ops: unknown[]) => Promise.all(ops as Promise<unknown>[])),
}));

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }));
vi.spyOn(console, 'error').mockImplementation(() => {});

import { GET as LIST_REQUESTS } from '@/app/api/contacts/requests/route';
import { POST as ACCEPT_REQUEST } from '@/app/api/contacts/requests/[id]/accept/route';
import { POST as DECLINE_REQUEST } from '@/app/api/contacts/requests/[id]/decline/route';
import { DELETE as CANCEL_REQUEST } from '@/app/api/contacts/requests/[id]/route';

const ME = 'user-me-1';
const REQUESTER = 'user-requester-2';
const TARGET = 'user-target-3';

const REQUESTER_MINI = {
  id: REQUESTER,
  name: 'Anna',
  email: 'anna@test.de',
  avatarUrl: null,
  statusText: null,
  isOnline: false,
  lastSeen: null,
};
const TARGET_MINI = {
  id: TARGET,
  name: 'Max',
  email: 'max@test.de',
  avatarUrl: null,
  statusText: null,
  isOnline: true,
  lastSeen: null,
};
const ME_MINI = {
  id: ME,
  name: 'Robin',
  email: 'robin@test.de',
  avatarUrl: null,
  statusText: null,
  isOnline: true,
  lastSeen: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  prismaMock.$transaction.mockImplementation((ops: unknown[]) =>
    Promise.all(ops as Promise<unknown>[]),
  );
});

// MARK: - GET /api/contacts/requests

describe('GET /api/contacts/requests', () => {
  it('401 when unauthenticated', async () => {
    const res = await LIST_REQUESTS(makeRequest('/api/contacts/requests'));
    expect(res.status).toBe(401);
    expect(prismaMock.contact.findMany).not.toHaveBeenCalled();
  });

  it('returns combined { incoming, outgoing } with correct direction + from/to mapping', async () => {
    prismaMock.contact.findMany
      .mockResolvedValueOnce([
        {
          id: 'in-1',
          userId: REQUESTER,
          contactId: ME,
          status: 'PENDING',
          createdAt: new Date('2026-01-02T00:00:00Z'),
          user: REQUESTER_MINI, // the requester
        },
      ]) // incoming
      .mockResolvedValueOnce([
        {
          id: 'out-1',
          userId: ME,
          contactId: TARGET,
          status: 'PENDING',
          createdAt: new Date('2026-01-03T00:00:00Z'),
          contact: TARGET_MINI, // the target
        },
      ]); // outgoing

    const res = await LIST_REQUESTS(authedRequest('/api/contacts/requests', ME));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.data.incoming).toEqual([
      {
        id: 'in-1',
        fromUserId: REQUESTER,
        toUserId: ME,
        status: 'PENDING',
        direction: 'incoming',
        createdAt: '2026-01-02T00:00:00.000Z',
        user: REQUESTER_MINI,
      },
    ]);
    expect(body.data.outgoing).toEqual([
      {
        id: 'out-1',
        fromUserId: ME,
        toUserId: TARGET,
        status: 'PENDING',
        direction: 'outgoing',
        createdAt: '2026-01-03T00:00:00.000Z',
        user: TARGET_MINI,
      },
    ]);
  });

  it('scopes incoming to contactId=me and outgoing to userId=me, both PENDING', async () => {
    prismaMock.contact.findMany.mockResolvedValue([]);
    await LIST_REQUESTS(authedRequest('/api/contacts/requests', ME));

    const incomingArg = prismaMock.contact.findMany.mock.calls[0][0];
    const outgoingArg = prismaMock.contact.findMany.mock.calls[1][0];
    expect(incomingArg.where).toEqual({ contactId: ME, status: 'PENDING' });
    expect(outgoingArg.where).toEqual({ userId: ME, status: 'PENDING' });
  });

  it('does not leak secrets', async () => {
    prismaMock.contact.findMany.mockResolvedValue([]);
    const res = await LIST_REQUESTS(authedRequest('/api/contacts/requests', ME));
    const raw = JSON.stringify(await res.json());
    expect(raw).not.toMatch(/password/i);
    expect(raw).not.toMatch(/privateKey/i);
  });

  it('500 when the DB throws', async () => {
    prismaMock.contact.findMany.mockRejectedValue(new Error('db down'));
    const res = await LIST_REQUESTS(authedRequest('/api/contacts/requests', ME));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Ein Fehler ist aufgetreten', code: 'SRV_INTERNAL' });
  });
});

// MARK: - POST /api/contacts/requests/[id]/accept

describe('POST /api/contacts/requests/[id]/accept', () => {
  it('401 when unauthenticated', async () => {
    const res = await ACCEPT_REQUEST(
      makeRequest('/api/contacts/requests/in-1/accept', { method: 'POST' }),
      params({ id: 'in-1' }),
    );
    expect(res.status).toBe(401);
    expect(prismaMock.contact.findFirst).not.toHaveBeenCalled();
  });

  it('404 when the pending row is not an incoming request for me', async () => {
    prismaMock.contact.findFirst.mockResolvedValue(null);
    const res = await ACCEPT_REQUEST(
      authedRequest('/api/contacts/requests/in-1/accept', ME, { method: 'POST' }),
      params({ id: 'in-1' }),
    );
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('CONTACT_REQUEST_NOT_FOUND');
    // Lookup is scoped: id + contactId=me + PENDING.
    expect(prismaMock.contact.findFirst).toHaveBeenCalledWith({
      where: { id: 'in-1', contactId: ME, status: 'PENDING' },
      include: { user: { select: expect.any(Object) } },
    });
  });

  it('accepts: flips original to ACCEPTED, upserts mirror, emits contact:accepted to requester', async () => {
    const io = installIoSpy();
    prismaMock.contact.findFirst.mockResolvedValue({
      id: 'in-1',
      userId: REQUESTER,
      contactId: ME,
      status: 'PENDING',
      user: REQUESTER_MINI,
    });
    prismaMock.contact.update.mockResolvedValue({ id: 'in-1', status: 'ACCEPTED' });
    prismaMock.contact.upsert.mockResolvedValue({
      id: 'my-mirror',
      userId: ME,
      contactId: REQUESTER,
      status: 'ACCEPTED',
      nickname: null,
      isBlocked: false,
      isFavorite: false,
    });
    prismaMock.user.findUnique.mockResolvedValue(ME_MINI);

    const res = await ACCEPT_REQUEST(
      authedRequest('/api/contacts/requests/in-1/accept', ME, { method: 'POST' }),
      params({ id: 'in-1' }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();

    // Returned ContactEntry describes the requester as my new contact.
    expect(body.data).toEqual({
      id: 'my-mirror',
      contactId: REQUESTER,
      status: 'ACCEPTED',
      nickname: null,
      isBlocked: false,
      isFavorite: false,
      user: REQUESTER_MINI,
    });

    // Atomic dual-write.
    expect(prismaMock.$transaction).toHaveBeenCalledTimes(1);
    expect(prismaMock.contact.update).toHaveBeenCalledWith({
      where: { id: 'in-1' },
      data: { status: 'ACCEPTED' },
    });
    expect(prismaMock.contact.upsert).toHaveBeenCalledWith({
      where: { userId_contactId: { userId: ME, contactId: REQUESTER } },
      update: { status: 'ACCEPTED' },
      create: { userId: ME, contactId: REQUESTER, status: 'ACCEPTED' },
    });

    // Requester is notified their contact (= me) is accepted.
    const events = io.emittedTo(`user:${REQUESTER}`);
    expect(events).toHaveLength(1);
    expect(events[0].event).toBe('contact:accepted');
    expect(events[0].payload).toMatchObject({
      id: 'in-1',
      contactId: ME,
      user: ME_MINI,
    });
    io.restore();
  });

  it('500 when the transaction throws', async () => {
    prismaMock.contact.findFirst.mockResolvedValue({
      id: 'in-1',
      userId: REQUESTER,
      contactId: ME,
      status: 'PENDING',
      user: REQUESTER_MINI,
    });
    prismaMock.$transaction.mockRejectedValue(new Error('tx failed'));
    const res = await ACCEPT_REQUEST(
      authedRequest('/api/contacts/requests/in-1/accept', ME, { method: 'POST' }),
      params({ id: 'in-1' }),
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Ein Fehler ist aufgetreten', code: 'SRV_INTERNAL' });
  });
});

// MARK: - POST /api/contacts/requests/[id]/decline

describe('POST /api/contacts/requests/[id]/decline', () => {
  it('401 when unauthenticated', async () => {
    const res = await DECLINE_REQUEST(
      makeRequest('/api/contacts/requests/in-1/decline', { method: 'POST' }),
      params({ id: 'in-1' }),
    );
    expect(res.status).toBe(401);
    expect(prismaMock.contact.findFirst).not.toHaveBeenCalled();
  });

  it('404 when no incoming pending row for me', async () => {
    prismaMock.contact.findFirst.mockResolvedValue(null);
    const res = await DECLINE_REQUEST(
      authedRequest('/api/contacts/requests/in-1/decline', ME, { method: 'POST' }),
      params({ id: 'in-1' }),
    );
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('CONTACT_REQUEST_NOT_FOUND');
    expect(prismaMock.contact.findFirst).toHaveBeenCalledWith({
      where: { id: 'in-1', contactId: ME, status: 'PENDING' },
      select: { id: true, userId: true },
    });
    expect(prismaMock.contact.delete).not.toHaveBeenCalled();
  });

  it('deletes the pending row and emits contact:declined to the requester', async () => {
    const io = installIoSpy();
    prismaMock.contact.findFirst.mockResolvedValue({ id: 'in-1', userId: REQUESTER });
    prismaMock.contact.delete.mockResolvedValue({ id: 'in-1' });

    const res = await DECLINE_REQUEST(
      authedRequest('/api/contacts/requests/in-1/decline', ME, { method: 'POST' }),
      params({ id: 'in-1' }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });
    expect(prismaMock.contact.delete).toHaveBeenCalledWith({ where: { id: 'in-1' } });

    const events = io.emittedTo(`user:${REQUESTER}`);
    expect(events).toHaveLength(1);
    expect(events[0].event).toBe('contact:declined');
    expect(events[0].payload).toEqual({ id: 'in-1', byUserId: ME });
    io.restore();
  });

  it('500 when delete throws', async () => {
    prismaMock.contact.findFirst.mockResolvedValue({ id: 'in-1', userId: REQUESTER });
    prismaMock.contact.delete.mockRejectedValue(new Error('db down'));
    const res = await DECLINE_REQUEST(
      authedRequest('/api/contacts/requests/in-1/decline', ME, { method: 'POST' }),
      params({ id: 'in-1' }),
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Ein Fehler ist aufgetreten', code: 'SRV_INTERNAL' });
  });
});

// MARK: - DELETE /api/contacts/requests/[id] (cancel outgoing)

describe('DELETE /api/contacts/requests/[id] (cancel)', () => {
  it('401 when unauthenticated', async () => {
    const res = await CANCEL_REQUEST(
      makeRequest('/api/contacts/requests/out-1', { method: 'DELETE' }),
      params({ id: 'out-1' }),
    );
    expect(res.status).toBe(401);
    expect(prismaMock.contact.findFirst).not.toHaveBeenCalled();
  });

  it('404 when no outgoing pending row owned by me', async () => {
    prismaMock.contact.findFirst.mockResolvedValue(null);
    const res = await CANCEL_REQUEST(
      authedRequest('/api/contacts/requests/out-1', ME, { method: 'DELETE' }),
      params({ id: 'out-1' }),
    );
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('CONTACT_REQUEST_NOT_FOUND');
    // Scoped to userId=me (only the sender can cancel).
    expect(prismaMock.contact.findFirst).toHaveBeenCalledWith({
      where: { id: 'out-1', userId: ME, status: 'PENDING' },
      select: { id: true, contactId: true },
    });
    expect(prismaMock.contact.delete).not.toHaveBeenCalled();
  });

  it('deletes the pending row and emits contact:cancelled to the target', async () => {
    const io = installIoSpy();
    prismaMock.contact.findFirst.mockResolvedValue({ id: 'out-1', contactId: TARGET });
    prismaMock.contact.delete.mockResolvedValue({ id: 'out-1' });

    const res = await CANCEL_REQUEST(
      authedRequest('/api/contacts/requests/out-1', ME, { method: 'DELETE' }),
      params({ id: 'out-1' }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });
    expect(prismaMock.contact.delete).toHaveBeenCalledWith({ where: { id: 'out-1' } });

    const events = io.emittedTo(`user:${TARGET}`);
    expect(events).toHaveLength(1);
    expect(events[0].event).toBe('contact:cancelled');
    expect(events[0].payload).toEqual({ id: 'out-1', fromUserId: ME });
    io.restore();
  });

  it('500 when delete throws', async () => {
    prismaMock.contact.findFirst.mockResolvedValue({ id: 'out-1', contactId: TARGET });
    prismaMock.contact.delete.mockRejectedValue(new Error('db down'));
    const res = await CANCEL_REQUEST(
      authedRequest('/api/contacts/requests/out-1', ME, { method: 'DELETE' }),
      params({ id: 'out-1' }),
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Ein Fehler ist aufgetreten', code: 'SRV_INTERNAL' });
  });
});
