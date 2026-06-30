import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
} from 'vitest';
import jwt from 'jsonwebtoken';
import { NextResponse } from 'next/server';

import {
  verifyAdminSession,
  requireAdminApi,
  setAdminCookie,
  requireAdmin,
  generateAdminToken,
  createAdminSession,
} from '@/lib/admin-auth';

import {
  makeRequest,
  adminCookieRequest,
  ADMIN_COOKIE_NAME,
} from './helpers/request';

/**
 * Pure unit tests for `lib/admin-auth.ts`.
 *
 * - `verifyAdminSession`, `requireAdmin` read the cookie via `next/headers`
 *   `cookies()` → we mock `next/headers` with a controllable cookie store.
 * - `requireAdmin` calls `next/navigation` `redirect('/admin-login')` →
 *   we mock `next/navigation` so `redirect` throws a recognisable sentinel
 *   (mirrors Next.js, where `redirect` throws to abort rendering).
 * - `requireAdminApi` reads `request.cookies` directly from a real
 *   `NextRequest` (no `next/headers` involved) → use the request helper.
 * - `setAdminCookie` mutates a real `NextResponse` → assert real Set-Cookie
 *   attributes; `secure` is gated on `NODE_ENV === 'production'`.
 *
 * No DB, no S3, no live server. `JWT_SECRET` is injected by vitest.config.ts.
 */

const JWT_SECRET = process.env.JWT_SECRET!;
const COOKIE_NAME = 'admin_session';
const SESSION_TTL = 8 * 60 * 60; // 8h — must match source

// MARK: - Mock next/headers cookie store

/** Mutable value returned by the mocked `cookies()` store. */
let mockCookieValue: string | undefined;
const cookieStoreGet = vi.fn((name: string) =>
  name === COOKIE_NAME && mockCookieValue !== undefined
    ? { name, value: mockCookieValue }
    : undefined,
);

/**
 * Records `cookieStore.set(name, value, options)` calls made by
 * `createAdminSession` (Server-Action path). The real Next.js cookie store's
 * `set` writes to the outgoing response; here we capture the exact args so we
 * can assert every option flag (httpOnly / secure / sameSite / path / maxAge).
 */
const cookieStoreSet = vi.fn(
  (_name: string, _value: string, _options?: Record<string, unknown>) => {},
);

/** Records `cookieStore.delete(name)` from `destroyAdminSession`. */
const cookieStoreDelete = vi.fn((_name: string) => {});

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({
    get: cookieStoreGet,
    set: cookieStoreSet,
    delete: cookieStoreDelete,
  })),
}));

// MARK: - Mock next/navigation redirect

/** Thrown by the mocked `redirect()` so callers can assert the target. */
class RedirectError extends Error {
  constructor(public readonly to: string) {
    super(`NEXT_REDIRECT:${to}`);
  }
}

const redirectMock = vi.fn((to: string) => {
  throw new RedirectError(to);
});

vi.mock('next/navigation', () => ({
  redirect: (to: string) => redirectMock(to),
}));

// MARK: - Helpers

function setCookieToken(token: string | undefined) {
  mockCookieValue = token;
}

/** A token whose role is something other than ADMIN but otherwise valid. */
function nonAdminToken(role: string): string {
  return jwt.sign(
    { userId: 'u-1', email: 'u@test.de', role },
    JWT_SECRET,
    { expiresIn: SESSION_TTL },
  );
}

/** Validly-signed but expired admin token. */
function expiredAdminToken(): string {
  return jwt.sign(
    { userId: 'u-1', email: 'u@test.de', role: 'ADMIN' },
    JWT_SECRET,
    { expiresIn: -10 },
  );
}

/** Token signed with the WRONG secret (tampered / forged). */
function wrongSecretToken(): string {
  return jwt.sign(
    { userId: 'u-1', email: 'u@test.de', role: 'ADMIN' },
    'totally-wrong-secret',
    { expiresIn: SESSION_TTL },
  );
}

beforeEach(() => {
  mockCookieValue = undefined;
  cookieStoreGet.mockClear();
  cookieStoreSet.mockClear();
  cookieStoreDelete.mockClear();
  redirectMock.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

// MARK: - generateAdminToken (sanity / leak guard for the helper input)

describe('generateAdminToken', () => {
  it('embeds userId, email and a fixed ADMIN role', () => {
    const token = generateAdminToken('admin-9', 'boss@admin.de');
    const decoded = jwt.verify(token, JWT_SECRET) as Record<string, unknown>;
    expect(decoded.userId).toBe('admin-9');
    expect(decoded.email).toBe('boss@admin.de');
    expect(decoded.role).toBe('ADMIN');
  });

  it('produces a token that does NOT contain a password/hash/secret', () => {
    const token = generateAdminToken('admin-9', 'boss@admin.de');
    const decoded = jwt.verify(token, JWT_SECRET) as Record<string, unknown>;
    expect(decoded).not.toHaveProperty('password');
    expect(decoded).not.toHaveProperty('passwordHash');
    expect(JSON.stringify(decoded)).not.toContain(JWT_SECRET);
  });

  it('sets an 8h expiry (exp ≈ iat + 28800)', () => {
    const token = generateAdminToken('admin-9', 'boss@admin.de');
    const decoded = jwt.verify(token, JWT_SECRET) as {
      iat: number;
      exp: number;
    };
    expect(decoded.exp - decoded.iat).toBe(SESSION_TTL);
  });
});

// MARK: - verifyAdminSession (next/headers cookie store)

describe('verifyAdminSession', () => {
  it('returns null when no cookie is present (missing)', async () => {
    setCookieToken(undefined);
    expect(await verifyAdminSession()).toBeNull();
  });

  it('returns null for an empty-string token', async () => {
    // get(...)?.value is '' → falsy → `if (!token) return null`
    setCookieToken('');
    expect(await verifyAdminSession()).toBeNull();
  });

  it('returns the payload for a valid ADMIN token (happy path)', async () => {
    setCookieToken(generateAdminToken('admin-1', 'a@admin.de'));
    const payload = await verifyAdminSession();
    expect(payload).not.toBeNull();
    expect(payload).toMatchObject({
      userId: 'admin-1',
      email: 'a@admin.de',
      role: 'ADMIN',
    });
  });

  it('returns null for a tampered / wrong-secret token', async () => {
    setCookieToken(wrongSecretToken());
    expect(await verifyAdminSession()).toBeNull();
  });

  it('returns null for a garbage / non-JWT token', async () => {
    setCookieToken('not-a-jwt-at-all');
    expect(await verifyAdminSession()).toBeNull();
  });

  it('returns null for an expired token', async () => {
    setCookieToken(expiredAdminToken());
    expect(await verifyAdminSession()).toBeNull();
  });

  it('returns null when role !== ADMIN (USER)', async () => {
    setCookieToken(nonAdminToken('USER'));
    expect(await verifyAdminSession()).toBeNull();
  });

  it('returns null when role is missing entirely', async () => {
    const token = jwt.sign({ userId: 'u-1', email: 'u@test.de' }, JWT_SECRET, {
      expiresIn: SESSION_TTL,
    });
    setCookieToken(token);
    expect(await verifyAdminSession()).toBeNull();
  });

  it('looks the token up under the admin_session cookie name', async () => {
    setCookieToken(generateAdminToken('admin-1', 'a@admin.de'));
    await verifyAdminSession();
    expect(cookieStoreGet).toHaveBeenCalledWith(COOKIE_NAME);
  });
});

// MARK: - requireAdminApi (real NextRequest cookies)

describe('requireAdminApi', () => {
  it('returns the payload for a valid admin_session cookie (happy path)', () => {
    const req = adminCookieRequest('/api/admin/users', 'admin-7', {
      adminEmail: 'chief@admin.de',
    });
    const payload = requireAdminApi(req);
    expect(payload).toMatchObject({
      userId: 'admin-7',
      email: 'chief@admin.de',
      role: 'ADMIN',
    });
  });

  it('throws AdminUnauthorized when the cookie is missing', () => {
    const req = makeRequest('/api/admin/users');
    expect(() => requireAdminApi(req)).toThrow('AdminUnauthorized');
  });

  it('throws AdminUnauthorized for a tampered / wrong-secret cookie', () => {
    const req = makeRequest('/api/admin/users', {
      cookies: { [ADMIN_COOKIE_NAME]: wrongSecretToken() },
    });
    expect(() => requireAdminApi(req)).toThrow('AdminUnauthorized');
  });

  it('throws AdminUnauthorized for a garbage / non-JWT cookie', () => {
    const req = makeRequest('/api/admin/users', {
      cookies: { [ADMIN_COOKIE_NAME]: 'garbage' },
    });
    expect(() => requireAdminApi(req)).toThrow('AdminUnauthorized');
  });

  it('throws AdminUnauthorized for an expired cookie', () => {
    const req = makeRequest('/api/admin/users', {
      cookies: { [ADMIN_COOKIE_NAME]: expiredAdminToken() },
    });
    expect(() => requireAdminApi(req)).toThrow('AdminUnauthorized');
  });

  it('throws AdminUnauthorized when role !== ADMIN (privilege escalation guard)', () => {
    const req = makeRequest('/api/admin/users', {
      cookies: { [ADMIN_COOKIE_NAME]: nonAdminToken('USER') },
    });
    expect(() => requireAdminApi(req)).toThrow('AdminUnauthorized');
  });

  it('throws AdminUnauthorized when role is missing', () => {
    const token = jwt.sign({ userId: 'u-1', email: 'u@test.de' }, JWT_SECRET, {
      expiresIn: SESSION_TTL,
    });
    const req = makeRequest('/api/admin/users', {
      cookies: { [ADMIN_COOKIE_NAME]: token },
    });
    expect(() => requireAdminApi(req)).toThrow('AdminUnauthorized');
  });

  it('does NOT accept a Bearer Authorization header in place of the cookie', () => {
    // admin auth is cookie-only; a header-borne admin token must be rejected.
    const token = generateAdminToken('admin-1', 'a@admin.de');
    const req = makeRequest('/api/admin/users', {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(() => requireAdminApi(req)).toThrow('AdminUnauthorized');
  });

  it('error message is exactly "AdminUnauthorized" and leaks nothing about why', () => {
    // Uniform message for missing/expired/forged → no oracle for attackers,
    // and no token/secret material in the thrown error.
    const req = makeRequest('/api/admin/users', {
      cookies: { [ADMIN_COOKIE_NAME]: wrongSecretToken() },
    });
    let caught: unknown;
    try {
      requireAdminApi(req);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe('AdminUnauthorized');
    expect((caught as Error).message).not.toContain(JWT_SECRET);
  });
});

// MARK: - setAdminCookie (real NextResponse, NODE_ENV gating)

describe('setAdminCookie', () => {
  const ORIGINAL_NODE_ENV = process.env.NODE_ENV;

  afterEach(() => {
    // restore whatever vitest had (undefined in this env)
    if (ORIGINAL_NODE_ENV === undefined) {
      delete (process.env as Record<string, string | undefined>).NODE_ENV;
    } else {
      (process.env as Record<string, string | undefined>).NODE_ENV =
        ORIGINAL_NODE_ENV;
    }
  });

  it('returns the same response instance (chainable)', () => {
    const res = NextResponse.json({ ok: true });
    const out = setAdminCookie(res, generateAdminToken('a', 'a@admin.de'));
    expect(out).toBe(res);
  });

  it('sets the cookie httpOnly, sameSite=lax, path=/ with the 8h maxAge', () => {
    const res = NextResponse.json({ ok: true });
    const token = generateAdminToken('a', 'a@admin.de');
    setAdminCookie(res, token);

    const cookie = res.cookies.get(COOKIE_NAME);
    expect(cookie?.value).toBe(token);
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe('lax');
    expect(cookie?.path).toBe('/');
    expect(cookie?.maxAge).toBe(SESSION_TTL);
  });

  it('does NOT set secure when NODE_ENV !== production', () => {
    (process.env as Record<string, string | undefined>).NODE_ENV =
      'development';
    const res = NextResponse.json({ ok: true });
    setAdminCookie(res, generateAdminToken('a', 'a@admin.de'));
    const cookie = res.cookies.get(COOKIE_NAME);
    expect(cookie?.secure).toBeFalsy();
  });

  it('sets secure=true in production', () => {
    (process.env as Record<string, string | undefined>).NODE_ENV =
      'production';
    const res = NextResponse.json({ ok: true });
    setAdminCookie(res, generateAdminToken('a', 'a@admin.de'));
    const cookie = res.cookies.get(COOKIE_NAME);
    expect(cookie?.secure).toBe(true);
  });

  it('emits a Set-Cookie header carrying HttpOnly under the admin_session name', () => {
    const res = NextResponse.json({ ok: true });
    setAdminCookie(res, generateAdminToken('a', 'a@admin.de'));
    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain(`${COOKIE_NAME}=`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Max-Age=28800');
    expect(setCookie.toLowerCase()).toContain('samesite=lax');
  });
});

// MARK: - createAdminSession (Server Action: writes cookie via next/headers)

describe('createAdminSession', () => {
  const ORIGINAL_NODE_ENV = process.env.NODE_ENV;

  afterEach(() => {
    if (ORIGINAL_NODE_ENV === undefined) {
      delete (process.env as Record<string, string | undefined>).NODE_ENV;
    } else {
      (process.env as Record<string, string | undefined>).NODE_ENV =
        ORIGINAL_NODE_ENV;
    }
  });

  /** Last options object passed to the mocked cookie store's `set`. */
  function lastSetCall() {
    expect(cookieStoreSet).toHaveBeenCalledTimes(1);
    const [name, value, options] = cookieStoreSet.mock.calls[0] as [
      string,
      string,
      Record<string, unknown>,
    ];
    return { name, value, options };
  }

  it('writes a cookie under the admin_session name carrying a valid ADMIN token', async () => {
    await createAdminSession('admin-22', 'sa@admin.de');
    const { name, value } = lastSetCall();
    expect(name).toBe(COOKIE_NAME);
    // value must be the token generated for exactly this user (not empty).
    expect(typeof value).toBe('string');
    expect(value.length).toBeGreaterThan(0);
    const decoded = jwt.verify(value, JWT_SECRET) as Record<string, unknown>;
    expect(decoded).toMatchObject({
      userId: 'admin-22',
      email: 'sa@admin.de',
      role: 'ADMIN',
    });
  });

  it('sets httpOnly, sameSite=lax, path=/ and the 8h maxAge', async () => {
    await createAdminSession('admin-22', 'sa@admin.de');
    const { options } = lastSetCall();
    expect(options.httpOnly).toBe(true);
    expect(options.sameSite).toBe('lax');
    expect(options.path).toBe('/');
    expect(options.maxAge).toBe(SESSION_TTL);
  });

  it('does NOT mark the cookie secure outside production', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV =
      'development';
    await createAdminSession('admin-22', 'sa@admin.de');
    const { options } = lastSetCall();
    expect(options.secure).toBe(false);
  });

  it('marks the cookie secure in production', async () => {
    (process.env as Record<string, string | undefined>).NODE_ENV =
      'production';
    await createAdminSession('admin-22', 'sa@admin.de');
    const { options } = lastSetCall();
    expect(options.secure).toBe(true);
  });

  it('passes a non-empty options object (not the empty-literal mutant)', async () => {
    await createAdminSession('admin-22', 'sa@admin.de');
    const { options } = lastSetCall();
    expect(Object.keys(options).length).toBeGreaterThanOrEqual(5);
  });
});

// MARK: - requireAdmin (Server Component: redirect on failure)

describe('requireAdmin', () => {
  it('returns the admin payload when a valid session exists (happy path)', async () => {
    setCookieToken(generateAdminToken('admin-3', 'sc@admin.de'));
    const admin = await requireAdmin();
    expect(admin).toMatchObject({
      userId: 'admin-3',
      email: 'sc@admin.de',
      role: 'ADMIN',
    });
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it('redirects to /admin-login when no session cookie is present', async () => {
    setCookieToken(undefined);
    await expect(requireAdmin()).rejects.toThrow(RedirectError);
    expect(redirectMock).toHaveBeenCalledWith('/admin-login');
  });

  it('redirects to /admin-login for a tampered token', async () => {
    setCookieToken(wrongSecretToken());
    await expect(requireAdmin()).rejects.toThrow(RedirectError);
    expect(redirectMock).toHaveBeenCalledWith('/admin-login');
  });

  it('redirects to /admin-login when role !== ADMIN', async () => {
    setCookieToken(nonAdminToken('USER'));
    await expect(requireAdmin()).rejects.toThrow(RedirectError);
    expect(redirectMock).toHaveBeenCalledWith('/admin-login');
  });

  it('redirects to /admin-login for an expired token', async () => {
    setCookieToken(expiredAdminToken());
    await expect(requireAdmin()).rejects.toThrow(RedirectError);
    expect(redirectMock).toHaveBeenCalledWith('/admin-login');
  });
});

// MARK: - Expiry boundary (deterministic via fake timers)

describe('expiry boundary (fake timers)', () => {
  it('verifyAdminSession accepts a token just before its 8h TTL, rejects just after', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-24T00:00:00Z'));

    // jwt encodes exp from the current (faked) time.
    const token = generateAdminToken('admin-1', 'a@admin.de');
    setCookieToken(token);

    // Still valid 1s before expiry.
    vi.setSystemTime(new Date(Date.now() + (SESSION_TTL - 1) * 1000));
    expect(await verifyAdminSession()).not.toBeNull();

    // Past expiry → null. (+2s margin beyond TTL to clear jwt's clock tolerance)
    vi.setSystemTime(new Date(Date.now() + 3 * 1000));
    expect(await verifyAdminSession()).toBeNull();
  });
});
