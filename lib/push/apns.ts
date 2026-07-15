import { prisma } from '@/lib/prisma';
import { sendFCM } from './fcm';
import { pushText, resolvePushLocale } from '@/lib/i18n';
import { readFileSync } from 'fs';
import { createSign } from 'crypto';
import http2 from 'http2';

// APNs Push Service
// E2E-konform: NUR Absender-Name, KEIN Nachrichteninhalt!

const KEY_ID = process.env.APNS_KEY_ID || '';
const TEAM_ID = process.env.APNS_TEAM_ID || '';
const KEY_PATH = process.env.APNS_KEY_PATH || '';
const BUNDLE_ID = process.env.APNS_BUNDLE_ID || 'com.example.schnack';
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

const APNS_HOST = IS_PRODUCTION
  ? 'api.push.apple.com'
  : 'api.sandbox.push.apple.com';

let cachedJWT: { token: string; expiresAt: number } | null = null;
let apnsKey: string | null = null;

export interface PushPayload {
  title: string;
  // Optional: der Message-Push-Body wird pro Empfänger in dessen gespeicherter
  // Geräte-Locale gerendert (sendPushToConversation, specs/i18n.md G8/E9) — der
  // auslösende Aufrufer übergibt KEINEN deutschen Literal-Text mehr. Direkte
  // sendPushNotification-Aufrufer setzen `body` selbst.
  body?: string;
  conversationId: string;
  messageId: string;
  senderId: string;
  // Ziel-Account (Empfänger-userId). Auf Multi-Account-Geräten teilen sich alle Konten
  // EINEN Device-Token → beim Tap muss der Client auf genau dieses Profil umschalten, bevor
  // er die Konversation öffnet (sonst „Laden fehlgeschlagen" im falschen Account). Wird
  // zentral in sendPushNotification gesetzt. Feldname cross-platform identisch.
  recipientUserId?: string;
  // E2E-Push-Vorschau (opt-in): NUR der bereits gespeicherte Ciphertext der
  // Empfänger-Kopie (MessageRecipient.content, Base64) — niemals Klartext.
  // Nur gesetzt, wenn der Empfänger showPushPreview=true hat. Feldnamen
  // cross-platform identisch (case-sensitive): encContent, x3dhHeader.
  encContent?: string;
  x3dhHeader?: string;
  // Nachrichtentyp (MessageType). Vorschau NUR für TEXT — Medien (IMAGE/VIDEO/
  // VOICE/DOCUMENT/GAME) bekommen wie heute einen generischen Banner (Spec §5).
  // Wird nie in die Device-Payload geschrieben (nur Steuerung des Preview-Pfads).
  messageType?: string;
  // Stille Zustellung (Empfänger hat notificationSound=false, Spec §B3). Pro
  // Empfänger gesetzt (wie encContent). APNs: `sound`-Feld weglassen; FCM:
  // data.silent="1" + Silent-Channel. Nie selbst in die Payload geschrieben.
  silent?: boolean;
}

// APNs-Payload-Limit 4 KB. Bleibt der serialisierte Payload mit encContent
// darüber, wird encContent weggelassen (Fallback generisch). Ciphertext ist
// NICHT kürzbar (AES-GCM-Integrität).
const APNS_PREVIEW_MAX_BYTES = 3500;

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

  // Ziel-Account in die Payload heben (zentral, deckt ALLE Aufrufer inkl. Fan-out ab):
  // Multi-Account-Geräte routen den Tap darüber aufs richtige Profil.
  const routed: PushPayload = { ...payload, recipientUserId: userId };

  if (user.pushPlatform === 'ios') {
    await sendAPNs(user.pushToken, routed);
  } else if (user.pushPlatform === 'android') {
    await sendFCM(user.pushToken, routed);
  }
}

export async function sendPushToConversation(
  conversationId: string,
  excludeUserId: string,
  payload: PushPayload,
): Promise<void> {
  const participants = await prisma.conversationParticipant.findMany({
    where: { conversationId, userId: { not: excludeUserId }, leftAt: null },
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

  // Stummgeschaltete Empfänger ausschließen (specs/mute-conversation.md §4): kein Push,
  // solange mutedUntil in der Zukunft liegt. In-App (Unread etc.) bleibt unberührt.
  const now = new Date();
  const offlineUsers = participants.filter(
    (p) =>
      !p.user.isOnline &&
      p.user.pushToken &&
      !(p.mutedUntil && p.mutedUntil > now),
  );

  // E2E-Push-Vorschau: pro Empfänger den bereits gespeicherten Ciphertext seiner
  // MessageRecipient-Kopie durchreichen — NUR wenn showPushPreview=true UND es
  // sich um eine TEXT-Nachricht handelt (keine Medien-Vorschau, Spec §5). Der
  // Server entschlüsselt nichts. Ciphertexte werden nur geladen, wenn überhaupt
  // ein Empfänger die Vorschau aktiviert hat (Default AUS = kein DB-Roundtrip).
  const isTextMessage = payload.messageType === 'TEXT';
  const previewUsers = isTextMessage
    ? offlineUsers.filter((p) => p.user.settings?.showPushPreview)
    : [];
  const recipientMap = new Map<string, { content: string; x3dhHeader: string | null }>();
  if (previewUsers.length > 0 && payload.messageId) {
    // Nur die Rows der Opt-in-Empfänger laden (nicht alle Empfänger der Nachricht).
    const rows = await prisma.messageRecipient.findMany({
      where: {
        messageId: payload.messageId,
        recipientId: { in: previewUsers.map((p) => p.user.id) },
      },
      select: { recipientId: true, content: true, x3dhHeader: true },
    });
    for (const r of rows) {
      recipientMap.set(r.recipientId, { content: r.content, x3dhHeader: r.x3dhHeader });
    }
  }

  await Promise.allSettled(
    offlineUsers.map((p) => {
      // Body in der gespeicherten Geräte-Locale des Empfängers rendern (E9). Der
      // Titel bleibt der Absender-/Gruppenname (dynamisch, nicht lokalisiert).
      const locale = resolvePushLocale(p.user.pushLocale);
      let perUserPayload: PushPayload = {
        ...payload,
        body: pushText(locale, 'new_message'),
      };
      if (isTextMessage && p.user.settings?.showPushPreview) {
        const row = recipientMap.get(p.user.id);
        // Legacy-Nachrichten ohne MessageRecipient-Row → generischer Fallback.
        if (row) {
          perUserPayload = {
            ...perUserPayload,
            encContent: row.content,
            x3dhHeader: row.x3dhHeader ?? undefined,
          };
        }
      }
      // Stille Zustellung pro Empfänger (notificationSound=false, Spec §B3) —
      // gleiche Per-Empfänger-Mechanik wie die Vorschau. Default true = laut.
      if (p.user.settings?.notificationSound === false) {
        perUserPayload = { ...perUserPayload, silent: true };
      }
      return sendPushNotification(p.user.id, perUserPayload);
    }),
  );
}

async function sendAPNs(deviceToken: string, payload: PushPayload, host?: string): Promise<void> {
  const jwt = generateJWT();
  if (!jwt) {
    console.error('[APNs] Not configured — skipping');
    return;
  }
  const apnsHost = host || APNS_HOST;

  // mutable-content: 1 wird unverändert IMMER gesetzt (wie bisher) — nötig, damit
  // die iOS Notification Service Extension überhaupt läuft, und verhaltensneutral
  // für Altclients ohne Extension. So bleibt der Payload bei showPushPreview=false
  // byte-identisch zu heute.
  const root: Record<string, unknown> = {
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
  };
  // Ziel-Account fürs Multi-Account-Routing beim Tap (nur setzen, wenn vorhanden →
  // byte-identisch zu heute für Single-Account/Altclients).
  if (payload.recipientUserId) root.recipientUserId = payload.recipientUserId;

  // Stille Zustellung (notificationSound=false): `sound`-Feld weglassen. Ohne
  // silent bleibt der Payload byte-identisch zu heute (sound an Originalposition).
  if (payload.silent) {
    delete (root.aps as Record<string, unknown>).sound;
  }

  // E2E-Push-Vorschau: gespeicherten Ciphertext (+ opaken x3dhHeader) durchreichen.
  if (payload.encContent) {
    root.encContent = payload.encContent;
    if (payload.x3dhHeader) root.x3dhHeader = payload.x3dhHeader;
    // 4-KB-Guard: sprengt der Payload das APNs-Limit → encContent weglassen
    // (Fallback generisch, byte-identisch zu heute). Ciphertext nicht kürzen.
    if (Buffer.byteLength(JSON.stringify(root)) > APNS_PREVIEW_MAX_BYTES) {
      delete root.encContent;
      delete root.x3dhHeader;
    }
  }

  const apnsPayload = JSON.stringify(root);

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
