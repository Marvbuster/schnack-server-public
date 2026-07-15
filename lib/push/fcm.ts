// Firebase Cloud Messaging (FCM) v1 API — Push Notifications für Android
// Nutzt Service Account JWT für OAuth2 Token, dann FCM HTTP v1 API

import { createSign } from 'crypto';
import { prisma } from '@/lib/prisma';

interface FCMPayload {
  title: string;
  // Optional analog zu PushPayload (apns.ts): der Message-Push-Body wird pro
  // Empfänger lokalisiert und ist beim Aufruf immer gesetzt; nur der TYP ist
  // optional, damit PushPayload strukturell zuweisbar bleibt.
  body?: string;
  conversationId: string;
  messageId?: string;
  senderId?: string;
  // Ziel-Account (Empfänger-userId) fürs Multi-Account-Tap-Routing — s. apns.ts.
  recipientUserId?: string;
  // E2E-Push-Vorschau (opt-in): NUR der bereits gespeicherte Ciphertext der
  // Empfänger-Kopie (Base64) — niemals Klartext. Feldnamen cross-platform
  // identisch (case-sensitive): encContent, x3dhHeader.
  encContent?: string;
  x3dhHeader?: string;
  // Stille Zustellung (Empfänger hat notificationSound=false, Spec §B3): data.silent="1"
  // + Hybrid-Notification-Block auf den Silent-Channel. Pro Empfänger gesetzt.
  silent?: boolean;
}

// FCM-Payload-Limit 4 KB (data). Sprengt encContent das Limit → weglassen.
const FCM_PREVIEW_MAX_BYTES = 3500;

// Service Account Config — Key als Base64 (Coolify) oder direkt (lokal)
const PROJECT_ID = process.env.FCM_PROJECT_ID || '';
const CLIENT_EMAIL = process.env.FCM_CLIENT_EMAIL || '';
const PRIVATE_KEY = process.env.FCM_PRIVATE_KEY_BASE64
  ? Buffer.from(process.env.FCM_PRIVATE_KEY_BASE64, 'base64').toString('utf8')
  : (process.env.FCM_PRIVATE_KEY || '').replace(/\\n/g, '\n');

let cachedAccessToken: { token: string; expiresAt: number } | null = null;

/**
 * OAuth2 Access Token für FCM v1 API generieren (JWT → Google Token Endpoint)
 */
async function getAccessToken(): Promise<string | null> {
  if (!PROJECT_ID || !CLIENT_EMAIL || !PRIVATE_KEY) {
    return null;
  }

  // Cache prüfen
  if (cachedAccessToken && Date.now() / 1000 < cachedAccessToken.expiresAt - 60) {
    return cachedAccessToken.token;
  }

  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({
    iss: CLIENT_EMAIL,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600,
  })).toString('base64url');

  const signingInput = `${header}.${claims}`;
  const sign = createSign('SHA256');
  sign.update(signingInput);
  let signature: string;
  try {
    signature = sign.sign(PRIVATE_KEY, 'base64url');
  } catch (err) {
    console.error('[FCM] JWT signing failed — PRIVATE_KEY invalid:', err);
    return null;
  }
  const jwt = `${signingInput}.${signature}`;

  // JWT gegen Access Token tauschen
  try {
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
    });

    if (!res.ok) {
      const errBody = await res.text();
      console.error(`[FCM] Token exchange failed: ${res.status} ${errBody}`);
      return null;
    }

    const data = await res.json() as { access_token: string; expires_in: number };
    cachedAccessToken = {
      token: data.access_token,
      expiresAt: now + data.expires_in,
    };
    return data.access_token;
  } catch (err) {
    console.error('[FCM] Token exchange error:', err);
    return null;
  }
}

/**
 * FCM Push an ein einzelnes Android-Gerät senden
 */
export async function sendFCM(deviceToken: string, payload: FCMPayload): Promise<void> {
  // Kurzlog
  const accessToken = await getAccessToken();
  if (!accessToken) {
    console.error('[FCM] Not configured or token exchange failed — skipping');
    return;
  }

  // FCM data-Werte müssen Strings sein; encContent/x3dhHeader sind bereits Base64/
  // JSON-Strings. Nur bei aktiver Vorschau gesetzt, sonst byte-identisch zu heute.
  const data: Record<string, string> = {
    conversationId: payload.conversationId,
    senderId: payload.senderId || '',
  };
  // Ziel-Account fürs Multi-Account-Tap-Routing (nur wenn vorhanden → byte-identisch
  // zu heute für Single-Account/Altclients).
  if (payload.recipientUserId) data.recipientUserId = payload.recipientUserId;
  // messageId nur setzen, wenn nicht leer (Spec §B3): ein ""-Platzhalter würde den
  // Android-Handler sinnlose Delivered-POSTs mit Leerstring auslösen lassen.
  if (payload.messageId) data.messageId = payload.messageId;

  // Stille Zustellung (notificationSound=false, Spec §B3): silent-Flag in die
  // Data-Map (auch in der reinen Data-Message, da `data` per Referenz geteilt wird).
  if (payload.silent) data.silent = '1';

  // Heutige Hybrid-Message (notification-Block + data). Empfänger OHNE Vorschau
  // bekommen exakt das — byte-identisch zum bisherigen Verhalten. Bei silent wählt
  // der Notification-Block den Silent-Channel (Client: setSound(null, null)).
  const notificationMessage = {
    token: deviceToken,
    notification: {
      title: payload.title,
      body: payload.body,
    },
    data,
    android: {
      priority: 'high' as const,
      // Silent (notificationSound=false, Spec §B3): kein `sound`-Feld — der
      // Silent-Channel entscheidet ab Android 8 ohnehin, ein `default` hier wäre
      // irreführend. Non-Silent-Pfad byte-identisch zu heute (sound: 'default').
      notification: payload.silent
        ? { channel_id: 'schnack_messages_silent' }
        : { sound: 'default', channel_id: 'schnack_messages' },
    },
  };

  let message: Record<string, unknown> = notificationMessage;

  if (payload.encContent) {
    data.encContent = payload.encContent;
    if (payload.x3dhHeader) data.x3dhHeader = payload.x3dhHeader;
    // Titel (Absender-/Gruppenname) + generischer Fallback-Body in die Data-Map:
    // ohne notification-Block baut der Client die Notification komplett selbst —
    // sonst degradiert der Banner-Titel von „Anna" zu „Schnack".
    if (payload.title) data.title = payload.title;
    if (payload.body) data.body = payload.body;

    // WICHTIG: Bei aktiver Vorschau eine REINE Data-Message senden (KEIN
    // notification-Block). Andernfalls ruft Android im Hintergrund/Killed-Zustand
    // onMessageReceived nicht auf → die Vorschau würde nie gebaut. Der Client baut
    // die Notification selbst aus data (Titel + entschlüsselter Body).
    const dataOnlyMessage = {
      token: deviceToken,
      data,
      android: { priority: 'high' as const },
    };

    // 4-KB-Guard: sprengt encContent das Limit → encContent weglassen und auf die
    // heutige Hybrid-Message zurückfallen (generischer Fallback, byte-identisch).
    if (Buffer.byteLength(JSON.stringify({ message: dataOnlyMessage })) > FCM_PREVIEW_MAX_BYTES) {
      delete data.encContent;
      delete data.x3dhHeader;
      // Hybrid-Fallback exakt wie heute halten (notification-Block trägt Titel/Body).
      delete data.title;
      delete data.body;
      message = notificationMessage;
    } else {
      message = dataOnlyMessage;
    }
  }

  const fcmPayload = { message };

  try {
    const res = await fetch(
      `https://fcm.googleapis.com/v1/projects/${PROJECT_ID}/messages:send`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(fcmPayload),
      }
    );

    if (!res.ok) {
      const error = await res.text();
      console.error(`[FCM] Push failed (${res.status}):`, error);
    } else {
      console.log(`[FCM] Push sent to ${deviceToken.slice(0, 8)}...`);
    }
  } catch (err) {
    console.error('[FCM] Push error:', err);
  }
}
