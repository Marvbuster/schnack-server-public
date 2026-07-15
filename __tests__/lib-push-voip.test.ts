import { describe, it, expect, beforeEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';

/**
 * PURE UNIT TESTS für `lib/push/voip.js` — Token-Auswahl nach
 * specs/video-calls.md §14.3:
 *
 *  - iOS-Zweig sendet AUSSCHLIESSLICH an `User.voipPushToken` (PushKit).
 *    Ist er null/leer → SKIP, NIEMALS Fallback auf den Alert-Token
 *    (`pushToken` wäre für apns-push-type:voip garantiert BadDeviceToken).
 *  - Android-Zweig unverändert: FCM-Data-Message an `pushToken`.
 *  - Payload-Feld-Lexikon §8.1 (type/callId/fromUserId/callerName/media/
 *    conversationId/recipientUserId) bleibt unverändert.
 *
 * voip.js importiert mit `node:`-Prefix (anders als apns.ts/fcm.ts) — daher
 * werden hier `node:crypto` und `node:http2` gemockt. Der Prisma-Client wird
 * als Funktionsargument durchgereicht (kein `@/lib/prisma`-Mock nötig).
 */

const { createSignMock, http2ConnectMock } = vi.hoisted(() => ({
  createSignMock: vi.fn(),
  http2ConnectMock: vi.fn(),
}));

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  return { ...actual, createSign: createSignMock };
});

vi.mock('node:http2', () => ({
  default: { connect: http2ConnectMock },
  connect: http2ConnectMock,
}));

vi.spyOn(console, 'log').mockImplementation(() => {});
vi.spyOn(console, 'error').mockImplementation(() => {});

import { sendVoipCallPush } from '@/lib/push/voip.js';

// ---------------------------------------------------------------------------
// Helpers (Muster aus lib-push.test.ts)
// ---------------------------------------------------------------------------

/** createSign()-Stub, dessen .sign() deterministische Bytes liefert. */
function stubSign() {
  const signer = {
    update: vi.fn().mockReturnThis(),
    sign: vi.fn(() => Buffer.from('rawsig')),
  };
  createSignMock.mockReturnValue(signer);
  return signer;
}

/** Fake http2-Client + Request; respond() treibt die APNs-Antwort. */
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

  async function respond({ status }: { status: number }) {
    for (let i = 0; i < 5; i++) await Promise.resolve();
    reqEmitter.emit('response', { ':status': status });
  }

  return { client, req: reqEmitter, respond };
}

function applyEnv(values: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined) delete (process.env as Record<string, string | undefined>)[k];
    else process.env[k] = v;
  }
}

const CALL_INFO = {
  callId: 'a1b2c3d4-0000-4000-8000-000000000001',
  fromUserId: 'caller-1',
  conversationId: 'conv-1',
  media: 'video',
};

const ALERT_TOKEN = 'aler7000feedface';
const VOIP_TOKEN = 'v01dbeefcafe1234';

/** Prisma-Stub: callee unter 'callee-1', caller unter 'caller-1'. */
function prismaWithCallee(callee: Record<string, unknown> | null) {
  const findUnique = vi.fn(async ({ where }: { where: { id: string } }) => {
    if (where.id === 'callee-1') return callee;
    if (where.id === 'caller-1') return { name: 'Anna' };
    return null;
  });
  return { prisma: { user: { findUnique } }, findUnique };
}

// ---------------------------------------------------------------------------

describe('sendVoipCallPush — Token-Auswahl (§14.3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stubSign();
    applyEnv({
      APNS_KEY_ID: 'KEY123',
      APNS_TEAM_ID: 'TEAM456',
      APNS_KEY_BASE64: Buffer.from('-----PRIVATE KEY-----').toString('base64'),
      APNS_KEY_PATH: undefined,
      APNS_BUNDLE_ID: 'com.example.schnack',
      FCM_PROJECT_ID: 'proj-1',
      FCM_CLIENT_EMAIL: 'svc@proj.iam.gserviceaccount.com',
      FCM_PRIVATE_KEY: 'line1\\nline2',
      FCM_PRIVATE_KEY_BASE64: undefined,
    });
  });

  it('lädt voipPushToken mit (select enthält alle drei Push-Felder)', async () => {
    const { prisma, findUnique } = prismaWithCallee(null);
    await sendVoipCallPush(prisma, 'callee-1', CALL_INFO);
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: 'callee-1' },
      select: { pushToken: true, pushPlatform: true, voipPushToken: true },
    });
  });

  it('iOS: sendet an voipPushToken (NICHT an den Alert-Token) mit §8.1-Payload', async () => {
    const { prisma } = prismaWithCallee({
      pushToken: ALERT_TOKEN,
      pushPlatform: 'ios',
      voipPushToken: VOIP_TOKEN,
    });
    const fake = makeHttp2Fake();
    http2ConnectMock.mockReturnValue(fake.client);

    const done = sendVoipCallPush(prisma, 'callee-1', CALL_INFO);
    await fake.respond({ status: 200 });
    await done;

    expect(http2ConnectMock).toHaveBeenCalledTimes(1);
    expect(fake.req.headers[':path']).toBe(`/3/device/${VOIP_TOKEN}`);
    expect(fake.req.headers[':path']).not.toContain(ALERT_TOKEN);
    expect(fake.req.headers['apns-topic']).toBe('com.example.schnack.voip');
    expect(fake.req.headers['apns-push-type']).toBe('voip');

    const payload = JSON.parse(fake.req.write.mock.calls[0][0] as string);
    expect(payload).toEqual({
      aps: {},
      type: 'call',
      callId: CALL_INFO.callId,
      fromUserId: 'caller-1',
      callerName: 'Anna',
      media: 'video',
      conversationId: 'conv-1',
      recipientUserId: 'callee-1',
    });
  });

  it('iOS: voipPushToken null → SKIP, kein Fallback auf pushToken', async () => {
    const { prisma } = prismaWithCallee({
      pushToken: ALERT_TOKEN,
      pushPlatform: 'ios',
      voipPushToken: null,
    });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await sendVoipCallPush(prisma, 'callee-1', CALL_INFO);

    expect(http2ConnectMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining('no voipPushToken for iOS callee callee-1'),
    );
    vi.unstubAllGlobals();
  });

  it('iOS: voipPushToken leer ("") → ebenfalls SKIP', async () => {
    const { prisma } = prismaWithCallee({
      pushToken: ALERT_TOKEN,
      pushPlatform: 'ios',
      voipPushToken: '',
    });
    await sendVoipCallPush(prisma, 'callee-1', CALL_INFO);
    expect(http2ConnectMock).not.toHaveBeenCalled();
  });

  it('Android: unverändert FCM an pushToken (voipPushToken irrelevant)', async () => {
    const { prisma } = prismaWithCallee({
      pushToken: ALERT_TOKEN,
      pushPlatform: 'android',
      voipPushToken: VOIP_TOKEN, // darf den Android-Pfad NICHT beeinflussen
    });
    const fetchMock = vi
      .fn()
      // 1. Call: OAuth-Token-Exchange
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ access_token: 'at-1', expires_in: 3600 }),
      })
      // 2. Call: messages:send
      .mockResolvedValueOnce({ ok: true, text: async () => '' });
    vi.stubGlobal('fetch', fetchMock);

    await sendVoipCallPush(prisma, 'callee-1', CALL_INFO);

    expect(http2ConnectMock).not.toHaveBeenCalled();
    const sendCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes('fcm.googleapis.com'),
    );
    expect(sendCall).toBeDefined();
    const { message } = JSON.parse(sendCall![1].body as string);
    expect(message.token).toBe(ALERT_TOKEN);
    expect(message.android).toEqual({ priority: 'high' });
    expect(message.data).toEqual({
      type: 'call',
      callId: CALL_INFO.callId,
      fromUserId: 'caller-1',
      callerName: 'Anna',
      media: 'video',
      conversationId: 'conv-1',
      recipientUserId: 'callee-1',
    });
    vi.unstubAllGlobals();
  });

  it('Android: ohne pushToken → kein FCM-Versand', async () => {
    const { prisma } = prismaWithCallee({
      pushToken: null,
      pushPlatform: 'android',
      voipPushToken: null,
    });
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await sendVoipCallPush(prisma, 'callee-1', CALL_INFO);
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('unbekannter Callee → nichts passiert (kein Throw)', async () => {
    const { prisma } = prismaWithCallee(null);
    await expect(sendVoipCallPush(prisma, 'callee-1', CALL_INFO)).resolves.toBeUndefined();
    expect(http2ConnectMock).not.toHaveBeenCalled();
  });
});
