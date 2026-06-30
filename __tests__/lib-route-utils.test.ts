import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleRouteError } from '@/lib/route-utils';

/**
 * Unit tests for lib/route-utils.ts — the single shared error responder
 * `handleRouteError(err, msg, status = 500)`.
 *
 * Behaviour under test (read directly from source):
 *   1. Logs `[API] ${msg}:` together with the raw error via console.error.
 *   2. Returns a NextResponse whose JSON body is exactly `{ error: msg }`.
 *   3. Default HTTP status is 500; an explicit status overrides it.
 *
 * Pure unit test: no Prisma, no network, no DB. `NextResponse.json` is the
 * real Next.js implementation (no IO), so nothing needs mocking except the
 * console.error spy.
 */

describe('handleRouteError', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    // Silence + capture the diagnostic log.
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
  });

  // MARK: - Status code behaviour

  it('defaults to HTTP 500 when no status is passed', async () => {
    const res = handleRouteError(new Error('boom'), 'Something failed');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Something failed' });
  });

  it('uses an explicit status when provided', async () => {
    const res = handleRouteError(new Error('x'), 'Not found', 404);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found' });
  });

  // Each canonical error code the API uses, to pin the override path.
  it.each([400, 401, 403, 404, 409, 422, 500])(
    'returns status %i with the message as body',
    async (status) => {
      const res = handleRouteError(new Error('e'), `msg-${status}`, status);
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual({ error: `msg-${status}` });
    },
  );

  // MARK: - Body shape

  it('body contains ONLY the error key (msg), nothing else', async () => {
    const res = handleRouteError(new Error('detail here'), 'Public message');
    const body = await res.json();
    expect(body).toEqual({ error: 'Public message' });
    expect(Object.keys(body)).toEqual(['error']);
  });

  it('the body uses the msg argument, NOT the underlying error message', async () => {
    // The thrown error's message must never reach the client body.
    const res = handleRouteError(
      new Error('internal stacktrace secret'),
      'Generic failure',
    );
    const body = await res.json();
    expect(body.error).toBe('Generic failure');
    expect(JSON.stringify(body)).not.toContain('internal stacktrace secret');
  });

  it('content-type is JSON', async () => {
    const res = handleRouteError(new Error('e'), 'msg');
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
  });

  // MARK: - Logging side effect

  it('logs `[API] ${msg}:` together with the raw error', () => {
    const err = new Error('the cause');
    handleRouteError(err, 'Upload failed');
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith('[API] Upload failed:', err);
  });

  it('logs the original error object by reference (full detail server-side)', () => {
    const err = { code: 'P2025', meta: { cause: 'Record not found' } };
    handleRouteError(err, 'DB op failed', 404);
    expect(errorSpy).toHaveBeenCalledWith('[API] DB op failed:', err);
    // The detailed error stays on the server log, not in the response.
  });

  it('handles non-Error throwables (string) without crashing', async () => {
    const res = handleRouteError('plain string failure', 'msg', 400);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'msg' });
    expect(errorSpy).toHaveBeenCalledWith('[API] msg:', 'plain string failure');
  });

  it('handles null/undefined throwables without crashing', async () => {
    const res = handleRouteError(null, 'nullish', 500);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'nullish' });
    expect(errorSpy).toHaveBeenCalledWith('[API] nullish:', null);
  });

  // MARK: - Security / leak assertions

  it('does NOT leak secret-bearing error fields into the response body', async () => {
    // Simulate an error carrying sensitive data (password hash, private key,
    // plaintext). None of it may appear in the client-facing body.
    const leakyError = new Error('login failed') as Error & {
      passwordHash: string;
      privateKey: string;
      plaintext: string;
    };
    leakyError.passwordHash = '$2b$10$superSecretHash';
    leakyError.privateKey = 'BEGIN PRIVATE KEY abc';
    leakyError.plaintext = 'top secret message content';

    const res = handleRouteError(leakyError, 'Authentifizierung fehlgeschlagen', 401);
    const raw = JSON.stringify(await res.json());

    expect(raw).not.toContain('$2b$10$superSecretHash');
    expect(raw).not.toContain('passwordHash');
    expect(raw).not.toContain('privateKey');
    expect(raw).not.toContain('BEGIN PRIVATE KEY');
    expect(raw).not.toContain('top secret message content');
    expect(raw).toBe(JSON.stringify({ error: 'Authentifizierung fehlgeschlagen' }));
  });

  it('does not include a stack trace in the response body', async () => {
    const err = new Error('with stack');
    const res = handleRouteError(err, 'Server error');
    const body = await res.json();
    expect(body).not.toHaveProperty('stack');
    expect(JSON.stringify(body)).not.toContain('at ');
  });

  it('returns a fresh NextResponse on each call (no shared mutable state)', async () => {
    const a = handleRouteError(new Error('a'), 'first', 400);
    const b = handleRouteError(new Error('b'), 'second', 409);
    expect(a).not.toBe(b);
    expect(a.status).toBe(400);
    expect(b.status).toBe(409);
    expect(await a.json()).toEqual({ error: 'first' });
    expect(await b.json()).toEqual({ error: 'second' });
  });
});
