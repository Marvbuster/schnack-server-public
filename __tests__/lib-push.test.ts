import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';

/**
 * Unit tests for the push-notification layer:
 *   - lib/push/apns.ts  (Apple APNs — JWT cache, host selection, BadDeviceToken
 *                         sandbox retry, E2E payload shape)
 *   - lib/push/fcm.ts   (Firebase FCM v1 — OAuth2 token cache, default fields,
 *                         token-exchange / push error handling)
 *
 * Pure unit tests: every IO boundary is mocked — `@/lib/prisma`, `crypto`
 * (createSign), `fs` (readFileSync), `http2`, and global `fetch`. No real
 * server, DB, network or filesystem. Runs without `npm run dev` / docker.
 *
 * apns.ts/fcm.ts capture several values from `process.env` at *module-load*
 * time (APNS_HOST, BUNDLE_ID, PRIVATE_KEY, …) and keep module-level caches
 * (cachedJWT, apnsKey, cachedAccessToken). Tests therefore set env first, then
 * `vi.resetModules()` + dynamic `import()` to get a fresh module instance with
 * the desired configuration and a clean cache.
 */

// ---------------------------------------------------------------------------
// Hoisted mock fns (must exist before the mocked modules are imported).
// ---------------------------------------------------------------------------
const {
  findUniqueMock,
  findManyMock,
  messageRecipientFindManyMock,
  createSignMock,
  readFileSyncMock,
  http2ConnectMock,
} = vi.hoisted(() => ({
  findUniqueMock: vi.fn(),
  findManyMock: vi.fn(),
  messageRecipientFindManyMock: vi.fn(),
  createSignMock: vi.fn(),
  readFileSyncMock: vi.fn(),
  http2ConnectMock: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findUnique: findUniqueMock },
    conversationParticipant: { findMany: findManyMock },
    messageRecipient: { findMany: messageRecipientFindManyMock },
  },
}));

// crypto: only the signing primitive is mocked; we return a deterministic
// "signature" object exposing the methods apns/fcm chain on it.
vi.mock('crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('crypto')>();
  return { ...actual, createSign: createSignMock };
});

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, readFileSync: readFileSyncMock };
});

vi.mock('http2', () => ({
  default: { connect: http2ConnectMock },
  connect: http2ConnectMock,
}));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** A createSign() stub whose .sign() returns the given bytes. */
function stubSign(signatureBytes = Buffer.from('rawsig')) {
  const signer = {
    update: vi.fn().mockReturnThis(),
    sign: vi.fn(() => signatureBytes),
  };
  createSignMock.mockReturnValue(signer);
  return signer;
}

/**
 * A fake http2 client + request that lets a test drive the APNs response.
 * Call `respond({ status, body })` to emit a 'response' then optional data/end.
 */
function makeHttp2Fake() {
  const client = new EventEmitter() as EventEmitter & {
    request: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  };
  client.close = vi.fn();

  const reqEmitter = new EventEmitter() as EventEmitter & {
    setEncoding: ReturnType<typeof vi.fn>;
    write: ReturnType<typeof vi.fn>;
    end: ReturnType<typeof vi.fn>;
    headers: Record<string, unknown>;
  };
  reqEmitter.setEncoding = vi.fn();
  reqEmitter.write = vi.fn();
  reqEmitter.end = vi.fn();

  client.request = vi.fn((headers: Record<string, unknown>) => {
    reqEmitter.headers = headers;
    return reqEmitter;
  });

  // Async so callers can `await` it: this lets the awaited prisma lookup in
  // sendPushNotification settle and the Promise-executor (which registers the
  // 'response' listener via client.request) run before we emit.
  async function respond({ status, body }: { status: number; body?: string }) {
    for (let i = 0; i < 3; i++) await Promise.resolve();
    reqEmitter.emit('response', { ':status': status });
    if (status !== 200) {
      if (body) reqEmitter.emit('data', body);
      reqEmitter.emit('end');
    }
  }

  return { client, req: reqEmitter, respond };
}

/** Let pending microtasks (awaited prisma lookup, retry kickoff) settle. */
async function flush(times = 3) {
  for (let i = 0; i < times; i++) await Promise.resolve();
}

const APNS_ENV = {
  APNS_KEY_ID: 'KEY123',
  APNS_TEAM_ID: 'TEAM456',
  APNS_KEY_BASE64: Buffer.from('-----PRIVATE KEY-----').toString('base64'),
  APNS_BUNDLE_ID: 'com.example.schnack',
} as const;

/** Apply env: keys mapped to `undefined` are deleted (not set to "undefined"). */
function applyEnv(values: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined) delete (process.env as Record<string, string | undefined>)[k];
    else process.env[k] = v;
  }
}

function setApnsEnv(extra: Record<string, string | undefined> = {}) {
  for (const k of ['APNS_KEY_ID', 'APNS_TEAM_ID', 'APNS_KEY_BASE64', 'APNS_KEY_PATH', 'APNS_BUNDLE_ID', 'NODE_ENV']) {
    delete (process.env as Record<string, string | undefined>)[k];
  }
  applyEnv(APNS_ENV);
  applyEnv(extra);
}

const FCM_ENV = {
  FCM_PROJECT_ID: 'proj-1',
  FCM_CLIENT_EMAIL: 'svc@proj.iam.gserviceaccount.com',
  FCM_PRIVATE_KEY: 'line1\\nline2',
} as const;

function setFcmEnv(extra: Record<string, string | undefined> = {}) {
  for (const k of ['FCM_PROJECT_ID', 'FCM_CLIENT_EMAIL', 'FCM_PRIVATE_KEY', 'FCM_PRIVATE_KEY_BASE64']) {
    delete (process.env as Record<string, string | undefined>)[k];
  }
  applyEnv(FCM_ENV);
  applyEnv(extra);
}

const PAYLOAD = {
  title: 'Anna',
  body: 'Neue Nachricht', // caller-controlled; module just forwards it
  conversationId: 'conv-1',
  messageId: 'msg-9',
  senderId: 'user-anna',
};

// Load a fresh apns module with the current env + clean module caches.
async function loadApns() {
  vi.resetModules();
  return import('@/lib/push/apns');
}
async function loadFcm() {
  vi.resetModules();
  return import('@/lib/push/fcm');
}

beforeEach(() => {
  vi.restoreAllMocks();
  findUniqueMock.mockReset();
  findManyMock.mockReset();
  messageRecipientFindManyMock.mockReset();
  createSignMock.mockReset();
  readFileSyncMock.mockReset();
  http2ConnectMock.mockReset();
  // silence the module's console.* without losing the ability to assert
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
});

// ===========================================================================
// APNs — generateJWT cache boundary + key loading (exercised via sendAPNs)
// ===========================================================================
describe('apns generateJWT — cache & 60s skew boundary', () => {
  it('reuses the cached JWT while it is still > now+60 (no second createSign)', async () => {
    setApnsEnv();
    stubSign();
    const h = makeHttp2Fake();
    http2ConnectMock.mockReturnValue(h.client);

    const apns = await loadApns();
    findUniqueMock.mockResolvedValue({ pushToken: 'tok', pushPlatform: 'ios' });

    // 1st push → JWT generated (cachedJWT.expiresAt = now+3500)
    const p1 = apns.sendPushNotification('u1', PAYLOAD);
    await h.respond({ status: 200 });
    await p1;
    expect(createSignMock).toHaveBeenCalledTimes(1);

    // 2nd push shortly after → still cached, no new signature
    const h2 = makeHttp2Fake();
    http2ConnectMock.mockReturnValue(h2.client);
    const p2 = apns.sendPushNotification('u1', PAYLOAD);
    await h2.respond({ status: 200 });
    await p2;
    expect(createSignMock).toHaveBeenCalledTimes(1);
  });

  it('regenerates the JWT once the cache enters the now+60 skew window', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    setApnsEnv();
    stubSign();
    const apns = await loadApns();
    findUniqueMock.mockResolvedValue({ pushToken: 'tok', pushPlatform: 'ios' });

    const h1 = makeHttp2Fake();
    http2ConnectMock.mockReturnValue(h1.client);
    const p1 = apns.sendPushNotification('u1', PAYLOAD);
    await h1.respond({ status: 200 });
    await p1;
    expect(createSignMock).toHaveBeenCalledTimes(1);

    // expiresAt = iat+3500. Advance to where (expiresAt > now+60) is false,
    // i.e. now >= expiresAt-60 → +3441s. Use +3450s to be safely inside.
    vi.advanceTimersByTime(3450 * 1000);
    const h2 = makeHttp2Fake();
    http2ConnectMock.mockReturnValue(h2.client);
    const p2 = apns.sendPushNotification('u1', PAYLOAD);
    await h2.respond({ status: 200 });
    await p2;
    expect(createSignMock).toHaveBeenCalledTimes(2);
  });

  it('skips sending (no http2 connect) when the signing key is missing', async () => {
    // No APNS_KEY_BASE64 and no APNS_KEY_PATH → loadKey() returns null → no JWT.
    setApnsEnv({ APNS_KEY_BASE64: undefined });
    stubSign();
    const apns = await loadApns();
    findUniqueMock.mockResolvedValue({ pushToken: 'tok', pushPlatform: 'ios' });

    await apns.sendPushNotification('u1', PAYLOAD);

    expect(http2ConnectMock).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith('[APNs] Not configured — skipping');
  });

  it('reads the key from APNS_KEY_PATH file when no base64 env is set', async () => {
    setApnsEnv({ APNS_KEY_BASE64: undefined, APNS_KEY_PATH: '/keys/AuthKey.p8' });
    readFileSyncMock.mockReturnValue('-----FILE KEY-----');
    stubSign();
    const h = makeHttp2Fake();
    http2ConnectMock.mockReturnValue(h.client);

    const apns = await loadApns();
    findUniqueMock.mockResolvedValue({ pushToken: 'tok', pushPlatform: 'ios' });
    const p = apns.sendPushNotification('u1', PAYLOAD);
    await h.respond({ status: 200 });
    await p;

    expect(readFileSyncMock).toHaveBeenCalledWith('/keys/AuthKey.p8', 'utf8');
    expect(http2ConnectMock).toHaveBeenCalledTimes(1);
  });

  it('returns null key (skips) when the key file cannot be read', async () => {
    setApnsEnv({ APNS_KEY_BASE64: undefined, APNS_KEY_PATH: '/missing.p8' });
    readFileSyncMock.mockImplementation(() => { throw new Error('ENOENT'); });
    stubSign();
    const apns = await loadApns();
    findUniqueMock.mockResolvedValue({ pushToken: 'tok', pushPlatform: 'ios' });

    await apns.sendPushNotification('u1', PAYLOAD);

    expect(http2ConnectMock).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith('[APNs] Key file not found:', '/missing.p8');
  });
});

// ===========================================================================
// APNs — host selection (sandbox vs production from NODE_ENV)
// ===========================================================================
describe('apns host selection', () => {
  it('connects to the sandbox host when NODE_ENV !== production', async () => {
    setApnsEnv({ NODE_ENV: 'development' });
    stubSign();
    const h = makeHttp2Fake();
    http2ConnectMock.mockReturnValue(h.client);
    const apns = await loadApns();
    findUniqueMock.mockResolvedValue({ pushToken: 'tok', pushPlatform: 'ios' });
    const p = apns.sendPushNotification('u1', PAYLOAD);
    await h.respond({ status: 200 });
    await p;
    expect(http2ConnectMock).toHaveBeenCalledWith('https://api.sandbox.push.apple.com');
  });

  it('connects to the production host when NODE_ENV === production', async () => {
    setApnsEnv({ NODE_ENV: 'production' });
    stubSign();
    const h = makeHttp2Fake();
    http2ConnectMock.mockReturnValue(h.client);
    const apns = await loadApns();
    findUniqueMock.mockResolvedValue({ pushToken: 'tok', pushPlatform: 'ios' });
    const p = apns.sendPushNotification('u1', PAYLOAD);
    await h.respond({ status: 200 });
    await p;
    expect(http2ConnectMock).toHaveBeenCalledWith('https://api.push.apple.com');
  });
});

// ===========================================================================
// APNs — request shape, headers, and E2E payload (no plaintext/secret leak)
// ===========================================================================
describe('apns request shape & E2E payload', () => {
  it('sends correct :path, bearer auth, apns-topic and content-type headers', async () => {
    setApnsEnv();
    stubSign(Buffer.from('SIG'));
    const h = makeHttp2Fake();
    http2ConnectMock.mockReturnValue(h.client);
    const apns = await loadApns();
    findUniqueMock.mockResolvedValue({ pushToken: 'device-token-xyz', pushPlatform: 'ios' });

    const p = apns.sendPushNotification('u1', PAYLOAD);
    await h.respond({ status: 200 });
    await p;

    const headers = h.client.request.mock.calls[0][0];
    expect(headers[':method']).toBe('POST');
    expect(headers[':path']).toBe('/3/device/device-token-xyz');
    expect(String(headers.authorization)).toMatch(/^bearer /);
    expect(headers['apns-topic']).toBe('com.example.schnack');
    expect(headers['apns-push-type']).toBe('alert');
    expect(headers['apns-priority']).toBe('10');
    expect(headers['content-type']).toBe('application/json');
  });

  it('E2E: payload carries only routing metadata — no message content / no secrets', async () => {
    setApnsEnv();
    stubSign();
    const h = makeHttp2Fake();
    http2ConnectMock.mockReturnValue(h.client);
    const apns = await loadApns();
    findUniqueMock.mockResolvedValue({ pushToken: 'tok', pushPlatform: 'ios' });

    const p = apns.sendPushNotification('u1', PAYLOAD);
    await h.respond({ status: 200 });
    await p;

    const written = h.req.write.mock.calls[0][0] as string;
    const sent = JSON.parse(written);

    // Top-level keys are exactly the routing fields + aps envelope.
    expect(Object.keys(sent).sort()).toEqual(
      ['aps', 'conversationId', 'messageId', 'recipientUserId', 'senderId'].sort(),
    );
    expect(sent.conversationId).toBe('conv-1');
    expect(sent.messageId).toBe('msg-9');
    expect(sent.senderId).toBe('user-anna');
    // Multi-Account-Routing: der Ziel-Account (Empfänger-userId) landet in der Payload.
    expect(sent.recipientUserId).toBe('u1');

    // The aps.alert title/body are exactly what the caller passed in. The
    // module performs NO content lookup — it cannot leak ciphertext it never
    // has. Assert no encrypted-content / key / token fields are present.
    const flat = JSON.stringify(sent);
    expect(flat).not.toMatch(/password|passwordHash|privateKey|private_key|ciphertext|encryptedContent|mediaKey|aesKey/i);
    expect(sent.aps['mutable-content']).toBe(1);
  });
});

// ===========================================================================
// APNs — BadDeviceToken retry guard (only retries from production → sandbox)
// ===========================================================================
describe('apns BadDeviceToken retry guard', () => {
  it('retries on sandbox exactly once when production returns BadDeviceToken', async () => {
    setApnsEnv({ NODE_ENV: 'production' });
    stubSign();
    const apns = await loadApns();
    findUniqueMock.mockResolvedValue({ pushToken: 'tok', pushPlatform: 'ios' });

    const first = makeHttp2Fake();
    const second = makeHttp2Fake();
    http2ConnectMock
      .mockReturnValueOnce(first.client)
      .mockReturnValueOnce(second.client);

    const p = apns.sendPushNotification('u1', PAYLOAD);
    // production responds 400 BadDeviceToken → triggers sandbox retry
    await first.respond({ status: 400, body: '{"reason":"BadDeviceToken"}' });
    // allow the awaited retry to kick off, then resolve the sandbox call
    await Promise.resolve();
    await Promise.resolve();
    await second.respond({ status: 200 });
    await p;

    expect(http2ConnectMock).toHaveBeenNthCalledWith(1, 'https://api.push.apple.com');
    expect(http2ConnectMock).toHaveBeenNthCalledWith(2, 'https://api.sandbox.push.apple.com');
    expect(http2ConnectMock).toHaveBeenCalledTimes(2);
  });

  it('does NOT retry when sandbox itself returns BadDeviceToken (guard on host)', async () => {
    setApnsEnv({ NODE_ENV: 'development' }); // base host is already sandbox
    stubSign();
    const apns = await loadApns();
    findUniqueMock.mockResolvedValue({ pushToken: 'tok', pushPlatform: 'ios' });

    const only = makeHttp2Fake();
    http2ConnectMock.mockReturnValue(only.client);

    const p = apns.sendPushNotification('u1', PAYLOAD);
    await only.respond({ status: 400, body: 'BadDeviceToken' });
    await p;

    // Only the original sandbox connect — no second attempt.
    expect(http2ConnectMock).toHaveBeenCalledTimes(1);
    expect(http2ConnectMock).toHaveBeenCalledWith('https://api.sandbox.push.apple.com');
  });

  it('does NOT retry on a non-BadDeviceToken error (e.g. 410 Unregistered)', async () => {
    setApnsEnv({ NODE_ENV: 'production' });
    stubSign();
    const apns = await loadApns();
    findUniqueMock.mockResolvedValue({ pushToken: 'tok', pushPlatform: 'ios' });

    const only = makeHttp2Fake();
    http2ConnectMock.mockReturnValue(only.client);

    const p = apns.sendPushNotification('u1', PAYLOAD);
    await only.respond({ status: 410, body: '{"reason":"Unregistered"}' });
    await p;

    expect(http2ConnectMock).toHaveBeenCalledTimes(1);
  });

  it('resolves (does not throw) on http2 connection error', async () => {
    setApnsEnv();
    stubSign();
    const apns = await loadApns();
    findUniqueMock.mockResolvedValue({ pushToken: 'tok', pushPlatform: 'ios' });

    const h = makeHttp2Fake();
    http2ConnectMock.mockReturnValue(h.client);

    const p = apns.sendPushNotification('u1', PAYLOAD);
    // Let the awaited prisma lookup settle so the Promise-executor has
    // registered the client 'error' listener before we emit.
    await flush();
    h.client.emit('error', new Error('socket hang up'));
    await expect(p).resolves.toBeUndefined();
    expect(h.client.close).toHaveBeenCalled();
  });
});

// ===========================================================================
// APNs — sendPushNotification routing & sendPushToConversation fan-out
// ===========================================================================
describe('apns routing (sendPushNotification / sendPushToConversation)', () => {
  it('returns early without sending when the user has no pushToken', async () => {
    setApnsEnv();
    stubSign();
    const apns = await loadApns();
    findUniqueMock.mockResolvedValue({ pushToken: null, pushPlatform: 'ios' });

    await apns.sendPushNotification('u1', PAYLOAD);
    expect(http2ConnectMock).not.toHaveBeenCalled();
  });

  it('returns early when the user does not exist (null)', async () => {
    setApnsEnv();
    stubSign();
    const apns = await loadApns();
    findUniqueMock.mockResolvedValue(null);
    await apns.sendPushNotification('missing', PAYLOAD);
    expect(http2ConnectMock).not.toHaveBeenCalled();
  });

  it('scopes the prisma lookup to the given userId and selects only push fields', async () => {
    setApnsEnv();
    stubSign();
    const apns = await loadApns();
    findUniqueMock.mockResolvedValue({ pushToken: null, pushPlatform: null });
    await apns.sendPushNotification('user-42', PAYLOAD);

    expect(findUniqueMock).toHaveBeenCalledWith({
      where: { id: 'user-42' },
      select: { pushToken: true, pushPlatform: true },
    });
  });

  it('does nothing for an unknown pushPlatform (neither ios nor android)', async () => {
    setApnsEnv();
    stubSign();
    const apns = await loadApns();
    findUniqueMock.mockResolvedValue({ pushToken: 'tok', pushPlatform: 'web' });
    await apns.sendPushNotification('u1', PAYLOAD);
    expect(http2ConnectMock).not.toHaveBeenCalled();
  });

  it('sendPushToConversation excludes the sender, only targets offline users with a token', async () => {
    setApnsEnv();
    stubSign();
    const apns = await loadApns();

    // participant query result: one offline-with-token (push), one online
    // (skip), one offline-without-token (skip).
    findManyMock.mockResolvedValue([
      { user: { id: 'off-1', name: 'A', pushToken: 'tA', pushPlatform: 'ios', isOnline: false } },
      { user: { id: 'on-1', name: 'B', pushToken: 'tB', pushPlatform: 'ios', isOnline: true } },
      { user: { id: 'off-2', name: 'C', pushToken: null, pushPlatform: 'ios', isOnline: false } },
    ]);
    // sendPushNotification re-fetches each user; only off-1 should be looked up
    findUniqueMock.mockResolvedValue({ pushToken: 'tA', pushPlatform: 'ios' });

    const h = makeHttp2Fake();
    http2ConnectMock.mockReturnValue(h.client);
    const p = apns.sendPushToConversation('conv-1', 'sender-x', PAYLOAD);
    // give the inner sendPushNotification time to issue its http2 request
    await Promise.resolve();
    await Promise.resolve();
    await h.respond({ status: 200 });
    await p;

    // Query excludes the sender and filters left participants.
    expect(findManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { conversationId: 'conv-1', userId: { not: 'sender-x' }, leftAt: null },
      }),
    );
    // Only the offline-with-token user was pushed to.
    expect(findUniqueMock).toHaveBeenCalledTimes(1);
    expect(findUniqueMock).toHaveBeenCalledWith({
      where: { id: 'off-1' },
      select: { pushToken: true, pushPlatform: true },
    });
  });

  it('sendPushToConversation does nothing when everyone is online', async () => {
    setApnsEnv();
    stubSign();
    const apns = await loadApns();
    findManyMock.mockResolvedValue([
      { user: { id: 'on-1', name: 'B', pushToken: 'tB', pushPlatform: 'ios', isOnline: true } },
    ]);
    await apns.sendPushToConversation('conv-1', 'sender-x', PAYLOAD);
    expect(findUniqueMock).not.toHaveBeenCalled();
    expect(http2ConnectMock).not.toHaveBeenCalled();
  });

  it('routes android users to FCM (fetch) rather than http2/APNs', async () => {
    setApnsEnv();
    setFcmEnv();
    stubSign();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ access_token: 'at', expires_in: 3600 }),
      text: async () => '',
    });
    vi.stubGlobal('fetch', fetchMock);

    const apns = await loadApns();
    findUniqueMock.mockResolvedValue({ pushToken: 'fcm-tok', pushPlatform: 'android' });
    await apns.sendPushNotification('u1', PAYLOAD);

    // No APNs http2 connection; FCM used fetch (token exchange + push).
    expect(http2ConnectMock).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

// ===========================================================================
// FCM — getAccessToken cache boundary + config gating
// ===========================================================================
describe('fcm getAccessToken — config gating & cache', () => {
  it('skips (no fetch) when service-account config is incomplete', async () => {
    setFcmEnv({ FCM_PROJECT_ID: undefined });
    stubSign();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const fcm = await loadFcm();
    await fcm.sendFCM('tok', PAYLOAD);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      '[FCM] Not configured or token exchange failed — skipping',
    );
    vi.unstubAllGlobals();
  });

  it('exchanges the JWT for an access token, then reuses it from cache', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    setFcmEnv();
    stubSign();

    const tokenRes = {
      ok: true,
      json: async () => ({ access_token: 'access-XYZ', expires_in: 3600 }),
      text: async () => '',
    };
    const pushRes = { ok: true, json: async () => ({}), text: async () => '' };
    const fetchMock = vi.fn(async (url: string) =>
      url.includes('oauth2.googleapis.com') ? tokenRes : pushRes,
    );
    vi.stubGlobal('fetch', fetchMock);

    const fcm = await loadFcm();

    await fcm.sendFCM('tok', PAYLOAD);
    // token exchange (1) + push (2)
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const exchangeCall = fetchMock.mock.calls.find((c) => String(c[0]).includes('oauth2'));
    expect(exchangeCall).toBeTruthy();

    // 2nd send shortly after → token still cached (expiresAt-60 boundary) →
    // only the push fetch happens, no second token exchange.
    await fcm.sendFCM('tok', PAYLOAD);
    const exchanges = fetchMock.mock.calls.filter((c) => String(c[0]).includes('oauth2'));
    expect(exchanges).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    vi.unstubAllGlobals();
  });

  it('refreshes the access token once it crosses the expiresAt-60 boundary', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    setFcmEnv();
    stubSign();

    const tokenRes = () => ({
      ok: true,
      json: async () => ({ access_token: 'access-' + Date.now(), expires_in: 3600 }),
      text: async () => '',
    });
    const pushRes = { ok: true, json: async () => ({}), text: async () => '' };
    const fetchMock = vi.fn(async (url: string) =>
      String(url).includes('oauth2') ? tokenRes() : pushRes,
    );
    vi.stubGlobal('fetch', fetchMock);

    const fcm = await loadFcm();
    await fcm.sendFCM('tok', PAYLOAD); // exchange #1

    // expiresAt = iat+3600; cache valid while now < expiresAt-60 (=+3540).
    // Advance past it so a refresh is forced.
    vi.advanceTimersByTime(3550 * 1000);
    await fcm.sendFCM('tok', PAYLOAD); // exchange #2

    const exchanges = fetchMock.mock.calls.filter((c) => String(c[0]).includes('oauth2'));
    expect(exchanges).toHaveLength(2);
    vi.unstubAllGlobals();
  });

  it('returns null token (skips push) when JWT signing throws', async () => {
    setFcmEnv();
    // createSign().sign throws → getAccessToken returns null before any fetch.
    const signer = { update: vi.fn().mockReturnThis(), sign: vi.fn(() => { throw new Error('bad key'); }) };
    createSignMock.mockReturnValue(signer);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const fcm = await loadFcm();
    await fcm.sendFCM('tok', PAYLOAD);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(console.error).toHaveBeenCalledWith(
      '[FCM] JWT signing failed — PRIVATE_KEY invalid:',
      expect.any(Error),
    );
    vi.unstubAllGlobals();
  });

  it('returns null token when the OAuth token exchange responds non-ok', async () => {
    setFcmEnv();
    stubSign();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({}),
      text: async () => 'invalid_grant',
    });
    vi.stubGlobal('fetch', fetchMock);

    const fcm = await loadFcm();
    await fcm.sendFCM('tok', PAYLOAD);

    // Only the token exchange ran; push never fired because token was null.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('[FCM] Token exchange failed: 401'),
    );
    vi.unstubAllGlobals();
  });

  it('swallows a thrown token-exchange (network) error and skips push', async () => {
    setFcmEnv();
    stubSign();
    const fetchMock = vi.fn().mockRejectedValueOnce(new Error('ECONNRESET'));
    vi.stubGlobal('fetch', fetchMock);

    const fcm = await loadFcm();
    await expect(fcm.sendFCM('tok', PAYLOAD)).resolves.toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1); // exchange only
    expect(console.error).toHaveBeenCalledWith('[FCM] Token exchange error:', expect.any(Error));
    vi.unstubAllGlobals();
  });
});

// ===========================================================================
// FCM — push request shape, default fields, E2E payload, error handling
// ===========================================================================
describe('fcm push request shape & E2E payload', () => {
  async function sendOk(payload: Record<string, unknown>) {
    setFcmEnv();
    stubSign();
    const tokenRes = {
      ok: true,
      json: async () => ({ access_token: 'access-XYZ', expires_in: 3600 }),
      text: async () => '',
    };
    const pushRes = { ok: true, json: async () => ({}), text: async () => '' };
    const fetchMock = vi.fn(async (url: string) =>
      String(url).includes('oauth2') ? tokenRes : pushRes,
    );
    vi.stubGlobal('fetch', fetchMock);
    const fcm = await loadFcm();
    await fcm.sendFCM('device-tok', payload as never);
    return fetchMock;
  }

  it('POSTs to the v1 messages:send endpoint with bearer auth and correct body', async () => {
    const fetchMock = await sendOk(PAYLOAD);
    const pushCall = fetchMock.mock.calls.find((c) => String(c[0]).includes('messages:send'))!;
    const [url, init] = pushCall as unknown as [string, RequestInit];

    expect(url).toBe('https://fcm.googleapis.com/v1/projects/proj-1/messages:send');
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer access-XYZ');

    const body = JSON.parse(init.body as string);
    expect(body.message.token).toBe('device-tok');
    expect(body.message.notification).toEqual({ title: 'Anna', body: 'Neue Nachricht' });
    expect(body.message.data).toEqual({
      conversationId: 'conv-1',
      messageId: 'msg-9',
      senderId: 'user-anna',
    });
    expect(body.message.android.priority).toBe('high');
    expect(body.message.android.notification.channel_id).toBe('schnack_messages');
    vi.unstubAllGlobals();
  });

  it('OMITS messageId when absent (no "" placeholder), senderId still defaults to ""', async () => {
    // Spec §B3: ein leerer messageId-Platzhalter würde den Android-Handler
    // sinnlose Delivered-POSTs mit Leerstring auslösen lassen → Feld weglassen.
    const fetchMock = await sendOk({ title: 'T', body: 'B', conversationId: 'c-1' });
    const pushCall = fetchMock.mock.calls.find((c) => String(c[0]).includes('messages:send'))!;
    const body = JSON.parse(((pushCall as unknown[])[1] as RequestInit).body as string);
    expect(body.message.data).toEqual({
      conversationId: 'c-1',
      senderId: '',
    });
    expect(body.message.data).not.toHaveProperty('messageId');
    vi.unstubAllGlobals();
  });

  it('E2E: FCM body never contains plaintext-secret fields', async () => {
    const fetchMock = await sendOk(PAYLOAD);
    const pushCall = fetchMock.mock.calls.find((c) => String(c[0]).includes('messages:send'))!;
    const raw = ((pushCall as unknown[])[1] as RequestInit).body as string;
    expect(raw).not.toMatch(/password|passwordHash|privateKey|private_key|ciphertext|encryptedContent|mediaKey|aesKey/i);
    vi.unstubAllGlobals();
  });

  it('logs (does not throw) when the FCM push responds non-ok', async () => {
    setFcmEnv();
    stubSign();
    const tokenRes = {
      ok: true,
      json: async () => ({ access_token: 'access-XYZ', expires_in: 3600 }),
      text: async () => '',
    };
    const pushRes = { ok: false, status: 404, json: async () => ({}), text: async () => 'UNREGISTERED' };
    const fetchMock = vi.fn(async (url: string) =>
      String(url).includes('oauth2') ? tokenRes : pushRes,
    );
    vi.stubGlobal('fetch', fetchMock);

    const fcm = await loadFcm();
    await expect(fcm.sendFCM('tok', PAYLOAD)).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalledWith('[FCM] Push failed (404):', 'UNREGISTERED');
    vi.unstubAllGlobals();
  });

  it('swallows a thrown push (network) error', async () => {
    setFcmEnv();
    stubSign();
    const tokenRes = {
      ok: true,
      json: async () => ({ access_token: 'access-XYZ', expires_in: 3600 }),
      text: async () => '',
    };
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('oauth2')) return tokenRes;
      throw new Error('network down');
    });
    vi.stubGlobal('fetch', fetchMock);

    const fcm = await loadFcm();
    await expect(fcm.sendFCM('tok', PAYLOAD)).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalledWith('[FCM] Push error:', expect.any(Error));
    vi.unstubAllGlobals();
  });

  it('uses FCM_PRIVATE_KEY_BASE64 when provided (decoded before signing)', async () => {
    setFcmEnv({ FCM_PRIVATE_KEY: undefined, FCM_PRIVATE_KEY_BASE64: Buffer.from('-----DECODED KEY-----').toString('base64') });
    const signer = stubSign();
    const tokenRes = {
      ok: true,
      json: async () => ({ access_token: 'at', expires_in: 3600 }),
      text: async () => '',
    };
    const pushRes = { ok: true, json: async () => ({}), text: async () => '' };
    const fetchMock = vi.fn(async (url: string) =>
      String(url).includes('oauth2') ? tokenRes : pushRes,
    );
    vi.stubGlobal('fetch', fetchMock);

    const fcm = await loadFcm();
    await fcm.sendFCM('tok', PAYLOAD);

    // The decoded base64 key (not the literal base64) was passed to sign().
    expect(signer.sign).toHaveBeenCalledWith('-----DECODED KEY-----', 'base64url');
    vi.unstubAllGlobals();
  });
});

// ===========================================================================
// Helpers for decoding the JWT segments produced by apns/fcm.
// authorization header = `bearer ${header}.${claims}.${sig}` (apns)
// fcm signingInput = `${header}.${claims}` (sent as ...&assertion=${jwt})
// ===========================================================================
function decodeSeg(seg: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(seg, 'base64url').toString('utf8'));
}

/** Pull header/claims objects out of an APNs `bearer h.c.s` auth string. */
function decodeApnsJwt(auth: string) {
  const jwt = String(auth).replace(/^bearer /, '');
  const [header, claims] = jwt.split('.');
  return { header: decodeSeg(header), claims: decodeSeg(claims), jwt };
}

/** Drive one APNs push to completion and return the captured request data. */
async function pushApnsOk(apns: typeof import('@/lib/push/apns'), token = 'tok') {
  const h = makeHttp2Fake();
  http2ConnectMock.mockReturnValue(h.client);
  findUniqueMock.mockResolvedValue({ pushToken: token, pushPlatform: 'ios' });
  const p = apns.sendPushNotification('u1', PAYLOAD);
  await h.respond({ status: 200 });
  await p;
  const headers = h.client.request.mock.calls[0][0] as Record<string, unknown>;
  const written = h.req.write.mock.calls[0][0] as string;
  return { h, headers, body: JSON.parse(written), setEncoding: h.req.setEncoding };
}

// ===========================================================================
// APNs — JWT signing internals (header/claims/sign args) — kills the many
// ObjectLiteral / StringLiteral / ConditionalExpression mutants in generateJWT.
// ===========================================================================
describe('apns generateJWT — signed token internals', () => {
  it('builds the JWT header with alg=ES256 and kid=KEY_ID (from env)', async () => {
    setApnsEnv(); // APNS_KEY_ID = 'KEY123'
    stubSign();
    const apns = await loadApns();
    const { headers } = await pushApnsOk(apns);
    const { header } = decodeApnsJwt(headers.authorization as string);
    // kills 62:45 ({}), 62:52 (alg ""), 10:16 (KEY_ID=true), 10:43 default
    expect(header.alg).toBe('ES256');
    expect(header.kid).toBe('KEY123');
  });

  it('builds the JWT claims with iss=TEAM_ID and a numeric iat (=now)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const expectedNow = Math.floor(Date.parse('2026-01-01T00:00:00Z') / 1000);
    setApnsEnv(); // APNS_TEAM_ID = 'TEAM456'
    stubSign();
    const apns = await loadApns();
    const { headers } = await pushApnsOk(apns);
    const { claims } = decodeApnsJwt(headers.authorization as string);
    // kills 63:45 ({}), 11:17 (TEAM_ID=true), 11:45 default, 53:26 (Date.now()/1000 → *1000)
    expect(claims.iss).toBe('TEAM456');
    expect(claims.iat).toBe(expectedNow);
  });

  it('signs SHA256 with {key, dsaEncoding: "ieee-p1363"} over `header.claims`', async () => {
    setApnsEnv();
    const signer = stubSign(Buffer.from('SIG'));
    const apns = await loadApns();
    const { headers } = await pushApnsOk(apns);

    // createSign algorithm — kills 66:27 ("")
    expect(createSignMock).toHaveBeenCalledWith('SHA256');

    // sign() options object — kills 68:28 ({}) and 68:48 (dsaEncoding "")
    const signOpts = (signer.sign.mock.calls[0] as unknown[])[0] as { key: string; dsaEncoding: string };
    expect(signOpts).toMatchObject({ dsaEncoding: 'ieee-p1363' });
    // base64-decoded key (kills 37:38 base64→"") — APNS_KEY_BASE64 decodes to this
    expect(signOpts.key).toBe('-----PRIVATE KEY-----');

    // signingInput passed to update is `${header}.${claims}` (kills 64:24 ``)
    const updated = signer.update.mock.calls[0][0] as string;
    const { jwt } = decodeApnsJwt(headers.authorization as string);
    expect(updated).toBe(jwt.split('.').slice(0, 2).join('.'));
    expect(updated).not.toBe('');
  });

  it('skips sending when APNS_KEY_ID is unset (default "" → falsy → no JWT)', async () => {
    // Covers + kills 10:43 (KEY_ID default "" → "Stryker was here!"): with the
    // mutated truthy default the JWT would be built and a push attempted.
    setApnsEnv({ APNS_KEY_ID: undefined }); // base64 key still present
    stubSign();
    const apns = await loadApns();
    findUniqueMock.mockResolvedValue({ pushToken: 'tok', pushPlatform: 'ios' });
    await apns.sendPushNotification('u1', PAYLOAD);
    expect(http2ConnectMock).not.toHaveBeenCalled();
  });

  it('skips sending when APNS_TEAM_ID is unset (default "" → falsy → no JWT)', async () => {
    // Covers + kills 11:45 (TEAM_ID default "" → "Stryker was here!").
    setApnsEnv({ APNS_TEAM_ID: undefined });
    stubSign();
    const apns = await loadApns();
    findUniqueMock.mockResolvedValue({ pushToken: 'tok', pushPlatform: 'ios' });
    await apns.sendPushNotification('u1', PAYLOAD);
    expect(http2ConnectMock).not.toHaveBeenCalled();
  });

  it('does not read the key file when neither base64 nor KEY_PATH is set', async () => {
    // base64 unset + KEY_PATH unset → loadKey must return null WITHOUT touching fs.
    // kills 12:47 (KEY_PATH default "Stryker..."), 42:7 (if(!KEY_PATH)→if(false))
    setApnsEnv({ APNS_KEY_BASE64: undefined, APNS_KEY_PATH: undefined });
    stubSign();
    const apns = await loadApns();
    findUniqueMock.mockResolvedValue({ pushToken: 'tok', pushPlatform: 'ios' });
    await apns.sendPushNotification('u1', PAYLOAD);
    expect(readFileSyncMock).not.toHaveBeenCalled();
    expect(http2ConnectMock).not.toHaveBeenCalled();
  });

  it('caches the file-loaded key — readFileSync runs only once across two pushes', async () => {
    // kills 32:7 (if(apnsKey) return → if(false)) — without the cache the file
    // would be read again on the second loadKey(). We must force loadKey to run
    // twice: the JWT cache otherwise short-circuits generateJWT and loadKey is
    // never re-entered. Advance the clock past the JWT cache window so the 2nd
    // push regenerates the JWT (→ calls loadKey again) while apnsKey is cached.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    setApnsEnv({ APNS_KEY_BASE64: undefined, APNS_KEY_PATH: '/keys/AuthKey.p8' });
    readFileSyncMock.mockReturnValue('-----FILE KEY-----');
    stubSign();
    const apns = await loadApns();
    await pushApnsOk(apns);
    expect(readFileSyncMock).toHaveBeenCalledTimes(1);
    // JWT regenerates here (loadKey re-entered) but the key must come from cache.
    vi.advanceTimersByTime(3450 * 1000);
    await pushApnsOk(apns);
    expect(createSignMock).toHaveBeenCalledTimes(2); // JWT was regenerated → loadKey ran again
    expect(readFileSyncMock).toHaveBeenCalledTimes(1); // ...but the key was cached
  });

  it('regenerates the JWT exactly at the now+60 cache boundary (> not >=)', async () => {
    // expiresAt = iat+3500. At now = iat+3440, now+60 = iat+3500 = expiresAt.
    // `>` (3500 > 3500) is false → regenerate; `>=` would reuse. kills 55:20.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    setApnsEnv();
    stubSign();
    const apns = await loadApns();
    await pushApnsOk(apns);
    expect(createSignMock).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(3440 * 1000);
    await pushApnsOk(apns);
    expect(createSignMock).toHaveBeenCalledTimes(2);
  });
});

// ===========================================================================
// APNs — BUNDLE_ID default + logical operator, payload alert/sound, request
// setEncoding, and the various log strings.
// ===========================================================================
describe('apns payload, headers & logs', () => {
  it('apns-topic falls back to com.example.schnack when APNS_BUNDLE_ID is unset', async () => {
    // kills 13:49 (default "") — env default actually exercised.
    setApnsEnv({ APNS_BUNDLE_ID: undefined });
    stubSign();
    const apns = await loadApns();
    const { headers } = await pushApnsOk(apns);
    expect(headers['apns-topic']).toBe('com.example.schnack');
  });

  it('apns-topic uses a custom APNS_BUNDLE_ID verbatim (|| not &&)', async () => {
    // With `&&` (13:19 mutant) a truthy custom id would yield 'com.example.schnack'
    // instead of the custom value → assert the custom value passes through.
    setApnsEnv({ APNS_BUNDLE_ID: 'com.custom.app' });
    stubSign();
    const apns = await loadApns();
    const { headers } = await pushApnsOk(apns);
    expect(headers['apns-topic']).toBe('com.custom.app');
  });

  it('aps payload carries alert {title,body} and sound "default"', async () => {
    setApnsEnv();
    stubSign();
    const apns = await loadApns();
    const { body } = await pushApnsOk(apns);
    // kills 120:14 (alert {}), 124:14 (sound "")
    expect(body.aps.alert).toEqual({ title: 'Anna', body: 'Neue Nachricht' });
    expect(body.aps.sound).toBe('default');
  });

  it('sets the response stream encoding to utf8', async () => {
    setApnsEnv();
    stubSign();
    const apns = await loadApns();
    const { setEncoding } = await pushApnsOk(apns);
    // kills 153:21 (setEncoding "")
    expect(setEncoding).toHaveBeenCalledWith('utf8');
  });

  it('logs the truncated (8-char) device token on a successful push', async () => {
    setApnsEnv();
    stubSign();
    const apns = await loadApns();
    await pushApnsOk(apns, 'ABCDEFGHIJKLMNOP');
    // kills 171:21 (log ""), 171:44 (slice removed → full token logged)
    expect(console.log).toHaveBeenCalledWith('[APNs] Push sent to ABCDEFGH...');
    expect(console.log).not.toHaveBeenCalledWith(expect.stringContaining('ABCDEFGHIJKLMNOP'));
  });

  it('logs the connection-error label and message on an http2 error', async () => {
    setApnsEnv();
    stubSign();
    const apns = await loadApns();
    const h = makeHttp2Fake();
    http2ConnectMock.mockReturnValue(h.client);
    findUniqueMock.mockResolvedValue({ pushToken: 'tok', pushPlatform: 'ios' });
    const p = apns.sendPushNotification('u1', PAYLOAD);
    await flush();
    h.client.emit('error', new Error('socket hang up'));
    await p;
    // kills 137:21 (label "")
    expect(console.error).toHaveBeenCalledWith('[APNs] Connection error:', 'socket hang up');
  });
});

// ===========================================================================
// APNs — error-branch logging (status label + raw responseData, retry log).
// ===========================================================================
describe('apns error-branch logging & responseData', () => {
  it('logs the status-labelled error with the exact response body (responseData starts empty)', async () => {
    setApnsEnv({ NODE_ENV: 'production' });
    stubSign();
    const apns = await loadApns();
    findUniqueMock.mockResolvedValue({ pushToken: 'tok', pushPlatform: 'ios' });
    const only = makeHttp2Fake();
    http2ConnectMock.mockReturnValue(only.client);
    const p = apns.sendPushNotification('u1', PAYLOAD);
    await only.respond({ status: 410, body: '{"reason":"Unregistered"}' });
    await p;
    // kills 161:25 (label ""): the message must contain `[APNs] Error 410`
    // kills 154:24 (responseData seed "Stryker was here!"): logged body is exact.
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('[APNs] Error 410'),
      '{"reason":"Unregistered"}',
    );
  });

  it('logs the sandbox-retry notice when production returns BadDeviceToken', async () => {
    setApnsEnv({ NODE_ENV: 'production' });
    stubSign();
    const apns = await loadApns();
    findUniqueMock.mockResolvedValue({ pushToken: 'tok', pushPlatform: 'ios' });
    const first = makeHttp2Fake();
    const second = makeHttp2Fake();
    http2ConnectMock.mockReturnValueOnce(first.client).mockReturnValueOnce(second.client);
    const p = apns.sendPushNotification('u1', PAYLOAD);
    await first.respond({ status: 400, body: '{"reason":"BadDeviceToken"}' });
    await Promise.resolve();
    await Promise.resolve();
    await second.respond({ status: 200 });
    await p;
    // kills 165:25 (retry log "")
    expect(console.log).toHaveBeenCalledWith('[APNs] Retrying with sandbox...');
  });
});

// ===========================================================================
// APNs — routing guard (android branch) + sendPushToConversation query shape.
// ===========================================================================
describe('apns routing guard & participant query shape', () => {
  it('does NOT call FCM/fetch for a non-android, non-ios platform', async () => {
    // kills 88:14 (else if (pushPlatform==='android') → else if (true)):
    // a 'web' platform must hit neither APNs (http2) nor FCM (fetch).
    setApnsEnv();
    setFcmEnv();
    stubSign();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ access_token: 'at', expires_in: 3600 }),
      text: async () => '',
    });
    vi.stubGlobal('fetch', fetchMock);
    const apns = await loadApns();
    findUniqueMock.mockResolvedValue({ pushToken: 'tok', pushPlatform: 'web' });
    await apns.sendPushNotification('u1', PAYLOAD);
    expect(http2ConnectMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('selects exactly the user fields needed in the participant include', async () => {
    // kills the 100:* ObjectLiteral / BooleanLiteral mutants on the include/select.
    setApnsEnv();
    stubSign();
    const apns = await loadApns();
    findManyMock.mockResolvedValue([]); // no participants → returns after query
    await apns.sendPushToConversation('conv-1', 'sender-x', PAYLOAD);
    expect(findManyMock).toHaveBeenCalledWith({
      where: { conversationId: 'conv-1', userId: { not: 'sender-x' }, leftAt: null },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            pushToken: true,
            pushPlatform: true,
            pushLocale: true,
            isOnline: true,
            settings: { select: { showPushPreview: true, notificationSound: true } },
          },
        },
      },
    });
  });
});

// ===========================================================================
// Push-Vorschau (opt-in) — E2E: nur gespeicherter Ciphertext, nie Klartext.
//   Default AUS → Payload byte-identisch zu heute.
//   AN + kurz → encContent/x3dhHeader durchgereicht.
//   AN + lang → 4-KB-Guard lässt encContent weg (generischer Fallback).
// ===========================================================================
describe('push content preview (opt-in encContent fan-out)', () => {
  // Base64-Ciphertext einer Empfänger-Kopie (kein Klartext — der Server hat nie
  // Klartext, reicht nur MessageRecipient.content durch).
  const CIPHER = Buffer.from('nonce123456ciphertextbytesAndTag').toString('base64');
  const X3DH = JSON.stringify({ ek: 'ephemeralPubB64', ik: 'idKeyB64', spkId: 3, otpkId: 7 });

  function participant(id: string, showPushPreview: boolean, isOnline = false) {
    return { user: { id, name: id, pushToken: `tok-${id}`, pushPlatform: 'ios', isOnline, settings: { showPushPreview } } };
  }

  // Vorschau greift nur für TEXT (Spec §5) → Standard-Payload trägt messageType TEXT.
  const TEXT_PAYLOAD = { ...PAYLOAD, messageType: 'TEXT' };

  /** Drive one fan-out push through sendPushToConversation and capture the APNs body sent to `off-1`. */
  async function fanoutApnsBody(pushPayload: Record<string, unknown> = TEXT_PAYLOAD) {
    const h = makeHttp2Fake();
    http2ConnectMock.mockReturnValue(h.client);
    findUniqueMock.mockResolvedValue({ pushToken: 'tok-off-1', pushPlatform: 'ios' });
    const p = (await loadApns()).sendPushToConversation('conv-1', 'sender-x', pushPayload as never);
    await flush();
    await h.respond({ status: 200 });
    await p;
    const written = h.req.write.mock.calls[0][0] as string;
    return { body: JSON.parse(written), raw: written };
  }

  it('preview OFF (default): no encContent, payload byte-identical to today', async () => {
    setApnsEnv();
    stubSign();
    findManyMock.mockResolvedValue([participant('off-1', false)]);
    const { body } = await fanoutApnsBody();

    // No ciphertext lookup at all when nobody opted in.
    expect(messageRecipientFindManyMock).not.toHaveBeenCalled();
    expect(body).not.toHaveProperty('encContent');
    expect(body).not.toHaveProperty('x3dhHeader');
    // Exactly today's keys + mutable-content still 1.
    expect(Object.keys(body).sort()).toEqual(['aps', 'conversationId', 'messageId', 'recipientUserId', 'senderId'].sort());
    expect(body.aps['mutable-content']).toBe(1);
  });

  it('preview ON + short message: encContent + x3dhHeader carried, still no plaintext', async () => {
    setApnsEnv();
    stubSign();
    findManyMock.mockResolvedValue([participant('off-1', true)]);
    messageRecipientFindManyMock.mockResolvedValue([
      { recipientId: 'off-1', content: CIPHER, x3dhHeader: X3DH },
    ]);
    const { body, raw } = await fanoutApnsBody();

    // Ciphertext was resolved per recipient from MessageRecipient (by messageId),
    // scoped to exactly the opt-in recipients (not every recipient of the message).
    expect(messageRecipientFindManyMock).toHaveBeenCalledWith({
      where: { messageId: 'msg-9', recipientId: { in: ['off-1'] } },
      select: { recipientId: true, content: true, x3dhHeader: true },
    });
    expect(body.encContent).toBe(CIPHER);
    expect(body.x3dhHeader).toBe(X3DH);
    expect(body.aps['mutable-content']).toBe(1);
    // Invariant: still no plaintext-secret fields (encContent is opaque ciphertext).
    expect(raw).not.toMatch(/password|passwordHash|privateKey|private_key|ciphertext|encryptedContent|mediaKey|aesKey/i);
  });

  it('preview ON but no MessageRecipient row (legacy): generic fallback, no encContent', async () => {
    setApnsEnv();
    stubSign();
    findManyMock.mockResolvedValue([participant('off-1', true)]);
    messageRecipientFindManyMock.mockResolvedValue([]); // legacy message
    const { body } = await fanoutApnsBody();
    expect(body).not.toHaveProperty('encContent');
    expect(Object.keys(body).sort()).toEqual(['aps', 'conversationId', 'messageId', 'recipientUserId', 'senderId'].sort());
  });

  it('preview ON + oversize ciphertext: 4KB guard drops encContent (generic fallback)', async () => {
    setApnsEnv();
    stubSign();
    findManyMock.mockResolvedValue([participant('off-1', true)]);
    messageRecipientFindManyMock.mockResolvedValue([
      { recipientId: 'off-1', content: 'A'.repeat(4000), x3dhHeader: null },
    ]);
    const { body } = await fanoutApnsBody();
    expect(body).not.toHaveProperty('encContent');
    expect(body).not.toHaveProperty('x3dhHeader');
    // Falls back to exactly today's payload.
    expect(Object.keys(body).sort()).toEqual(['aps', 'conversationId', 'messageId', 'recipientUserId', 'senderId'].sort());
  });

  it('x3dhHeader is omitted when the MessageRecipient row has none (non-initial message)', async () => {
    setApnsEnv();
    stubSign();
    findManyMock.mockResolvedValue([participant('off-1', true)]);
    messageRecipientFindManyMock.mockResolvedValue([
      { recipientId: 'off-1', content: CIPHER, x3dhHeader: null },
    ]);
    const { body } = await fanoutApnsBody();
    expect(body.encContent).toBe(CIPHER);
    expect(body).not.toHaveProperty('x3dhHeader');
  });

  it('media message (IMAGE) + preview ON: generic banner, NO encContent, no ciphertext lookup', async () => {
    // Spec §5: keine Medien-Vorschau. Auch bei showPushPreview=true bleibt eine
    // Bild-/Video-/Datei-/Game-Nachricht generisch wie heute.
    setApnsEnv();
    stubSign();
    findManyMock.mockResolvedValue([participant('off-1', true)]);
    messageRecipientFindManyMock.mockResolvedValue([
      { recipientId: 'off-1', content: CIPHER, x3dhHeader: X3DH },
    ]);
    const { body } = await fanoutApnsBody({ ...PAYLOAD, messageType: 'IMAGE' });
    // Non-TEXT → no DB roundtrip for ciphertext at all.
    expect(messageRecipientFindManyMock).not.toHaveBeenCalled();
    expect(body).not.toHaveProperty('encContent');
    expect(body).not.toHaveProperty('x3dhHeader');
    expect(Object.keys(body).sort()).toEqual(['aps', 'conversationId', 'messageId', 'recipientUserId', 'senderId'].sort());
  });

  it('rendert den Body in der gespeicherten Geräte-Locale des Empfängers (E9)', async () => {
    // specs/i18n.md G8/E9: „Neue Nachricht" wird pro Empfänger server-seitig in
    // dessen pushLocale gerendert. FR-Gerät → „Nouveau message". Titel bleibt
    // der Absendername (dynamisch, nicht lokalisiert).
    setApnsEnv();
    stubSign();
    findManyMock.mockResolvedValue([
      { user: { id: 'off-1', name: 'Anna', pushToken: 'tok-off-1', pushPlatform: 'ios', pushLocale: 'fr', isOnline: false, settings: { showPushPreview: false, notificationSound: true } } },
    ]);
    const { body } = await fanoutApnsBody();
    expect(body.aps.alert.title).toBe('Anna');
    expect(body.aps.alert.body).toBe('Nouveau message');
  });

  it('fehlende pushLocale (Altclient) → DE-Fallback „Neue Nachricht"', async () => {
    setApnsEnv();
    stubSign();
    // participant() setzt bewusst KEINE pushLocale → resolvePushLocale → de.
    findManyMock.mockResolvedValue([participant('off-1', false)]);
    const { body } = await fanoutApnsBody();
    expect(body.aps.alert.body).toBe('Neue Nachricht');
  });
});

// ===========================================================================
// FCM — content preview: encContent/x3dhHeader in data (opt-in), guard.
// ===========================================================================
describe('fcm content preview (opt-in data fields)', () => {
  const CIPHER = Buffer.from('nonce123456ciphertextbytesAndTag').toString('base64');
  const X3DH = JSON.stringify({ ek: 'ephemeralPubB64', spkId: 3 });

  async function sendFcm(payload: Record<string, unknown>) {
    setFcmEnv();
    stubSign();
    const tokenRes = { ok: true, json: async () => ({ access_token: 'at', expires_in: 3600 }), text: async () => '' };
    const pushRes = { ok: true, json: async () => ({}), text: async () => '' };
    const fetchMock = vi.fn(async (url: string) => (String(url).includes('oauth2') ? tokenRes : pushRes));
    vi.stubGlobal('fetch', fetchMock);
    const fcm = await loadFcm();
    await fcm.sendFCM('device-tok', payload as never);
    const pushCall = fetchMock.mock.calls.find((c) => String(c[0]).includes('messages:send'))!;
    const body = JSON.parse(((pushCall as unknown[])[1] as RequestInit).body as string);
    vi.unstubAllGlobals();
    return body;
  }

  it('OFF (default): hybrid message (notification-block + data) byte-identical to today', async () => {
    const body = await sendFcm(PAYLOAD);
    expect(body.message.data).toEqual({ conversationId: 'conv-1', messageId: 'msg-9', senderId: 'user-anna' });
    // Ohne Vorschau: notification-Block wie bisher + android.notification.
    expect(body.message.notification).toEqual({ title: 'Anna', body: 'Neue Nachricht' });
    expect(body.message.android.notification).toEqual({ sound: 'default', channel_id: 'schnack_messages' });
  });

  it('ON + short: PURE data-message — encContent/x3dhHeader in data, NO notification key', async () => {
    const body = await sendFcm({ ...PAYLOAD, encContent: CIPHER, x3dhHeader: X3DH });
    expect(body.message.data.encContent).toBe(CIPHER);
    expect(body.message.data.x3dhHeader).toBe(X3DH);
    expect(body.message.data.senderId).toBe('user-anna');
    // MAJOR: notification-Block muss komplett fehlen, sonst ruft Android im
    // Hintergrund/Killed onMessageReceived nicht auf → Vorschau feuerte nie.
    expect(body.message).not.toHaveProperty('notification');
    expect(body.message.android).not.toHaveProperty('notification');
    expect(body.message.android.priority).toBe('high');
    // Runde-2-Regression: ohne notification-Block MÜSSEN Titel (Absender-/Gruppen-
    // name) + generischer Fallback-Body in der Data-Map mitreisen — sonst zeigt
    // der Android-Banner „Schnack" statt „Anna".
    expect(body.message.data.title).toBe('Anna');
    expect(body.message.data.body).toBe('Neue Nachricht');
  });

  it('ON + oversize: 4KB guard drops encContent and falls back to today\'s hybrid message', async () => {
    const body = await sendFcm({ ...PAYLOAD, encContent: 'A'.repeat(4000), x3dhHeader: X3DH });
    expect(body.message.data).not.toHaveProperty('encContent');
    expect(body.message.data).not.toHaveProperty('x3dhHeader');
    // Hybrid-Fallback exakt wie heute — auch title/body dürfen NICHT in data bleiben.
    expect(body.message.data).not.toHaveProperty('title');
    expect(body.message.data).not.toHaveProperty('body');
    // Fallback == heutige Hybrid-Message (generischer Banner).
    expect(body.message.notification).toEqual({ title: 'Anna', body: 'Neue Nachricht' });
    expect(body.message.android.notification).toEqual({ sound: 'default', channel_id: 'schnack_messages' });
  });
});

// ===========================================================================
// FCM — getAccessToken: JWT header/claims internals + signing + boundary.
// ===========================================================================
async function runFcmExchange(
  fcm: typeof import('@/lib/push/fcm'),
  fetchMock: ReturnType<typeof vi.fn>,
) {
  await fcm.sendFCM('device-tok', PAYLOAD);
  const exchange = fetchMock.mock.calls.find((c) => String(c[0]).includes('oauth2'))!;
  const init = exchange[1] as RequestInit;
  const body = String(init.body);
  const assertion = decodeURIComponent(body.replace(/^.*assertion=/, ''));
  const [header, claims] = assertion.split('.');
  return { url: exchange[0] as string, init, body, jwt: assertion, header, claims };
}

function fcmFetchOk() {
  const tokenRes = {
    ok: true,
    json: async () => ({ access_token: 'access-XYZ', expires_in: 3600 }),
    text: async () => '',
  };
  const pushRes = { ok: true, json: async () => ({}), text: async () => '' };
  return vi.fn(async (url: string) =>
    String(url).includes('oauth2') ? tokenRes : pushRes,
  );
}

describe('fcm getAccessToken — JWT internals & token-exchange request', () => {
  it('builds the JWT header alg=RS256 typ=JWT and claims with iss/scope/aud/iat/exp', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const now = Math.floor(Date.parse('2026-01-01T00:00:00Z') / 1000);
    setFcmEnv();
    stubSign();
    const fetchMock = fcmFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    const fcm = await loadFcm();
    const { header, claims } = await runFcmExchange(fcm, fetchMock);

    const h = decodeSeg(header);
    const c = decodeSeg(claims);
    // header: kills 38:45 ({}), 38:52 (alg ""), 38:66 (typ "")
    expect(h).toEqual({ alg: 'RS256', typ: 'JWT' });
    // claims: kills 39:45 ({}), 41:12 (scope ""), 42:10 (aud ""), 44:10 (exp now-3600),
    //          17:22 (CLIENT_EMAIL=true), 17:54 (default), 37 (now)
    expect(c.iss).toBe('svc@proj.iam.gserviceaccount.com');
    expect(c.scope).toBe('https://www.googleapis.com/auth/firebase.messaging');
    expect(c.aud).toBe('https://oauth2.googleapis.com/token');
    expect(c.iat).toBe(now);
    expect(c.exp).toBe(now + 3600);
    vi.unstubAllGlobals();
  });

  it('signs SHA256 over a non-empty `header.claims` signingInput', async () => {
    setFcmEnv();
    const signer = stubSign();
    const fetchMock = fcmFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    const fcm = await loadFcm();
    const { header, claims } = await runFcmExchange(fcm, fetchMock);
    // kills 48:27 (createSign "")
    expect(createSignMock).toHaveBeenCalledWith('SHA256');
    // kills 47:24 (signingInput ``): update gets `${header}.${claims}` non-empty
    const updated = signer.update.mock.calls[0][0] as string;
    expect(updated).toBe(`${header}.${claims}`);
    expect(updated).not.toBe('');
    vi.unstubAllGlobals();
  });

  it('posts the token-exchange request with method/headers/body and a non-empty assertion', async () => {
    setFcmEnv();
    stubSign(Buffer.from('SIGBYTES'));
    const fetchMock = fcmFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    const fcm = await loadFcm();
    const { url, init, body } = await runFcmExchange(fcm, fetchMock);

    expect(url).toBe('https://oauth2.googleapis.com/token');
    // kills 61:68 ({}), 62:15 (method ""), 63:16 ({}), 63:34 (Content-Type "")
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe(
      'application/x-www-form-urlencoded',
    );
    // kills 64:13 (body ``) and 57:15 (jwt ``): body has the grant_type + a
    // non-empty assertion (signingInput.signature).
    expect(body).toContain('grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer');
    expect(body).toMatch(/assertion=.+\..+\..+/);
    vi.unstubAllGlobals();
  });

  it('decodes \\n escape sequences in FCM_PRIVATE_KEY to real newlines before signing', async () => {
    // FCM_PRIVATE_KEY = 'line1\\nline2'. kills 20:57 (.replace target "") which
    // would strip the newline instead of substituting it.
    setFcmEnv(); // FCM_PRIVATE_KEY: 'line1\\nline2'
    const signer = stubSign();
    const fetchMock = fcmFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    const fcm = await loadFcm();
    await fcm.sendFCM('tok', PAYLOAD);
    expect(signer.sign).toHaveBeenCalledWith('line1\nline2', 'base64url');
    vi.unstubAllGlobals();
  });

  it('skips (returns null) when FCM_CLIENT_EMAIL is missing', async () => {
    // kills 17:54 (CLIENT_EMAIL default) at the gating boundary.
    setFcmEnv({ FCM_CLIENT_EMAIL: undefined });
    stubSign();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const fcm = await loadFcm();
    await fcm.sendFCM('tok', PAYLOAD);
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('skips (returns null) when both FCM_PRIVATE_KEY and BASE64 are missing', async () => {
    // PRIVATE_KEY = ('' ).replace(...) = '' → falsy → gating returns null.
    // kills 20:37 (default "Stryker..." would make it truthy → proceed).
    setFcmEnv({ FCM_PRIVATE_KEY: undefined, FCM_PRIVATE_KEY_BASE64: undefined });
    stubSign();
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const fcm = await loadFcm();
    await fcm.sendFCM('tok', PAYLOAD);
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('refreshes the access token exactly at the expiresAt-60 boundary (< not <=)', async () => {
    // expiresAt = iat+3600. now < expiresAt-60 reuses. At now = iat+3540,
    // now (3540) < expiresAt-60 (3540) is false → refresh; `<=` would reuse.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    setFcmEnv();
    stubSign();
    const fetchMock = fcmFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    const fcm = await loadFcm();
    await fcm.sendFCM('tok', PAYLOAD); // exchange #1
    let exchanges = fetchMock.mock.calls.filter((c) => String(c[0]).includes('oauth2'));
    expect(exchanges).toHaveLength(1);
    vi.advanceTimersByTime(3540 * 1000);
    await fcm.sendFCM('tok', PAYLOAD); // boundary → exchange #2
    exchanges = fetchMock.mock.calls.filter((c) => String(c[0]).includes('oauth2'));
    expect(exchanges).toHaveLength(2);
    vi.unstubAllGlobals();
  });
});

// ===========================================================================
// FCM — push request: android sound/method/content-type + success log + slice.
// ===========================================================================
describe('fcm push request — android fields, method, success log', () => {
  async function pushOk() {
    setFcmEnv();
    stubSign();
    const fetchMock = fcmFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    const fcm = await loadFcm();
    return { fcm, fetchMock };
  }

  it('sends android notification sound "default" and POST/application-json on the push', async () => {
    const { fcm, fetchMock } = await pushOk();
    await fcm.sendFCM('device-tok', PAYLOAD);
    const pushCall = fetchMock.mock.calls.find((c) => String(c[0]).includes('messages:send'))!;
    const init = (pushCall as unknown[])[1] as RequestInit;
    const body = JSON.parse(init.body as string);
    // kills 111:18 (sound ""), 122:17 (method ""), 125:27 (Content-Type "")
    expect(body.message.android.notification.sound).toBe('default');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    vi.unstubAllGlobals();
  });

  it('logs the truncated 8-char token success line and no error on a 2xx push', async () => {
    const { fcm, fetchMock } = await pushOk();
    await fcm.sendFCM('ABCDEFGHIJKLMNOP', PAYLOAD);
    void fetchMock;
    // kills 131:9 (if(!res.ok)→if(true)), 134:12 (else {}), 135:19 (log ""),
    //        135:41 (slice removed).
    expect(console.log).toHaveBeenCalledWith('[FCM] Push sent to ABCDEFGH...');
    expect(console.log).not.toHaveBeenCalledWith(expect.stringContaining('ABCDEFGHIJKLMNOP'));
    expect(console.error).not.toHaveBeenCalledWith(
      expect.stringContaining('[FCM] Push failed'),
      expect.anything(),
    );
    vi.unstubAllGlobals();
  });
});

// ===========================================================================
// APNs — notificationSound (silent delivery, Spec §B3).
//   Default (sound on) → aps.sound = "default" (byte-identical to today).
//   OFF (silent)       → aps has NO `sound` field, everything else unchanged.
//   Fan-out wires it per recipient from settings.notificationSound.
// ===========================================================================
describe('apns notificationSound (silent delivery)', () => {
  /** Drive one direct push and capture the APNs body written to the device. */
  async function pushBody(payload: Record<string, unknown>) {
    const h = makeHttp2Fake();
    http2ConnectMock.mockReturnValue(h.client);
    findUniqueMock.mockResolvedValue({ pushToken: 'tok', pushPlatform: 'ios' });
    const p = (await loadApns()).sendPushNotification('u1', payload as never);
    await h.respond({ status: 200 });
    await p;
    return JSON.parse(h.req.write.mock.calls[0][0] as string);
  }

  it('sound ON (default, no silent flag): aps.sound = "default", byte-identical to today', async () => {
    setApnsEnv();
    stubSign();
    const body = await pushBody(PAYLOAD);
    expect(body.aps.sound).toBe('default');
    expect(body.aps['mutable-content']).toBe(1);
    expect(Object.keys(body).sort()).toEqual(['aps', 'conversationId', 'messageId', 'recipientUserId', 'senderId'].sort());
  });

  it('silent=true: aps carries NO sound field, everything else unchanged', async () => {
    setApnsEnv();
    stubSign();
    const body = await pushBody({ ...PAYLOAD, silent: true });
    expect(body.aps).not.toHaveProperty('sound');
    // Alert/badge/mutable-content + routing keys unverändert (nur `sound` fällt weg).
    expect(body.aps.alert).toEqual({ title: 'Anna', body: 'Neue Nachricht' });
    expect(body.aps.badge).toBe(1);
    expect(body.aps['mutable-content']).toBe(1);
    expect(Object.keys(body).sort()).toEqual(['aps', 'conversationId', 'messageId', 'recipientUserId', 'senderId'].sort());
  });

  /** Drive the fan-out with a single offline recipient carrying the given settings. */
  async function fanoutBody(notificationSound: boolean) {
    const h = makeHttp2Fake();
    http2ConnectMock.mockReturnValue(h.client);
    findManyMock.mockResolvedValue([
      { user: { id: 'off-1', name: 'A', pushToken: 'tok-off-1', pushPlatform: 'ios', isOnline: false, settings: { showPushPreview: false, notificationSound } } },
    ]);
    findUniqueMock.mockResolvedValue({ pushToken: 'tok-off-1', pushPlatform: 'ios' });
    const p = (await loadApns()).sendPushToConversation('conv-1', 'sender-x', { ...PAYLOAD, messageType: 'TEXT' } as never);
    await flush();
    await h.respond({ status: 200 });
    await p;
    return JSON.parse(h.req.write.mock.calls[0][0] as string);
  }

  it('fan-out: recipient with notificationSound=false gets a silent push (no sound)', async () => {
    setApnsEnv();
    stubSign();
    const body = await fanoutBody(false);
    expect(body.aps).not.toHaveProperty('sound');
  });

  it('fan-out: recipient with notificationSound=true keeps sound "default"', async () => {
    setApnsEnv();
    stubSign();
    const body = await fanoutBody(true);
    expect(body.aps.sound).toBe('default');
  });
});

// ===========================================================================
// FCM — notificationSound (silent delivery, Spec §B3).
//   OFF (default): no data.silent, channel_id "schnack_messages" (byte-identical).
//   ON (silent):   data.silent="1" + hybrid channel_id "schnack_messages_silent".
//   silent + preview ON: pure data-message still carries silent="1".
// ===========================================================================
describe('fcm notificationSound (silent delivery)', () => {
  async function sendFcmBody(payload: Record<string, unknown>) {
    setFcmEnv();
    stubSign();
    const tokenRes = { ok: true, json: async () => ({ access_token: 'at', expires_in: 3600 }), text: async () => '' };
    const pushRes = { ok: true, json: async () => ({}), text: async () => '' };
    const fetchMock = vi.fn(async (url: string) => (String(url).includes('oauth2') ? tokenRes : pushRes));
    vi.stubGlobal('fetch', fetchMock);
    const fcm = await loadFcm();
    await fcm.sendFCM('device-tok', payload as never);
    const pushCall = fetchMock.mock.calls.find((c) => String(c[0]).includes('messages:send'))!;
    const body = JSON.parse(((pushCall as unknown[])[1] as RequestInit).body as string);
    vi.unstubAllGlobals();
    return body;
  }

  it('sound ON (default): no data.silent, hybrid channel_id "schnack_messages" + sound "default"', async () => {
    const body = await sendFcmBody(PAYLOAD);
    expect(body.message.data).not.toHaveProperty('silent');
    // Non-Silent-Pfad byte-identisch zu heute: notification-Block trägt sound.
    expect(body.message.android.notification).toEqual({
      sound: 'default',
      channel_id: 'schnack_messages',
    });
  });

  it('silent=true (hybrid): data.silent="1" + channel_id "schnack_messages_silent", NO sound field', async () => {
    const body = await sendFcmBody({ ...PAYLOAD, silent: true });
    expect(body.message.data.silent).toBe('1');
    expect(body.message.android.notification.channel_id).toBe('schnack_messages_silent');
    // Spec §B3: im Silent-Fall KEIN sound-Feld (kein irreführendes "default").
    expect(body.message.android.notification).not.toHaveProperty('sound');
    expect(body.message.android.notification).toEqual({
      channel_id: 'schnack_messages_silent',
    });
    // Übriges Verhalten (Hybrid-Message) unverändert.
    expect(body.message.notification).toEqual({ title: 'Anna', body: 'Neue Nachricht' });
    expect(body.message.data.conversationId).toBe('conv-1');
  });

  it('silent + preview ON: PURE data-message still carries silent="1"', async () => {
    const CIPHER = Buffer.from('nonce123456ciphertextbytesAndTag').toString('base64');
    const body = await sendFcmBody({ ...PAYLOAD, silent: true, encContent: CIPHER });
    // Vorschau AN → reine Data-Message (kein notification-Block), silent bleibt gesetzt.
    expect(body.message).not.toHaveProperty('notification');
    expect(body.message.data.silent).toBe('1');
    expect(body.message.data.encContent).toBe(CIPHER);
  });
});
