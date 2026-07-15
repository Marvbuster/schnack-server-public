import { prisma } from '@/lib/prisma';
import { pushText, resolvePushLocale, type Locale } from '@/lib/i18n';
import { readFileSync } from 'fs';
import { createSign } from 'crypto';
import http2 from 'http2';

// Broadcast-Push — schlanker, Conversation-freier Sendepfad an eine userId-Liste.
// Anders als der Message-Push (sendPushToConversation) trägt ein Broadcast KEIN
// encContent, KEINE messageId und keinen Krypto-Bezug (Spec §0/§3): der Server
// ist Autor, der Titel darf im Klartext im Push stehen.
//
// APNs-Alert: { title: "Ankündigung", body: <broadcast.title> }
// FCM: Hybrid (notification-Block + data), kein Background-Processing nötig.
// Data/UserInfo: { type: "broadcast", broadcastId } für den Deep-Link.
//
// Fire-and-forget: Fehler pro Empfänger werden geschluckt (wie der bestehende
// Message-Push). Kein Delivered-POST, keine Retries.

const KEY_ID = process.env.APNS_KEY_ID || '';
const TEAM_ID = process.env.APNS_TEAM_ID || '';
const KEY_PATH = process.env.APNS_KEY_PATH || '';
const BUNDLE_ID = process.env.APNS_BUNDLE_ID || 'com.example.schnack';
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

const APNS_HOST = IS_PRODUCTION ? 'api.push.apple.com' : 'api.sandbox.push.apple.com';

// FCM Service Account
const PROJECT_ID = process.env.FCM_PROJECT_ID || '';
const CLIENT_EMAIL = process.env.FCM_CLIENT_EMAIL || '';
const PRIVATE_KEY = process.env.FCM_PRIVATE_KEY_BASE64
  ? Buffer.from(process.env.FCM_PRIVATE_KEY_BASE64, 'base64').toString('utf8')
  : (process.env.FCM_PRIVATE_KEY || '').replace(/\\n/g, '\n');

let cachedJWT: { token: string; expiresAt: number } | null = null;
let cachedAccessToken: { token: string; expiresAt: number } | null = null;
let apnsKey: string | null = null;

function loadKey(): string | null {
  if (apnsKey) return apnsKey;
  const keyBase64 = process.env.APNS_KEY_BASE64;
  if (keyBase64) {
    apnsKey = Buffer.from(keyBase64, 'base64').toString('utf8');
    return apnsKey;
  }
  if (!KEY_PATH) return null;
  try {
    apnsKey = readFileSync(/* turbopackIgnore: true */ KEY_PATH, 'utf8');
    return apnsKey;
  } catch {
    console.error('[Broadcast][APNs] Key file not found:', KEY_PATH);
    return null;
  }
}

function generateAPNsJWT(): string | null {
  const now = Math.floor(Date.now() / 1000);
  if (cachedJWT && cachedJWT.expiresAt > now + 60) return cachedJWT.token;

  const key = loadKey();
  if (!key || !KEY_ID || !TEAM_ID) return null;

  const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: KEY_ID })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({ iss: TEAM_ID, iat: now })).toString('base64url');
  const signingInput = `${header}.${claims}`;
  const sign = createSign('SHA256');
  sign.update(signingInput);
  const rawSig = sign.sign({ key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  const token = `${signingInput}.${rawSig}`;
  cachedJWT = { token, expiresAt: now + 3500 };
  return token;
}

async function getFCMAccessToken(): Promise<string | null> {
  if (!PROJECT_ID || !CLIENT_EMAIL || !PRIVATE_KEY) return null;
  if (cachedAccessToken && Date.now() / 1000 < cachedAccessToken.expiresAt - 60) {
    return cachedAccessToken.token;
  }

  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claims = Buffer.from(
    JSON.stringify({
      iss: CLIENT_EMAIL,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    }),
  ).toString('base64url');
  const signingInput = `${header}.${claims}`;
  const sign = createSign('SHA256');
  sign.update(signingInput);
  let signature: string;
  try {
    signature = sign.sign(PRIVATE_KEY, 'base64url');
  } catch (err) {
    console.error('[Broadcast][FCM] JWT signing failed — PRIVATE_KEY invalid:', err);
    return null;
  }
  const jwt = `${signingInput}.${signature}`;

  try {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
    });
    if (!res.ok) {
      console.error(`[Broadcast][FCM] Token exchange failed: ${res.status}`);
      return null;
    }
    const data = (await res.json()) as { access_token: string; expires_in: number };
    cachedAccessToken = { token: data.access_token, expiresAt: now + data.expires_in };
    return data.access_token;
  } catch (err) {
    console.error('[Broadcast][FCM] Token exchange error:', err);
    return null;
  }
}

// Conversation-freier „einfacher" Push: fester Klartext-Titel/Body + flache
// data-Map (kein encContent, kein Krypto-Bezug). Broadcast UND Gruppen-Einladung
// teilen sich dieselbe Sende-Mechanik (Spec group-join-v2 §2 spiegelt Broadcast).
interface SimplePush {
  /** APNs alert.title / FCM notification.title (Klartext, Server ist Autor). */
  title: string;
  /** APNs alert.body / FCM notification.body. */
  body: string;
  /** Flache String-Map → APNs top-level + FCM data (Deep-Link, z. B. { type, inviteId }). */
  data: Record<string, string>;
}

function sendSimpleAPNs(deviceToken: string, push: SimplePush, host?: string): Promise<void> {
  const jwt = generateAPNsJWT();
  if (!jwt) {
    console.error('[Push][APNs] Not configured — skipping');
    return Promise.resolve();
  }
  const apnsHost = host || APNS_HOST;

  // Kein encContent/messageId → die iOS-NSE lässt den Push unverändert durch.
  const root: Record<string, unknown> = {
    aps: {
      alert: { title: push.title, body: push.body },
      sound: 'default',
      badge: 1,
      'mutable-content': 1,
    },
    ...push.data,
  };
  const apnsPayload = JSON.stringify(root);

  return new Promise((resolve) => {
    const client = http2.connect(`https://${apnsHost}`);
    client.on('error', (err) => {
      console.error('[Push][APNs] Connection error:', err.message);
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
        req.on('data', (chunk) => {
          responseData += chunk;
        });
        req.on('end', async () => {
          console.error(`[Push][APNs] Error ${status} (${apnsHost}):`, responseData);
          client.close();
          if (responseData.includes('BadDeviceToken') && apnsHost === 'api.push.apple.com') {
            await sendSimpleAPNs(deviceToken, push, 'api.sandbox.push.apple.com');
          }
          resolve();
        });
      } else {
        client.close();
        resolve();
      }
    });
    req.write(apnsPayload);
    req.end();
  });
}

async function sendSimpleFCM(deviceToken: string, push: SimplePush): Promise<void> {
  const accessToken = await getFCMAccessToken();
  if (!accessToken) {
    console.error('[Push][FCM] Not configured — skipping');
    return;
  }

  const message = {
    token: deviceToken,
    notification: { title: push.title, body: push.body },
    data: push.data,
    android: {
      priority: 'high' as const,
      notification: { sound: 'default', channel_id: 'schnack_messages' },
    },
  };

  try {
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${PROJECT_ID}/messages:send`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ message }),
    });
    if (!res.ok) {
      const error = await res.text();
      console.error(`[Push][FCM] Push failed (${res.status}):`, error);
    }
  } catch (err) {
    console.error('[Push][FCM] Push error:', err);
  }
}

/**
 * Simple-Push an eine Liste von userIds. Lädt die Push-Tokens + gespeicherte
 * Geräte-Locale, baut den Push pro Empfänger in dessen Sprache (specs/i18n.md
 * G8/E9), wählt APNs/FCM anhand `pushPlatform`, schluckt Fehler pro Empfänger.
 */
async function fanOutSimplePush(
  userIds: string[],
  build: (locale: Locale) => SimplePush,
): Promise<void> {
  if (userIds.length === 0) return;

  const users = await prisma.user.findMany({
    where: { id: { in: userIds }, pushToken: { not: null } },
    select: { pushToken: true, pushPlatform: true, pushLocale: true },
  });

  await Promise.allSettled(
    users.map((u) => {
      if (!u.pushToken) return Promise.resolve();
      // Push-Text in der gespeicherten Geräte-Locale rendern (Fallback DE).
      const push = build(resolvePushLocale(u.pushLocale));
      if (u.pushPlatform === 'ios') {
        return sendSimpleAPNs(u.pushToken, push);
      } else if (u.pushPlatform === 'android') {
        return sendSimpleFCM(u.pushToken, push);
      }
      return Promise.resolve();
    }),
  );
}

/** Broadcast-Push (Titel „Ankündigung", data { type: "broadcast", broadcastId }). */
export async function sendBroadcastPush(
  userIds: string[],
  title: string,
  broadcastId: string,
): Promise<void> {
  // Titel lokalisiert (Empfänger-Locale); Body = vom Admin gesetzter Broadcast-
  // Titel (Klartext, Server ist Autor — nicht übersetzbar).
  return fanOutSimplePush(userIds, (locale) => ({
    title: pushText(locale, 'announcement'),
    body: title,
    data: { type: 'broadcast', broadcastId },
  }));
}

/**
 * Gruppen-Einladungs-Push (Spec group-join-v2 §2): Titel „Gruppen-Einladung",
 * Body „{inviterName} hat dich in ‚{groupName}' eingeladen", data { type: "group-invite", inviteId }.
 * Titel + Body werden in der gespeicherten Geräte-Locale des Empfängers gerendert
 * (E9); Einlader-/Gruppenname liegen server-seitig im Klartext vor (kein Krypto-Bezug).
 */
export async function sendGroupInvitePush(
  userIds: string[],
  inviterName: string,
  groupName: string,
  inviteId: string,
): Promise<void> {
  return fanOutSimplePush(userIds, (locale) => ({
    title: pushText(locale, 'group_invite_title'),
    body: pushText(locale, 'group_invite_body', { inviterName, groupName }),
    data: { type: 'group-invite', inviteId },
  }));
}
