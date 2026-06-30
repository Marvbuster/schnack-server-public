import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import { log, logger, setUserName } from '@/lib/logger';

/**
 * Pure unit tests for `lib/logger.ts`.
 *
 * The module is side-effect-free except for `console.log`, so we spy on it and
 * assert the exact emitted strings (including raw ANSI escape codes). All the
 * timestamp-dependent output is pinned with fake timers so the assertions are
 * deterministic.
 *
 * No prisma / auth / IO is touched here, so nothing needs mocking beyond
 * `console.log` and the system clock.
 */

// Raw ANSI codes copied from lib/logger.ts — keeping them literal here means a
// mutation to the source palette (e.g. swapping a colour) breaks these tests.
const C = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
} as const;

// A fixed instant. toISOString() → 2026-06-24T13:45:06.789Z
// log() takes .slice(11, 23) → "13:45:06.789"
const FIXED_DATE = new Date('2026-06-24T13:45:06.789Z');
const TS = '13:45:06.789';

/** Build the `prefix` exactly the way log() does for a given level/colour. */
function prefix(level: string, color: string): string {
  return `${C.dim}${TS}${C.reset} ${color}[${level}]${C.reset}`;
}

let spy: MockInstance<typeof console.log>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(FIXED_DATE);
  spy = vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  spy.mockRestore();
  vi.useRealTimers();
});

describe('log() — prefix, timestamp, level→colour', () => {
  it('formats the timestamp via toISOString().slice(11,23) (HH:MM:SS.mmm)', () => {
    log('AUTH', 'hello');
    expect(spy).toHaveBeenCalledTimes(1);
    const line = spy.mock.calls[0][0] as string;
    // The dim-wrapped timestamp is exactly slice(11,23) of the ISO string.
    expect(line).toContain(`${C.dim}${TS}${C.reset} `);
  });

  it('no-meta branch: emits "<prefix> <message>" and nothing else', () => {
    log('MSG', 'plain message');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0]).toBe(`${prefix('MSG', C.blue)} plain message`);
    // Exactly one argument to console.log (no trailing meta arg).
    expect(spy.mock.calls[0]).toHaveLength(1);
  });

  // Each level must map to its dedicated colour and bracketed prefix.
  it.each([
    ['AUTH', C.green],
    ['SOCKET', C.cyan],
    ['CRYPTO', C.magenta],
    ['PUSH', C.yellow],
    ['MSG', C.blue],
    ['ERROR', C.red],
  ] as const)('level %s uses its colour and [%s] prefix', (level, color) => {
    log(level, 'x');
    expect(spy.mock.calls[0][0]).toBe(`${prefix(level, color)} x`);
  });
});

describe('log() — meta serialization', () => {
  it('serializes string values verbatim (no quotes added)', () => {
    log('AUTH', 'login', { email: 'a@b.de' });
    expect(spy.mock.calls[0][0]).toBe(
      `${prefix('AUTH', C.green)} login ${C.dim}email=a@b.de${C.reset}`,
    );
  });

  it('JSON.stringifies non-string values (numbers/booleans/null/objects/arrays)', () => {
    log('MSG', 'm', {
      n: 42,
      b: true,
      z: null,
      obj: { a: 1 },
      arr: [1, 2],
    });
    const metaStr = 'n=42 b=true z=null obj={"a":1} arr=[1,2]';
    expect(spy.mock.calls[0][0]).toBe(
      `${prefix('MSG', C.blue)} m ${C.dim}${metaStr}${C.reset}`,
    );
  });

  it('joins multiple entries with a single space and preserves insertion order', () => {
    log('SOCKET', 'evt', { first: 'one', second: 2, third: 'three' });
    expect(spy.mock.calls[0][0]).toBe(
      `${prefix('SOCKET', C.cyan)} evt ${C.dim}first=one second=2 third=three${C.reset}`,
    );
  });

  it('empty meta object takes the no-meta branch (no trailing dim segment)', () => {
    // An empty `{}` has no entries, so the meta branch is skipped and the line
    // is just "<message>" — no extra space or empty dim block.
    log('AUTH', 'msg', {});
    expect(spy.mock.calls[0][0]).toBe(`${prefix('AUTH', C.green)} msg`);
  });

  it('undefined meta takes the no-meta branch (falsy short-circuit)', () => {
    log('AUTH', 'msg', undefined);
    expect(spy.mock.calls[0][0]).toBe(`${prefix('AUTH', C.green)} msg`);
  });

  it('does not leak secret values — it logs exactly what the caller passes (no redaction)', () => {
    // The logger performs no redaction; callers are responsible for not passing
    // secrets. We pin that a string value is emitted verbatim so a future
    // redaction change is caught, and confirm no extra/hidden output.
    log('AUTH', 'token issued', { token: 'super-secret-value' });
    const line = spy.mock.calls[0][0] as string;
    expect(line).toContain('token=super-secret-value');
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe('logger convenience methods route to the correct level', () => {
  it.each([
    ['auth', 'AUTH', C.green],
    ['socket', 'SOCKET', C.cyan],
    ['crypto', 'CRYPTO', C.magenta],
    ['push', 'PUSH', C.yellow],
    ['msg', 'MSG', C.blue],
    ['error', 'ERROR', C.red],
  ] as const)('logger.%s → [%s] with %s', (method, level, color) => {
    (logger[method] as (msg: string, meta?: Record<string, unknown>) => void)(
      'hi',
    );
    expect(spy.mock.calls[0][0]).toBe(`${prefix(level, color)} hi`);
  });

  it('logger.error forwards meta through to the ERROR-coloured line', () => {
    logger.error('boom', { code: 500 });
    expect(spy.mock.calls[0][0]).toBe(
      `${prefix('ERROR', C.red)} boom ${C.dim}code=500${C.reset}`,
    );
  });
});

describe('userName() / setUserName() — slice(0,8) shortening + name cache', () => {
  const LONG_ID = 'abcdefghijklmnopqrstuvwxyz'; // 26 chars
  const SHORT8 = 'abcdefgh'; // slice(0, 8)

  it('uncached id returns only the first 8 chars (slice(0,8))', () => {
    // A fresh, never-registered id.
    const id = 'zzzzzzzzzz9999';
    expect(logger.userName(id)).toBe(id.slice(0, 8));
    expect(logger.userName(id)).toBe('zzzzzzzz');
  });

  it('cached id returns "name (first8)" using the shortened id', () => {
    setUserName(LONG_ID, 'Robin');
    expect(logger.userName(LONG_ID)).toBe(`Robin (${SHORT8})`);
  });

  it('setUserName exported standalone and logger.setUserName mutate the same cache', () => {
    const id = 'standalone-id-123456';
    logger.setUserName(id, 'Anna');
    expect(logger.userName(id)).toBe(`Anna (${id.slice(0, 8)})`);
  });

  it('an id shorter than 8 chars is returned in full (slice never overshoots)', () => {
    expect(logger.userName('abc')).toBe('abc');
    setUserName('abc', 'Max');
    expect(logger.userName('abc')).toBe('Max (abc)');
  });

  it('re-registering an id overwrites the cached name', () => {
    const id = 'overwrite-me-000000';
    setUserName(id, 'First');
    expect(logger.userName(id)).toBe(`First (${id.slice(0, 8)})`);
    setUserName(id, 'Second');
    expect(logger.userName(id)).toBe(`Second (${id.slice(0, 8)})`);
  });

  it('empty cached name is treated as cached → " (first8)"', () => {
    // A registered empty-string name is a real cache entry (undefined-check),
    // so it renders as " (first8)" rather than falling back to the bare id.
    const id = 'empty-name-id-7777';
    setUserName(id, '');
    expect(logger.userName(id)).toBe(` (${id.slice(0, 8)})`);
  });
});
