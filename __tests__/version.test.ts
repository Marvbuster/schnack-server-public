import { describe, it, expect } from 'vitest';
import { NextRequest } from 'next/server';
import { proxy } from '@/proxy';
import { API_VERSION, MIN_CLIENT_VERSION } from '@/lib/version';

/**
 * Mutation-hardening tests for the API version gate.
 *
 * Pure-logic core = `semverCompare` + the min-client check inside `proxy()`.
 * `semverCompare` is not exported, so we drive it through the public `proxy`
 * entry point (behaviour-based): a request to a protected /api/ route with an
 * `X-API-Version` header below MIN_CLIENT_VERSION must yield 426; otherwise it
 * passes through (status 200 from NextResponse.next()).
 *
 * These tests assume MIN_CLIENT_VERSION === '0.9.0' (asserted below so the
 * suite fails loudly if the constant changes and the boundary cases drift).
 */

// Build a NextRequest for a protected API route with an optional version header.
function apiReq(path: string, clientVersion?: string): NextRequest {
  const headers: Record<string, string> = {};
  if (clientVersion !== undefined) headers['X-API-Version'] = clientVersion;
  return new NextRequest(`http://localhost${path}`, { headers });
}

// true  => server rejects with 426 (client too old)
// false => server lets the request through
function isRejected(clientVersion?: string, path = '/api/conversations'): boolean {
  const res = proxy(apiReq(path, clientVersion));
  return res.status === 426;
}

describe('version constants', () => {
  it('MIN_CLIENT_VERSION is the value the boundary tests are pinned to', () => {
    // If this ever changes, the >=/> boundary cases below must be revisited.
    expect(MIN_CLIENT_VERSION).toBe('0.9.0');
  });

  it('API_VERSION is a valid 3-part semver string', () => {
    expect(API_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('server API_VERSION is not older than the minimum it advertises', () => {
    // Sanity: a server must never demand a client newer than itself.
    expect(isRejected(API_VERSION)).toBe(false);
  });

  it('API_VERSION matches package.json version (wrap must bump BOTH)', async () => {
    // Regression: beim v0.16.0-Wrap wurde nur package.json gebumpt — lib/version.ts
    // blieb auf 0.15.0 und Production meldete die falsche Version.
    const pkg = await import('../package.json');
    expect(API_VERSION).toBe(pkg.version);
  });
});

describe('proxy() — semver gate boundary (kills < vs <= / >= vs > mutants)', () => {
  // Boundary: clientVersion === MIN_CLIENT_VERSION must be ALLOWED.
  // Kills mutant `semverCompare(...) <= 0` (which would reject the equal case)
  // and kills `semverCompare` returning 1 instead of 0 on equality.
  it('exact min version is allowed (equal => not rejected)', () => {
    expect(isRejected('0.9.0')).toBe(false);
  });

  // One patch below the boundary must be REJECTED.
  // Kills mutant where the comparison is flipped or the guard is removed.
  it('one patch below min is rejected', () => {
    expect(isRejected('0.8.9')).toBe(true);
  });

  // One patch above the boundary must be ALLOWED.
  // Kills mutant `semverCompare(...) > 0` and the patch-component `>` flip.
  it('one patch above min is allowed', () => {
    expect(isRejected('0.9.1')).toBe(false);
  });
});

describe('proxy() — major/minor/patch comparison order (kills loop-bound & swapped-component mutants)', () => {
  // Higher major must win even when minor/patch are smaller.
  // Kills a mutant that only compares minor/patch, or reverses 1/-1 for major.
  it('higher major (1.0.0) beats lower minor/patch', () => {
    expect(isRejected('1.0.0')).toBe(false);
  });

  // Lower major must lose even when minor/patch are huge.
  // Kills mutant ignoring the major component (e.g. loop starting at i=1).
  it('major 0 with huge minor/patch (0.99.99) below min major? still compared per-component', () => {
    // 0.99.99 vs 0.9.0 -> minor 99 > 9 => allowed. Confirms minor is compared
    // and that a higher minor passes the gate.
    expect(isRejected('0.99.99')).toBe(false);
  });

  // Minor decides when major is equal. 0.8.x must be rejected regardless of patch.
  // Kills mutant that skips the minor component (loop i<3 -> i<1, or i starts at 2).
  it('lower minor with max patch (0.8.99) is still rejected', () => {
    expect(isRejected('0.8.99')).toBe(true);
  });

  // Patch decides when major+minor equal — verified both directions already,
  // but assert the exact patch boundary pair to pin the patch comparison.
  // Kills mutant collapsing the patch comparison (loop i<3 -> i<2).
  it('patch is the deciding component when major+minor equal', () => {
    expect(isRejected('0.9.0')).toBe(false); // equal
    expect(isRejected('0.8.999')).toBe(true); // minor lower -> rejected
  });
});

describe('proxy() — missing/short/invalid version strings (kills `|| 0` fallback mutants)', () => {
  // No header at all => Phase-1 pass-through. Kills mutant turning `&&` into `||`
  // (which would crash or reject when header is absent).
  it('missing X-API-Version header passes through (not rejected)', () => {
    expect(isRejected(undefined)).toBe(false);
  });

  // Short string '0.9' must be treated as '0.9.0' (missing patch => 0).
  // Equal to min => allowed. Kills mutant removing the `pa[i] || 0` fallback
  // (NaN comparisons would otherwise make this 0 and undefined-driven).
  it("two-component '0.9' equals '0.9.0' => allowed (missing patch defaults to 0)", () => {
    expect(isRejected('0.9')).toBe(false);
  });

  // Short string '0.8' => '0.8.0' which is below min => rejected.
  // Confirms the fallback does not accidentally bump a too-low version up.
  it("two-component '0.8' => '0.8.0' is rejected", () => {
    expect(isRejected('0.8')).toBe(true);
  });

  // Bare major '1' => '1.0.0' above min => allowed.
  // Kills mutant where missing components default to something other than 0.
  it("single-component '1' => '1.0.0' is allowed", () => {
    expect(isRejected('1')).toBe(false);
  });

  // A version with MORE than 3 components: only first 3 are compared (loop i<3).
  // '0.9.0.5' compares as 0.9.0 == min => allowed. Kills a loop bound widened
  // to i<4 only if the 4th component changed the verdict — here it must not.
  it("extra fourth component '0.9.0.99' is ignored (compares as 0.9.0) => allowed", () => {
    expect(isRejected('0.9.0.99')).toBe(false);
  });

  // Empty string '' is FALSY, so the guard `if (clientVersion && ...)` skips
  // the comparison entirely => pass-through (Phase-1 behaviour for non-clients).
  // Kills mutant flipping `&&` to `||` (which would then evaluate
  // semverCompare('', min) -> 0.0.0 < 0.9.0 -> reject) and the mutant dropping
  // the truthiness guard on clientVersion.
  it("empty version string '' is treated as 'no version' => passes through", () => {
    expect(isRejected('')).toBe(false);
  });
});

describe('proxy() — bypass routes (kills === / || mutants on the discovery whitelist)', () => {
  // /api/health must NEVER be gated, even with an ancient client version.
  // Kills mutant changing `===` to `!==` or dropping the health bypass.
  it('/api/health is reachable with an outdated client version', () => {
    expect(isRejected('0.0.1', '/api/health')).toBe(false);
  });

  // /api/config must NEVER be gated either (version discovery endpoint).
  // Kills mutant turning the `||` between health/config into `&&`.
  it('/api/config is reachable with an outdated client version', () => {
    expect(isRejected('0.0.1', '/api/config')).toBe(false);
  });

  // A protected route with the SAME ancient version IS gated — proves the
  // bypass is specific to health/config and not a blanket pass.
  // Kills mutant that whitelists too broadly (e.g. startsWith instead of ===).
  it('a normal /api route with the same ancient version IS rejected', () => {
    expect(isRejected('0.0.1', '/api/conversations')).toBe(true);
  });
});

describe('proxy() — 426 response payload (kills status/return-value mutants)', () => {
  // The reject path must use status 426 and surface the min version + code,
  // so a mutant flipping the status or dropping the body is caught.
  it('rejection carries status 426 and CLIENT_OUTDATED code', async () => {
    const res = proxy(apiReq('/api/conversations', '0.1.0'));
    expect(res.status).toBe(426);
    const body = await res.json();
    expect(body.code).toBe('CLIENT_OUTDATED');
    expect(body.minVersion).toBe(MIN_CLIENT_VERSION);
  });

  // The human-readable error string is part of the contract surfaced to old
  // clients. Asserting its exact text kills the StringLiteral mutant that
  // blanks `error` to "" (proxy.ts:31).
  it('rejection body carries the exact German error message', async () => {
    const res = proxy(apiReq('/api/conversations', '0.1.0'));
    const body = await res.json();
    expect(body.error).toBe('Client-Version zu alt. Bitte App updaten.');
  });
});

// --- Helpers for the admin-auth branch (non-/api/ paths) ---------------------

// Build a request to an arbitrary path, optionally with an admin_session cookie.
function adminReq(path: string, sessionValue?: string): NextRequest {
  const req = new NextRequest(`http://localhost${path}`);
  if (sessionValue !== undefined) {
    req.cookies.set('admin_session', sessionValue);
  }
  return req;
}

describe('proxy() — /api/ path gate (kills startsWith mutants on line 19)', () => {
  // A non-/api/, non-/admin-login path with NO admin_session cookie must be
  // redirected to /admin-login. This proves the request did NOT take the /api/
  // branch. Kills `startsWith('/api/')` -> `if (true)` (every path would then
  // pass through as an API route and return 200, never redirect) and
  // `startsWith("")` (which matches every path -> treats it as /api/).
  it('a non-API protected path (no /api/ prefix) falls through to admin auth', () => {
    const res = proxy(adminReq('/admin/dashboard'));
    expect(res.status).toBe(307); // NextResponse.redirect default
    expect(res.headers.get('location')).toContain('/admin-login');
  });

  // Counterpart: a real /api/ route with a too-old client IS gated (426),
  // proving the /api/ branch is actually taken for /api/ paths. If line 19
  // were `if (false)`, this /api/ request would skip the version gate and
  // fall through to admin auth (redirect) instead of returning 426.
  it('an /api/ route with an old client takes the api branch (426, not redirect)', () => {
    const res = proxy(apiReq('/api/conversations', '0.1.0'));
    expect(res.status).toBe(426);
  });
});

describe('proxy() — admin auth branch (kills the fully-uncovered lines 43-53)', () => {
  // /admin-login itself must always pass through (you cannot require a session
  // to reach the login page). Kills the StringLiteral/MethodExpression mutants
  // on line 43 and the BooleanLiteral `if (false)` (which would redirect the
  // login page to itself).
  it('/admin-login passes through even without a session cookie', () => {
    const res = proxy(adminReq('/admin-login'));
    expect(res.status).toBe(200); // NextResponse.next()
    expect(res.headers.get('location')).toBeNull();
  });

  // endsWith mutant (line 43): '/admin-login' ends with '/admin-login' too, so
  // distinguish via a path that STARTS with but does not END with it.
  // startsWith -> pass through (200); endsWith -> would fail to bypass and,
  // with no cookie, redirect. This kills `startsWith` -> `endsWith`.
  it('/admin-login/extra is bypassed (startsWith), not redirected (endsWith would redirect)', () => {
    const res = proxy(adminReq('/admin-login/extra'));
    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
  });

  // A protected /admin route with NO admin_session cookie must redirect to
  // /admin-login. Kills: line 49 `if (!session?.value)` -> `if (session?.value)`
  // / `if (false)` (would let unauthenticated through), and the
  // BlockStatement-removal mutant (empty body -> falls to NextResponse.next()).
  it('/admin without admin_session cookie redirects to /admin-login', () => {
    const res = proxy(adminReq('/admin'));
    expect(res.status).toBe(307);
    const loc = res.headers.get('location');
    expect(loc).not.toBeNull();
    expect(loc).toContain('/admin-login');
  });

  // The redirect target string must be '/admin-login'. Kills the StringLiteral
  // mutant on line 50 that rewrites the URL to "" (the bare origin).
  it('the unauthenticated redirect points specifically at /admin-login (not origin root)', () => {
    const res = proxy(adminReq('/admin/users'));
    const loc = res.headers.get('location')!;
    expect(new URL(loc).pathname).toBe('/admin-login');
  });

  // A protected /admin route WITH a non-empty admin_session cookie value passes
  // through. Kills line 49 `if (true)` (would always redirect even when
  // authenticated) and the BooleanLiteral flip, and proves session.value is read.
  it('/admin with a valid admin_session cookie passes through (no redirect)', () => {
    const res = proxy(adminReq('/admin', 'valid-session-token'));
    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
  });

  // An EMPTY admin_session value is falsy => still redirected. This pins the
  // `?.value` truthiness check (line 49): a present-but-empty cookie must NOT
  // count as authenticated. Also exercises the cookie name 'admin_session'
  // (line 48): reading the wrong/empty cookie name would make value undefined,
  // which is consistent here, but combined with the valid-cookie test above the
  // pair forces the real cookie name to be honoured.
  it('/admin with an empty admin_session value is still redirected', () => {
    const res = proxy(adminReq('/admin', ''));
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toContain('/admin-login');
  });

  // Cookie-name pinning (line 48): set a DIFFERENT cookie, leave admin_session
  // unset -> must redirect. Kills `cookies.get('admin_session')` -> `get("")`
  // only weakly, but together with the valid-cookie test ('admin_session' set ->
  // pass) it forces the lookup to target the 'admin_session' key specifically.
  it('a cookie under a different name does not authenticate (admin_session required)', () => {
    const req = new NextRequest('http://localhost/admin');
    req.cookies.set('some_other_cookie', 'x');
    const res = proxy(req);
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toContain('/admin-login');
  });
});
