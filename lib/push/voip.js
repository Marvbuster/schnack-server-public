// VoIP-Call-Push für 1:1-WebRTC-Anrufe (specs/video-calls.md §8).
//
// Warum plain JS + Duplikation der Transport-Minimallogik aus apns.ts/fcm.ts:
// der Aufrufer ist server.js (ROHE Quelle, kein Next/TS-Build) — er kann die
// TypeScript-Module lib/push/apns.ts / fcm.ts nicht importieren. Dieses Modul
// nutzt dieselben ENV-Variablen (APNS_*, FCM_*) und liegt unter lib/ (wird vom
// Dockerfile-Prod-Stage komplett mit-COPYt).
//
// E2E-konform: die Payload enthält NUR Call-Metadaten — callId, fromUserId,
// callerName (Anzeigename), media, conversationId, recipientUserId. KEIN SDP,
// KEIN `payload`-Ciphertext, kein Nachrichteninhalt.
//
// - iOS:     APNs PushKit (apns-push-type: voip, Topic "<bundle>.voip") an den
//            EIGENEN VoIP-Device-Token (User.voipPushToken, Contract §14).
//            Ist keiner registriert → SKIP, NIEMALS Fallback auf den Alert-
//            Token (pushToken): der ist für push-type voip garantiert
//            BadDeviceToken und würde nur APNs-Fehlerrauschen erzeugen.
// - Android: High-Priority-FCM-**Data**-Message (kein notification-Block) →
//            onMessageReceived läuft auch im Background/Killed-Zustand und
//            kann ConnectionService/Full-Screen-Intent starten.

import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http2 from 'node:http2';

// --- Payload-Builder (pur, testbar) ------------------------------------------

/**
 * @typedef {{ callId: string, fromUserId: string, conversationId: string, media: string }} CallPushInfo
 */

/**
 * APNs-VoIP-Payload (JSON-Body). `aps` bleibt leer — PushKit-Pushes tragen
 * keine sichtbare Notification, CallKit übernimmt die UI.
 * @param {CallPushInfo} info
 * @param {string} callerName
 * @param {string} recipientUserId
 */
export function buildVoipApnsPayload(info, callerName, recipientUserId) {
  return {
    aps: {},
    type: 'call',
    callId: info.callId,
    fromUserId: info.fromUserId,
    callerName,
    media: info.media,
    conversationId: info.conversationId,
    recipientUserId,
  };
}

/**
 * FCM-v1-Message: reine Data-Message mit High-Priority (Android weckt die App
 * zuverlässig; ein notification-Block würde onMessageReceived im Killed-Zustand
 * umgehen). Alle data-Werte müssen Strings sein.
 * @param {string} deviceToken
 * @param {CallPushInfo} info
 * @param {string} callerName
 * @param {string} recipientUserId
 */
export function buildVoipFcmMessage(deviceToken, info, callerName, recipientUserId) {
  return {
    token: deviceToken,
    data: {
      type: 'call',
      callId: info.callId,
      fromUserId: info.fromUserId,
      callerName,
      media: info.media,
      conversationId: info.conversationId,
      recipientUserId,
    },
    android: { priority: 'high' },
  };
}

// --- APNs (PushKit) -----------------------------------------------------------

let cachedApnsJwt = null; // { token, expiresAt }
let cachedApnsKey = null;

function loadApnsKey() {
  if (cachedApnsKey) return cachedApnsKey;
  const keyBase64 = process.env.APNS_KEY_BASE64;
  if (keyBase64) {
    cachedApnsKey = Buffer.from(keyBase64, 'base64').toString('utf8');
    return cachedApnsKey;
  }
  const keyPath = process.env.APNS_KEY_PATH;
  if (!keyPath) return null;
  try {
    cachedApnsKey = readFileSync(keyPath, 'utf8');
    return cachedApnsKey;
  } catch {
    console.error('[VoIP] APNs key file not found:', keyPath);
    return null;
  }
}

function apnsJwt() {
  const now = Math.floor(Date.now() / 1000);
  if (cachedApnsJwt && cachedApnsJwt.expiresAt > now + 60) return cachedApnsJwt.token;

  const key = loadApnsKey();
  const keyId = process.env.APNS_KEY_ID;
  const teamId = process.env.APNS_TEAM_ID;
  if (!key || !keyId || !teamId) return null;

  const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: keyId })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({ iss: teamId, iat: now })).toString('base64url');
  const signingInput = `${header}.${claims}`;
  const sign = createSign('SHA256');
  sign.update(signingInput);
  const sig = sign.sign({ key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  const token = `${signingInput}.${sig}`;
  cachedApnsJwt = { token, expiresAt: now + 3500 };
  return token;
}

function sendApnsVoip(deviceToken, body) {
  const jwt = apnsJwt();
  if (!jwt) {
    console.error('[VoIP] APNs not configured — skipping');
    return Promise.resolve();
  }
  const bundleId = process.env.APNS_BUNDLE_ID || 'com.example.schnack';
  const host =
    process.env.NODE_ENV === 'production' ? 'api.push.apple.com' : 'api.sandbox.push.apple.com';
  const payload = JSON.stringify(body);

  return new Promise((resolve) => {
    const client = http2.connect(`https://${host}`);
    client.on('error', (err) => {
      console.error('[VoIP] APNs connection error:', err.message);
      client.close();
      resolve();
    });
    const req = client.request({
      ':method': 'POST',
      ':path': `/3/device/${deviceToken}`,
      authorization: `bearer ${jwt}`,
      // PushKit: eigenes VoIP-Topic + push-type voip, sofortige Zustellung.
      'apns-topic': `${bundleId}.voip`,
      'apns-push-type': 'voip',
      'apns-priority': '10',
      'content-type': 'application/json',
      'content-length': Buffer.byteLength(payload),
    });
    req.setEncoding('utf8');
    let responseData = '';
    req.on('response', (headers) => {
      const status = headers[':status'];
      if (status !== 200) {
        req.on('data', (chunk) => {
          responseData += chunk;
        });
        req.on('end', () => {
          console.error(`[VoIP] APNs error ${status}:`, responseData);
          client.close();
          resolve();
        });
      } else {
        console.log(`[VoIP] APNs push sent to ${deviceToken.slice(0, 8)}...`);
        client.close();
        resolve();
      }
    });
    req.write(payload);
    req.end();
  });
}

// --- FCM (High-Priority-Data) ---------------------------------------------------

let cachedFcmToken = null; // { token, expiresAt }

async function fcmAccessToken() {
  const projectId = process.env.FCM_PROJECT_ID;
  const clientEmail = process.env.FCM_CLIENT_EMAIL;
  const privateKey = process.env.FCM_PRIVATE_KEY_BASE64
    ? Buffer.from(process.env.FCM_PRIVATE_KEY_BASE64, 'base64').toString('utf8')
    : (process.env.FCM_PRIVATE_KEY || '').replace(/\\n/g, '\n');
  if (!projectId || !clientEmail || !privateKey) return null;

  const now = Math.floor(Date.now() / 1000);
  if (cachedFcmToken && now < cachedFcmToken.expiresAt - 60) return cachedFcmToken.token;

  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claims = Buffer.from(
    JSON.stringify({
      iss: clientEmail,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    }),
  ).toString('base64url');
  const signingInput = `${header}.${claims}`;
  const sign = createSign('SHA256');
  sign.update(signingInput);
  let signature;
  try {
    signature = sign.sign(privateKey, 'base64url');
  } catch (err) {
    console.error('[VoIP] FCM JWT signing failed:', err?.message);
    return null;
  }

  try {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${signingInput}.${signature}`,
    });
    if (!res.ok) {
      console.error(`[VoIP] FCM token exchange failed: ${res.status}`);
      return null;
    }
    const data = await res.json();
    cachedFcmToken = { token: data.access_token, expiresAt: now + data.expires_in };
    return data.access_token;
  } catch (err) {
    console.error('[VoIP] FCM token exchange error:', err?.message);
    return null;
  }
}

async function sendFcmVoip(message) {
  const accessToken = await fcmAccessToken();
  const projectId = process.env.FCM_PROJECT_ID;
  if (!accessToken || !projectId) {
    console.error('[VoIP] FCM not configured — skipping');
    return;
  }
  try {
    const res = await fetch(
      `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ message }),
      },
    );
    if (!res.ok) {
      console.error(`[VoIP] FCM push failed (${res.status}):`, await res.text());
    } else {
      console.log(`[VoIP] FCM push sent to ${message.token.slice(0, 8)}...`);
    }
  } catch (err) {
    console.error('[VoIP] FCM push error:', err?.message);
  }
}

// --- Entry point ---------------------------------------------------------------

/**
 * VoIP-Push an einen offline/nicht-erreichbaren Callee (Spec §8). Fire-and-
 * forget vom call:offer-Handler; Fehler werden geloggt, nie geworfen.
 *
 * @param {any} prisma Prisma-Client (von server.js durchgereicht)
 * @param {string} calleeUserId Ziel-User (Empfänger des Anrufs)
 * @param {CallPushInfo} info Call-Metadaten (NIE `payload`!)
 */
export async function sendVoipCallPush(prisma, calleeUserId, info) {
  try {
    const [callee, caller] = await Promise.all([
      prisma.user.findUnique({
        where: { id: calleeUserId },
        select: { pushToken: true, pushPlatform: true, voipPushToken: true },
      }),
      prisma.user.findUnique({
        where: { id: info.fromUserId },
        select: { name: true },
      }),
    ]);
    if (!callee) return;
    const callerName = caller?.name || 'Unbekannt';

    if (callee.pushPlatform === 'ios') {
      // §14.3: iOS sendet AUSSCHLIESSLICH an den PushKit-VoIP-Token. Kein
      // Fallback auf den Alert-Token (wäre garantiert BadDeviceToken).
      if (!callee.voipPushToken) {
        console.log(`[VoIP] no voipPushToken for iOS callee ${calleeUserId} — skipping`);
        return;
      }
      await sendApnsVoip(
        callee.voipPushToken,
        buildVoipApnsPayload(info, callerName, calleeUserId),
      );
    } else if (callee.pushPlatform === 'android') {
      // Android-Zweig unverändert: FCM-Data-Message an den bestehenden Token.
      if (!callee.pushToken) return;
      await sendFcmVoip(buildVoipFcmMessage(callee.pushToken, info, callerName, calleeUserId));
    }
  } catch (err) {
    console.error('[VoIP] call push failed:', err?.message);
  }
}
