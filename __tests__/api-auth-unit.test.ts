import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Pure UNIT tests for the /api/auth/* route handlers.
 *
 * Unlike `api-auth.test.ts` (which fetches a live server + real DB), this file
 * imports each route's POST/GET handler directly and calls it with a hand-built
 * `NextRequest` from the shared helpers. Every IO boundary is mocked:
 *   - `@/lib/prisma`  → in-memory vi.fn() spies
 *   - `uuid`          → deterministic token
 *   - `@/lib/logger`  → silenced
 * Crypto (`@/lib/auth` hashPassword/comparePassword) runs FOR REAL — it's pure
 * CPU, no IO — so password whitelisting / leak assertions are meaningful.
 *
 * No server, no DB, no localhost fetch. Runs without `npm run dev`/docker.
 */

// --- hoisted mocks ---------------------------------------------------------

const { prismaMock, uuidMock } = vi.hoisted(() => {
  const prismaMock = {
    user: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    refreshToken: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  };
  return { prismaMock, uuidMock: vi.fn() };
});

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }));

vi.mock('uuid', () => ({ v4: (...args: unknown[]) => uuidMock(...args) }));

vi.mock('@/lib/logger', () => ({
  logger: {
    auth: vi.fn(),
    error: vi.fn(),
    socket: vi.fn(),
    crypto: vi.fn(),
    push: vi.fn(),
    msg: vi.fn(),
    userName: vi.fn((id: string) => id),
    setUserName: vi.fn(),
  },
}));

// Routes under test (imported after mocks).
import { POST as registerPOST } from '@/app/api/auth/register/route';
import { POST as loginPOST } from '@/app/api/auth/login/route';
import { POST as refreshPOST } from '@/app/api/auth/refresh/route';
import { GET as meGET } from '@/app/api/auth/me/route';
import { POST as logoutPOST } from '@/app/api/auth/logout/route';

import { hashPassword } from '@/lib/auth';
import { makeRequest, MALFORMED_BODY, authedRequest } from './helpers/request';

const FIXED_NOW = new Date('2026-06-24T12:00:00.000Z');
const REFRESH_TTL_DEFAULT = 2592000; // seconds (30d), the route's fallback

/** Recursively assert no password/hash/secret leaks into a JSON response body. */
function assertNoSecretLeak(value: unknown, path = 'root') {
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const lk = k.toLowerCase();
      expect(
        lk === 'password' || lk === 'passwordhash' || lk === 'hashedpassword',
        `secret-looking key "${k}" leaked at ${path}`,
      ).toBe(false);
      assertNoSecretLeak(v, `${path}.${k}`);
    }
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(FIXED_NOW);
  // reset all prisma spies
  for (const model of Object.values(prismaMock)) {
    for (const fn of Object.values(model)) (fn as any).mockReset();
  }
  uuidMock.mockReset();
  uuidMock.mockReturnValue('fixed-refresh-token-uuid');
  delete process.env.JWT_REFRESH_TTL;
});

afterEach(() => {
  vi.useRealTimers();
});

// ===========================================================================
// MARK: - POST /api/auth/register
// ===========================================================================

describe('POST /api/auth/register', () => {
  it('400 when email/password/name missing — exact message', async () => {
    const res = await registerPOST(
      makeRequest('/api/auth/register', { method: 'POST', body: { email: 'a@b.de' } }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'Email, Passwort und Name sind erforderlich',
    });
    // short-circuit: never hits the DB
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it('400 on invalid email — exact message', async () => {
    const res = await registerPOST(
      makeRequest('/api/auth/register', {
        method: 'POST',
        body: { email: 'not-an-email', password: 'Password1', name: 'X' },
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Ungültige Email-Adresse' });
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });

  it('400 password too short — verbatim validatePassword message', async () => {
    const res = await registerPOST(
      makeRequest('/api/auth/register', {
        method: 'POST',
        body: { email: 'a@b.de', password: 'Ab1', name: 'X' },
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'Passwort muss mindestens 8 Zeichen lang sein',
    });
  });

  it('400 password without uppercase — verbatim message', async () => {
    const res = await registerPOST(
      makeRequest('/api/auth/register', {
        method: 'POST',
        body: { email: 'a@b.de', password: 'password1', name: 'X' },
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'Passwort braucht mindestens einen Großbuchstaben',
    });
  });

  it('400 password without digit — verbatim message', async () => {
    const res = await registerPOST(
      makeRequest('/api/auth/register', {
        method: 'POST',
        body: { email: 'a@b.de', password: 'PasswordX', name: 'X' },
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'Passwort braucht mindestens eine Zahl',
    });
  });

  it('409 when email already registered — exact message, no create', async () => {
    prismaMock.user.findUnique.mockResolvedValue({ id: 'u1', email: 'a@b.de' });
    const res = await registerPOST(
      makeRequest('/api/auth/register', {
        method: 'POST',
        body: { email: 'a@b.de', password: 'Password1', name: 'X' },
      }),
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: 'Diese Email ist bereits registriert',
    });
    expect(prismaMock.user.create).not.toHaveBeenCalled();
  });

  it('happy path: 200, hashes password, uuid refreshToken, TTL math, no leak', async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    // The route uses a `select` without `password`; mirror that in the mock.
    const createdUser = {
      id: 'new-user-id',
      email: 'a@b.de',
      name: 'Alice',
      avatarUrl: null,
      statusText: null,
      createdAt: FIXED_NOW,
    };
    prismaMock.user.create.mockResolvedValue(createdUser);
    prismaMock.refreshToken.create.mockResolvedValue({});

    const res = await registerPOST(
      makeRequest('/api/auth/register', {
        method: 'POST',
        body: { email: 'a@b.de', password: 'Password1', name: 'Alice' },
      }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();

    // The user object echoed back must be the select-shaped one (no password).
    // (Date fields serialize to ISO strings through JSON.)
    expect(json.data.user).toEqual({
      ...createdUser,
      createdAt: FIXED_NOW.toISOString(),
    });
    expect(json.data.token).toBeTypeOf('string');
    expect(json.data.refreshToken).toBe('fixed-refresh-token-uuid');
    assertNoSecretLeak(json);

    // create() stored a REAL bcrypt hash, not the cleartext password.
    const createArg = prismaMock.user.create.mock.calls[0][0];
    expect(createArg.data.password).not.toBe('Password1');
    expect(createArg.data.password).toMatch(/^\$2[aby]\$/); // bcrypt prefix
    // select must NOT request the password column back
    expect(createArg.select.password).toBeUndefined();
    expect(createArg.data.settings).toEqual({ create: {} });

    // refreshToken TTL: expiresAt = now + 2592000s (default).
    const rtArg = prismaMock.refreshToken.create.mock.calls[0][0];
    expect(rtArg.data.token).toBe('fixed-refresh-token-uuid');
    expect(rtArg.data.userId).toBe('new-user-id');
    expect((rtArg.data.expiresAt as Date).getTime()).toBe(
      FIXED_NOW.getTime() + REFRESH_TTL_DEFAULT * 1000,
    );
  });

  it('honors JWT_REFRESH_TTL env override in TTL math', async () => {
    process.env.JWT_REFRESH_TTL = '60';
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockResolvedValue({
      id: 'u', email: 'a@b.de', name: 'A', avatarUrl: null, statusText: null, createdAt: FIXED_NOW,
    });
    prismaMock.refreshToken.create.mockResolvedValue({});

    await registerPOST(
      makeRequest('/api/auth/register', {
        method: 'POST',
        body: { email: 'a@b.de', password: 'Password1', name: 'A' },
      }),
    );
    const rtArg = prismaMock.refreshToken.create.mock.calls[0][0];
    expect((rtArg.data.expiresAt as Date).getTime()).toBe(
      FIXED_NOW.getTime() + 60 * 1000,
    );
  });

  it('500 when prisma throws — masked generic message, no internals leaked', async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    prismaMock.user.create.mockRejectedValue(new Error('db boom secret-detail'));
    const res = await registerPOST(
      makeRequest('/api/auth/register', {
        method: 'POST',
        body: { email: 'a@b.de', password: 'Password1', name: 'A' },
      }),
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Registrierung fehlgeschlagen' });
  });

  it('500 on malformed JSON body (request.json throws) — generic message', async () => {
    const res = await registerPOST(
      makeRequest('/api/auth/register', { method: 'POST', body: MALFORMED_BODY }),
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Registrierung fehlgeschlagen' });
  });
});

// ===========================================================================
// MARK: - POST /api/auth/login
// ===========================================================================

describe('POST /api/auth/login', () => {
  async function makeStoredUser(password: string, overrides: Record<string, unknown> = {}) {
    return {
      id: 'login-user-id',
      email: 'a@b.de',
      name: 'Alice',
      password: await hashPassword(password),
      avatarUrl: null,
      statusText: null,
      isActive: true,
      ...overrides,
    };
  }

  it('400 when email/password missing — exact message', async () => {
    const res = await loginPOST(
      makeRequest('/api/auth/login', { method: 'POST', body: { email: 'a@b.de' } }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'Email und Passwort sind erforderlich',
    });
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });

  it('401 when user not found — exact message (no user enumeration)', async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    const res = await loginPOST(
      makeRequest('/api/auth/login', {
        method: 'POST',
        body: { email: 'nobody@b.de', password: 'Password1' },
      }),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Ungültige Anmeldedaten' });
  });

  it('401 when isActive === false — short-circuits before password compare', async () => {
    // Real bcrypt would otherwise verify; isActive:false must reject first.
    const user = await makeStoredUser('Password1', { isActive: false });
    prismaMock.user.findUnique.mockResolvedValue(user);
    const res = await loginPOST(
      makeRequest('/api/auth/login', {
        method: 'POST',
        body: { email: 'a@b.de', password: 'Password1' },
      }),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Ungültige Anmeldedaten' });
    // isOnline side-effect must NOT fire for a deactivated account.
    expect(prismaMock.user.update).not.toHaveBeenCalled();
    expect(prismaMock.refreshToken.create).not.toHaveBeenCalled();
  });

  it('401 when password wrong — exact message, no online sideeffect', async () => {
    const user = await makeStoredUser('Password1');
    prismaMock.user.findUnique.mockResolvedValue(user);
    const res = await loginPOST(
      makeRequest('/api/auth/login', {
        method: 'POST',
        body: { email: 'a@b.de', password: 'WrongPass1' },
      }),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Ungültige Anmeldedaten' });
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it('happy path: 200, strips password, sets isOnline+lastSeen, TTL math, no leak', async () => {
    const user = await makeStoredUser('Password1');
    prismaMock.user.findUnique.mockResolvedValue(user);
    prismaMock.user.update.mockResolvedValue({});
    prismaMock.refreshToken.create.mockResolvedValue({});

    const res = await loginPOST(
      makeRequest('/api/auth/login', {
        method: 'POST',
        body: { email: 'a@b.de', password: 'Password1' },
      }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();

    // Response must NOT contain the password hash.
    expect(json.data.user.password).toBeUndefined();
    expect(json.data.user).toEqual({
      id: 'login-user-id',
      email: 'a@b.de',
      name: 'Alice',
      avatarUrl: null,
      statusText: null,
      isActive: true,
    });
    expect(json.data.token).toBeTypeOf('string');
    expect(json.data.refreshToken).toBe('fixed-refresh-token-uuid');
    assertNoSecretLeak(json);

    // isOnline side-effect with deterministic lastSeen.
    const updArg = prismaMock.user.update.mock.calls[0][0];
    expect(updArg.where).toEqual({ id: 'login-user-id' });
    expect(updArg.data.isOnline).toBe(true);
    expect((updArg.data.lastSeen as Date).getTime()).toBe(FIXED_NOW.getTime());

    // login uses select including password (needed to compare) — confirm it
    // requested the field server-side but never returns it.
    const findArg = prismaMock.user.findUnique.mock.calls[0][0];
    expect(findArg.select.password).toBe(true);

    // refresh TTL math (default 30d).
    const rtArg = prismaMock.refreshToken.create.mock.calls[0][0];
    expect((rtArg.data.expiresAt as Date).getTime()).toBe(
      FIXED_NOW.getTime() + REFRESH_TTL_DEFAULT * 1000,
    );
  });

  it('normalizes email (uppercase + whitespace) before lookup — case-insensitive login', async () => {
    // Regression: Android-Tastatur schickte `Anner@test.de` → case-sensitive findUnique → 401,
    // während iOS (lowercase) ging. E-Mail muss server-seitig normalisiert werden.
    const user = await makeStoredUser('Password1');
    prismaMock.user.findUnique.mockResolvedValue(user);
    prismaMock.user.update.mockResolvedValue({});
    prismaMock.refreshToken.create.mockResolvedValue({});

    const res = await loginPOST(
      makeRequest('/api/auth/login', {
        method: 'POST',
        body: { email: '  A@B.DE  ', password: 'Password1' },
      }),
    );
    expect(res.status).toBe(200);
    // findUnique wurde mit der normalisierten (getrimmt + lowercase) Adresse aufgerufen.
    const findArg = prismaMock.user.findUnique.mock.calls[0][0];
    expect(findArg.where).toEqual({ email: 'a@b.de' });
  });

  it('500 when prisma.user.update throws — masked message', async () => {
    const user = await makeStoredUser('Password1');
    prismaMock.user.findUnique.mockResolvedValue(user);
    prismaMock.user.update.mockRejectedValue(new Error('db down'));
    const res = await loginPOST(
      makeRequest('/api/auth/login', {
        method: 'POST',
        body: { email: 'a@b.de', password: 'Password1' },
      }),
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Anmeldung fehlgeschlagen' });
  });
});

// ===========================================================================
// MARK: - POST /api/auth/refresh
// ===========================================================================

describe('POST /api/auth/refresh', () => {
  it('400 when refreshToken missing — exact message', async () => {
    const res = await refreshPOST(
      makeRequest('/api/auth/refresh', { method: 'POST', body: {} }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Refresh Token erforderlich' });
    expect(prismaMock.refreshToken.findUnique).not.toHaveBeenCalled();
  });

  it('401 when token not found — exact message', async () => {
    prismaMock.refreshToken.findUnique.mockResolvedValue(null);
    const res = await refreshPOST(
      makeRequest('/api/auth/refresh', { method: 'POST', body: { refreshToken: 'x' } }),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: 'Ungültiger oder abgelaufener Refresh Token',
    });
  });

  it('401 when token revoked — exact message', async () => {
    prismaMock.refreshToken.findUnique.mockResolvedValue({
      id: 'rt1',
      revokedAt: new Date(FIXED_NOW.getTime() - 1000),
      expiresAt: new Date(FIXED_NOW.getTime() + 100000),
      user: { id: 'u1', email: 'a@b.de', isActive: true },
    });
    const res = await refreshPOST(
      makeRequest('/api/auth/refresh', { method: 'POST', body: { refreshToken: 'x' } }),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: 'Ungültiger oder abgelaufener Refresh Token',
    });
    expect(prismaMock.refreshToken.update).not.toHaveBeenCalled();
  });

  it('401 when token expired (boundary: expiresAt < now) — exact message', async () => {
    prismaMock.refreshToken.findUnique.mockResolvedValue({
      id: 'rt1',
      revokedAt: null,
      expiresAt: new Date(FIXED_NOW.getTime() - 1), // 1ms in the past
      user: { id: 'u1', email: 'a@b.de', isActive: true },
    });
    const res = await refreshPOST(
      makeRequest('/api/auth/refresh', { method: 'POST', body: { refreshToken: 'x' } }),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({
      error: 'Ungültiger oder abgelaufener Refresh Token',
    });
  });

  it('401 when user deactivated — distinct exact message', async () => {
    prismaMock.refreshToken.findUnique.mockResolvedValue({
      id: 'rt1',
      revokedAt: null,
      expiresAt: new Date(FIXED_NOW.getTime() + 100000),
      user: { id: 'u1', email: 'a@b.de', isActive: false },
    });
    const res = await refreshPOST(
      makeRequest('/api/auth/refresh', { method: 'POST', body: { refreshToken: 'x' } }),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Konto ist deaktiviert' });
    expect(prismaMock.refreshToken.update).not.toHaveBeenCalled();
  });

  it('happy path: revokes old token, issues new pair, TTL math, no leak', async () => {
    prismaMock.refreshToken.findUnique.mockResolvedValue({
      id: 'rt-old',
      revokedAt: null,
      expiresAt: new Date(FIXED_NOW.getTime() + 100000),
      user: { id: 'u1', email: 'a@b.de', isActive: true },
    });
    prismaMock.refreshToken.update.mockResolvedValue({});
    prismaMock.refreshToken.create.mockResolvedValue({});

    const res = await refreshPOST(
      makeRequest('/api/auth/refresh', { method: 'POST', body: { refreshToken: 'old' } }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.token).toBeTypeOf('string');
    expect(json.data.refreshToken).toBe('fixed-refresh-token-uuid');
    // refresh response intentionally does NOT echo the user object.
    expect(json.data.user).toBeUndefined();
    assertNoSecretLeak(json);

    // Old token revoked by id.
    const updArg = prismaMock.refreshToken.update.mock.calls[0][0];
    expect(updArg.where).toEqual({ id: 'rt-old' });
    expect((updArg.data.revokedAt as Date).getTime()).toBe(FIXED_NOW.getTime());

    // New token TTL math.
    const rtArg = prismaMock.refreshToken.create.mock.calls[0][0];
    expect(rtArg.data.userId).toBe('u1');
    expect((rtArg.data.expiresAt as Date).getTime()).toBe(
      FIXED_NOW.getTime() + REFRESH_TTL_DEFAULT * 1000,
    );
  });

  it('500 when prisma throws — masked message', async () => {
    prismaMock.refreshToken.findUnique.mockRejectedValue(new Error('db boom'));
    const res = await refreshPOST(
      makeRequest('/api/auth/refresh', { method: 'POST', body: { refreshToken: 'x' } }),
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: 'Token-Aktualisierung fehlgeschlagen',
    });
  });
});

// ===========================================================================
// MARK: - GET /api/auth/me
// ===========================================================================

describe('GET /api/auth/me', () => {
  it('401 when no Authorization header (requireAuth throws → catch)', async () => {
    const res = await meGET(makeRequest('/api/auth/me'));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Unauthorized' });
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
  });

  it('404 when authed user no longer exists — exact message', async () => {
    prismaMock.user.findUnique.mockResolvedValue(null);
    const res = await meGET(authedRequest('/api/auth/me', 'u1'));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Nutzer nicht gefunden' });
  });

  it('happy path: 200 returns scoped self (where:{id:auth.userId}), no password select/leak', async () => {
    const me = {
      id: 'u1',
      email: 'a@b.de',
      name: 'Alice',
      avatarUrl: null,
      statusText: null,
      lastSeen: FIXED_NOW,
      isOnline: true,
      createdAt: FIXED_NOW,
    };
    prismaMock.user.findUnique.mockResolvedValue(me);
    const res = await meGET(authedRequest('/api/auth/me', 'u1'));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.email).toBe('a@b.de');
    assertNoSecretLeak(json);

    // Tenant scope: queried by the token's userId, NOT any client-supplied id.
    const findArg = prismaMock.user.findUnique.mock.calls[0][0];
    expect(findArg.where).toEqual({ id: 'u1' });
    expect(findArg.select.password).toBeUndefined();
  });

  // A DB failure inside the handler is a server fault → 500 via handleRouteError,
  // not masked as 401. Auth succeeded; only the DB query failed.
  it('DB error → 500 (not masked as 401)', async () => {
    prismaMock.user.findUnique.mockRejectedValue(new Error('db down'));
    const res = await meGET(authedRequest('/api/auth/me', 'u1'));
    expect(res.status).toBe(500);
  });
});

// ===========================================================================
// MARK: - POST /api/auth/logout
// ===========================================================================

describe('POST /api/auth/logout', () => {
  it('401 when no Authorization header (requireAuth throws → catch)', async () => {
    const res = await logoutPOST(
      makeRequest('/api/auth/logout', { method: 'POST', body: {} }),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Unauthorized' });
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it('happy path with refreshToken: revokes only own token (userId scope) + offline', async () => {
    prismaMock.refreshToken.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.user.update.mockResolvedValue({});
    const res = await logoutPOST(
      authedRequest('/api/auth/logout', 'u1', {
        method: 'POST',
        body: { refreshToken: 'rt-abc' },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });

    // IDOR/tenant scope: revoke is scoped to BOTH the token AND the auth userId,
    // so a user can't revoke someone else's refresh token by guessing it.
    const umArg = prismaMock.refreshToken.updateMany.mock.calls[0][0];
    expect(umArg.where).toEqual({ token: 'rt-abc', userId: 'u1' });
    expect((umArg.data.revokedAt as Date).getTime()).toBe(FIXED_NOW.getTime());

    // offline side-effect on the authed user with deterministic lastSeen.
    const updArg = prismaMock.user.update.mock.calls[0][0];
    expect(updArg.where).toEqual({ id: 'u1' });
    expect(updArg.data.isOnline).toBe(false);
    expect((updArg.data.lastSeen as Date).getTime()).toBe(FIXED_NOW.getTime());
  });

  it('happy path WITHOUT refreshToken: skips token revoke, still marks offline', async () => {
    prismaMock.user.update.mockResolvedValue({});
    const res = await logoutPOST(
      authedRequest('/api/auth/logout', 'u1', { method: 'POST', body: {} }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });
    expect(prismaMock.refreshToken.updateMany).not.toHaveBeenCalled();
    expect(prismaMock.user.update).toHaveBeenCalledTimes(1);
  });

  // Once authed, a DB failure during the offline-update is a server fault → 500
  // via handleRouteError, not masked as 401.
  it('DB error during offline update → 500 (not masked as 401)', async () => {
    prismaMock.user.update.mockRejectedValue(new Error('db down'));
    const res = await logoutPOST(
      authedRequest('/api/auth/logout', 'u1', { method: 'POST', body: {} }),
    );
    expect(res.status).toBe(500);
  });
});
