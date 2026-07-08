import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { handleRouteError, isValidIdentityKey } from '@/lib/route-utils';
import {
  WEB_LOGIN_CHANNEL_TTL_MS,
  cleanupExpiredChannels,
  generateChannelSecret,
  sanitizeDeviceInfo,
} from '@/lib/web-login';

/**
 * POST /api/auth/web/channel — QR-Web-Login-Channel erzeugen (unauth, authLimiter).
 * specs/web-messenger-qr-login.md §4.2.
 *
 * Der Browser sendet seinen ephemeren X25519-Pubkey (`webPub`). Der Server legt
 * einen kurzlebigen (120s) PENDING-Channel an und gibt dem Browser ein
 * `channelSecret` zurück (nur der Hash landet in der DB). Das Secret erscheint NIE
 * im QR — nur der Browser, der den Channel erzeugt hat, kann pollen.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { webPub, deviceInfo } = body ?? {};

    if (!isValidIdentityKey(webPub)) {
      return NextResponse.json(
        { error: 'Ungültiger Schlüssel', code: 'INVALID_KEY' },
        { status: 400 },
      );
    }

    // Lazy-Cleanup: lange abgelaufene Channels vor dem Anlegen entfernen (kein Cron).
    await cleanupExpiredChannels();

    const { secret, secretHash } = generateChannelSecret();
    const expiresAt = new Date(Date.now() + WEB_LOGIN_CHANNEL_TTL_MS);

    const channel = await prisma.webLoginChannel.create({
      data: {
        secretHash,
        webPub,
        deviceInfo: sanitizeDeviceInfo(deviceInfo),
        status: 'PENDING',
        expiresAt,
      },
      select: { id: true, expiresAt: true },
    });

    return NextResponse.json(
      {
        data: {
          channelId: channel.id,
          channelSecret: secret,
          expiresAt: channel.expiresAt.toISOString(),
        },
      },
      { status: 201 },
    );
  } catch (err) {
    return handleRouteError(err, 'Channel konnte nicht erstellt werden');
  }
}
