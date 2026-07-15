import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { handleRouteError, isValidIdentityKey } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';
import { isExpired } from '@/lib/web-login';

/** Minimale decodierte Länge eines gültigen Wire-Blobs: nonce(12) + tag(16). */
const MIN_PAYLOAD_BYTES = 28;

/** Base64-decodierbar UND mindestens `MIN_PAYLOAD_BYTES` lang. Inhalt bleibt opak. */
function isValidEncryptedPayload(value: unknown): boolean {
  if (typeof value !== 'string' || value.length === 0) return false;
  try {
    const buf = Buffer.from(value, 'base64');
    // Re-Encode-Abgleich (padding-agnostisch) fängt Nicht-Base64-Müll ab.
    return buf.length >= MIN_PAYLOAD_BYTES &&
      buf.toString('base64').replace(/=+$/, '') === value.replace(/=+$/, '');
  } catch {
    return false;
  }
}

/**
 * POST /api/auth/web/authorize — Autorisierung/Ablehnung vom Handy (requireAuth, authLimiter).
 * specs/web-messenger-qr-login.md §4.2.
 *
 * Das eingeloggte Handy überträgt die (auf `webPub` verschlüsselte) Account-Identity
 * als `encryptedPayload` + `phoneEphPub` und autorisiert den Channel — ODER lehnt ab
 * (`decline: true`). Der Server bleibt blind: `encryptedPayload` ist server-opak,
 * wird NIE geloggt und erst beim Consume-Poll (channel/[id]) ausgeliefert.
 *
 * Der Status-Übergang ist atomar (bedingtes updateMany auf status=PENDING) — das
 * erste Authorize gewinnt; jedes weitere → 409.
 */
export async function POST(request: NextRequest) {
  const auth = await getAuthFromRequest(request);
  if (!auth) return apiError(request, 'AUTH_UNAUTHORIZED', 401);

  try {
    const body = await request.json();
    const { channelId, decline, encryptedPayload, phoneEphPub } = body ?? {};

    if (typeof channelId !== 'string' || channelId.length === 0) {
      return apiError(request, 'INVALID_KEY', 400);
    }

    const channel = await prisma.webLoginChannel.findUnique({
      where: { id: channelId },
      select: { id: true, status: true, expiresAt: true },
    });

    if (!channel) {
      return apiError(request, 'WEBLOGIN_NOT_FOUND', 404);
    }
    if (isExpired(channel)) {
      return apiError(request, 'CHANNEL_EXPIRED', 410);
    }
    if (channel.status !== 'PENDING') {
      return apiError(request, 'CHANNEL_ALREADY_USED', 409);
    }

    // --- Ablehnen ---
    if (decline === true) {
      const res = await prisma.webLoginChannel.updateMany({
        where: { id: channel.id, status: 'PENDING' },
        data: { status: 'DECLINED', authorizedAt: new Date() },
      });
      if (res.count !== 1) {
        return apiError(request, 'CHANNEL_ALREADY_USED', 409);
      }
      return NextResponse.json({ data: { status: 'declined' } });
    }

    // --- Autorisieren ---
    if (!isValidIdentityKey(phoneEphPub)) {
      return apiError(request, 'INVALID_KEY', 400);
    }
    if (!isValidEncryptedPayload(encryptedPayload)) {
      return apiError(request, 'INVALID_KEY', 400);
    }

    const res = await prisma.webLoginChannel.updateMany({
      where: { id: channel.id, status: 'PENDING' },
      data: {
        status: 'AUTHORIZED',
        userId: auth.userId,
        encryptedPayload,
        phoneEphPub,
        authorizedAt: new Date(),
      },
    });
    if (res.count !== 1) {
      return apiError(request, 'CHANNEL_ALREADY_USED', 409);
    }

    return NextResponse.json({ data: { status: 'authorized' } });
  } catch (err) {
    return handleRouteError(request, err, 'Autorisierung fehlgeschlagen');
  }
}
