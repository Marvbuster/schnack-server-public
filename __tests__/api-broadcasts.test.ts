import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * PURE UNIT TESTS for the Admin-Broadcast surface (Spec specs/admin-broadcast.md).
 *
 *   Admin:  POST/GET  /api/admin/broadcasts        (admin_session cookie)
 *   Client: GET        /api/broadcasts             (Bearer)
 *           POST       /api/broadcasts/[id]/read   (Bearer)
 *           POST       /api/broadcasts/[id]/dismiss(Bearer)
 *
 * Every IO boundary is mocked: '@/lib/prisma' (in-memory spies), '@/lib/push'
 * (sendBroadcastPush no-op) and globalThis.io (installIoSpy). Auth runs FOR REAL:
 * admin via `adminCookieRequest`, client via `authUserId` (both drive the real
 * jwt verifiers; JWT_SECRET is injected by vitest.config.ts).
 */

const { prismaMock, sendBroadcastPushMock } = vi.hoisted(() => ({
  prismaMock: {
    user: { findMany: vi.fn() },
    broadcast: { create: vi.fn(), findMany: vi.fn(), findUnique: vi.fn() },
    broadcastRecipient: {
      createMany: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      groupBy: vi.fn(),
    },
  },
  sendBroadcastPushMock: vi.fn(async () => {}),
}));

// Callback-Transaktion: führt den Callback mit demselben Mock als `tx` aus.
// (Die Route nutzt $transaction, damit kein verwaister Broadcast ohne Recipients
// entsteht, wenn createMany fehlschlägt.) Nach dem hoisted-Block angehängt, weil
// sich das Objektliteral nicht selbst referenzieren kann.
(prismaMock as Record<string, unknown>).$transaction = vi.fn(
  async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock),
);

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }));
vi.mock('@/lib/push', () => ({ sendBroadcastPush: sendBroadcastPushMock }));

import { POST as adminPost, GET as adminGet } from '@/app/api/admin/broadcasts/route';
import { GET as adminDetailGet } from '@/app/api/admin/broadcasts/[id]/route';
import { GET as clientGet } from '@/app/api/broadcasts/route';
import { POST as readPost } from '@/app/api/broadcasts/[id]/read/route';
import { POST as dismissPost } from '@/app/api/broadcasts/[id]/dismiss/route';
import {
  makeRequest,
  adminCookieRequest,
  params,
  installIoSpy,
  type IoSpy,
} from './helpers/request';

const ADMIN = 'admin-1';
const CALLER = 'user-caller';
const NOW = new Date('2026-07-03T12:00:00.000Z');

let io: IoSpy;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  for (const model of Object.values(prismaMock)) {
    // $transaction ist selbst ein vi.fn (Pass-through, zustandslos) — kein Model-Objekt,
    // dessen Methoden resettet werden müssten; Reset würde die Implementierung löschen.
    if (typeof model === 'function') continue;
    for (const fn of Object.values(model)) (fn as ReturnType<typeof vi.fn>).mockReset();
  }
  sendBroadcastPushMock.mockReset();
  sendBroadcastPushMock.mockResolvedValue(undefined);
  prismaMock.broadcastRecipient.createMany.mockResolvedValue({ count: 0 });
  io = installIoSpy();
});

afterEach(() => {
  io.restore();
  vi.useRealTimers();
});

// MARK: - Admin POST

function adminReq(body: unknown, authed = true) {
  if (!authed) return makeRequest('/api/admin/broadcasts', { method: 'POST', body });
  return adminCookieRequest('/api/admin/broadcasts', ADMIN, { method: 'POST', body });
}

const VALID = { title: 'Wartung', content: 'Heute Abend 22 Uhr Wartung.' };

function createdBroadcast(over: Record<string, unknown> = {}) {
  return {
    id: 'bc-1',
    title: VALID.title,
    content: VALID.content,
    linkUrl: null,
    linkLabel: null,
    expiresAt: null,
    createdAt: NOW,
    createdBy: ADMIN,
    ...over,
  };
}

describe('POST /api/admin/broadcasts — auth + validation', () => {
  it('401 without an admin_session cookie', async () => {
    const res = await adminPost(adminReq(VALID, false));
    expect(res.status).toBe(401);
    expect(prismaMock.broadcast.create).not.toHaveBeenCalled();
  });

  it('400 when title is missing', async () => {
    const res = await adminPost(adminReq({ content: 'x' }));
    expect(res.status).toBe(400);
    expect(prismaMock.broadcast.create).not.toHaveBeenCalled();
  });

  it('400 when content is missing', async () => {
    const res = await adminPost(adminReq({ title: 'x' }));
    expect(res.status).toBe(400);
  });

  it('400 when title is blank whitespace', async () => {
    const res = await adminPost(adminReq({ title: '   ', content: 'x' }));
    expect(res.status).toBe(400);
  });

  it('400 when title exceeds 120 chars', async () => {
    const res = await adminPost(adminReq({ title: 'a'.repeat(121), content: 'x' }));
    expect(res.status).toBe(400);
    expect(prismaMock.broadcast.create).not.toHaveBeenCalled();
  });

  it('accepts a title of exactly 120 chars (boundary)', async () => {
    prismaMock.user.findMany.mockResolvedValue([]);
    prismaMock.broadcast.create.mockResolvedValue(createdBroadcast());
    const res = await adminPost(adminReq({ title: 'a'.repeat(120), content: 'x' }));
    expect(res.status).toBe(200);
  });

  it('400 when content exceeds 4000 chars', async () => {
    const res = await adminPost(adminReq({ title: 'x', content: 'a'.repeat(4001) }));
    expect(res.status).toBe(400);
    expect(prismaMock.broadcast.create).not.toHaveBeenCalled();
  });

  it('400 when linkUrl is not https://', async () => {
    const res = await adminPost(adminReq({ ...VALID, linkUrl: 'http://evil.example' }));
    expect(res.status).toBe(400);
    expect(prismaMock.broadcast.create).not.toHaveBeenCalled();
  });

  it('400 when userIds is set but not an array (malformed request must NOT broadcast to all)', async () => {
    const res = await adminPost(adminReq({ ...VALID, userIds: 'user-1' }));
    expect(res.status).toBe(400);
    expect(prismaMock.broadcast.create).not.toHaveBeenCalled();
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
  });

  it('accepts an https:// linkUrl (persists it)', async () => {
    prismaMock.user.findMany.mockResolvedValue([{ id: CALLER }]);
    prismaMock.broadcast.create.mockResolvedValue(
      createdBroadcast({ linkUrl: 'https://ok.example', linkLabel: 'Los' }),
    );
    const res = await adminPost(
      adminReq({ ...VALID, linkUrl: 'https://ok.example', linkLabel: 'Los' }),
    );
    expect(res.status).toBe(200);
    expect(prismaMock.broadcast.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ linkUrl: 'https://ok.example', linkLabel: 'Los' }),
      }),
    );
  });

  it('400 when ttlHours is zero or negative', async () => {
    const res0 = await adminPost(adminReq({ ...VALID, ttlHours: 0 }));
    expect(res0.status).toBe(400);
    const resNeg = await adminPost(adminReq({ ...VALID, ttlHours: -5 }));
    expect(resNeg.status).toBe(400);
    expect(prismaMock.broadcast.create).not.toHaveBeenCalled();
  });

  it('ttlHours computes expiresAt = now + ttlHours', async () => {
    prismaMock.user.findMany.mockResolvedValue([{ id: CALLER }]);
    prismaMock.broadcast.create.mockResolvedValue(createdBroadcast());
    await adminPost(adminReq({ ...VALID, ttlHours: 72 }));
    expect(prismaMock.broadcast.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          expiresAt: new Date(NOW.getTime() + 72 * 60 * 60 * 1000),
        }),
      }),
    );
  });

  it('no ttlHours → expiresAt null (kein Ablauf)', async () => {
    prismaMock.user.findMany.mockResolvedValue([{ id: CALLER }]);
    prismaMock.broadcast.create.mockResolvedValue(createdBroadcast());
    await adminPost(adminReq(VALID));
    expect(prismaMock.broadcast.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ expiresAt: null }) }),
    );
  });
});

describe('POST /api/admin/broadcasts — recipients + fan-out', () => {
  it('userIds omitted → all users become recipients', async () => {
    prismaMock.user.findMany.mockResolvedValue([{ id: 'u1' }, { id: 'u2' }, { id: 'u3' }]);
    prismaMock.broadcast.create.mockResolvedValue(createdBroadcast());
    const res = await adminPost(adminReq(VALID));
    expect(res.status).toBe(200);
    // all users, no where filter
    expect(prismaMock.user.findMany).toHaveBeenCalledWith({ select: { id: true } });
    expect(prismaMock.broadcastRecipient.createMany).toHaveBeenCalledWith({
      data: [
        { broadcastId: 'bc-1', userId: 'u1' },
        { broadcastId: 'bc-1', userId: 'u2' },
        { broadcastId: 'bc-1', userId: 'u3' },
      ],
    });
    expect(await res.json()).toEqual({ data: { id: 'bc-1', recipientCount: 3 } });
  });

  it('selected userIds → only existing ones; unknown IDs are silently ignored', async () => {
    // requested u1,u2,ghost — DB only returns the two that exist.
    prismaMock.user.findMany.mockResolvedValue([{ id: 'u1' }, { id: 'u2' }]);
    prismaMock.broadcast.create.mockResolvedValue(createdBroadcast());
    const res = await adminPost(adminReq({ ...VALID, userIds: ['u1', 'u2', 'ghost'] }));
    expect(res.status).toBe(200);
    expect(prismaMock.user.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['u1', 'u2', 'ghost'] } },
      select: { id: true },
    });
    expect(prismaMock.broadcastRecipient.createMany).toHaveBeenCalledWith({
      data: [
        { broadcastId: 'bc-1', userId: 'u1' },
        { broadcastId: 'bc-1', userId: 'u2' },
      ],
    });
    expect(await res.json()).toEqual({ data: { id: 'bc-1', recipientCount: 2 } });
  });

  it('empty userIds array → zero recipients, no createMany, no user query', async () => {
    prismaMock.broadcast.create.mockResolvedValue(createdBroadcast());
    const res = await adminPost(adminReq({ ...VALID, userIds: [] }));
    expect(res.status).toBe(200);
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
    expect(prismaMock.broadcastRecipient.createMany).not.toHaveBeenCalled();
    expect(await res.json()).toEqual({ data: { id: 'bc-1', recipientCount: 0 } });
  });

  it('emits broadcast:new to every recipient user-room (payload without readAt)', async () => {
    prismaMock.user.findMany.mockResolvedValue([{ id: 'u1' }, { id: 'u2' }]);
    prismaMock.broadcast.create.mockResolvedValue(createdBroadcast());
    await adminPost(adminReq(VALID));

    const e1 = io.emittedTo('user:u1');
    expect(e1).toHaveLength(1);
    expect(e1[0].event).toBe('broadcast:new');
    expect(e1[0].payload).toEqual({
      id: 'bc-1',
      title: VALID.title,
      content: VALID.content,
      linkUrl: null,
      linkLabel: null,
      createdAt: NOW,
      expiresAt: null,
    });
    // no readAt in the socket payload (it is brand new)
    expect(e1[0].payload).not.toHaveProperty('readAt');
    expect(io.emittedTo('user:u2')).toHaveLength(1);
  });

  it('sends push to the recipient list (title, broadcastId)', async () => {
    prismaMock.user.findMany.mockResolvedValue([{ id: 'u1' }, { id: 'u2' }]);
    prismaMock.broadcast.create.mockResolvedValue(createdBroadcast());
    await adminPost(adminReq(VALID));
    expect(sendBroadcastPushMock).toHaveBeenCalledWith(['u1', 'u2'], VALID.title, 'bc-1');
  });

  it('null-guards global.io (no throw when io is absent)', async () => {
    io.restore();
    (globalThis as any).io = undefined;
    prismaMock.user.findMany.mockResolvedValue([{ id: 'u1' }]);
    prismaMock.broadcast.create.mockResolvedValue(createdBroadcast());
    const res = await adminPost(adminReq(VALID));
    expect(res.status).toBe(200);
  });
});

// MARK: - Admin GET (statistics)

describe('GET /api/admin/broadcasts — statistics', () => {
  it('401 without an admin_session cookie', async () => {
    const res = await adminGet(makeRequest('/api/admin/broadcasts'));
    expect(res.status).toBe(401);
  });

  it('joins recipient/read/dismissed counts per broadcast (neueste zuerst)', async () => {
    prismaMock.broadcast.findMany.mockResolvedValue([
      { id: 'bc-1', title: 'Neu', createdAt: NOW, expiresAt: null },
      { id: 'bc-2', title: 'Alt', createdAt: new Date('2026-07-01T00:00:00.000Z'), expiresAt: null },
    ]);
    prismaMock.broadcastRecipient.groupBy
      .mockResolvedValueOnce([
        { broadcastId: 'bc-1', _count: { _all: 40 } },
        { broadcastId: 'bc-2', _count: { _all: 10 } },
      ]) // recipientCount
      .mockResolvedValueOnce([{ broadcastId: 'bc-1', _count: { _all: 12 } }]) // readCount
      .mockResolvedValueOnce([{ broadcastId: 'bc-1', _count: { _all: 3 } }]); // dismissedCount

    const res = await adminGet(adminCookieRequest('/api/admin/broadcasts', ADMIN));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual([
      {
        id: 'bc-1',
        title: 'Neu',
        createdAt: NOW.toISOString(),
        expiresAt: null,
        recipientCount: 40,
        readCount: 12,
        dismissedCount: 3,
      },
      {
        id: 'bc-2',
        title: 'Alt',
        createdAt: '2026-07-01T00:00:00.000Z',
        expiresAt: null,
        recipientCount: 10,
        readCount: 0,
        dismissedCount: 0,
      },
    ]);
  });

  it('empty broadcast list → skips groupBy, returns []', async () => {
    prismaMock.broadcast.findMany.mockResolvedValue([]);
    const res = await adminGet(adminCookieRequest('/api/admin/broadcasts', ADMIN));
    expect(await res.json()).toEqual({ data: [] });
    expect(prismaMock.broadcastRecipient.groupBy).not.toHaveBeenCalled();
  });
});

// MARK: - Client GET

describe('GET /api/broadcasts — active list', () => {
  it('401 without a Bearer token', async () => {
    const res = await clientGet(makeRequest('/api/broadcasts'));
    expect(res.status).toBe(401);
  });

  it('queries only non-dismissed, non-expired broadcasts for the caller', async () => {
    prismaMock.broadcastRecipient.findMany.mockResolvedValue([]);
    await clientGet(makeRequest('/api/broadcasts', { authUserId: CALLER }));
    // Pin the filter that enforces TTL + dismiss server-side (the Grenzfall
    // expiresAt < now is excluded by `expiresAt > now`).
    expect(prismaMock.broadcastRecipient.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: CALLER,
          dismissedAt: null,
          broadcast: { OR: [{ expiresAt: null }, { expiresAt: { gt: NOW } }] },
        },
        orderBy: { broadcast: { createdAt: 'desc' } },
      }),
    );
  });

  it('maps rows to the exact Spec §6 field shape (incl. readAt)', async () => {
    prismaMock.broadcastRecipient.findMany.mockResolvedValue([
      {
        readAt: NOW,
        broadcast: {
          id: 'bc-1',
          title: 'T',
          content: 'C',
          linkUrl: 'https://x.example',
          linkLabel: 'Los',
          createdAt: NOW,
          expiresAt: null,
        },
      },
    ]);
    const res = await clientGet(makeRequest('/api/broadcasts', { authUserId: CALLER }));
    const body = await res.json();
    expect(body).toEqual({
      data: [
        {
          id: 'bc-1',
          title: 'T',
          content: 'C',
          linkUrl: 'https://x.example',
          linkLabel: 'Los',
          createdAt: NOW.toISOString(),
          expiresAt: null,
          readAt: NOW.toISOString(),
        },
      ],
    });
  });
});

// MARK: - Client read

function readReq(id: string, authed = true) {
  return makeRequest(`/api/broadcasts/${id}/read`, {
    method: 'POST',
    ...(authed ? { authUserId: CALLER } : {}),
  });
}

describe('POST /api/broadcasts/[id]/read', () => {
  it('401 without a Bearer token', async () => {
    const res = await readPost(readReq('bc-1', false), params({ id: 'bc-1' }));
    expect(res.status).toBe(401);
  });

  it('404 when the caller has no recipient row', async () => {
    prismaMock.broadcastRecipient.findUnique.mockResolvedValue(null);
    const res = await readPost(readReq('bc-1'), params({ id: 'bc-1' }));
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('ADMIN_BROADCAST_NOT_FOUND');
    expect(prismaMock.broadcastRecipient.update).not.toHaveBeenCalled();
  });

  it('sets readAt when previously null', async () => {
    prismaMock.broadcastRecipient.findUnique.mockResolvedValue({ readAt: null });
    prismaMock.broadcastRecipient.update.mockResolvedValue({});
    const res = await readPost(readReq('bc-1'), params({ id: 'bc-1' }));
    expect(res.status).toBe(200);
    expect(prismaMock.broadcastRecipient.update).toHaveBeenCalledWith({
      where: { broadcastId_userId: { broadcastId: 'bc-1', userId: CALLER } },
      data: { readAt: NOW },
    });
    expect(await res.json()).toEqual({ data: { readAt: NOW.toISOString() } });
  });

  it('is idempotent: already-read returns the existing readAt without updating', async () => {
    const earlier = new Date('2026-07-02T09:00:00.000Z');
    prismaMock.broadcastRecipient.findUnique.mockResolvedValue({ readAt: earlier });
    const res = await readPost(readReq('bc-1'), params({ id: 'bc-1' }));
    expect(res.status).toBe(200);
    expect(prismaMock.broadcastRecipient.update).not.toHaveBeenCalled();
    expect(await res.json()).toEqual({ data: { readAt: earlier.toISOString() } });
  });
});

// MARK: - Client dismiss (409 UNREAD is the core pin)

function dismissReq(id: string, authed = true) {
  return makeRequest(`/api/broadcasts/${id}/dismiss`, {
    method: 'POST',
    ...(authed ? { authUserId: CALLER } : {}),
  });
}

describe('POST /api/broadcasts/[id]/dismiss', () => {
  it('401 without a Bearer token', async () => {
    const res = await dismissPost(dismissReq('bc-1', false), params({ id: 'bc-1' }));
    expect(res.status).toBe(401);
  });

  it('404 when the caller has no recipient row', async () => {
    prismaMock.broadcastRecipient.findUnique.mockResolvedValue(null);
    const res = await dismissPost(dismissReq('bc-1'), params({ id: 'bc-1' }));
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('ADMIN_BROADCAST_NOT_FOUND');
    expect(prismaMock.broadcastRecipient.update).not.toHaveBeenCalled();
  });

  it('409 code:"UNREAD" when readAt is null (server-side Zwangslese)', async () => {
    prismaMock.broadcastRecipient.findUnique.mockResolvedValue({
      readAt: null,
      dismissedAt: null,
    });
    const res = await dismissPost(dismissReq('bc-1'), params({ id: 'bc-1' }));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe('UNREAD');
    expect(prismaMock.broadcastRecipient.update).not.toHaveBeenCalled();
  });

  it('200 sets dismissedAt when read and not yet dismissed', async () => {
    prismaMock.broadcastRecipient.findUnique.mockResolvedValue({
      readAt: new Date('2026-07-02T09:00:00.000Z'),
      dismissedAt: null,
    });
    prismaMock.broadcastRecipient.update.mockResolvedValue({});
    const res = await dismissPost(dismissReq('bc-1'), params({ id: 'bc-1' }));
    expect(res.status).toBe(200);
    expect(prismaMock.broadcastRecipient.update).toHaveBeenCalledWith({
      where: { broadcastId_userId: { broadcastId: 'bc-1', userId: CALLER } },
      data: { dismissedAt: NOW },
    });
    expect(await res.json()).toEqual({ data: { dismissedAt: NOW.toISOString() } });
  });

  it('is idempotent: already-dismissed returns existing dismissedAt without updating', async () => {
    const earlier = new Date('2026-07-02T10:00:00.000Z');
    prismaMock.broadcastRecipient.findUnique.mockResolvedValue({
      readAt: new Date('2026-07-02T09:00:00.000Z'),
      dismissedAt: earlier,
    });
    const res = await dismissPost(dismissReq('bc-1'), params({ id: 'bc-1' }));
    expect(res.status).toBe(200);
    expect(prismaMock.broadcastRecipient.update).not.toHaveBeenCalled();
    expect(await res.json()).toEqual({ data: { dismissedAt: earlier.toISOString() } });
  });
});

describe('GET /api/admin/broadcasts/[id] — Detail (aufklappbare Historie)', () => {
  it('401 without an admin_session cookie', async () => {
    const res = await adminDetailGet(makeRequest('/api/admin/broadcasts/bc-1'), params({ id: 'bc-1' }));
    expect(res.status).toBe(401);
  });

  it('404 for unknown broadcast', async () => {
    prismaMock.broadcast.findUnique.mockResolvedValue(null);
    const res = await adminDetailGet(
      adminCookieRequest('/api/admin/broadcasts/nope', ADMIN),
      params({ id: 'nope' }),
    );
    expect(res.status).toBe(404);
  });

  it('returns full body + link + recipients with per-user read/dismiss status', async () => {
    prismaMock.broadcast.findUnique.mockResolvedValue({
      id: 'bc-1',
      title: 'Wartung',
      content: 'Samstag 22:00, ca. 30 Minuten.',
      linkUrl: 'https://status.example',
      linkLabel: 'Status',
      createdAt: NOW,
      expiresAt: null,
      recipients: [
        {
          userId: 'u1',
          readAt: NOW,
          dismissedAt: null,
          user: { name: 'Anna', email: 'anna@test.de' },
        },
        {
          userId: 'u2',
          readAt: null,
          dismissedAt: null,
          user: { name: 'Max', email: 'max@test.de' },
        },
      ],
    });

    const res = await adminDetailGet(
      adminCookieRequest('/api/admin/broadcasts/bc-1', ADMIN),
      params({ id: 'bc-1' }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual({
      id: 'bc-1',
      title: 'Wartung',
      content: 'Samstag 22:00, ca. 30 Minuten.',
      linkUrl: 'https://status.example',
      linkLabel: 'Status',
      createdAt: NOW.toISOString(),
      expiresAt: null,
      recipients: [
        { userId: 'u1', name: 'Anna', email: 'anna@test.de', readAt: NOW.toISOString(), dismissedAt: null },
        { userId: 'u2', name: 'Max', email: 'max@test.de', readAt: null, dismissedAt: null },
      ],
    });
  });
});
