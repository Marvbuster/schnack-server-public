import { prisma } from '@/lib/prisma';
import { sendFCM } from './fcm';
import { readFileSync } from 'fs';
import { createSign } from 'crypto';
import http2 from 'http2';

// APNs Push Service
// E2E-konform: NUR Absender-Name, KEIN Nachrichteninhalt!

const KEY_ID = process.env.APNS_KEY_ID || '';
const TEAM_ID = process.env.APNS_TEAM_ID || '';
const KEY_PATH = process.env.APNS_KEY_PATH || '';
const BUNDLE_ID = process.env.APNS_BUNDLE_ID || 'de.robware.Schnack';
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

const APNS_HOST = IS_PRODUCTION
  ? 'api.push.apple.com'
  : 'api.sandbox.push.apple.com';

let cachedJWT: { token: string; expiresAt: number } | null = null;
let apnsKey: string | null = null;

export interface PushPayload {
  title: string;
  body: string;
  conversationId: string;
  messageId: string;
  senderId: string;
}

function loadKey(): string | null {
  if (apnsKey) return apnsKey;

  // Option 1: Key als Base64 Env Var (für Coolify/Docker)
  const keyBase64 = process.env.APNS_KEY_BASE64;
  if (keyBase64) {
    apnsKey = Buffer.from(keyBase64, 'base64').toString('utf8');
    return apnsKey;
  }

  // Option 2: Key als Datei (lokale Entwicklung)
  if (!KEY_PATH) return null;
  try {
    apnsKey = readFileSync(/* turbopackIgnore: true */ KEY_PATH, 'utf8');
    return apnsKey;
  } catch {
    console.error('[APNs] Key file not found:', KEY_PATH);
    return null;
  }
}

function generateJWT(): string | null {
  const now = Math.floor(Date.now() / 1000);

  if (cachedJWT && cachedJWT.expiresAt > now + 60) {
    return cachedJWT.token;
  }

  const key = loadKey();
  if (!key || !KEY_ID || !TEAM_ID) return null;

  const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: KEY_ID })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({ iss: TEAM_ID, iat: now })).toString('base64url');
  const signingInput = `${header}.${claims}`;

  const sign = createSign('SHA256');
  sign.update(signingInput);
  const rawSig = sign.sign({ key, dsaEncoding: 'ieee-p1363' }).toString('base64url');

  const token = `${signingInput}.${rawSig}`;
  cachedJWT = { token, expiresAt: now + 3500 }; // ~58 min cache
  return token;
}

export async function sendPushNotification(
  userId: string,
  payload: PushPayload,
): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { pushToken: true, pushPlatform: true },
  });

  if (!user?.pushToken) return;

  if (user.pushPlatform === 'ios') {
    await sendAPNs(user.pushToken, payload);
  } else if (user.pushPlatform === 'android') {
    await sendFCM(user.pushToken, payload);
  }
}

export async function sendPushToConversation(
  conversationId: string,
  excludeUserId: string,
  payload: PushPayload,
): Promise<void> {
  const participants = await prisma.conversationParticipant.findMany({
    where: { conversationId, userId: { not: excludeUserId }, leftAt: null },
    include: { user: { select: { id: true, name: true, pushToken: true, pushPlatform: true, isOnline: true } } },
  });

  const offlineUsers = participants.filter((p) => !p.user.isOnline && p.user.pushToken);

  await Promise.allSettled(
    offlineUsers.map((p) => sendPushNotification(p.user.id, payload)),
  );
}

async function sendAPNs(deviceToken: string, payload: PushPayload, host?: string): Promise<void> {
  const jwt = generateJWT();
  if (!jwt) {
    console.error('[APNs] Not configured — skipping');
    return;
  }
  const apnsHost = host || APNS_HOST;

  const apnsPayload = JSON.stringify({
    aps: {
      alert: {
        title: payload.title,
        body: payload.body,
      },
      sound: 'default',
      badge: 1,
      'mutable-content': 1,
    },
    conversationId: payload.conversationId,
    messageId: payload.messageId,
    senderId: payload.senderId,
  });

  return new Promise((resolve) => {
    const client = http2.connect(`https://${apnsHost}`);

    client.on('error', (err) => {
      console.error('[APNs] Connection error:', err.message);
      client.close();
      resolve();
    });

    const req = client.request({
      ':method': 'POST',
      ':path': `/3/device/${deviceToken}`,
      authorization: `bearer ${jwt}`,
      'apns-topic': BUNDLE_ID,
      'apns-push-type': 'alert',
      'apns-priority': '10',
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(apnsPayload),
    });

    req.setEncoding('utf8');
    let responseData = '';

    req.on('response', (headers) => {
      const status = headers[':status'];
      if (status !== 200) {
        req.on('data', (chunk) => { responseData += chunk; });
        req.on('end', async () => {
          console.error(`[APNs] Error ${status} (${apnsHost}):`, responseData);
          client.close();
          // BadDeviceToken auf Production → Fallback auf Sandbox
          if (responseData.includes('BadDeviceToken') && apnsHost === 'api.push.apple.com') {
            console.log('[APNs] Retrying with sandbox...');
            await sendAPNs(deviceToken, payload, 'api.sandbox.push.apple.com');
          }
          resolve();
        });
      } else {
        console.log(`[APNs] Push sent to ${deviceToken.slice(0, 8)}...`);
        client.close();
        resolve();
      }
    });

    req.write(apnsPayload);
    req.end();
  });
}
