import { NextRequest } from 'next/server';
import { vi } from 'vitest';
import { generateAccessToken } from '@/lib/auth';
import { generateAdminToken } from '@/lib/admin-auth';

/**
 * Shared test helpers for Next.js 16 route-handler **unit** tests.
 *
 * These tests import a route's `GET`/`POST`/… function directly and call it
 * with a hand-built `NextRequest`. That differs from the integration tests in
 * `api-*.test.ts`, which `fetch()` a live server.
 *
 * Key Next.js 16 facts baked in here:
 *  - `NextRequest` extends the Web `Request`; construct with `(url, init)`.
 *  - Auth is read from the `Authorization: Bearer <jwt>` header
 *    (see `lib/auth.ts` → `getAuthFromRequest`).
 *  - Admin auth is read from the `admin_session` cookie via
 *    `request.cookies.get(...)` (see `lib/admin-auth.ts` → `requireAdminApi`).
 *    `NextRequest.cookies` is parsed from the `Cookie` request header.
 *  - Dynamic route params are a **Promise** in the 2nd handler argument:
 *    `{ params }: { params: Promise<{ id: string }> }`.
 */

// MARK: - Constants

/** Cookie name that `requireAdminApi` / `verifyAdminSession` look up. */
export const ADMIN_COOKIE_NAME = 'admin_session';

const DEFAULT_ORIGIN = 'http://localhost:3000';

// MARK: - Types

export type HttpMethod =
  | 'GET'
  | 'POST'
  | 'PATCH'
  | 'PUT'
  | 'DELETE'
  | 'HEAD'
  | 'OPTIONS';

/** Sentinel body: makes `request.json()` reject (simulates malformed JSON). */
export const MALFORMED_BODY = '__malformed__' as const;

export interface MakeRequestOptions {
  method?: HttpMethod;
  /**
   * Request body. An object/array is JSON-stringified and gets a
   * `Content-Type: application/json` header. A string is sent verbatim.
   * Pass `MALFORMED_BODY` (`'__malformed__'`) to make `request.json()` throw.
   */
  body?: unknown;
  /** Extra headers (override the defaults). */
  headers?: Record<string, string>;
  /** Cookies to serialize into the `Cookie` header. */
  cookies?: Record<string, string>;
  /**
   * Convenience: signs a real access JWT for this user id and sets the
   * `Authorization: Bearer …` header (see `getAuthFromRequest`).
   */
  authUserId?: string;
  /** Email embedded into the access token when `authUserId` is set. */
  authEmail?: string;
}

// MARK: - Cookie serialization

function serializeCookies(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('; ');
}

// MARK: - Core builder

/**
 * Build a `NextRequest` for a unit test.
 *
 * Usage: `const req = makeRequest('/api/auth/login', { method: 'POST', body: { email, password } });`
 */
export function makeRequest(
  url: string,
  options: MakeRequestOptions = {},
): NextRequest {
  const { method = 'GET', body, headers = {}, cookies, authUserId, authEmail } =
    options;

  const fullUrl = url.startsWith('http') ? url : `${DEFAULT_ORIGIN}${url}`;

  const finalHeaders: Record<string, string> = { ...headers };

  // Auth convenience
  if (authUserId) {
    const token = generateAccessToken({
      userId: authUserId,
      email: authEmail ?? `${authUserId}@test.de`,
    });
    finalHeaders['Authorization'] = `Bearer ${token}`;
  }

  // Cookies → Cookie header (NextRequest.cookies parses this)
  if (cookies && Object.keys(cookies).length > 0) {
    const existing = finalHeaders['Cookie'] ?? finalHeaders['cookie'];
    const serialized = serializeCookies(cookies);
    finalHeaders['Cookie'] = existing ? `${existing}; ${serialized}` : serialized;
  }

  // Body handling
  let resolvedBody: BodyInit | undefined;
  let malformed = false;

  if (body === MALFORMED_BODY) {
    malformed = true;
    resolvedBody = 'this is not valid json {';
    if (!finalHeaders['Content-Type'] && !finalHeaders['content-type']) {
      finalHeaders['Content-Type'] = 'application/json';
    }
  } else if (body !== undefined && body !== null) {
    if (typeof body === 'string' || body instanceof ArrayBuffer) {
      resolvedBody = body as BodyInit;
    } else if (
      typeof FormData !== 'undefined' &&
      body instanceof FormData
    ) {
      resolvedBody = body;
    } else {
      resolvedBody = JSON.stringify(body);
      if (!finalHeaders['Content-Type'] && !finalHeaders['content-type']) {
        finalHeaders['Content-Type'] = 'application/json';
      }
    }
  }

  const req = new NextRequest(fullUrl, {
    method,
    headers: finalHeaders,
    body: resolvedBody,
  });

  // Force json() to throw for the malformed sentinel, regardless of how the
  // underlying Request would have parsed the placeholder body.
  if (malformed) {
    Object.defineProperty(req, 'json', {
      configurable: true,
      writable: true,
      value: async () => {
        throw new SyntaxError('Unexpected token in JSON');
      },
    });
  }

  return req;
}

// MARK: - Auth helpers

/**
 * Returns `{ Authorization: 'Bearer <jwt>' }` for the given user — spread into
 * any `headers` object.
 *
 * Usage: `makeRequest('/api/users/me', { method: 'PATCH', headers: authHeader(userId), body: {...} })`
 */
export function authHeader(
  userId: string,
  email?: string,
): { Authorization: string } {
  const token = generateAccessToken({
    userId,
    email: email ?? `${userId}@test.de`,
  });
  return { Authorization: `Bearer ${token}` };
}

/**
 * Build a `NextRequest` already authenticated as `userId` (sets a valid
 * Bearer token that `getAuthFromRequest`/`requireAuth` accept).
 *
 * Usage: `const req = authedRequest('/api/conversations', userId, { method: 'POST', body: {...} });`
 */
export function authedRequest(
  url: string,
  userId: string,
  options: Omit<MakeRequestOptions, 'authUserId'> = {},
): NextRequest {
  return makeRequest(url, { ...options, authUserId: userId });
}

// MARK: - Admin helpers

/**
 * Build a `NextRequest` carrying a valid `admin_session` cookie that
 * `requireAdminApi` / `verifyAdminSession` accept (role `ADMIN`).
 *
 * Usage: `const req = adminCookieRequest('/api/admin/users', userId, { method: 'GET' });`
 */
export function adminCookieRequest(
  url: string,
  adminUserId: string,
  options: Omit<MakeRequestOptions, 'authUserId' | 'cookies'> & {
    adminEmail?: string;
    cookies?: Record<string, string>;
  } = {},
): NextRequest {
  const { adminEmail, cookies, ...rest } = options;
  const token = generateAdminToken(
    adminUserId,
    adminEmail ?? `${adminUserId}@admin.de`,
  );
  return makeRequest(url, {
    ...rest,
    cookies: { ...cookies, [ADMIN_COOKIE_NAME]: token },
  });
}

// MARK: - Next.js 16 params helper

/**
 * Wrap a params object in the `Promise` shape that Next.js 16 dynamic route
 * handlers receive as their 2nd argument.
 *
 * Usage: `await POST(req, params({ id: convId }))`
 *   where `POST(request, { params }: { params: Promise<{ id: string }> })`.
 */
export function params<T extends Record<string, string>>(
  values: T,
): { params: Promise<T> } {
  return { params: Promise.resolve(values) };
}

// MARK: - global.io spy

type EmittedEvent = {
  /** Socket.io room targeted via `io.to(room)` (e.g. `user:<id>`). */
  room: string;
  /** Event name passed to `.emit(event, payload)`. */
  event: string;
  /** Payload passed to `.emit(event, payload)`. */
  payload: unknown;
};

export interface IoSpy {
  /** All `.to(room).emit(event, payload)` calls, in order. */
  emitted: EmittedEvent[];
  /** Direct `io.emit(event, payload)` calls (no room). */
  broadcast: { event: string; payload: unknown }[];
  /** The `vi.fn()` mock for `io.to`. */
  to: ReturnType<typeof vi.fn>;
  /** The `vi.fn()` mock for `io.emit`. */
  emit: ReturnType<typeof vi.fn>;
  /** Convenience: events emitted to a specific room. */
  emittedTo(room: string): EmittedEvent[];
  /** Restore the previous `globalThis.io` value. */
  restore(): void;
}

/**
 * Install a spy on `globalThis.io` so route handlers that call
 * `io.to(room).emit(event, payload)` (the project's Socket.io pattern, see
 * `app/api/games/[conversationId]/move/route.ts`) can be asserted against.
 *
 * Usage:
 *   const io = installIoSpy();
 *   await POST(req, params({ id }));
 *   expect(io.emittedTo(`user:${id}`)).toContainEqual({ room: `user:${id}`, event: 'message:read-ack', payload: {...} });
 *   io.restore();
 */
export function installIoSpy(): IoSpy {
  const g = globalThis as any;
  const previous = g.io;

  const emitted: EmittedEvent[] = [];
  const broadcast: { event: string; payload: unknown }[] = [];

  const emit = vi.fn((event: string, payload: unknown) => {
    broadcast.push({ event, payload });
    return true;
  });

  const to = vi.fn((room: string) => ({
    emit: vi.fn((event: string, payload: unknown) => {
      emitted.push({ room, event, payload });
      return true;
    }),
  }));

  g.io = { to, emit };

  return {
    emitted,
    broadcast,
    to,
    emit,
    emittedTo(room: string) {
      return emitted.filter((e) => e.room === room);
    },
    restore() {
      if (previous === undefined) {
        delete g.io;
      } else {
        g.io = previous;
      }
    },
  };
}
