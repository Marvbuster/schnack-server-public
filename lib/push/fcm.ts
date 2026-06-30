// Firebase Cloud Messaging (FCM) v1 API — Push Notifications für Android
// Nutzt Service Account JWT für OAuth2 Token, dann FCM HTTP v1 API

import { createSign } from 'crypto';
import { prisma } from '@/lib/prisma';

interface FCMPayload {
  title: string;
  body: string;
  conversationId: string;
  messageId?: string;
  senderId?: string;
}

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

  const fcmPayload = {
    message: {
      token: deviceToken,
      notification: {
        title: payload.title,
        body: payload.body,
      },
      data: {
        conversationId: payload.conversationId,
        messageId: payload.messageId || '',
        senderId: payload.senderId || '',
      },
      android: {
        priority: 'high' as const,
        notification: {
          sound: 'default',
          channel_id: 'schnack_messages',
        },
      },
    },
  };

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
