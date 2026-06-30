import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { generateAccessToken } from '@/lib/auth';
import { logger } from '@/lib/logger';
import { v4 as uuidv4 } from 'uuid';
import { handleRouteError } from '@/lib/route-utils';

export async function POST(request: NextRequest) {
  try {
    const { refreshToken } = await request.json();

    if (!refreshToken) {
      return NextResponse.json(
        { error: 'Refresh Token erforderlich' },
        { status: 400 },
      );
    }

    const storedToken = await prisma.refreshToken.findUnique({
      where: { token: refreshToken },
      include: { user: { select: { id: true, email: true, isActive: true } } },
    });

    if (!storedToken || storedToken.revokedAt || storedToken.expiresAt < new Date()) {
      logger.auth('Refresh failed: invalid/expired/revoked token');
      return NextResponse.json(
        { error: 'Ungültiger oder abgelaufener Refresh Token' },
        { status: 401 },
      );
    }

    if (!storedToken.user.isActive) {
      return NextResponse.json(
        { error: 'Konto ist deaktiviert' },
        { status: 401 },
      );
    }

    // Revoke old token
    await prisma.refreshToken.update({
      where: { id: storedToken.id },
      data: { revokedAt: new Date() },
    });

    // Issue new tokens
    const newAccessToken = generateAccessToken({
      userId: storedToken.user.id,
      email: storedToken.user.email,
    });

    const newRefreshToken = uuidv4();
    const refreshTTL = parseInt(process.env.JWT_REFRESH_TTL || '2592000');

    await prisma.refreshToken.create({
      data: {
        userId: storedToken.user.id,
        token: newRefreshToken,
        expiresAt: new Date(Date.now() + refreshTTL * 1000),
      },
    });

    logger.auth(`Token refreshed: ${logger.userName(storedToken.user.id)}`);
    return NextResponse.json({
      data: {
        token: newAccessToken,
        refreshToken: newRefreshToken,
      },
    });
  } catch (err) {
    return handleRouteError(err, 'Token-Aktualisierung fehlgeschlagen');
  }
}
