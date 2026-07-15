import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  makeRequest,
  authedRequest,
  MALFORMED_BODY,
  params,
} from './helpers/request';

/**
 * Pure UNIT tests for the /api/keys/* route handlers.
 *
 * No live server, no DB, no S3, no localhost fetch. `@/lib/prisma` is mocked;
 * the real `@/lib/auth` (JWT) signs/verifies tokens against the JWT_SECRET that
 * vitest.config.ts injects, so auth behaves like production.
 *
 * Covered routes:
 *  - GET  /api/keys/bundle/[userId]         (X3DH bundle fetch — does NOT consume OTPK)
 *  - POST /api/keys/bundle/[userId]/claim   (X3DH handshake init — atomic FIFO OTPK consume)
 *  - POST /api/keys/bundle                  (upload PreKeyBundle + identitySigningKey + OTPKs)
 *  - POST/GET /api/keys/backup              (encrypted identity-key backup)
 *  - GET  /api/keys/count                   (remaining unused OTPK count)
 *  - POST /api/keys/replenish               (replenish OTPKs)
 *
 * X3DH contract (specs/x3dh.md): GET /bundle is a pure idempotent lookup that
 * returns identitySigningKey and never burns an OTPK (fixes C6). OTPK consumption
 * is isolated in POST /bundle/[userId]/claim. Legacy bundles (identitySigningKey == "")
 * are served verbatim for backward compatibility.
 */

// MARK: - Prisma mock

const prismaMock = vi.hoisted(() => ({
  preKeyBundle: {
    findUnique: vi.fn(),
    upsert: vi.fn(),
  },
  oneTimePreKey: {
    findFirst: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
    createMany: vi.fn(),
    deleteMany: vi.fn(),
    count: vi.fn(),
  },
  keyBackup: {
    findUnique: vi.fn(),
    upsert: vi.fn(),
  },
}));

vi.mock('@/lib/prisma', () => ({
  prisma: prismaMock,
}));

// Silence the crypto logger (it formats KEY CHANGED / new-upload lines).
vi.mock('@/lib/logger', () => ({
  logger: {
    crypto: vi.fn(),
    auth: vi.fn(),
    userName: (id: string) => id,
  },
  log: vi.fn(),
  setUserName: vi.fn(),
}));

// Import handlers AFTER mocks are registered.
import { GET as bundleGet } from '@/app/api/keys/bundle/[userId]/route';
import { POST as claimPost } from '@/app/api/keys/bundle/[userId]/claim/route';
import { POST as bundlePost } from '@/app/api/keys/bundle/route';
import { POST as backupPost, GET as backupGet } from '@/app/api/keys/backup/route';
import { GET as countGet } from '@/app/api/keys/count/route';
import { POST as replenishPost } from '@/app/api/keys/replenish/route';

const USER = 'user-alice';
const OTHER = 'user-bob';

beforeEach(() => {
  vi.clearAllMocks();
});

// Helper: assert a parsed JSON body never leaks a private/secret field.
function assertNoSecretLeak(obj: unknown) {
  const json = JSON.stringify(obj);
  expect(json).not.toMatch(/passwordHash/i);
  expect(json).not.toMatch(/"password"/i);
  expect(json).not.toMatch(/privateKey/i);
  expect(json).not.toMatch(/private_key/i);
}

// MARK: - GET /api/keys/bundle/[userId]

describe('GET /api/keys/bundle/[userId]', () => {
  it('401 when no auth token is provided', async () => {
    const res = await bundleGet(
      makeRequest(`/api/keys/bundle/${OTHER}`),
      params({ userId: OTHER }),
    );
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe('AUTH_UNAUTHORIZED');
    expect(prismaMock.preKeyBundle.findUnique).not.toHaveBeenCalled();
  });

  it('404 with exact German message when no bundle exists', async () => {
    prismaMock.preKeyBundle.findUnique.mockResolvedValue(null);
    const res = await bundleGet(
      authedRequest(`/api/keys/bundle/${OTHER}`, USER),
      params({ userId: OTHER }),
    );
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('KEYS_BUNDLE_NOT_FOUND');
  });

  it('happy path: returns public bundle incl. identitySigningKey and NEVER consumes an OTPK (C6 regression)', async () => {
    prismaMock.preKeyBundle.findUnique.mockResolvedValue({
      userId: OTHER,
      identityKey: 'idk',
      identitySigningKey: 'ed25519-pub',
      signedPreKey: 'spk',
      signedPreKeyId: 7,
      signedPreKeySig: 'sig',
    });

    const res = await bundleGet(
      authedRequest(`/api/keys/bundle/${OTHER}`, USER),
      params({ userId: OTHER }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual({
      userId: OTHER,
      identityKey: 'idk',
      identitySigningKey: 'ed25519-pub',
      signedPreKey: 'spk',
      signedPreKeyId: 7,
      signedPreKeySig: 'sig',
    });
    // C6: no OTPK field anymore, and zero OTPK access on a plain lookup.
    expect(body.data.oneTimePreKey).toBeUndefined();
    expect(prismaMock.oneTimePreKey.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.oneTimePreKey.update).not.toHaveBeenCalled();
    expect(prismaMock.oneTimePreKey.updateMany).not.toHaveBeenCalled();
    assertNoSecretLeak(body);
  });

  it('LEGACY bundle (identitySigningKey == "") is served verbatim for backward compat', async () => {
    prismaMock.preKeyBundle.findUnique.mockResolvedValue({
      userId: OTHER,
      identityKey: 'idk',
      identitySigningKey: '', // Pre-X3DH bundle
      signedPreKey: 'spk',
      signedPreKeyId: 1,
      signedPreKeySig: 'sig',
    });

    const res = await bundleGet(
      authedRequest(`/api/keys/bundle/${OTHER}`, USER),
      params({ userId: OTHER }),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.identitySigningKey).toBe('');
    expect(prismaMock.oneTimePreKey.findFirst).not.toHaveBeenCalled();
  });

  it('BOUNDARY: signedPreKeyId === 0 is returned verbatim (not dropped)', async () => {
    prismaMock.preKeyBundle.findUnique.mockResolvedValue({
      userId: OTHER,
      identityKey: 'idk',
      identitySigningKey: 'ed25519-pub',
      signedPreKey: 'spk',
      signedPreKeyId: 0,
      signedPreKeySig: 'sig',
    });

    const res = await bundleGet(
      authedRequest(`/api/keys/bundle/${OTHER}`, USER),
      params({ userId: OTHER }),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.signedPreKeyId).toBe(0);
  });

  it('500 with generic message when DB lookup throws (no leak)', async () => {
    prismaMock.preKeyBundle.findUnique.mockRejectedValue(new Error('db down'));
    const res = await bundleGet(
      authedRequest(`/api/keys/bundle/${OTHER}`, USER),
      params({ userId: OTHER }),
    );
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.code).toBe('SRV_INTERNAL');
    expect(JSON.stringify(body)).not.toContain('db down');
  });
});

// MARK: - POST /api/keys/bundle/[userId]/claim

describe('POST /api/keys/bundle/[userId]/claim', () => {
  const BUNDLE = {
    userId: OTHER,
    identityKey: 'idk',
    identitySigningKey: 'ed25519-pub',
    signedPreKey: 'spk',
    signedPreKeyId: 7,
    signedPreKeySig: 'sig',
  };

  it('401 when no auth token is provided (no DB access)', async () => {
    const res = await claimPost(
      makeRequest(`/api/keys/bundle/${OTHER}/claim`, { method: 'POST', body: {} }),
      params({ userId: OTHER }),
    );
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe('AUTH_UNAUTHORIZED');
    expect(prismaMock.preKeyBundle.findUnique).not.toHaveBeenCalled();
  });

  it('404 when no bundle exists for target user', async () => {
    prismaMock.preKeyBundle.findUnique.mockResolvedValue(null);
    const res = await claimPost(
      authedRequest(`/api/keys/bundle/${OTHER}/claim`, USER, { method: 'POST', body: {} }),
      params({ userId: OTHER }),
    );
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('KEYS_BUNDLE_NOT_FOUND');
    expect(prismaMock.oneTimePreKey.findFirst).not.toHaveBeenCalled();
  });

  it('happy path: consumes exactly ONE OTPK atomically (FIFO) and returns it', async () => {
    prismaMock.preKeyBundle.findUnique.mockResolvedValue(BUNDLE);
    prismaMock.oneTimePreKey.findFirst.mockResolvedValue({
      id: 'otpk-1',
      keyId: 42,
      publicKey: 'otpk-pub',
    });
    prismaMock.oneTimePreKey.updateMany.mockResolvedValue({ count: 1 });

    const res = await claimPost(
      authedRequest(`/api/keys/bundle/${OTHER}/claim`, USER, { method: 'POST', body: {} }),
      params({ userId: OTHER }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual({
      userId: OTHER,
      identityKey: 'idk',
      identitySigningKey: 'ed25519-pub',
      signedPreKey: 'spk',
      signedPreKeyId: 7,
      signedPreKeySig: 'sig',
      oneTimePreKey: { keyId: 42, publicKey: 'otpk-pub' },
    });

    // FIFO, scoped to the TARGET user (tenant scope).
    expect(prismaMock.oneTimePreKey.findFirst).toHaveBeenCalledWith({
      where: { userId: OTHER, isUsed: false },
      orderBy: { createdAt: 'asc' },
    });
    // Atomic mark: updateMany guarded by isUsed:false on the chosen row id.
    expect(prismaMock.oneTimePreKey.updateMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.oneTimePreKey.updateMany).toHaveBeenCalledWith({
      where: { id: 'otpk-1', isUsed: false },
      data: { isUsed: true },
    });
    // Never leak the row's primary id.
    expect(JSON.stringify(body)).not.toContain('otpk-1');
    assertNoSecretLeak(body);
  });

  it('empty pool: returns oneTimePreKey: null (3-DH fallback), no update call', async () => {
    prismaMock.preKeyBundle.findUnique.mockResolvedValue(BUNDLE);
    prismaMock.oneTimePreKey.findFirst.mockResolvedValue(null);

    const res = await claimPost(
      authedRequest(`/api/keys/bundle/${OTHER}/claim`, USER, { method: 'POST', body: {} }),
      params({ userId: OTHER }),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.oneTimePreKey).toBeNull();
    expect(prismaMock.oneTimePreKey.updateMany).not.toHaveBeenCalled();
  });

  it('lost race on chosen OTPK: retries the next unused one once', async () => {
    prismaMock.preKeyBundle.findUnique.mockResolvedValue(BUNDLE);
    prismaMock.oneTimePreKey.findFirst
      .mockResolvedValueOnce({ id: 'otpk-1', keyId: 42, publicKey: 'pub-1' })
      .mockResolvedValueOnce({ id: 'otpk-2', keyId: 43, publicKey: 'pub-2' });
    prismaMock.oneTimePreKey.updateMany
      .mockResolvedValueOnce({ count: 0 }) // someone else burned otpk-1
      .mockResolvedValueOnce({ count: 1 }); // we win otpk-2

    const res = await claimPost(
      authedRequest(`/api/keys/bundle/${OTHER}/claim`, USER, { method: 'POST', body: {} }),
      params({ userId: OTHER }),
    );
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.oneTimePreKey).toEqual({ keyId: 43, publicKey: 'pub-2' });
    expect(prismaMock.oneTimePreKey.updateMany).toHaveBeenCalledTimes(2);
  });

  it('500 with generic message when DB throws (no leak)', async () => {
    prismaMock.preKeyBundle.findUnique.mockRejectedValue(new Error('db down'));
    const res = await claimPost(
      authedRequest(`/api/keys/bundle/${OTHER}/claim`, USER, { method: 'POST', body: {} }),
      params({ userId: OTHER }),
    );
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.code).toBe('SRV_INTERNAL');
    expect(JSON.stringify(body)).not.toContain('db down');
  });
});

// MARK: - POST /api/keys/bundle

describe('POST /api/keys/bundle', () => {
  const validBody = {
    identityKey: 'idk',
    identitySigningKey: 'ed25519-pub',
    signedPreKey: 'spk',
    signedPreKeyId: 3,
    signedPreKeySig: 'sig',
  };

  it('401 when unauthenticated (no upsert)', async () => {
    const res = await bundlePost(
      makeRequest('/api/keys/bundle', { method: 'POST', body: validBody }),
    );
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe('AUTH_UNAUTHORIZED');
    expect(prismaMock.preKeyBundle.upsert).not.toHaveBeenCalled();
  });

  it('400 when a required field is missing (exact message)', async () => {
    prismaMock.preKeyBundle.findUnique.mockResolvedValue(null);
    const res = await bundlePost(
      authedRequest('/api/keys/bundle', USER, {
        method: 'POST',
        body: { ...validBody, signedPreKeySig: undefined },
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('KEYS_BUNDLE_INCOMPLETE');
    expect(prismaMock.preKeyBundle.upsert).not.toHaveBeenCalled();
  });

  it('BOUNDARY: signedPreKeyId === 0 passes the == null guard (uses == null, not falsy)', async () => {
    prismaMock.preKeyBundle.findUnique.mockResolvedValue(null);
    prismaMock.preKeyBundle.upsert.mockResolvedValue({});
    const res = await bundlePost(
      authedRequest('/api/keys/bundle', USER, {
        method: 'POST',
        body: { ...validBody, signedPreKeyId: 0 },
      }),
    );
    expect(res.status).toBe(200);
    expect(prismaMock.preKeyBundle.upsert).toHaveBeenCalledTimes(1);
    const arg = prismaMock.preKeyBundle.upsert.mock.calls[0][0];
    expect(arg.create.signedPreKeyId).toBe(0);
  });

  it('persists identitySigningKey (Ed25519 pub) in both create and update branches', async () => {
    prismaMock.preKeyBundle.findUnique.mockResolvedValue(null);
    prismaMock.preKeyBundle.upsert.mockResolvedValue({});
    const res = await bundlePost(
      authedRequest('/api/keys/bundle', USER, { method: 'POST', body: validBody }),
    );
    expect(res.status).toBe(200);
    const arg = prismaMock.preKeyBundle.upsert.mock.calls[0][0];
    expect(arg.create.identitySigningKey).toBe('ed25519-pub');
    expect(arg.update.identitySigningKey).toBe('ed25519-pub');
  });

  it('LEGACY upload without identitySigningKey defaults to "" (backward compat)', async () => {
    prismaMock.preKeyBundle.findUnique.mockResolvedValue(null);
    prismaMock.preKeyBundle.upsert.mockResolvedValue({});
    const { identitySigningKey, ...legacyBody } = validBody;
    void identitySigningKey;
    const res = await bundlePost(
      authedRequest('/api/keys/bundle', USER, { method: 'POST', body: legacyBody }),
    );
    expect(res.status).toBe(200);
    const arg = prismaMock.preKeyBundle.upsert.mock.calls[0][0];
    expect(arg.create.identitySigningKey).toBe('');
    expect(arg.update.identitySigningKey).toBe('');
  });

  it('400 when signedPreKeyId is null (== null guard triggers)', async () => {
    const res = await bundlePost(
      authedRequest('/api/keys/bundle', USER, {
        method: 'POST',
        body: { ...validBody, signedPreKeyId: null },
      }),
    );
    expect(res.status).toBe(400);
    expect(prismaMock.preKeyBundle.upsert).not.toHaveBeenCalled();
  });

  it('IDOR-safe: upsert is scoped to the token userId, ignoring any body userId', async () => {
    prismaMock.preKeyBundle.findUnique.mockResolvedValue(null);
    prismaMock.preKeyBundle.upsert.mockResolvedValue({});
    const res = await bundlePost(
      authedRequest('/api/keys/bundle', USER, {
        method: 'POST',
        // attacker tries to write a bundle for another user
        body: { ...validBody, userId: OTHER },
      }),
    );
    expect(res.status).toBe(200);
    const arg = prismaMock.preKeyBundle.upsert.mock.calls[0][0];
    expect(arg.where).toEqual({ userId: USER });
    expect(arg.create.userId).toBe(USER);
    expect(arg.create.userId).not.toBe(OTHER);
  });

  it('happy path: upserts bundle and REPLACES OTPKs (purge stale, then insert) scoped to token user', async () => {
    prismaMock.preKeyBundle.findUnique.mockResolvedValue(null);
    prismaMock.preKeyBundle.upsert.mockResolvedValue({});
    prismaMock.oneTimePreKey.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.oneTimePreKey.createMany.mockResolvedValue({ count: 2 });

    const res = await bundlePost(
      authedRequest('/api/keys/bundle', USER, {
        method: 'POST',
        body: {
          ...validBody,
          oneTimePreKeys: [
            { keyId: 1, publicKey: 'p1' },
            { keyId: 2, publicKey: 'p2' },
          ],
        },
      }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: { success: true, oneTimePreKeysStored: 2 },
    });
    // Bei einer vollen OTP-Batch (Neu-/Re-Registrierung) werden die alten OTPs des Users
    // ZUERST verworfen — sonst behielte der Server bei kollidierenden keyIds (Reinstall: IDs ab 1)
    // veraltete Public-Keys ohne passenden Priv → X3DH BAD_DECRYPT (siehe keys/bundle/route.ts).
    expect(prismaMock.oneTimePreKey.deleteMany).toHaveBeenCalledWith({
      where: { userId: USER },
    });
    expect(prismaMock.oneTimePreKey.createMany).toHaveBeenCalledWith({
      data: [
        { userId: USER, keyId: 1, publicKey: 'p1' },
        { userId: USER, keyId: 2, publicKey: 'p2' },
      ],
    });
  });

  it('omits OTPK storage when none provided (oneTimePreKeysStored: 0)', async () => {
    prismaMock.preKeyBundle.findUnique.mockResolvedValue(null);
    prismaMock.preKeyBundle.upsert.mockResolvedValue({});
    const res = await bundlePost(
      authedRequest('/api/keys/bundle', USER, { method: 'POST', body: validBody }),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).data.oneTimePreKeysStored).toBe(0);
    expect(prismaMock.oneTimePreKey.createMany).not.toHaveBeenCalled();
  });

  it('500 when malformed JSON body (json() throws → handleRouteError)', async () => {
    const res = await bundlePost(
      authedRequest('/api/keys/bundle', USER, {
        method: 'POST',
        body: MALFORMED_BODY,
      }),
    );
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('SRV_INTERNAL');
  });
});

// MARK: - POST /api/keys/backup

describe('POST /api/keys/backup', () => {
  it('401 when unauthenticated', async () => {
    const res = await backupPost(
      makeRequest('/api/keys/backup', {
        method: 'POST',
        body: { encryptedKey: 'e', salt: 's' },
      }),
    );
    expect(res.status).toBe(401);
    expect(prismaMock.keyBackup.upsert).not.toHaveBeenCalled();
  });

  it('400 when encryptedKey or salt missing (exact message)', async () => {
    const res = await backupPost(
      authedRequest('/api/keys/backup', USER, {
        method: 'POST',
        body: { encryptedKey: 'e' },
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('KEYS_BACKUP_INCOMPLETE');
    expect(prismaMock.keyBackup.upsert).not.toHaveBeenCalled();
  });

  it('stores encrypted blob verbatim, scoped to token user (E2E: server stores only ciphertext)', async () => {
    prismaMock.keyBackup.upsert.mockResolvedValue({});
    const res = await backupPost(
      authedRequest('/api/keys/backup', USER, {
        method: 'POST',
        // attacker attempts to set userId via body
        body: { encryptedKey: 'CIPHER', salt: 'SALT', userId: OTHER },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });
    const arg = prismaMock.keyBackup.upsert.mock.calls[0][0];
    expect(arg.where).toEqual({ userId: USER });
    expect(arg.create).toEqual({
      userId: USER,
      encryptedKey: 'CIPHER',
      salt: 'SALT',
    });
    expect(arg.update).toEqual({ encryptedKey: 'CIPHER', salt: 'SALT' });
  });

  it('500 when malformed JSON body', async () => {
    const res = await backupPost(
      authedRequest('/api/keys/backup', USER, {
        method: 'POST',
        body: MALFORMED_BODY,
      }),
    );
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('SRV_INTERNAL');
  });
});

// MARK: - GET /api/keys/backup

describe('GET /api/keys/backup', () => {
  it('401 when unauthenticated', async () => {
    const res = await backupGet(makeRequest('/api/keys/backup'));
    expect(res.status).toBe(401);
    expect(prismaMock.keyBackup.findUnique).not.toHaveBeenCalled();
  });

  it('404 with exact message when no backup exists', async () => {
    prismaMock.keyBackup.findUnique.mockResolvedValue(null);
    const res = await backupGet(authedRequest('/api/keys/backup', USER));
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('KEYS_BACKUP_NOT_FOUND');
  });

  it('per-user scope: reads only the token user backup, returns just encryptedKey+salt', async () => {
    prismaMock.keyBackup.findUnique.mockResolvedValue({
      userId: USER,
      encryptedKey: 'CIPHER',
      salt: 'SALT',
    });
    const res = await backupGet(authedRequest('/api/keys/backup', USER));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toEqual({ encryptedKey: 'CIPHER', salt: 'SALT' });
    expect(prismaMock.keyBackup.findUnique).toHaveBeenCalledWith({
      where: { userId: USER },
    });
    assertNoSecretLeak(body);
  });

  it('500 when DB lookup throws', async () => {
    prismaMock.keyBackup.findUnique.mockRejectedValue(new Error('boom'));
    const res = await backupGet(authedRequest('/api/keys/backup', USER));
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('SRV_INTERNAL');
  });
});

// MARK: - GET /api/keys/count

describe('GET /api/keys/count', () => {
  it('happy path: counts unused OTPKs scoped to token user (tenant scope)', async () => {
    prismaMock.oneTimePreKey.count.mockResolvedValue(5);
    const res = await countGet(authedRequest('/api/keys/count', USER));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { count: 5 } });
    expect(prismaMock.oneTimePreKey.count).toHaveBeenCalledWith({
      where: { userId: USER, isUsed: false },
    });
  });

  it('401 when unauthenticated', async () => {
    const res = await countGet(makeRequest('/api/keys/count'));
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe('AUTH_UNAUTHORIZED');
    expect(prismaMock.oneTimePreKey.count).not.toHaveBeenCalled();
  });

  it('a DB error → 500 (not masked as 401)', async () => {
    prismaMock.oneTimePreKey.count.mockRejectedValue(new Error('db exploded'));
    const res = await countGet(authedRequest('/api/keys/count', USER));
    // Auth succeeded; only the DB query failed → handleRouteError 500.
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('SRV_INTERNAL');
  });
});

// MARK: - POST /api/keys/replenish

describe('POST /api/keys/replenish', () => {
  it('401 when unauthenticated', async () => {
    const res = await replenishPost(
      makeRequest('/api/keys/replenish', {
        method: 'POST',
        body: { oneTimePreKeys: [{ keyId: 1, publicKey: 'p' }] },
      }),
    );
    expect(res.status).toBe(401);
    expect(prismaMock.oneTimePreKey.createMany).not.toHaveBeenCalled();
  });

  it('400 when oneTimePreKeys is not an array (exact message)', async () => {
    const res = await replenishPost(
      authedRequest('/api/keys/replenish', USER, {
        method: 'POST',
        body: { oneTimePreKeys: 'nope' },
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('KEYS_PREKEYS_REQUIRED');
    expect(prismaMock.oneTimePreKey.createMany).not.toHaveBeenCalled();
  });

  it('400 when oneTimePreKeys is an empty array', async () => {
    const res = await replenishPost(
      authedRequest('/api/keys/replenish', USER, {
        method: 'POST',
        body: { oneTimePreKeys: [] },
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('KEYS_PREKEYS_REQUIRED');
  });

  it('400 KEYS_TOO_MANY_PREKEYS when more than the per-call limit (201 > 200), with {max} interpolation', async () => {
    const tooMany = Array.from({ length: 201 }, (_, i) => ({ keyId: i, publicKey: `p${i}` }));
    const res = await replenishPost(
      authedRequest('/api/keys/replenish', USER, {
        method: 'POST',
        body: { oneTimePreKeys: tooMany },
      }),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe('KEYS_TOO_MANY_PREKEYS');
    // DE-Fallback (kein Locale-Header → de) mit interpoliertem {max}=200.
    expect(body.error).toBe('Maximal 200 Keys pro Aufruf');
    expect(prismaMock.oneTimePreKey.createMany).not.toHaveBeenCalled();
  });

  it('IDOR-safe: userId comes from the token, not the body', async () => {
    prismaMock.oneTimePreKey.createMany.mockResolvedValue({ count: 1 });
    const res = await replenishPost(
      authedRequest('/api/keys/replenish', USER, {
        method: 'POST',
        body: {
          userId: OTHER, // attacker tries to seed keys for another user
          oneTimePreKeys: [{ keyId: 9, publicKey: 'pub9' }],
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { stored: 1 } });
    expect(prismaMock.oneTimePreKey.createMany).toHaveBeenCalledWith({
      data: [{ userId: USER, keyId: 9, publicKey: 'pub9' }],
      skipDuplicates: true,
    });
    const arg = prismaMock.oneTimePreKey.createMany.mock.calls[0][0];
    expect(arg.data.every((d: { userId: string }) => d.userId === USER)).toBe(true);
  });

  it('500 when malformed JSON body', async () => {
    const res = await replenishPost(
      authedRequest('/api/keys/replenish', USER, {
        method: 'POST',
        body: MALFORMED_BODY,
      }),
    );
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('SRV_INTERNAL');
  });

  it('500 when createMany throws (DB error surfaces as server error)', async () => {
    prismaMock.oneTimePreKey.createMany.mockRejectedValue(new Error('dup keyId'));
    const res = await replenishPost(
      authedRequest('/api/keys/replenish', USER, {
        method: 'POST',
        body: { oneTimePreKeys: [{ keyId: 1, publicKey: 'p' }] },
      }),
    );
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('SRV_INTERNAL');
  });
});
