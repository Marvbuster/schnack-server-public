import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { generateAccessToken } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { channelSecretMatches, isExpired } from '@/lib/web-login';
import { v4 as uuidv4 } from 'uuid';

const NOT_FOUND = { error: 'Nicht gefunden' } as const;

/**
 * GET /api/auth/web/channel/[id] — Poll (unauth + `X-Channel-Secret`, generalLimiter).
 * specs/web-messenger-qr-login.md §4.2 / §2.3.
 *
 * Der Browser pollt (alle 1500ms) auf den Channel-Status. Zugang NUR mit dem
 * korrekten `X-Channel-Secret` (das nie im QR steht). Beim ersten Poll, der einen
 * AUTHORIZED/DECLINED-Channel liest, wird der Channel ATOMAR konsumiert:
 *  - AUTHORIZED → CONSUMED: JETZT (nicht beim Authorize) werden Access-JWT +
 *    RefreshToken gemintet und die (server-opaken) Payload-Felder EINMALIG
 *    ausgeliefert und in der DB genullt. Damit liegen nie Token UND Ciphertext
 *    gleichzeitig at rest.
 *  - DECLINED → CONSUMED: einmalig `{ status: 'declined' }`.
 * Der Claim ist race-sicher (bedingtes updateMany, count === 1 gewinnt).
 *
 * WICHTIG: `encryptedPayload` (verschlüsselte Identity) wird NIE geloggt.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await params;
    const presentedSecret = request.headers.get('X-Channel-Secret');

    const channel = await prisma.webLoginChannel.findUnique({
      where: { id },
      select: {
        id: true,
        secretHash: true,
        status: true,
        userId: true,
        encryptedPayload: true,
        phoneEphPub: true,
        expiresAt: true,
        deviceInfo: true,
      },
    });

    // Unbekannte id ODER falsches/fehlendes Secret → EINHEITLICH 404 (kein Oracle).
    if (!channel || !channelSecretMatches(presentedSecret, channel.secretHash)) {
      return NextResponse.json(NOT_FOUND, { status: 404 });
    }

    // Abgelaufen (nur relevant für noch nicht konsumierte Channels) → 410.
    if (channel.status !== 'CONSUMED' && isExpired(channel)) {
      return NextResponse.json(
        { error: 'Channel abgelaufen', code: 'CHANNEL_EXPIRED' },
        { status: 410 },
      );
    }

    if (channel.status === 'PENDING') {
      return NextResponse.json({
        data: { status: 'pending', expiresAt: channel.expiresAt.toISOString() },
      });
    }

    if (channel.status === 'AUTHORIZED') {
      // Atomarer One-Time-Claim: nur der Gewinner (count === 1) mintet Tokens.
      const claim = await prisma.webLoginChannel.updateMany({
        where: { id: channel.id, status: 'AUTHORIZED' },
        data: {
          status: 'CONSUMED',
          consumedAt: new Date(),
          encryptedPayload: null,
          phoneEphPub: null,
        },
      });
      if (claim.count !== 1) {
        return NextResponse.json(
          { error: 'Channel bereits verwendet', code: 'CHANNEL_GONE' },
          { status: 410 },
        );
      }

      const user = channel.userId
        ? await prisma.user.findUnique({
            where: { id: channel.userId },
            select: { id: true, email: true, name: true, avatarUrl: true, isActive: true },
          })
        : null;

      if (!user || !user.isActive) {
        return NextResponse.json({ error: 'Konto ist deaktiviert' }, { status: 401 });
      }

      const token = generateAccessToken({ userId: user.id, email: user.email });
      const refreshToken = uuidv4();
      const refreshTTL = parseInt(process.env.JWT_REFRESH_TTL || '2592000');
      await prisma.refreshToken.create({
        data: {
          userId: user.id,
          token: refreshToken,
          deviceInfo: `Schnack Web · ${channel.deviceInfo ?? 'Browser'}`,
          expiresAt: new Date(Date.now() + refreshTTL * 1000),
        },
      });

      return NextResponse.json({
        data: {
          status: 'authorized',
          token,
          refreshToken,
          user: {
            id: user.id,
            email: user.email,
            name: user.name,
            avatarUrl: user.avatarUrl,
          },
          encryptedPayload: channel.encryptedPayload,
          phoneEphPub: channel.phoneEphPub,
        },
      });
    }

    if (channel.status === 'DECLINED') {
      const claim = await prisma.webLoginChannel.updateMany({
        where: { id: channel.id, status: 'DECLINED' },
        data: { status: 'CONSUMED', consumedAt: new Date() },
      });
      if (claim.count !== 1) {
        return NextResponse.json(
          { error: 'Channel bereits verwendet', code: 'CHANNEL_GONE' },
          { status: 410 },
        );
      }
      return NextResponse.json({ data: { status: 'declined' } });
    }

    // CONSUMED (oder Claim-Verlierer) → weg.
    return NextResponse.json(
      { error: 'Channel bereits verwendet', code: 'CHANNEL_GONE' },
      { status: 410 },
    );
  } catch (err) {
    return handleRouteError(err, 'Channel-Abfrage fehlgeschlagen');
  }
}
