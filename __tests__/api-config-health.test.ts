import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  vi,
} from 'vitest';
import { API_VERSION, MIN_CLIENT_VERSION } from '@/lib/version';

/**
 * Pure **unit** tests for the two unauthenticated discovery/ops endpoints:
 *
 *  - `GET /api/config`  (app/api/config/route.ts)
 *      Returns API_VERSION/MIN_CLIENT_VERSION plus media limits read from
 *      `process.env` **at module-evaluation time**. To exercise the env-var
 *      branches (and the `parseInt(... || default)` fallbacks) we mutate
 *      `process.env`, `vi.resetModules()`, then dynamic-`import()` the route so
 *      the top-level consts re-evaluate. The bare `import` of the route at the
 *      top of a test would freeze the defaults forever.
 *
 *  - `GET /api/health` (app/api/health/route.ts)
 *      Runs `prisma.$queryRaw\`SELECT 1\`` and maps success → 200/'ok'/db:true,
 *      any throw → 503/'degraded'/db:false. `@/lib/prisma` is fully mocked so no
 *      real DB / docker is required.
 *
 * Neither endpoint touches auth, S3, sockets, or user data — these are the
 * lowest-risk routes, but they are also the deploy healthcheck + the version
 * gate's discovery surface, so behaviour (status codes + exact field names) is
 * pinned hard against mutation.
 */

// MARK: - prisma mock (health route)
//
// $queryRaw is a tagged-template fn; the route never inspects the result, only
// whether it resolves or throws. We swap the implementation per-test.
const queryRawMock = vi.fn();

vi.mock('@/lib/prisma', () => ({
  prisma: {
    $queryRaw: (...args: unknown[]) => queryRawMock(...args),
  },
}));

// MARK: - /api/config -------------------------------------------------------

describe('GET /api/config', () => {
  // Snapshot + restore the env keys the route reads, so mutating them in one
  // test never bleeds into another.
  const ENV_KEYS = [
    'IMAGE_TTL_DAYS',
    'VIDEO_TTL_DAYS',
    'MAX_VIDEO_DURATION',
    'MAX_FILE_SIZE',
    'MAX_VIDEO_SIZE',
  ] as const;

  let savedEnv: Record<string, string | undefined>;

  beforeEach(() => {
    savedEnv = {};
    for (const k of ENV_KEYS) {
      savedEnv[k] = process.env[k];
      // Start each test from a clean slate (defaults) unless overridden.
      delete process.env[k];
    }
    vi.resetModules();
  });

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    vi.resetModules();
  });

  async function loadConfigGET() {
    vi.resetModules();
    const mod = await import('@/app/api/config/route');
    return mod.GET;
  }

  it('returns 200 with the data envelope', async () => {
    const GET = await loadConfigGET();
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveProperty('data');
    expect(typeof body.data).toBe('object');
  });

  it('surfaces API_VERSION and MIN_CLIENT_VERSION from @/lib/version', async () => {
    const GET = await loadConfigGET();
    const body = await (await GET()).json();
    expect(body.data.apiVersion).toBe(API_VERSION);
    expect(body.data.minClientVersion).toBe(MIN_CLIENT_VERSION);
  });

  it('uses the documented default media limits when no env vars are set', async () => {
    // All ENV_KEYS deleted in beforeEach → defaults must apply.
    const GET = await loadConfigGET();
    const body = await (await GET()).json();
    expect(body.data.imageTTLDays).toBe(30);
    expect(body.data.videoTTLDays).toBe(14);
    expect(body.data.maxVideoDuration).toBe(180);
    expect(body.data.maxFileSize).toBe(52428800);
    expect(body.data.maxVideoSize).toBe(104857600);
  });

  it('the numeric limits are real numbers, not strings (parseInt applied)', async () => {
    const GET = await loadConfigGET();
    const body = await (await GET()).json();
    for (const k of [
      'imageTTLDays',
      'videoTTLDays',
      'maxVideoDuration',
      'maxFileSize',
      'maxVideoSize',
    ] as const) {
      expect(typeof body.data[k]).toBe('number');
    }
  });

  it('honours env-var overrides (re-evaluated via resetModules + dynamic import)', async () => {
    process.env.IMAGE_TTL_DAYS = '7';
    process.env.VIDEO_TTL_DAYS = '3';
    process.env.MAX_VIDEO_DURATION = '60';
    process.env.MAX_FILE_SIZE = '12345';
    process.env.MAX_VIDEO_SIZE = '67890';

    const GET = await loadConfigGET();
    const body = await (await GET()).json();

    expect(body.data.imageTTLDays).toBe(7);
    expect(body.data.videoTTLDays).toBe(3);
    expect(body.data.maxVideoDuration).toBe(60);
    expect(body.data.maxFileSize).toBe(12345);
    expect(body.data.maxVideoSize).toBe(67890);
  });

  it('each override maps to its OWN field (no swapped-key mutants)', async () => {
    // Distinct values per key so a transposition (e.g. imageTTL ⇄ videoTTL)
    // would be caught.
    process.env.IMAGE_TTL_DAYS = '111';
    process.env.VIDEO_TTL_DAYS = '222';
    process.env.MAX_VIDEO_DURATION = '333';
    process.env.MAX_FILE_SIZE = '444';
    process.env.MAX_VIDEO_SIZE = '555';

    const GET = await loadConfigGET();
    const body = await (await GET()).json();

    expect(body.data).toMatchObject({
      imageTTLDays: 111,
      videoTTLDays: 222,
      maxVideoDuration: 333,
      maxFileSize: 444,
      maxVideoSize: 555,
    });
  });

  it('parseInt parses the leading integer of a non-numeric env value', async () => {
    // parseInt('30abc') === 30 — pins parseInt (not Number()).
    process.env.IMAGE_TTL_DAYS = '30abc';
    const GET = await loadConfigGET();
    const body = await (await GET()).json();
    expect(body.data.imageTTLDays).toBe(30);
  });

  it('the response is a pure config envelope and leaks no secrets', async () => {
    const GET = await loadConfigGET();
    const body = await (await GET()).json();
    const blob = JSON.stringify(body).toLowerCase();
    for (const secret of [
      'password',
      'passwordhash',
      'jwt_secret',
      'private',
      'token',
      'secret',
    ]) {
      expect(blob).not.toContain(secret);
    }
    // Only the seven documented config keys are exposed — nothing else.
    expect(Object.keys(body.data).sort()).toEqual(
      [
        'apiVersion',
        'imageTTLDays',
        'maxFileSize',
        'maxVideoDuration',
        'maxVideoSize',
        'minClientVersion',
        'videoTTLDays',
      ].sort(),
    );
    // No top-level error/leak fields.
    expect(Object.keys(body)).toEqual(['data']);
  });
});

// MARK: - /api/health -------------------------------------------------------

describe('GET /api/health', () => {
  // Deterministic timestamp so the ISO string assertion is stable.
  const FIXED = new Date('2026-06-24T12:00:00.000Z');

  beforeEach(() => {
    queryRawMock.mockReset();
    vi.useFakeTimers();
    vi.setSystemTime(FIXED);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function loadHealthGET() {
    const mod = await import('@/app/api/health/route');
    return mod.GET;
  }

  it('healthy DB → 200 / status "ok" / db:true', async () => {
    queryRawMock.mockResolvedValueOnce([{ '?column?': 1 }]);
    const GET = await loadHealthGET();
    const res = await GET();

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe('ok');
    expect(body.db).toBe(true);
  });

  it('healthy response carries version, minClientVersion and a timestamp', async () => {
    queryRawMock.mockResolvedValueOnce(1);
    const GET = await loadHealthGET();
    const body = await (await GET()).json();

    expect(body.version).toBe(API_VERSION);
    expect(body.minClientVersion).toBe(MIN_CLIENT_VERSION);
    expect(body.timestamp).toBe(FIXED.toISOString());
  });

  it('actually runs the SELECT 1 probe (prisma.$queryRaw called once)', async () => {
    queryRawMock.mockResolvedValueOnce(1);
    const GET = await loadHealthGET();
    await GET();
    expect(queryRawMock).toHaveBeenCalledTimes(1);
  });

  it('DB failure → 503 / status "degraded" / db:false (error swallowed)', async () => {
    queryRawMock.mockRejectedValueOnce(new Error('connection refused'));
    const GET = await loadHealthGET();
    const res = await GET();

    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.status).toBe('degraded');
    expect(body.db).toBe(false);
  });

  it('degraded response still includes version + minClientVersion + timestamp', async () => {
    queryRawMock.mockRejectedValueOnce(new Error('boom'));
    const GET = await loadHealthGET();
    const body = await (await GET()).json();

    expect(body.version).toBe(API_VERSION);
    expect(body.minClientVersion).toBe(MIN_CLIENT_VERSION);
    expect(body.timestamp).toBe(FIXED.toISOString());
  });

  it('does NOT leak the underlying DB error message to clients', async () => {
    // The catch is empty (`catch {}`) — the secret-ish connection string / error
    // text must never reach the response body.
    queryRawMock.mockRejectedValueOnce(
      new Error('postgres://user:s3cr3t@db:5432 connection refused'),
    );
    const GET = await loadHealthGET();
    const body = await (await GET()).json();

    const blob = JSON.stringify(body).toLowerCase();
    expect(blob).not.toContain('s3cr3t');
    expect(blob).not.toContain('postgres://');
    expect(blob).not.toContain('connection refused');
    expect(body).not.toHaveProperty('error');
  });

  it('only the documented health fields are present (no extra leakage)', async () => {
    queryRawMock.mockResolvedValueOnce(1);
    const GET = await loadHealthGET();
    const body = await (await GET()).json();
    expect(Object.keys(body).sort()).toEqual(
      ['db', 'minClientVersion', 'status', 'timestamp', 'version'].sort(),
    );
  });

  it('status string and HTTP code stay coupled (ok⇔200, degraded⇔503)', async () => {
    // Run both branches back-to-back to pin the status/code mapping pair, so a
    // mutant that swaps the codes or the strings is caught.
    queryRawMock.mockResolvedValueOnce(1);
    let res = await (await loadHealthGET())();
    expect([res.status, (await res.json()).status]).toEqual([200, 'ok']);

    queryRawMock.mockRejectedValueOnce(new Error('x'));
    res = await (await loadHealthGET())();
    expect([res.status, (await res.json()).status]).toEqual([503, 'degraded']);
  });
});
