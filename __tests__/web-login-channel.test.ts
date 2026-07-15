import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';

/**
 * Pure UNIT tests for the QR-Web-Login endpoints (specs/web-messenger-qr-login.md §4.6).
 *
 *   POST /api/auth/web/channel            — Channel erzeugen (unauth)
 *   GET  /api/auth/web/channel/[id]       — Poll + atomarer Consume-Claim + Token-Minting
 *   POST /api/auth/web/authorize          — Autorisieren/Ablehnen (requireAuth)
 *
 * `@/lib/prisma` wird durch einen kleinen IN-MEMORY-Store ersetzt, der die im
 * Code genutzten Methoden mit ECHTER Semantik (bedingtes `updateMany` → atomarer
 * Claim, `deleteMany`-Cleanup) nachbildet. Auth läuft FOR REAL (echtes Bearer-JWT).
 * Kein Server, keine DB.
 */

const { prismaMock, store } = vi.hoisted(() => {
  interface Channel {
    id: string;
    secretHash: string;
    webPub: string;
    deviceInfo: string | null;
    status: string;
    userId: string | null;
    encryptedPayload: string | null;
    phoneEphPub: string | null;
    expiresAt: Date;
    authorizedAt: Date | null;
    consumedAt: Date | null;
    createdAt: Date;
  }
  const store = {
    channels: new Map<string, Channel>(),
    users: new Map<string, any>(),
    refreshTokens: [] as any[],
    reset() {
      store.channels.clear();
      store.users.clear();
      store.refreshTokens = [];
    },
  };

  const prismaMock = {
    webLoginChannel: {
      create: vi.fn(async ({ data }: any) => {
        const id = crypto.randomUUID();
        const row: Channel = {
          id,
          secretHash: data.secretHash,
          webPub: data.webPub,
          deviceInfo: data.deviceInfo ?? null,
          status: data.status ?? 'PENDING',
          userId: data.userId ?? null,
          encryptedPayload: data.encryptedPayload ?? null,
          phoneEphPub: data.phoneEphPub ?? null,
          expiresAt: data.expiresAt,
          authorizedAt: data.authorizedAt ?? null,
          consumedAt: data.consumedAt ?? null,
          createdAt: new Date(),
        };
        store.channels.set(id, row);
        return { ...row };
      }),
      findUnique: vi.fn(async ({ where }: any) => {
        const row = store.channels.get(where.id);
        return row ? { ...row } : null; // Kopie: Reads mutieren den Store nicht.
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        const row = store.channels.get(where.id);
        if (!row) return { count: 0 };
        if (where.status !== undefined && row.status !== where.status) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      }),
      deleteMany: vi.fn(async ({ where }: any) => {
        let count = 0;
        for (const [id, row] of store.channels) {
          if (where?.expiresAt?.lt && row.expiresAt.getTime() < where.expiresAt.lt.getTime()) {
            store.channels.delete(id);
            count++;
          }
        }
        return { count };
      }),
    },
    user: {
      findUnique: vi.fn(async ({ where }: any) => {
        const u = store.users.get(where.id);
        return u ? { ...u } : null;
      }),
    },
    refreshToken: {
      create: vi.fn(async ({ data }: any) => {
        store.refreshTokens.push({ ...data });
        return { ...data };
      }),
    },
  };
  return { prismaMock, store };
});

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }));

import { POST as createChannel } from '@/app/api/auth/web/channel/route';
import { GET as pollChannel } from '@/app/api/auth/web/channel/[id]/route';
import { POST as authorize } from '@/app/api/auth/web/authorize/route';
import { verifyAccessToken } from '@/lib/auth';
import { hashChannelSecret, WEB_LOGIN_CHANNEL_TTL_MS } from '@/lib/web-login';
import { makeRequest, params } from './helpers/request';

// --- Fixtures ---
const USER_ID = 'user-web-login-1';
const USER_EMAIL = 'web@test.de';
const VALID_KEY = Buffer.alloc(32, 7).toString('base64'); // 32B → gültiger Identity/Ephemeral-Key
const VALID_PHONE_EPH = Buffer.alloc(32, 9).toString('base64');
const VALID_PAYLOAD = Buffer.alloc(40, 3).toString('base64'); // ≥ 28B decodiert

function seedUser(overrides: Record<string, unknown> = {}) {
  store.users.set(USER_ID, {
    id: USER_ID,
    email: USER_EMAIL,
    name: 'Web Tester',
    avatarUrl: null,
    isActive: true,
    ...overrides,
  });
}

async function jsonOf(res: Response) {
  return { status: res.status, body: await res.json() };
}

/** Channel erzeugen → { channelId, channelSecret }. */
async function createOk(deviceInfo?: string) {
  const res = await createChannel(
    makeRequest('/api/auth/web/channel', { method: 'POST', body: { webPub: VALID_KEY, deviceInfo } }),
  );
  const { status, body } = await jsonOf(res);
  expect(status).toBe(201);
  return body.data as { channelId: string; channelSecret: string; expiresAt: string };
}

function pollReq(channelId: string, secret?: string) {
  return makeRequest(`/api/auth/web/channel/${channelId}`, {
    headers: secret ? { 'X-Channel-Secret': secret } : {},
  });
}

beforeEach(() => {
  store.reset();
  vi.clearAllMocks();
});
afterEach(() => {
  vi.useRealTimers();
});

// MARK: - 1. Create

describe('POST /api/auth/web/channel — Create', () => {
  it('201 mit channelId/channelSecret/expiresAt; DB hält NUR secretHash (nie das Secret)', async () => {
    const data = await createOk('Chrome · macOS');
    expect(data.channelId).toBeTruthy();
    expect(typeof data.channelSecret).toBe('string');
    expect(data.channelSecret.length).toBe(43); // base64url(32B) ohne Padding
    expect(new Date(data.expiresAt).getTime()).toBeGreaterThan(Date.now());

    const row = store.channels.get(data.channelId)!;
    expect(row.secretHash).toBe(hashChannelSecret(data.channelSecret));
    // Der Klartext des Secrets liegt NIRGENDS in der Row.
    expect(JSON.stringify(row)).not.toContain(data.channelSecret);
  });

  it('ungültiger webPub → 400 INVALID_KEY', async () => {
    const res = await createChannel(
      makeRequest('/api/auth/web/channel', { method: 'POST', body: { webPub: 'nope' } }),
    );
    const { status, body } = await jsonOf(res);
    expect(status).toBe(400);
    expect(body.code).toBe('INVALID_KEY');
  });

  it('deviceInfo > 64 Zeichen wird serverseitig gekappt', async () => {
    const data = await createOk('X'.repeat(200));
    const row = store.channels.get(data.channelId)!;
    expect(row.deviceInfo!.length).toBe(64);
  });

  it('führt Lazy-Cleanup abgelaufener Channels aus', async () => {
    await createOk();
    expect(prismaMock.webLoginChannel.deleteMany).toHaveBeenCalledTimes(1);
  });
});

// MARK: - 2. Poll (pending / secret)

describe('GET /api/auth/web/channel/[id] — Poll pending + Secret-Schutz', () => {
  it('korrektes Secret → pending', async () => {
    const { channelId, channelSecret } = await createOk();
    const { status, body } = await jsonOf(await pollChannel(pollReq(channelId, channelSecret), params({ id: channelId })));
    expect(status).toBe(200);
    expect(body.data.status).toBe('pending');
    expect(body.data.expiresAt).toBeTruthy();
  });

  it('falsches Secret → 404 (kein Oracle)', async () => {
    const { channelId } = await createOk();
    const { status, body } = await jsonOf(await pollChannel(pollReq(channelId, 'wrong-secret'), params({ id: channelId })));
    expect(status).toBe(404);
    expect(body.code).toBe('WEBLOGIN_NOT_FOUND');
  });

  it('fehlendes Secret → 404', async () => {
    const { channelId } = await createOk();
    const { status } = await jsonOf(await pollChannel(pollReq(channelId), params({ id: channelId })));
    expect(status).toBe(404);
  });

  it('unbekannte channelId → 404', async () => {
    const { status } = await jsonOf(await pollChannel(pollReq('does-not-exist', 'x'), params({ id: 'does-not-exist' })));
    expect(status).toBe(404);
  });
});

// MARK: - 3. Happy Path + 4. One-Time

describe('Happy Path: authorize → Poll mintet Tokens (one-time)', () => {
  it('liefert token/refreshToken/user/encryptedPayload/phoneEphPub; 2. Poll → 410 CHANNEL_GONE', async () => {
    seedUser();
    const { channelId, channelSecret } = await createOk('Chrome · macOS');

    // Handy autorisiert (Bearer).
    const authRes = await authorize(
      makeRequest('/api/auth/web/authorize', {
        method: 'POST',
        authUserId: USER_ID,
        authEmail: USER_EMAIL,
        body: { channelId, encryptedPayload: VALID_PAYLOAD, phoneEphPub: VALID_PHONE_EPH, deviceInfo: 'iPhone 17 Pro' },
      }),
    );
    expect((await jsonOf(authRes)).body.data.status).toBe('authorized');

    // Browser pollt → Consume + Token-Minting.
    const { status, body } = await jsonOf(await pollChannel(pollReq(channelId, channelSecret), params({ id: channelId })));
    expect(status).toBe(200);
    expect(body.data.status).toBe('authorized');
    expect(verifyAccessToken(body.data.token).userId).toBe(USER_ID);
    expect(body.data.refreshToken).toBeTruthy();
    expect(body.data.encryptedPayload).toBe(VALID_PAYLOAD);
    expect(body.data.phoneEphPub).toBe(VALID_PHONE_EPH);
    expect(body.data.user).toEqual({ id: USER_ID, email: USER_EMAIL, name: 'Web Tester', avatarUrl: null });

    // RefreshToken-Row: deviceInfo beginnt mit "Schnack Web · ".
    expect(store.refreshTokens).toHaveLength(1);
    expect(store.refreshTokens[0].deviceInfo).toBe('Schnack Web · Chrome · macOS');
    expect(store.refreshTokens[0].userId).toBe(USER_ID);

    // One-Time: Row genullt + CONSUMED.
    const row = store.channels.get(channelId)!;
    expect(row.status).toBe('CONSUMED');
    expect(row.encryptedPayload).toBeNull();
    expect(row.phoneEphPub).toBeNull();

    // 2. Poll → weg.
    const second = await jsonOf(await pollChannel(pollReq(channelId, channelSecret), params({ id: channelId })));
    expect(second.status).toBe(410);
    expect(second.body.code).toBe('CHANNEL_GONE');
  });

  it('Token wird nie zusammen mit dem Ciphertext at rest gehalten (Minting erst beim Consume)', async () => {
    seedUser();
    const { channelId } = await createOk();
    await authorize(
      makeRequest('/api/auth/web/authorize', {
        method: 'POST',
        authUserId: USER_ID,
        authEmail: USER_EMAIL,
        body: { channelId, encryptedPayload: VALID_PAYLOAD, phoneEphPub: VALID_PHONE_EPH },
      }),
    );
    // Nach authorize (vor Poll): Ciphertext liegt, aber KEIN Token gemintet.
    expect(store.channels.get(channelId)!.encryptedPayload).toBe(VALID_PAYLOAD);
    expect(store.refreshTokens).toHaveLength(0);
  });
});

// MARK: - 5. TTL

describe('TTL (120s) — abgelaufener Channel', () => {
  it('TTL-Konstante ist 120_000 ms', () => {
    expect(WEB_LOGIN_CHANNEL_TTL_MS).toBe(120_000);
  });

  it('Poll auf abgelaufenen Channel → 410 CHANNEL_EXPIRED', async () => {
    const { channelId, channelSecret } = await createOk();
    store.channels.get(channelId)!.expiresAt = new Date(Date.now() - 1000);
    const { status, body } = await jsonOf(await pollChannel(pollReq(channelId, channelSecret), params({ id: channelId })));
    expect(status).toBe(410);
    expect(body.code).toBe('CHANNEL_EXPIRED');
  });

  it('Authorize auf abgelaufenen Channel → 410 CHANNEL_EXPIRED', async () => {
    seedUser();
    const { channelId } = await createOk();
    store.channels.get(channelId)!.expiresAt = new Date(Date.now() - 1000);
    const res = await authorize(
      makeRequest('/api/auth/web/authorize', {
        method: 'POST',
        authUserId: USER_ID,
        body: { channelId, encryptedPayload: VALID_PAYLOAD, phoneEphPub: VALID_PHONE_EPH },
      }),
    );
    const { status, body } = await jsonOf(res);
    expect(status).toBe(410);
    expect(body.code).toBe('CHANNEL_EXPIRED');
  });
});

// MARK: - 6. Double-Authorize / Auth-Guard

describe('Authorize — Guards', () => {
  it('ohne Bearer → 401', async () => {
    const { channelId } = await createOk();
    const res = await authorize(
      makeRequest('/api/auth/web/authorize', {
        method: 'POST',
        body: { channelId, encryptedPayload: VALID_PAYLOAD, phoneEphPub: VALID_PHONE_EPH },
      }),
    );
    expect(res.status).toBe(401);
  });

  it('zweites Authorize → 409 CHANNEL_ALREADY_USED (erstes gewinnt)', async () => {
    seedUser();
    const { channelId } = await createOk();
    const body = { channelId, encryptedPayload: VALID_PAYLOAD, phoneEphPub: VALID_PHONE_EPH };
    const first = await authorize(makeRequest('/api/auth/web/authorize', { method: 'POST', authUserId: USER_ID, body }));
    expect(first.status).toBe(200);
    const second = await authorize(makeRequest('/api/auth/web/authorize', { method: 'POST', authUserId: USER_ID, body }));
    const { status, body: b } = await jsonOf(second);
    expect(status).toBe(409);
    expect(b.code).toBe('CHANNEL_ALREADY_USED');
  });
});

// MARK: - 7. Decline

describe('Decline-Flow', () => {
  it('Poll liefert declined EINMALIG, danach 410', async () => {
    seedUser();
    const { channelId, channelSecret } = await createOk();
    const res = await authorize(
      makeRequest('/api/auth/web/authorize', {
        method: 'POST',
        authUserId: USER_ID,
        body: { channelId, decline: true },
      }),
    );
    expect((await jsonOf(res)).body.data.status).toBe('declined');

    const first = await jsonOf(await pollChannel(pollReq(channelId, channelSecret), params({ id: channelId })));
    expect(first.status).toBe(200);
    expect(first.body.data.status).toBe('declined');

    const second = await jsonOf(await pollChannel(pollReq(channelId, channelSecret), params({ id: channelId })));
    expect(second.status).toBe(410);
    expect(second.body.code).toBe('CHANNEL_GONE');
  });
});

// MARK: - 8. Invalid authorize inputs

describe('Authorize — ungültige Eingaben → 400', () => {
  it('ungültiger phoneEphPub → 400 INVALID_KEY', async () => {
    seedUser();
    const { channelId } = await createOk();
    const res = await authorize(
      makeRequest('/api/auth/web/authorize', {
        method: 'POST',
        authUserId: USER_ID,
        body: { channelId, encryptedPayload: VALID_PAYLOAD, phoneEphPub: 'nope' },
      }),
    );
    expect(res.status).toBe(400);
  });

  it('zu kurzer/ungültiger encryptedPayload → 400', async () => {
    seedUser();
    const { channelId } = await createOk();
    const res = await authorize(
      makeRequest('/api/auth/web/authorize', {
        method: 'POST',
        authUserId: USER_ID,
        body: { channelId, encryptedPayload: Buffer.alloc(10).toString('base64'), phoneEphPub: VALID_PHONE_EPH },
      }),
    );
    expect(res.status).toBe(400);
  });

  it('fehlende channelId → 400', async () => {
    const res = await authorize(
      makeRequest('/api/auth/web/authorize', { method: 'POST', authUserId: USER_ID, body: {} }),
    );
    expect(res.status).toBe(400);
  });
});
