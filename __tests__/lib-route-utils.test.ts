import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { handleRouteError } from '@/lib/route-utils';

/**
 * Unit tests for lib/route-utils.ts — the single shared error responder
 * `handleRouteError(req, err, msg, status = 500)`.
 *
 * Behaviour under test (read directly from source, specs/api-error-codes.md
 * code `SRV_INTERNAL`, specs/i18n.md G7/§3.2):
 *   1. Logs `[API] ${msg}:` together with the raw error via console.error.
 *      `msg` is the German server-LOG context ONLY — never user-facing.
 *   2. Returns a NextResponse whose JSON body is exactly
 *      `{ error: <localized generic>, code: 'SRV_INTERNAL' }`. The generic text
 *      is negotiated from the request (X-Locale > Accept-Language > de).
 *   3. Default HTTP status is 500; an explicit status overrides it.
 *   4. Neither the German `msg` context nor the underlying error/secrets ever
 *      reach the client body.
 *
 * Pure unit test: no Prisma, no network, no DB. `NextResponse.json` is the
 * real Next.js implementation (no IO); only console.error is spied.
 */

/** Minimal `{ headers }` request stub for negotiateLocale. */
function reqWith(headers: Record<string, string> = {}): { headers: Headers } {
  return { headers: new Headers(headers) };
}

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
    const res = handleRouteError(reqWith(), new Error('boom'), 'Something failed');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: 'Ein Fehler ist aufgetreten',
      code: 'SRV_INTERNAL',
    });
  });

  it('uses an explicit status when provided', async () => {
    const res = handleRouteError(reqWith(), new Error('x'), 'Not found', 404);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({
      error: 'Ein Fehler ist aufgetreten',
      code: 'SRV_INTERNAL',
    });
  });

  it.each([400, 401, 403, 404, 409, 422, 500])(
    'returns status %i with the SRV_INTERNAL contract code',
    async (status) => {
      const res = handleRouteError(reqWith(), new Error('e'), `msg-${status}`, status);
      expect(res.status).toBe(status);
      expect((await res.json()).code).toBe('SRV_INTERNAL');
    },
  );

  // MARK: - Body shape + contract code

  it('body is exactly { error, code } with the SRV_INTERNAL code', async () => {
    const res = handleRouteError(reqWith(), new Error('detail here'), 'Public message');
    const body = await res.json();
    expect(body).toEqual({ error: 'Ein Fehler ist aufgetreten', code: 'SRV_INTERNAL' });
    expect(Object.keys(body).sort()).toEqual(['code', 'error']);
  });

  it('content-type is JSON', async () => {
    const res = handleRouteError(reqWith(), new Error('e'), 'msg');
    expect(res.headers.get('content-type')).toMatch(/application\/json/);
  });

  // MARK: - Localized generic fallback (X-Locale > Accept-Language > de)

  it('localizes the generic error via X-Locale (en/fr), code stays stable', async () => {
    const en = await handleRouteError(reqWith({ 'X-Locale': 'en' }), new Error('e'), 'ctx').json();
    expect(en).toEqual({ error: 'An error occurred', code: 'SRV_INTERNAL' });

    const fr = await handleRouteError(reqWith({ 'X-Locale': 'fr' }), new Error('e'), 'ctx').json();
    expect(fr).toEqual({ error: 'Une erreur est survenue', code: 'SRV_INTERNAL' });
  });

  it('falls back to Accept-Language when no X-Locale is set', async () => {
    const res = handleRouteError(reqWith({ 'Accept-Language': 'fr-FR,fr;q=0.9' }), new Error('e'), 'ctx');
    expect(await res.json()).toEqual({ error: 'Une erreur est survenue', code: 'SRV_INTERNAL' });
  });

  // MARK: - Logging side effect (German context is log-only)

  it('logs `[API] ${msg}:` together with the raw error', () => {
    const err = new Error('the cause');
    handleRouteError(reqWith(), err, 'Upload fehlgeschlagen');
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith('[API] Upload fehlgeschlagen:', err);
  });

  it('logs the original error object by reference (full detail server-side)', () => {
    const err = { code: 'P2025', meta: { cause: 'Record not found' } };
    handleRouteError(reqWith(), err, 'DB op failed', 404);
    expect(errorSpy).toHaveBeenCalledWith('[API] DB op failed:', err);
  });

  it('handles non-Error throwables (string) without crashing', async () => {
    const res = handleRouteError(reqWith(), 'plain string failure', 'msg', 400);
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('SRV_INTERNAL');
    expect(errorSpy).toHaveBeenCalledWith('[API] msg:', 'plain string failure');
  });

  it('handles null/undefined throwables without crashing', async () => {
    const res = handleRouteError(reqWith(), null, 'nullish', 500);
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('SRV_INTERNAL');
    expect(errorSpy).toHaveBeenCalledWith('[API] nullish:', null);
  });

  // MARK: - Security / leak assertions

  it('does NOT leak the German msg context into the response body', async () => {
    const res = handleRouteError(reqWith(), new Error('boom'), 'Authentifizierung fehlgeschlagen', 401);
    const raw = JSON.stringify(await res.json());
    // The German log context must never surface to the client.
    expect(raw).not.toContain('Authentifizierung fehlgeschlagen');
    expect(raw).toBe(
      JSON.stringify({ error: 'Ein Fehler ist aufgetreten', code: 'SRV_INTERNAL' }),
    );
  });

  it('does NOT leak secret-bearing error fields into the response body', async () => {
    // Simulate an error carrying sensitive data. None may appear in the body.
    const leakyError = new Error('login failed') as Error & {
      passwordHash: string;
      privateKey: string;
      plaintext: string;
    };
    leakyError.passwordHash = '$2b$10$superSecretHash';
    leakyError.privateKey = 'BEGIN PRIVATE KEY abc';
    leakyError.plaintext = 'top secret message content';

    const res = handleRouteError(reqWith(), leakyError, 'ctx', 401);
    const raw = JSON.stringify(await res.json());

    expect(raw).not.toContain('$2b$10$superSecretHash');
    expect(raw).not.toContain('passwordHash');
    expect(raw).not.toContain('privateKey');
    expect(raw).not.toContain('BEGIN PRIVATE KEY');
    expect(raw).not.toContain('top secret message content');
  });

  it('does not include a stack trace in the response body', async () => {
    const err = new Error('with stack');
    const res = handleRouteError(reqWith(), err, 'Server error');
    const body = await res.json();
    expect(body).not.toHaveProperty('stack');
    expect(JSON.stringify(body)).not.toContain('at ');
  });

  it('returns a fresh NextResponse on each call (no shared mutable state)', async () => {
    const a = handleRouteError(reqWith(), new Error('a'), 'first', 400);
    const b = handleRouteError(reqWith(), new Error('b'), 'second', 409);
    expect(a).not.toBe(b);
    expect(a.status).toBe(400);
    expect(b.status).toBe(409);
    expect((await a.json()).code).toBe('SRV_INTERNAL');
    expect((await b.json()).code).toBe('SRV_INTERNAL');
  });
});
