import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
} from 'vitest';

/**
 * Unit tests for `lib/presence.ts` → `cleanupStaleOnlineStatus`.
 *
 * Pure unit test: `@/lib/prisma` is fully mocked (no DB, no server), and
 * `Date.now()` is pinned with fake timers so the 5-minute staleness threshold
 * is deterministic.
 *
 * Source under test (lib/presence.ts):
 *   const STALE_THRESHOLD_MS = 5 * 60 * 1000;
 *   const threshold = new Date(Date.now() - STALE_THRESHOLD_MS);
 *   await prisma.user.updateMany({
 *     where: { isOnline: true, lastSeen: { lt: threshold } },
 *     data: { isOnline: false },
 *   });
 */

// MARK: - prisma mock (hoisted)

const updateManyMock = vi.fn();

vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: {
      updateMany: (...args: unknown[]) => updateManyMock(...args),
    },
  },
}));

// Import AFTER the mock is registered (mocks are hoisted, but keep intent clear).
import { cleanupStaleOnlineStatus } from '@/lib/presence';

const FIVE_MIN_MS = 5 * 60 * 1000;
// Fixed wall-clock instant for deterministic threshold math.
const NOW = new Date('2026-06-24T12:00:00.000Z');

function lastUpdateManyArg() {
  expect(updateManyMock).toHaveBeenCalledTimes(1);
  return updateManyMock.mock.calls[0][0] as {
    where: { isOnline: boolean; lastSeen: { lt: Date } };
    data: { isOnline: boolean };
  };
}

describe('lib/presence — cleanupStaleOnlineStatus', () => {
  beforeEach(() => {
    updateManyMock.mockReset();
    updateManyMock.mockResolvedValue({ count: 0 });
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // MARK: - Happy path / Prisma call shape

  it('calls prisma.user.updateMany exactly once', async () => {
    await cleanupStaleOnlineStatus();
    expect(updateManyMock).toHaveBeenCalledTimes(1);
  });

  it('returns void (resolves undefined)', async () => {
    const result = await cleanupStaleOnlineStatus();
    expect(result).toBeUndefined();
  });

  it('only ever targets online users (where.isOnline === true)', async () => {
    await cleanupStaleOnlineStatus();
    const arg = lastUpdateManyArg();
    expect(arg.where.isOnline).toBe(true);
  });

  it('sets users offline (data.isOnline === false)', async () => {
    await cleanupStaleOnlineStatus();
    const arg = lastUpdateManyArg();
    expect(arg.data).toEqual({ isOnline: false });
  });

  it('only mutates isOnline — no other fields touched (mass-assignment safe)', async () => {
    await cleanupStaleOnlineStatus();
    const arg = lastUpdateManyArg();
    expect(Object.keys(arg.data)).toEqual(['isOnline']);
  });

  it('where filter has exactly the two expected keys (isOnline + lastSeen)', async () => {
    await cleanupStaleOnlineStatus();
    const arg = lastUpdateManyArg();
    expect(Object.keys(arg.where).sort()).toEqual(['isOnline', 'lastSeen']);
  });

  // MARK: - Threshold computation (5-min)

  it('computes threshold as now - 5 minutes', async () => {
    await cleanupStaleOnlineStatus();
    const arg = lastUpdateManyArg();
    expect(arg.where.lastSeen.lt).toBeInstanceOf(Date);
    expect(arg.where.lastSeen.lt.getTime()).toBe(NOW.getTime() - FIVE_MIN_MS);
  });

  it('uses 5 * 60 * 1000 ms exactly (300_000)', async () => {
    await cleanupStaleOnlineStatus();
    const arg = lastUpdateManyArg();
    const deltaMs = NOW.getTime() - arg.where.lastSeen.lt.getTime();
    expect(deltaMs).toBe(300_000);
  });

  it('threshold tracks the (faked) current time', async () => {
    const shifted = new Date('2026-01-01T00:00:00.000Z');
    vi.setSystemTime(shifted);
    await cleanupStaleOnlineStatus();
    const arg = lastUpdateManyArg();
    expect(arg.where.lastSeen.lt.getTime()).toBe(shifted.getTime() - FIVE_MIN_MS);
  });

  // MARK: - Boundary: lt vs lte

  it('uses strict less-than (`lt`), NOT `lte` — boundary operator pinning', async () => {
    await cleanupStaleOnlineStatus();
    const arg = lastUpdateManyArg();
    expect(arg.where.lastSeen).toHaveProperty('lt');
    // Pin: must be `lt`, not `lte` / `gt` / `gte`. A user whose lastSeen equals
    // the threshold (exactly 5 min ago) is NOT matched by `lt`.
    expect(arg.where.lastSeen).not.toHaveProperty('lte');
    expect(arg.where.lastSeen).not.toHaveProperty('gt');
    expect(arg.where.lastSeen).not.toHaveProperty('gte');
  });

  it('lastSeen filter key is exactly `lt`', async () => {
    await cleanupStaleOnlineStatus();
    const arg = lastUpdateManyArg();
    expect(Object.keys(arg.where.lastSeen)).toEqual(['lt']);
  });

  it('boundary semantics: a user EXACTLY 5 min stale falls on the cutoff (lt excludes equal)', async () => {
    await cleanupStaleOnlineStatus();
    const arg = lastUpdateManyArg();
    const cutoff = arg.where.lastSeen.lt.getTime();
    const exactlyFiveMinAgo = NOW.getTime() - FIVE_MIN_MS;
    const sixMinAgo = NOW.getTime() - 6 * 60 * 1000;
    const fourMinAgo = NOW.getTime() - 4 * 60 * 1000;

    // `lt` => strictly older than cutoff is matched, equal/newer is not.
    expect(sixMinAgo < cutoff).toBe(true); // matched (stale)
    expect(exactlyFiveMinAgo < cutoff).toBe(false); // NOT matched (on boundary)
    expect(fourMinAgo < cutoff).toBe(false); // NOT matched (recent)
  });

  // MARK: - No tenant/id leak — scope is staleness, not a passed-in id

  it('does not filter by any user id (cleanup is global by staleness, not IDOR-scoped)', async () => {
    await cleanupStaleOnlineStatus();
    const arg = lastUpdateManyArg();
    expect(arg.where).not.toHaveProperty('id');
    expect(arg.where).not.toHaveProperty('userId');
  });

  it('passes no select/include — cannot leak user fields back to caller', async () => {
    await cleanupStaleOnlineStatus();
    const arg = lastUpdateManyArg() as Record<string, unknown>;
    expect(arg).not.toHaveProperty('select');
    expect(arg).not.toHaveProperty('include');
  });

  // MARK: - Error propagation

  it('propagates a rejecting prisma call (no swallowing)', async () => {
    const dbErr = new Error('db down');
    updateManyMock.mockRejectedValueOnce(dbErr);
    await expect(cleanupStaleOnlineStatus()).rejects.toThrow('db down');
  });

  // MARK: - Idempotency / repeated invocation

  it('re-reads Date.now() on every call (fresh threshold per invocation)', async () => {
    await cleanupStaleOnlineStatus();
    const first = (updateManyMock.mock.calls[0][0] as any).where.lastSeen.lt.getTime();

    // Advance 10 minutes of fake time.
    vi.advanceTimersByTime(10 * 60 * 1000);

    await cleanupStaleOnlineStatus();
    const second = (updateManyMock.mock.calls[1][0] as any).where.lastSeen.lt.getTime();

    expect(updateManyMock).toHaveBeenCalledTimes(2);
    expect(second - first).toBe(10 * 60 * 1000);
  });
});
