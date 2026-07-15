import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Prisma } from '@prisma/client';

/**
 * PURE UNIT TESTS for the admin API surface
 * (app/api/admin/{login,logout,stats,users,users/[id],invites,invites/[id],test-users}).
 *
 * Everything external is mocked: '@/lib/prisma', '@/lib/auth' (comparePassword/
 * hashPassword), '@/lib/presence' (cleanupStaleOnlineStatus), and 'next/headers'
 * (cookies, used by the logout route). NO live server, NO DB, NO localhost fetch.
 *
 * Admin auth itself (jwt + admin_session cookie) runs for real via the helpers in
 * __tests__/helpers/request.ts — JWT_SECRET is injected by vitest.config.ts, so
 * `adminCookieRequest` produces a cookie that `requireAdminApi` actually verifies.
 */

// MARK: - Mocks

// All mock state lives inside vi.hoisted so the (hoisted) vi.mock factories
// below can safely reference it.
const {
  prismaMock,
  comparePasswordMock,
  hashPasswordMock,
  cleanupStaleOnlineStatusMock,
  cookieDeleteMock,
} = vi.hoisted(() => ({
  // Prisma — every model method used by the admin routes.
  prismaMock: {
    user: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
      deleteMany: vi.fn(),
    },
    message: { count: vi.fn(), deleteMany: vi.fn() },
    conversation: {
      count: vi.fn(),
      findMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    invite: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
    },
    messageRecipient: { deleteMany: vi.fn() },
    messageReceipt: { deleteMany: vi.fn() },
    conversationParticipant: { deleteMany: vi.fn() },
    contact: { deleteMany: vi.fn() },
    keyBackup: { deleteMany: vi.fn() },
    preKeyBundle: { deleteMany: vi.fn() },
    oneTimePreKey: { deleteMany: vi.fn() },
    refreshToken: { deleteMany: vi.fn(), updateMany: vi.fn() },
    userSettings: { deleteMany: vi.fn() },
  },
  // Deterministic password compare/hash (no bcrypt CPU cost).
  comparePasswordMock: vi.fn(),
  hashPasswordMock: vi.fn(async (p: string) => `hashed:${p}`),
  // presence side-effect — no-op.
  cleanupStaleOnlineStatusMock: vi.fn(async () => {}),
  // next/headers cookies().delete spy (used by destroyAdminSession in logout).
  cookieDeleteMock: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }));

// Keep the real validateEmail / validatePassword so we test the actual
// validation branches; only swap the bcrypt-backed functions.
vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>();
  return {
    ...actual,
    comparePassword: comparePasswordMock,
    hashPassword: hashPasswordMock,
  };
});

vi.mock('@/lib/presence', () => ({
  cleanupStaleOnlineStatus: cleanupStaleOnlineStatusMock,
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: vi.fn(),
    set: vi.fn(),
    delete: cookieDeleteMock,
  })),
}));

// MARK: - Imports under test (after mocks are registered)

import { POST as loginPOST } from '@/app/api/admin/login/route';
import { POST as logoutPOST } from '@/app/api/admin/logout/route';
import { GET as statsGET } from '@/app/api/admin/stats/route';
import {
  GET as usersGET,
  POST as usersPOST,
} from '@/app/api/admin/users/route';
import { GET as usersStreamGET } from '@/app/api/admin/users/stream/route';
import {
  PATCH as userPATCH,
  DELETE as userDELETE,
} from '@/app/api/admin/users/[id]/route';
import {
  GET as invitesGET,
  POST as invitesPOST,
} from '@/app/api/admin/invites/route';
import { DELETE as inviteDELETE } from '@/app/api/admin/invites/[id]/route';
import { DELETE as testUsersDELETE } from '@/app/api/admin/test-users/route';

import {
  adminCookieRequest,
  makeRequest,
  params,
  MALFORMED_BODY,
} from './helpers/request';

const ADMIN_ID = 'admin-123';

function p2025(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('Record to delete not found', {
    code: 'P2025',
    clientVersion: 'test',
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  hashPasswordMock.mockImplementation(async (pw: string) => `hashed:${pw}`);
  cleanupStaleOnlineStatusMock.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

// =====================================================================
// MARK: - POST /api/admin/login
// =====================================================================

describe('POST /api/admin/login', () => {
  function loginReq(body: unknown) {
    return makeRequest('/api/admin/login', { method: 'POST', body });
  }

  it('400 when email or password missing — no DB lookup', async () => {
    const res = await loginPOST(loginReq({ email: 'a@b.de' }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBe('E-Mail und Passwort sind erforderlich');
    expect(body.code).toBe('ADMIN_LOGIN_MISSING_FIELDS');
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });

  it('400 when both fields missing', async () => {
    const res = await loginPOST(loginReq({}));
    expect(res.status).toBe(400);
  });

  it('401 with same generic message when user does not exist (no enumeration)', async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    const res = await loginPOST(loginReq({ email: 'ghost@b.de', password: 'x' }));
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe('Ungültige Anmeldedaten');
    expect(body.code).toBe('ADMIN_INVALID_CREDENTIALS');
    // short-circuit: password never compared for a missing user
    expect(comparePasswordMock).not.toHaveBeenCalled();
  });

  it('401 when user is inactive — generic message, no password compare', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: '1', email: 'a@b.de', name: 'A', password: 'h', role: 'ADMIN', isActive: false,
    });
    const res = await loginPOST(loginReq({ email: 'a@b.de', password: 'x' }));
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe('Ungültige Anmeldedaten');
    expect(comparePasswordMock).not.toHaveBeenCalled();
  });

  it('401 when role===USER — same generic message (role gate, short-circuit)', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: '1', email: 'a@b.de', name: 'A', password: 'h', role: 'USER', isActive: true,
    });
    const res = await loginPOST(loginReq({ email: 'a@b.de', password: 'x' }));
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe('Ungültige Anmeldedaten');
    expect(comparePasswordMock).not.toHaveBeenCalled();
  });

  it('401 when password is wrong — generic message identical to enumeration case', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: '1', email: 'a@b.de', name: 'A', password: 'h', role: 'ADMIN', isActive: true,
    });
    comparePasswordMock.mockResolvedValue(false);
    const res = await loginPOST(loginReq({ email: 'a@b.de', password: 'wrong' }));
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe('Ungültige Anmeldedaten');
    expect(comparePasswordMock).toHaveBeenCalledWith('wrong', 'h');
  });

  it('200 on valid admin login — sets admin_session cookie, never leaks password/role', async () => {
    prismaMock.user.findUnique.mockResolvedValue({
      id: 'a1', email: 'admin@b.de', name: 'Admin', password: 'h', role: 'ADMIN', isActive: true,
    });
    comparePasswordMock.mockResolvedValue(true);
    const res = await loginPOST(loginReq({ email: 'admin@b.de', password: 'right' }));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.user).toEqual({ id: 'a1', email: 'admin@b.de', name: 'Admin' });
    // leak guard
    expect(json.data.user).not.toHaveProperty('password');
    expect(json.data.user).not.toHaveProperty('role');
    expect(JSON.stringify(json)).not.toContain('"password"');
    // cookie set on response
    const setCookie = res.headers.get('set-cookie') || '';
    expect(setCookie).toContain('admin_session=');
    expect(setCookie.toLowerCase()).toContain('httponly');
  });

  it('500 with masked message when request body is malformed JSON', async () => {
    const res = await loginPOST(
      makeRequest('/api/admin/login', { method: 'POST', body: MALFORMED_BODY }),
    );
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('SRV_INTERNAL');
  });
});

// =====================================================================
// MARK: - POST /api/admin/logout
// =====================================================================

describe('POST /api/admin/logout', () => {
  it('deletes the admin_session cookie and returns success', async () => {
    const res = await logoutPOST();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(cookieDeleteMock).toHaveBeenCalledWith('admin_session');
  });
});

// =====================================================================
// MARK: - GET /api/admin/stats
// =====================================================================

describe('GET /api/admin/stats', () => {
  it('401 without admin cookie — no counts queried', async () => {
    const res = await statsGET(makeRequest('/api/admin/stats'));
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe('Nicht autorisiert');
    expect(body.code).toBe('ADMIN_UNAUTHORIZED');
    expect(prismaMock.user.count).not.toHaveBeenCalled();
  });

  it('401 with a USER-role cookie (forged role downgrade is rejected)', async () => {
    // sign a token with role USER using the same secret → requireAdminApi rejects role !== ADMIN
    const jwt = (await import('jsonwebtoken')).default;
    const token = jwt.sign(
      { userId: 'u1', email: 'u@b.de', role: 'USER' },
      process.env.JWT_SECRET!,
      { expiresIn: 3600 },
    );
    const res = await statsGET(
      makeRequest('/api/admin/stats', { cookies: { admin_session: token } }),
    );
    expect(res.status).toBe(401);
    expect(prismaMock.user.count).not.toHaveBeenCalled();
  });

  it('200 with admin cookie — aggregates counts and cleans stale presence', async () => {
    prismaMock.user.count
      .mockResolvedValueOnce(10) // totalUsers
      .mockResolvedValueOnce(7) // activeUsers
      .mockResolvedValueOnce(3); // onlineUsers
    prismaMock.message.count.mockResolvedValue(42);
    prismaMock.conversation.count.mockResolvedValue(5);

    const res = await statsGET(adminCookieRequest('/api/admin/stats', ADMIN_ID));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({
      totalUsers: 10,
      activeUsers: 7,
      onlineUsers: 3,
      totalMessages: 42,
      totalConversations: 5,
    });
    expect(cleanupStaleOnlineStatusMock).toHaveBeenCalledOnce();
  });

  it('500 with masked message when a count query throws', async () => {
    prismaMock.user.count.mockRejectedValue(new Error('db down'));
    prismaMock.message.count.mockResolvedValue(0);
    prismaMock.conversation.count.mockResolvedValue(0);
    const res = await statsGET(adminCookieRequest('/api/admin/stats', ADMIN_ID));
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('SRV_INTERNAL');
  });
});

// =====================================================================
// MARK: - GET /api/admin/users (list, pagination, search)
// =====================================================================

describe('GET /api/admin/users', () => {
  it('401 without admin cookie — no query', async () => {
    const res = await usersGET(makeRequest('/api/admin/users'));
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe('Nicht autorisiert');
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
  });

  it('200 — maps _count.sentMessages to messageCount and never leaks password/_count', async () => {
    prismaMock.user.findMany.mockResolvedValue([
      {
        id: 'u1', email: 'u@b.de', name: 'U', role: 'USER', isActive: true,
        isOnline: false, lastSeen: null, createdAt: new Date('2026-01-01'),
        _count: { sentMessages: 9 },
      },
    ]);
    prismaMock.user.count.mockResolvedValue(1);

    const res = await usersGET(adminCookieRequest('/api/admin/users', ADMIN_ID));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.users[0].messageCount).toBe(9);
    expect(json.data.users[0]._count).toBeUndefined();
    expect(json.data.users[0]).not.toHaveProperty('password');
    expect(JSON.stringify(json)).not.toContain('"password"');
    expect(json.data).toMatchObject({ total: 1, page: 1, totalPages: 1 });

    // select never asks Prisma for the password column
    const selectArg = prismaMock.user.findMany.mock.calls[0][0].select;
    expect(selectArg).not.toHaveProperty('password');
  });

  it('page param < 1 is clamped to 1 → skip 0 (boundary)', async () => {
    prismaMock.user.findMany.mockResolvedValue([]);
    prismaMock.user.count.mockResolvedValue(0);
    await usersGET(adminCookieRequest('/api/admin/users?page=0', ADMIN_ID));
    const arg = prismaMock.user.findMany.mock.calls[0][0];
    expect(arg.skip).toBe(0);
    expect(arg.take).toBe(20);
  });

  it('page=3 → skip (3-1)*20 = 40', async () => {
    prismaMock.user.findMany.mockResolvedValue([]);
    prismaMock.user.count.mockResolvedValue(0);
    await usersGET(adminCookieRequest('/api/admin/users?page=3', ADMIN_ID));
    expect(prismaMock.user.findMany.mock.calls[0][0].skip).toBe(40);
  });

  // A non-numeric page (parseInt('abc')=NaN) falls back cleanly to page 1 / skip 0.
  it('non-numeric page → falls back to page 1 (skip 0)', async () => {
    prismaMock.user.findMany.mockResolvedValue([]);
    prismaMock.user.count.mockResolvedValue(0);
    const res = await usersGET(adminCookieRequest('/api/admin/users?page=abc', ADMIN_ID));
    expect(prismaMock.user.findMany.mock.calls[0][0].skip).toBe(0);
    expect((await res.json()).data.page).toBe(1);
  });

  it('search builds an OR contains filter (case-insensitive) for name+email', async () => {
    prismaMock.user.findMany.mockResolvedValue([]);
    prismaMock.user.count.mockResolvedValue(0);
    await usersGET(adminCookieRequest('/api/admin/users?search=rob', ADMIN_ID));
    const where = prismaMock.user.findMany.mock.calls[0][0].where;
    expect(where).toEqual({
      OR: [
        { name: { contains: 'rob', mode: 'insensitive' } },
        { email: { contains: 'rob', mode: 'insensitive' } },
      ],
    });
  });

  it('no search → empty where filter', async () => {
    prismaMock.user.findMany.mockResolvedValue([]);
    prismaMock.user.count.mockResolvedValue(0);
    await usersGET(adminCookieRequest('/api/admin/users', ADMIN_ID));
    expect(prismaMock.user.findMany.mock.calls[0][0].where).toEqual({});
  });

  it('totalPages = ceil(total/20)', async () => {
    prismaMock.user.findMany.mockResolvedValue([]);
    prismaMock.user.count.mockResolvedValue(45);
    const res = await usersGET(adminCookieRequest('/api/admin/users', ADMIN_ID));
    expect((await res.json()).data.totalPages).toBe(3);
  });
});

// =====================================================================
// MARK: - GET /api/admin/users/stream (SSE-Presence)
// =====================================================================

describe('GET /api/admin/users/stream', () => {
  /** Reads from the SSE body until `predicate` matches, then cancels the reader. */
  async function readUntil(
    res: Response,
    predicate: (text: string) => boolean,
  ): Promise<string> {
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    try {
      while (!predicate(text)) {
        const { value, done } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
    } finally {
      // Triggers the stream's cancel() → clearInterval (no timer leak).
      await reader.cancel();
    }
    return text;
  }

  it('401 without admin cookie — no stream, no DB query', async () => {
    const res = await usersStreamGET(makeRequest('/api/admin/users/stream'));
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe('Nicht autorisiert');
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
    expect(cleanupStaleOnlineStatusMock).not.toHaveBeenCalled();
  });

  it('200 — SSE headers + immediate heartbeat + presence snapshot (id/isOnline/lastSeen)', async () => {
    const lastSeen = new Date('2026-07-12T10:00:00.000Z');
    prismaMock.user.findMany.mockResolvedValue([
      { id: 'u1', isOnline: true, lastSeen },
      { id: 'u2', isOnline: false, lastSeen: null },
    ]);

    const res = await usersStreamGET(
      adminCookieRequest('/api/admin/users/stream', ADMIN_ID),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toContain('text/event-stream');
    expect(res.headers.get('Cache-Control')).toContain('no-cache');

    const text = await readUntil(res, (t) => t.includes('\n\n') && t.includes('event: presence'));

    // Comment heartbeat for proxies + named presence event.
    expect(text).toContain(': hb');
    expect(text).toContain('event: presence');

    const dataLine = text.split('\n').find((l) => l.startsWith('data: '))!;
    const payload = JSON.parse(dataLine.slice('data: '.length));
    expect(payload.users).toEqual([
      { id: 'u1', isOnline: true, lastSeen: lastSeen.toISOString() },
      { id: 'u2', isOnline: false, lastSeen: null },
    ]);

    // Same freshness guarantee as GET /api/admin/users: stale users flipped first,
    // and the snapshot only selects presence fields (no email/password leak).
    expect(cleanupStaleOnlineStatusMock).toHaveBeenCalled();
    expect(prismaMock.user.findMany.mock.calls[0][0].select).toEqual({
      id: true,
      isOnline: true,
      lastSeen: true,
    });
  });

  it('DB error on first snapshot → stream ends cleanly (no hang, no leak)', async () => {
    prismaMock.user.findMany.mockRejectedValue(new Error('db down'));

    const res = await usersStreamGET(
      adminCookieRequest('/api/admin/users/stream', ADMIN_ID),
    );
    expect(res.status).toBe(200);

    // Stream must close (done) instead of hanging forever.
    const reader = res.body!.getReader();
    const { done, value } = await reader.read();
    expect(done).toBe(true);
    expect(value).toBeUndefined();
  });
});

// =====================================================================
// MARK: - POST /api/admin/users (create)
// =====================================================================

describe('POST /api/admin/users', () => {
  const valid = { email: 'new@b.de', password: 'Passwort1', name: 'New' };

  it('401 without admin cookie — no create', async () => {
    const res = await usersPOST(
      makeRequest('/api/admin/users', { method: 'POST', body: valid }),
    );
    expect(res.status).toBe(401);
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it('400 when name/email/password missing', async () => {
    const res = await usersPOST(
      adminCookieRequest('/api/admin/users', ADMIN_ID, {
        method: 'POST', body: { email: 'a@b.de', password: 'Passwort1' },
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Name, E-Mail und Passwort sind erforderlich');
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it('400 on invalid email', async () => {
    const res = await usersPOST(
      adminCookieRequest('/api/admin/users', ADMIN_ID, {
        method: 'POST', body: { ...valid, email: 'nope' },
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Ungültige E-Mail-Adresse');
  });

  it('400 on weak password — surfaces the real validatePassword message', async () => {
    const res = await usersPOST(
      adminCookieRequest('/api/admin/users', ADMIN_ID, {
        method: 'POST', body: { ...valid, password: 'short' },
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Passwort muss mindestens 8 Zeichen lang sein');
  });

  it('409 when email already exists', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: 'x' });
    const res = await usersPOST(
      adminCookieRequest('/api/admin/users', ADMIN_ID, { method: 'POST', body: valid }),
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('E-Mail bereits vergeben');
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it('201 — hashes password, never returns hash, select excludes password', async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({
      id: 'u9', email: valid.email, name: valid.name, role: 'USER', createdAt: new Date('2026-02-02'),
    });
    const res = await usersPOST(
      adminCookieRequest('/api/admin/users', ADMIN_ID, { method: 'POST', body: valid }),
    );
    expect(res.status).toBe(201);
    const json = await res.json();
    expect(json.data).not.toHaveProperty('password');
    expect(JSON.stringify(json)).not.toContain(valid.password);
    expect(JSON.stringify(json)).not.toContain('hashed:');
    // password is hashed before persistence (plaintext never stored)
    const createArg = prismaMock.user.create.mock.calls[0][0];
    expect(createArg.data.password).toBe(`hashed:${valid.password}`);
    expect(createArg.data.password).not.toBe(valid.password);
    expect(createArg.select).not.toHaveProperty('password');
  });

  it('500 on malformed JSON body', async () => {
    const res = await usersPOST(
      adminCookieRequest('/api/admin/users', ADMIN_ID, { method: 'POST', body: MALFORMED_BODY }),
    );
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('SRV_INTERNAL');
  });
});

// =====================================================================
// MARK: - PATCH /api/admin/users/[id]
// =====================================================================

describe('PATCH /api/admin/users/[id]', () => {
  it('401 without admin cookie', async () => {
    const res = await userPATCH(
      makeRequest('/api/admin/users/u2', { method: 'PATCH', body: { isActive: false } }),
      params({ id: 'u2' }),
    );
    expect(res.status).toBe(401);
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it('400 self-modify guard — admin cannot change own account', async () => {
    const res = await userPATCH(
      adminCookieRequest('/api/admin/users/' + ADMIN_ID, ADMIN_ID, {
        method: 'PATCH', body: { isActive: false },
      }),
      params({ id: ADMIN_ID }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Du kannst dich nicht selbst ändern');
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it('mass-assignment guard: only whitelisted fields reach prisma (id/name from body ignored)', async () => {
    prismaMock.user.update.mockResolvedValue({
      id: 'u2', email: 'e@b.de', name: 'N', role: 'ADMIN', isActive: true,
    });
    await userPATCH(
      adminCookieRequest('/api/admin/users/u2', ADMIN_ID, {
        method: 'PATCH',
        body: {
          isActive: true,
          role: 'ADMIN',
          id: 'HACKED',
          name: 'shouldBeIgnored',
          isOnline: true,
          createdAt: '2000-01-01',
        },
      }),
      params({ id: 'u2' }),
    );
    const arg = prismaMock.user.update.mock.calls[0][0];
    expect(arg.where).toEqual({ id: 'u2' }); // id comes from the route param, not body
    expect(arg.data).toEqual({ isActive: true, role: 'ADMIN' });
    expect(arg.data).not.toHaveProperty('id');
    expect(arg.data).not.toHaveProperty('name');
    expect(arg.data).not.toHaveProperty('isOnline');
    expect(arg.data).not.toHaveProperty('createdAt');
  });

  it('invalid role value is silently dropped (not 400, not persisted)', async () => {
    prismaMock.user.update.mockResolvedValue({
      id: 'u2', email: 'e@b.de', name: 'N', role: 'USER', isActive: false,
    });
    await userPATCH(
      adminCookieRequest('/api/admin/users/u2', ADMIN_ID, {
        method: 'PATCH', body: { isActive: false, role: 'SUPERADMIN' },
      }),
      params({ id: 'u2' }),
    );
    // Token-Widerruf (Audit #16): isActive:false bumpt tokenVersion + revoked Sessions.
    expect(prismaMock.user.update.mock.calls[0][0].data).toEqual({
      isActive: false,
      tokenVersion: { increment: 1 },
    });
    expect(prismaMock.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u2', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });

  it('400 invalid email', async () => {
    const res = await userPATCH(
      adminCookieRequest('/api/admin/users/u2', ADMIN_ID, {
        method: 'PATCH', body: { email: 'nope' },
      }),
      params({ id: 'u2' }),
    );
    expect(res.status).toBe(400);
    // Sprachmix vereinheitlicht: PATCH nutzt jetzt denselben Text/Code wie POST
    // (specs/i18n.md §4.1 — „Ungültige E-Mail-Adresse").
    const emailBody = await res.json();
    expect(emailBody.error).toBe('Ungültige E-Mail-Adresse');
    expect(emailBody.code).toBe('ADMIN_USER_INVALID_EMAIL');
  });

  it('409 when new email belongs to another user', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: 'other' });
    const res = await userPATCH(
      adminCookieRequest('/api/admin/users/u2', ADMIN_ID, {
        method: 'PATCH', body: { email: 'taken@b.de' },
      }),
      params({ id: 'u2' }),
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('Diese Email ist bereits registriert');
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it('same email owned by the same user is allowed (no 409)', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: 'u2' });
    prismaMock.user.update.mockResolvedValue({
      id: 'u2', email: 'mine@b.de', name: 'N', role: 'USER', isActive: true,
    });
    const res = await userPATCH(
      adminCookieRequest('/api/admin/users/u2', ADMIN_ID, {
        method: 'PATCH', body: { email: 'mine@b.de' },
      }),
      params({ id: 'u2' }),
    );
    expect(res.status).toBe(200);
    // Token-Widerruf (Audit #16): E-Mail-Change bumpt tokenVersion + revoked Sessions.
    expect(prismaMock.user.update.mock.calls[0][0].data).toEqual({
      email: 'mine@b.de',
      tokenVersion: { increment: 1 },
    });
    expect(prismaMock.refreshToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u2', revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
  });

  it('400 weak password on update — real validatePassword message', async () => {
    const res = await userPATCH(
      adminCookieRequest('/api/admin/users/u2', ADMIN_ID, {
        method: 'PATCH', body: { password: 'nouppercaseornum' },
      }),
      params({ id: 'u2' }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Passwort braucht mindestens einen Großbuchstaben');
  });

  it('password update is hashed before persistence', async () => {
    prismaMock.user.update.mockResolvedValue({
      id: 'u2', email: 'e@b.de', name: 'N', role: 'USER', isActive: true,
    });
    await userPATCH(
      adminCookieRequest('/api/admin/users/u2', ADMIN_ID, {
        method: 'PATCH', body: { password: 'NewPass123' },
      }),
      params({ id: 'u2' }),
    );
    expect(prismaMock.user.update.mock.calls[0][0].data.password).toBe('hashed:NewPass123');
  });

  it('400 when no recognized fields supplied (empty update guard)', async () => {
    const res = await userPATCH(
      adminCookieRequest('/api/admin/users/u2', ADMIN_ID, {
        method: 'PATCH', body: { foo: 'bar' },
      }),
      params({ id: 'u2' }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Keine Änderungen angegeben');
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it('200 success response never leaks password', async () => {
    prismaMock.user.update.mockResolvedValue({
      id: 'u2', email: 'e@b.de', name: 'N', role: 'USER', isActive: true,
    });
    const res = await userPATCH(
      adminCookieRequest('/api/admin/users/u2', ADMIN_ID, {
        method: 'PATCH', body: { isActive: true },
      }),
      params({ id: 'u2' }),
    );
    const json = await res.json();
    expect(json.data).not.toHaveProperty('password');
    expect(prismaMock.user.update.mock.calls[0][0].select).not.toHaveProperty('password');
  });

  // A P2025 (record-not-found) from prisma.update is mapped to a clean 404.
  it('P2025 on update of a missing user → 404', async () => {
    prismaMock.user.update.mockRejectedValue(p2025());
    const res = await userPATCH(
      adminCookieRequest('/api/admin/users/ghost', ADMIN_ID, {
        method: 'PATCH', body: { isActive: false },
      }),
      params({ id: 'ghost' }),
    );
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe('Benutzer nicht gefunden');
  });
});

// =====================================================================
// MARK: - DELETE /api/admin/users/[id]
// =====================================================================

describe('DELETE /api/admin/users/[id]', () => {
  it('401 without admin cookie', async () => {
    const res = await userDELETE(
      makeRequest('/api/admin/users/u2', { method: 'DELETE' }),
      params({ id: 'u2' }),
    );
    expect(res.status).toBe(401);
    expect(prismaMock.user.delete).not.toHaveBeenCalled();
  });

  it('400 self-delete guard', async () => {
    const res = await userDELETE(
      adminCookieRequest('/api/admin/users/' + ADMIN_ID, ADMIN_ID, { method: 'DELETE' }),
      params({ id: ADMIN_ID }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Du kannst dich nicht selbst löschen');
    expect(prismaMock.user.delete).not.toHaveBeenCalled();
  });

  it('200 deletes by route-param id (IDOR scope: where uses param id)', async () => {
    prismaMock.user.delete.mockResolvedValue({ id: 'u2' });
    const res = await userDELETE(
      adminCookieRequest('/api/admin/users/u2', ADMIN_ID, { method: 'DELETE' }),
      params({ id: 'u2' }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(prismaMock.user.delete).toHaveBeenCalledWith({ where: { id: 'u2' } });
  });

  // Deleting a non-existent user yields P2025 → mapped to a clean 404.
  it('P2025 on delete of missing user → 404', async () => {
    prismaMock.user.delete.mockRejectedValue(p2025());
    const res = await userDELETE(
      adminCookieRequest('/api/admin/users/ghost', ADMIN_ID, { method: 'DELETE' }),
      params({ id: 'ghost' }),
    );
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe('Benutzer nicht gefunden');
  });
});

// =====================================================================
// MARK: - GET /api/admin/invites
// =====================================================================

describe('GET /api/admin/invites', () => {
  it('401 without admin cookie', async () => {
    const res = await invitesGET(makeRequest('/api/admin/invites'));
    expect(res.status).toBe(401);
    expect(prismaMock.invite.findMany).not.toHaveBeenCalled();
  });

  it('200 enriches status: used / expired / pending (deterministic clock)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-24T12:00:00Z'));
    prismaMock.invite.findMany.mockResolvedValue([
      { id: 'i1', email: 'used@b.de', code: 'c1', usedAt: new Date('2026-06-01'), expiresAt: new Date('2026-07-01') },
      { id: 'i2', email: 'exp@b.de', code: 'c2', usedAt: null, expiresAt: new Date('2026-06-23T12:00:00Z') },
      { id: 'i3', email: 'ok@b.de', code: 'c3', usedAt: null, expiresAt: new Date('2026-06-25T12:00:00Z') },
    ]);
    const res = await invitesGET(adminCookieRequest('/api/admin/invites', ADMIN_ID));
    expect(res.status).toBe(200);
    const data = (await res.json()).data;
    expect(data.map((i: any) => i.status)).toEqual(['used', 'expired', 'pending']);
  });

  it('500 when query throws', async () => {
    prismaMock.invite.findMany.mockRejectedValue(new Error('boom'));
    const res = await invitesGET(adminCookieRequest('/api/admin/invites', ADMIN_ID));
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('SRV_INTERNAL');
  });
});

// =====================================================================
// MARK: - POST /api/admin/invites
// =====================================================================

describe('POST /api/admin/invites', () => {
  it('401 without admin cookie', async () => {
    const res = await invitesPOST(
      makeRequest('/api/admin/invites', { method: 'POST', body: { email: 'a@b.de' } }),
    );
    expect(res.status).toBe(401);
    expect(prismaMock.invite.create).not.toHaveBeenCalled();
  });

  it('400 on missing/invalid email', async () => {
    const r1 = await invitesPOST(
      adminCookieRequest('/api/admin/invites', ADMIN_ID, { method: 'POST', body: {} }),
    );
    expect(r1.status).toBe(400);
    expect((await r1.json()).error).toBe('Gültige E-Mail-Adresse erforderlich');

    const r2 = await invitesPOST(
      adminCookieRequest('/api/admin/invites', ADMIN_ID, { method: 'POST', body: { email: 'nope' } }),
    );
    expect(r2.status).toBe(400);
  });

  it('409 when a user with that email already exists', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: 'x' });
    const res = await invitesPOST(
      adminCookieRequest('/api/admin/invites', ADMIN_ID, { method: 'POST', body: { email: 'a@b.de' } }),
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('Benutzer mit dieser E-Mail existiert bereits');
    expect(prismaMock.invite.create).not.toHaveBeenCalled();
  });

  it('409 when an open invite already exists', async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.invite.findFirst.mockResolvedValue({ id: 'i1' });
    const res = await invitesPOST(
      adminCookieRequest('/api/admin/invites', ADMIN_ID, { method: 'POST', body: { email: 'a@b.de' } }),
    );
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('Offene Einladung für diese E-Mail existiert bereits');
    expect(prismaMock.invite.create).not.toHaveBeenCalled();
  });

  it('201 creates invite with createdBy=admin, DEFAULT 14-day TTL and a public url (deterministic clock)', async () => {
    const prevBase = process.env.NEXT_PUBLIC_API_URL;
    delete process.env.NEXT_PUBLIC_API_URL; // pin the default base-url branch
    vi.useFakeTimers();
    const now = new Date('2026-06-24T00:00:00Z');
    vi.setSystemTime(now);
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.invite.findFirst.mockResolvedValue(null);
    prismaMock.invite.create.mockImplementation(async ({ data }: any) => ({
      id: 'inv1', ...data,
    }));

    const res = await invitesPOST(
      adminCookieRequest('/api/admin/invites', ADMIN_ID, { method: 'POST', body: { email: 'a@b.de' } }),
    );
    expect(res.status).toBe(201);
    const json = await res.json();

    const createArg = prismaMock.invite.create.mock.calls[0][0].data;
    expect(createArg.createdBy).toBe(ADMIN_ID);
    expect(createArg.email).toBe('a@b.de');
    const expectedExpiry = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000).getTime();
    expect(new Date(createArg.expiresAt).getTime()).toBe(expectedExpiry);
    expect(typeof createArg.code).toBe('string');
    expect(json.data.url).toBe(`http://localhost:3000/invite/${createArg.code}`);

    if (prevBase === undefined) delete process.env.NEXT_PUBLIC_API_URL;
    else process.env.NEXT_PUBLIC_API_URL = prevBase;
  });

  it('201 honours a whitelisted ttlDays (60) and ignores a bogus value (fallback 14)', async () => {
    vi.useFakeTimers();
    const now = new Date('2026-06-24T00:00:00Z');
    vi.setSystemTime(now);
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.invite.findFirst.mockResolvedValue(null);
    prismaMock.invite.create.mockImplementation(async ({ data }: any) => ({ id: 'inv1', ...data }));

    // gewählte 60 Tage
    const res60 = await invitesPOST(
      adminCookieRequest('/api/admin/invites', ADMIN_ID, { method: 'POST', body: { email: 'a@b.de', ttlDays: 60 } }),
    );
    expect(res60.status).toBe(201);
    let arg = prismaMock.invite.create.mock.calls[0][0].data;
    expect(new Date(arg.expiresAt).getTime()).toBe(now.getTime() + 60 * 24 * 60 * 60 * 1000);

    // krummer Wert (999) → Fallback auf Default 14
    prismaMock.invite.create.mockClear();
    const resBogus = await invitesPOST(
      adminCookieRequest('/api/admin/invites', ADMIN_ID, { method: 'POST', body: { email: 'c@b.de', ttlDays: 999 } }),
    );
    expect(resBogus.status).toBe(201);
    arg = prismaMock.invite.create.mock.calls[0][0].data;
    expect(new Date(arg.expiresAt).getTime()).toBe(now.getTime() + 14 * 24 * 60 * 60 * 1000);
    vi.useRealTimers();
  });

  it('500 on malformed JSON', async () => {
    const res = await invitesPOST(
      adminCookieRequest('/api/admin/invites', ADMIN_ID, { method: 'POST', body: MALFORMED_BODY }),
    );
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('SRV_INTERNAL');
  });
});

// =====================================================================
// MARK: - DELETE /api/admin/invites/[id]
// =====================================================================

describe('DELETE /api/admin/invites/[id]', () => {
  it('401 without admin cookie', async () => {
    const res = await inviteDELETE(
      makeRequest('/api/admin/invites/i1', { method: 'DELETE' }),
      params({ id: 'i1' }),
    );
    expect(res.status).toBe(401);
    expect(prismaMock.invite.delete).not.toHaveBeenCalled();
  });

  it('200 deletes by route-param id', async () => {
    prismaMock.invite.delete.mockResolvedValue({ id: 'i1' });
    const res = await inviteDELETE(
      adminCookieRequest('/api/admin/invites/i1', ADMIN_ID, { method: 'DELETE' }),
      params({ id: 'i1' }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(prismaMock.invite.delete).toHaveBeenCalledWith({ where: { id: 'i1' } });
  });

  // Deleting a non-existent invite throws P2025 → mapped to a clean 404.
  it('P2025 on delete of missing invite → 404', async () => {
    prismaMock.invite.delete.mockRejectedValue(p2025());
    const res = await inviteDELETE(
      adminCookieRequest('/api/admin/invites/ghost', ADMIN_ID, { method: 'DELETE' }),
      params({ id: 'ghost' }),
    );
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe('Einladung nicht gefunden');
  });
});

// =====================================================================
// MARK: - DELETE /api/admin/test-users (header-secret auth, not cookie)
// =====================================================================

describe('DELETE /api/admin/test-users', () => {
  const SECRET = 'super-admin-pw';

  beforeEach(() => {
    process.env.ADMIN_PASSWORD = SECRET;
  });

  it('403 when x-admin-secret header is missing', async () => {
    const res = await testUsersDELETE(makeRequest('/api/admin/test-users', { method: 'DELETE' }));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error).toBe('Forbidden');
    expect(body.code).toBe('ADMIN_FORBIDDEN');
    expect(prismaMock.user.findMany).not.toHaveBeenCalled();
  });

  it('403 when secret is wrong', async () => {
    const res = await testUsersDELETE(
      makeRequest('/api/admin/test-users', {
        method: 'DELETE', headers: { 'x-admin-secret': 'wrong' },
      }),
    );
    expect(res.status).toBe(403);
  });

  it('403 when ADMIN_PASSWORD env is unset (no bypass with empty secret)', async () => {
    delete process.env.ADMIN_PASSWORD;
    const res = await testUsersDELETE(
      makeRequest('/api/admin/test-users', {
        method: 'DELETE', headers: { 'x-admin-secret': '' },
      }),
    );
    expect(res.status).toBe(403);
  });

  it('200 with deleted:0 when no test users exist — no destructive deletes run', async () => {
    prismaMock.user.findMany.mockResolvedValue([]);
    const res = await testUsersDELETE(
      makeRequest('/api/admin/test-users', {
        method: 'DELETE', headers: { 'x-admin-secret': SECRET },
      }),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ message: 'Keine Test-User gefunden', deleted: 0 });
    expect(prismaMock.message.deleteMany).not.toHaveBeenCalled();
    expect(prismaMock.user.deleteMany).not.toHaveBeenCalled();
  });

  it('200 cascades deletes scoped to @schnack.test ids and reports non-zero counts', async () => {
    prismaMock.user.findMany.mockResolvedValue([{ id: 't1' }, { id: 't2' }]);
    // every deleteMany reports a count
    prismaMock.messageRecipient.deleteMany.mockResolvedValue({ count: 3 });
    prismaMock.messageReceipt.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.message.deleteMany.mockResolvedValue({ count: 5 });
    prismaMock.conversationParticipant.deleteMany.mockResolvedValue({ count: 2 });
    prismaMock.contact.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.keyBackup.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.preKeyBundle.deleteMany.mockResolvedValue({ count: 1 });
    prismaMock.oneTimePreKey.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.refreshToken.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.userSettings.deleteMany.mockResolvedValue({ count: 2 });
    prismaMock.user.deleteMany.mockResolvedValue({ count: 2 });
    prismaMock.conversation.findMany.mockResolvedValue([]);

    const res = await testUsersDELETE(
      makeRequest('/api/admin/test-users', {
        method: 'DELETE', headers: { 'x-admin-secret': SECRET },
      }),
    );
    expect(res.status).toBe(200);
    const data = (await res.json()).data;
    expect(data.deleted).toBe(2);
    expect(data.message).toBe('2 Test-User gelöscht');
    // only non-zero counts appear in details
    expect(data.details).toEqual({
      messageRecipients: 3,
      messages: 5,
      participants: 2,
      preKeyBundles: 1,
      userSettings: 2,
      users: 2,
    });
    expect(data.details).not.toHaveProperty('contacts');

    // tenant scope: messages deleted by senderId in the resolved test-user id set
    expect(prismaMock.message.deleteMany).toHaveBeenCalledWith({
      where: { senderId: { in: ['t1', 't2'] } },
    });
    // the lookup itself is scoped to the @schnack.test marker
    expect(prismaMock.user.findMany.mock.calls[0][0].where).toEqual({
      email: { contains: '@schnack.test' },
    });
  });

  it('200 also prunes orphaned (participant-less) conversations', async () => {
    prismaMock.user.findMany.mockResolvedValue([{ id: 't1' }]);
    for (const m of [
      prismaMock.messageRecipient, prismaMock.messageReceipt, prismaMock.message,
      prismaMock.conversationParticipant, prismaMock.contact, prismaMock.keyBackup,
      prismaMock.preKeyBundle, prismaMock.oneTimePreKey, prismaMock.refreshToken,
      prismaMock.userSettings, prismaMock.user,
    ]) {
      m.deleteMany.mockResolvedValue({ count: 0 });
    }
    prismaMock.conversation.findMany.mockResolvedValue([{ id: 'c1' }, { id: 'c2' }]);
    prismaMock.conversation.deleteMany.mockResolvedValue({ count: 2 });

    const res = await testUsersDELETE(
      makeRequest('/api/admin/test-users', {
        method: 'DELETE', headers: { 'x-admin-secret': SECRET },
      }),
    );
    const data = (await res.json()).data;
    expect(data.details.emptyConversations).toBe(2);
    expect(prismaMock.conversation.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['c1', 'c2'] } },
    });
  });

  it('500 with masked message when a delete step throws (auth already passed)', async () => {
    prismaMock.user.findMany.mockResolvedValue([{ id: 't1' }]);
    prismaMock.messageRecipient.deleteMany.mockRejectedValue(new Error('fk violation'));
    const res = await testUsersDELETE(
      makeRequest('/api/admin/test-users', {
        method: 'DELETE', headers: { 'x-admin-secret': SECRET },
      }),
    );
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('SRV_INTERNAL');
  });
});
