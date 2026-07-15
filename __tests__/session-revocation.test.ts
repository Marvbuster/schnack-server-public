import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Unit tests for the REAL `assertSessionValid` (Token-Widerruf, Audit #14/#16).
 *
 * The global setup (__tests__/setup.ts) stubs `@/lib/session-guard` to always
 * return `true` so the per-request DB check doesn't leak into every prisma mock.
 * Here we UNMOCK it to exercise the genuine logic, and mock `@/lib/prisma`
 * locally to drive `user.findUnique`.
 */

vi.unmock('@/lib/session-guard');

const { userFindUnique } = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findUnique: userFindUnique },
  },
}));

import { assertSessionValid } from '@/lib/session-guard';

const USER_ID = 'user-1';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('assertSessionValid (Token-Widerruf, Audit #14/#16)', () => {
  it('true for an active, non-deleted user with matching tokenVersion', async () => {
    userFindUnique.mockResolvedValue({ isActive: true, isDeleted: false, tokenVersion: 3 });
    expect(await assertSessionValid(USER_ID, 3)).toBe(true);
    // The check is scoped to the given id and only selects the 3 revocation fields.
    expect(userFindUnique).toHaveBeenCalledWith({
      where: { id: USER_ID },
      select: { isActive: true, isDeleted: true, tokenVersion: true },
    });
  });

  it('false when the token version is stale (mismatch → revoked)', async () => {
    userFindUnique.mockResolvedValue({ isActive: true, isDeleted: false, tokenVersion: 4 });
    expect(await assertSessionValid(USER_ID, 3)).toBe(false);
  });

  it('false when the account is deactivated (isActive:false)', async () => {
    userFindUnique.mockResolvedValue({ isActive: false, isDeleted: false, tokenVersion: 0 });
    expect(await assertSessionValid(USER_ID, 0)).toBe(false);
  });

  it('false when the account is deleted (isDeleted:true)', async () => {
    userFindUnique.mockResolvedValue({ isActive: true, isDeleted: true, tokenVersion: 0 });
    expect(await assertSessionValid(USER_ID, 0)).toBe(false);
  });

  it('false when the user does not exist (findUnique → null)', async () => {
    userFindUnique.mockResolvedValue(null);
    expect(await assertSessionValid(USER_ID, 0)).toBe(false);
  });

  it('true for a legacy token without a version (undefined ?? 0) against DB version 0', async () => {
    userFindUnique.mockResolvedValue({ isActive: true, isDeleted: false, tokenVersion: 0 });
    expect(await assertSessionValid(USER_ID, undefined)).toBe(true);
  });

  it('false for a legacy token (undefined → 0) once the DB version has been bumped', async () => {
    userFindUnique.mockResolvedValue({ isActive: true, isDeleted: false, tokenVersion: 1 });
    expect(await assertSessionValid(USER_ID, undefined)).toBe(false);
  });
});
