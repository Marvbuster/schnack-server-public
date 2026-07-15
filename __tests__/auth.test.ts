import { describe, it, expect, vi, afterEach } from 'vitest';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import {
  hashPassword,
  comparePassword,
  generateAccessToken,
  verifyAccessToken,
  validateEmail,
  validatePassword,
  getAuthFromRequest,
  requireAuth,
} from '../lib/auth';
import { logger } from '../lib/logger';

describe('Password Hashing', () => {
  it('should hash and verify a password', async () => {
    const password = 'Test1234';
    const hash = await hashPassword(password);

    expect(hash).not.toBe(password);
    expect(hash).toMatch(/^\$2[aby]\$/);

    const isValid = await comparePassword(password, hash);
    expect(isValid).toBe(true);
  });

  it('should reject wrong password', async () => {
    const hash = await hashPassword('Test1234');
    const isValid = await comparePassword('Wrong1234', hash);
    expect(isValid).toBe(false);
  });

  it('should produce different hashes for same password', async () => {
    const hash1 = await hashPassword('Test1234');
    const hash2 = await hashPassword('Test1234');
    expect(hash1).not.toBe(hash2);
  });
});

describe('JWT Tokens', () => {
  it('should generate and verify a token', () => {
    const payload = { userId: 'test-id-123', email: 'test@test.de' };
    const token = generateAccessToken(payload);

    expect(token).toBeTruthy();
    expect(token.split('.')).toHaveLength(3);

    const decoded = verifyAccessToken(token);
    expect(decoded.userId).toBe('test-id-123');
    expect(decoded.email).toBe('test@test.de');
  });

  it('should reject invalid token', () => {
    expect(() => verifyAccessToken('invalid.token.here')).toThrow();
  });

  it('should reject tampered token', () => {
    const token = generateAccessToken({ userId: 'id', email: 'a@b.de' });
    const tampered = token.slice(0, -5) + 'XXXXX';
    expect(() => verifyAccessToken(tampered)).toThrow();
  });
});

describe('Email Validation', () => {
  it('should accept valid emails', () => {
    expect(validateEmail('test@test.de')).toBe(true);
    expect(validateEmail('robin.w@example.com')).toBe(true);
    expect(validateEmail('a+b@c.co')).toBe(true);
  });

  it('should reject invalid emails', () => {
    expect(validateEmail('')).toBe(false);
    expect(validateEmail('not-an-email')).toBe(false);
    expect(validateEmail('@no-local.de')).toBe(false);
    expect(validateEmail('no-domain@')).toBe(false);
    expect(validateEmail('spaces in@email.de')).toBe(false);
  });
});

describe('Password Validation', () => {
  it('should accept valid passwords', () => {
    expect(validatePassword('Test1234')).toBeNull();
    expect(validatePassword('SuperSicher99')).toBeNull();
    expect(validatePassword('Ab123456')).toBeNull();
  });

  it('should reject too short passwords', () => {
    expect(validatePassword('Ab1')).toContain('8 Zeichen');
  });

  it('should reject passwords without uppercase', () => {
    expect(validatePassword('test1234')).toContain('Großbuchstaben');
  });

  it('should reject passwords without number', () => {
    expect(validatePassword('TestTest')).toContain('Zahl');
  });
});

// ===========================================================================
// Mutation-hardening tests (appended). Each test targets a specific mutant
// that would survive the original suite above.
// ===========================================================================

const TEST_SECRET = 'test-secret-for-vitest-only'; // matches vitest.config env

afterEach(() => {
  vi.restoreAllMocks();
});

// --- comparePassword: argument-order / return-flip mutants ---
describe('comparePassword (mutation hardening)', () => {
  // Kills arg-swap mutant `bcrypt.compare(hash, password)`: a swapped call
  // would treat the bcrypt hash string as the plaintext and never match.
  it('matches plaintext against its OWN hash (arg order not swapped)', async () => {
    const hash = await hashPassword('Boundary99');
    expect(await comparePassword('Boundary99', hash)).toBe(true);
  });

  // Kills return-flip / always-true mutant: a non-matching pair must be false,
  // and a syntactically-valid-but-foreign hash must not validate.
  it('returns false for a hash of a DIFFERENT password', async () => {
    const otherHash = await hashPassword('Completely1Different');
    expect(await comparePassword('Boundary99', otherHash)).toBe(false);
  });
});

// --- generateAccessToken: expiresIn removal / wrong-TTL mutants ---
describe('generateAccessToken expiry (mutation hardening)', () => {
  // Kills mutant that removes `{ expiresIn: ACCESS_TTL }` or sets a wrong TTL:
  // exp MUST exist and be exactly iat + 3600 (the configured ACCESS_TTL).
  it('embeds an exp claim exactly ACCESS_TTL seconds after iat', () => {
    const token = generateAccessToken({ userId: 'u1', email: 'e@x.de' });
    const decoded = jwt.decode(token) as any;
    expect(decoded.exp).toBeDefined();
    expect(decoded.iat).toBeDefined();
    expect(decoded.exp - decoded.iat).toBe(3600);
  });

  // Kills payload-field-drop mutants: both userId and email must round-trip.
  it('round-trips both payload fields verbatim', () => {
    const token = generateAccessToken({ userId: 'abc-123', email: 'who@there.io' });
    const decoded = verifyAccessToken(token);
    expect(decoded.userId).toBe('abc-123');
    expect(decoded.email).toBe('who@there.io');
  });
});

// --- verifyAccessToken: secret-binding & expiry mutants ---
describe('verifyAccessToken security (mutation hardening)', () => {
  // Kills mutant that verifies with a wrong/empty secret or skips the secret:
  // a token signed under a different secret MUST be rejected.
  it('rejects a token signed with a different secret', () => {
    const foreign = jwt.sign({ userId: 'u', email: 'e@x.de' }, 'a-different-secret');
    expect(() => verifyAccessToken(foreign)).toThrow();
  });

  // Sanity: a token signed with the real test secret verifies (guards against
  // an over-broad mutant that always throws).
  it('accepts a token signed with the configured secret', () => {
    const valid = jwt.sign({ userId: 'u', email: 'e@x.de' }, TEST_SECRET);
    expect(() => verifyAccessToken(valid)).not.toThrow();
  });

  // Kills mutant that drops expiry enforcement: an already-expired token throws.
  it('throws on an expired token', () => {
    const expired = jwt.sign({ userId: 'u', email: 'e@x.de' }, TEST_SECRET, {
      expiresIn: -10,
    });
    expect(() => verifyAccessToken(expired)).toThrow();
  });
});

// --- getAuthFromRequest: branch / slice / guard mutants ---
function reqWith(headers: Record<string, string>, path = '/api/x'): NextRequest {
  return new NextRequest(`http://localhost${path}`, { headers });
}

describe('getAuthFromRequest (mutation hardening)', () => {
  // Kills mutant flipping `!authHeader?.startsWith('Bearer ')` or removing guard:
  // missing header → null.
  it('returns null when Authorization header is absent', async () => {
    expect(await getAuthFromRequest(reqWith({}))).toBeNull();
  });

  // Kills mutant that drops the 'Bearer ' prefix check (e.g. accepting any scheme).
  it('returns null for a non-Bearer scheme', async () => {
    const token = generateAccessToken({ userId: 'u', email: 'e@x.de' });
    expect(await getAuthFromRequest(reqWith({ Authorization: `Basic ${token}` }))).toBeNull();
  });

  // Kills off-by-one mutant on `slice(7)` (e.g. slice(6) or slice(8)):
  // a correctly-prefixed valid token must decode to the exact payload.
  it('extracts and verifies a valid Bearer token (slice offset correct)', async () => {
    const token = generateAccessToken({ userId: 'user-42', email: 'me@here.de' });
    const auth = await getAuthFromRequest(reqWith({ Authorization: `Bearer ${token}` }));
    expect(auth).toEqual({ userId: 'user-42', email: 'me@here.de' });
  });

  // If slice were off by one the token would be corrupted → verify throws → null.
  // This pins that the happy path is NOT null, complementing the test above.
  it('returns non-null only when the offset yields a verifiable token', async () => {
    const token = generateAccessToken({ userId: 'u', email: 'e@x.de' });
    expect(await getAuthFromRequest(reqWith({ Authorization: `Bearer ${token}` }))).not.toBeNull();
  });

  // Kills mutant in the catch branch that returns the user instead of null,
  // or removes the try/catch: a garbage token must yield null, not throw.
  it('returns null (does not throw) for an invalid token', async () => {
    expect(await getAuthFromRequest(reqWith({ Authorization: 'Bearer not.a.jwt' }))).toBeNull();
  });
});

// --- requireAuth: throw-vs-return mutants ---
describe('requireAuth (mutation hardening)', () => {
  // Kills mutant flipping the `if (!user)` guard or removing the throw.
  // requireAuth is async now → missing auth REJECTS rather than throwing sync.
  it('throws Unauthorized when no valid auth is present', async () => {
    await expect(requireAuth(reqWith({}))).rejects.toThrow('Unauthorized');
  });

  // Kills mutant that always throws: a valid token must return the user.
  it('returns the auth user for a valid Bearer token', async () => {
    const token = generateAccessToken({ userId: 'ok', email: 'a@b.de' });
    expect(await requireAuth(reqWith({ Authorization: `Bearer ${token}` }))).toEqual({
      userId: 'ok',
      email: 'a@b.de',
    });
  });
});

// --- validatePassword: boundary & check-order mutants ---
describe('validatePassword boundaries (mutation hardening)', () => {
  // Kills boundary mutant `length < 8` → `length <= 8`: a 7-char password is
  // rejected (length error) while an 8-char one passes (covered by valid test).
  it('rejects a 7-char password with the length message', () => {
    expect(validatePassword('Abc1234')).toContain('8 Zeichen'); // length 7
  });

  // Kills boundary mutant `length < 8` → `length < 7`: an exactly-8-char
  // password with upper+digit must be accepted (returns null).
  it('accepts an exactly-8-char valid password (lower boundary)', () => {
    expect(validatePassword('Abcdef12')).toBeNull(); // length 8
  });

  // Kills check-ORDER mutants: length is checked FIRST. A 7-char password that
  // ALSO lacks an uppercase must still report the length error, not the
  // uppercase error (proves the length guard precedes the others).
  it('reports length before uppercase when both fail', () => {
    expect(validatePassword('abc1')).toContain('8 Zeichen'); // short AND no upper
  });

  // Kills mutant flipping the digit-regex branch: long+upper but no digit fails.
  it('rejects a long password lacking a digit', () => {
    expect(validatePassword('NoDigitsHere')).toContain('Zahl');
  });
});

// --- validateEmail: regex anchor / boundary mutants ---
describe('validateEmail boundaries (mutation hardening)', () => {
  // Kills mutant dropping the trailing TLD requirement `\.[^\s@]+$`:
  // an address with no dot in the domain must be invalid.
  it('rejects an address with no dot in the domain', () => {
    expect(validateEmail('user@localhost')).toBe(false);
  });

  // Kills mutant relaxing the local-part: a leading/trailing dot domain edge.
  it('rejects a trailing-dot domain', () => {
    expect(validateEmail('user@domain.')).toBe(false);
  });

  // Minimal valid form pins the positive branch (single char each segment).
  it('accepts a minimal a@b.c form', () => {
    expect(validateEmail('a@b.c')).toBe(true);
  });

  // Kills mutant dropping the trailing `$` anchor (`\.[^\s@]+$` → `\.[^\s@]+`):
  // without the end-anchor, an address with a trailing space after a valid TLD
  // still matches the unanchored regex. The anchored (correct) regex rejects it
  // because `\s` cannot appear in the matched suffix and `$` forbids trailing
  // characters. This distinguishes the two implementations.
  it('rejects an otherwise-valid address with trailing whitespace (anchor present)', () => {
    expect(validateEmail('a@b.co ')).toBe(false);
  });

  // Second anchor-killer: a second @ after a valid-looking address. With the `$`
  // anchor the suffix `[^\s@]+$` cannot contain '@', so the whole string fails;
  // without `$` the regex still matches the leading `a@b.co` substring → true.
  it('rejects a valid address followed by a second @-segment (anchor present)', () => {
    expect(validateEmail('a@b.co@evil')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// getAuthFromRequest — catch-branch logging mutants.
// These mutants live in the error path of getAuthFromRequest (lines 57-62) and
// only surface when we observe the side-effect: the logger call. We spy on
// logger.auth and assert (a) WHICH branch ran and (b) the exact message text.
// This kills: EqualityOperator/Conditional/OptionalChaining on the err.name
// check (l.58), the StringLiteral 'TokenExpiredError' (l.58), both BlockStatement
// removals (l.58 + l.60), the empty-template StringLiteral mutants (l.59 + l.61),
// the ObjectLiteral {} mutant and the err?.message OptionalChaining (l.61), the
// path ConditionalExpression/LogicalOperator/OptionalChaining mutants (l.57),
// and the StringLiteral 'Bearer ' mutant (l.48, by asserting NO log on a
// non-Bearer header that the empty-prefix mutant would let through).
// ---------------------------------------------------------------------------
describe('getAuthFromRequest logging branches (mutation hardening)', () => {
  function reqWithPath(headers: Record<string, string>, path: string): NextRequest {
    return new NextRequest(`http://localhost${path}`, { headers });
  }

  it('logs the TokenExpiredError branch with the expired message + path', async () => {
    const spy = vi.spyOn(logger, 'auth').mockImplementation(() => {});
    const expired = jwt.sign({ userId: 'u', email: 'e@x.de' }, TEST_SECRET, {
      expiresIn: -10,
    });
    const result = await getAuthFromRequest(
      reqWithPath({ Authorization: `Bearer ${expired}` }, '/api/messages'),
    );
    expect(result).toBeNull();
    expect(spy).toHaveBeenCalledTimes(1);
    // Branch + message + interpolated path must all be exact.
    expect(spy).toHaveBeenCalledWith('Token expired → 401 /api/messages');
  });

  it('logs the INVALID branch (not the expired branch) with error meta + path', async () => {
    const spy = vi.spyOn(logger, 'auth').mockImplementation(() => {});
    const result = await getAuthFromRequest(
      reqWithPath({ Authorization: 'Bearer not.a.real.jwt' }, '/api/conversations'),
    );
    expect(result).toBeNull();
    expect(spy).toHaveBeenCalledTimes(1);
    const [message, meta] = spy.mock.calls[0];
    // Kills empty-template StringLiteral (l.61) + path Conditional/Logical mutants:
    expect(message).toBe('Token invalid → 401 /api/conversations');
    // Kills the ObjectLiteral {} mutant and the err?.message OptionalChaining (l.61):
    expect(meta).toBeDefined();
    expect(typeof (meta as any).error).toBe('string');
    expect((meta as any).error.length).toBeGreaterThan(0);
  });

  it('uses the EXPIRED message wording, never the invalid wording, for expired tokens', async () => {
    const spy = vi.spyOn(logger, 'auth').mockImplementation(() => {});
    const expired = jwt.sign({ userId: 'u', email: 'e@x.de' }, TEST_SECRET, {
      expiresIn: -1,
    });
    await getAuthFromRequest(reqWithPath({ Authorization: `Bearer ${expired}` }, '/p'));
    const [message, meta] = spy.mock.calls[0];
    // Kills the EqualityOperator flip (=== → !==) and the if(true)/if(false)
    // conditionals on l.58: expired MUST take the first branch.
    expect(message).toContain('Token expired');
    expect(message).not.toContain('Token invalid');
    // First branch passes NO meta → kills the BlockStatement-swap that would log
    // the invalid branch (which carries { error } meta) for an expired token.
    expect(meta).toBeUndefined();
  });

  it('does NOT log when the Authorization scheme is not Bearer (Bearer-prefix guard)', async () => {
    const spy = vi.spyOn(logger, 'auth').mockImplementation(() => {});
    const token = generateAccessToken({ userId: 'u', email: 'e@x.de' });
    // Correct code returns null BEFORE the try/catch → no log. The
    // startsWith('') mutant (l.48) would enter the try, fail verify and LOG.
    const result = await getAuthFromRequest(reqWithPath({ Authorization: `Basic ${token}` }, '/x'));
    expect(result).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it('falls back to "?" path when nextUrl pathname is unavailable', async () => {
    const spy = vi.spyOn(logger, 'auth').mockImplementation(() => {});
    // Build a request, then strip the pathname so the `|| '?'` fallback fires.
    const req = reqWithPath({ Authorization: 'Bearer garbage.token.here' }, '/real');
    Object.defineProperty(req, 'nextUrl', { value: undefined, configurable: true });
    await getAuthFromRequest(req);
    const [message] = spy.mock.calls[0];
    // Kills the `|| '?'` LogicalOperator/Conditional mutants AND the OptionalChaining
    // mutant (`nextUrl.pathname` would throw a TypeError → no log). The fallback
    // literal '?' must appear verbatim.
    expect(message).toBe('Token invalid → 401 ?');
  });
});
