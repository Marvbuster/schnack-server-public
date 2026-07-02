import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { comparePassword, generateAccessToken, normalizeEmail } from '@/lib/auth';
import { logger } from '@/lib/logger';
import { v4 as uuidv4 } from 'uuid';
import { handleRouteError } from '@/lib/route-utils';

export async function POST(request: NextRequest) {
  try {
    const { email: rawEmail, password } = await request.json();

    if (!rawEmail || !password) {
      return NextResponse.json(
        { error: 'Email und Passwort sind erforderlich' },
        { status: 400 },
      );
    }

    const email = normalizeEmail(rawEmail);

    const user = await prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        name: true,
        password: true,
        avatarUrl: true,
        statusText: true,
        isActive: true,
      },
    });

    if (!user || !user.isActive) {
      return NextResponse.json(
        { error: 'Ungültige Anmeldedaten' },
        { status: 401 },
      );
    }

    const valid = await comparePassword(password, user.password);
    if (!valid) {
      return NextResponse.json(
        { error: 'Ungültige Anmeldedaten' },
        { status: 401 },
      );
    }

    // Update last seen
    await prisma.user.update({
      where: { id: user.id },
      data: { lastSeen: new Date(), isOnline: true },
    });

    // Generate tokens
    const token = generateAccessToken({ userId: user.id, email: user.email });
    const refreshToken = uuidv4();
    const refreshTTL = parseInt(process.env.JWT_REFRESH_TTL || '2592000');

    await prisma.refreshToken.create({
      data: {
        userId: user.id,
        token: refreshToken,
        expiresAt: new Date(Date.now() + refreshTTL * 1000),
      },
    });

    logger.auth(`Login: ${user.name}`, { email: user.email, userId: user.id });
    logger.setUserName(user.id, user.name);
    const { password: _, ...userWithoutPassword } = user;

    return NextResponse.json({
      data: {
        token,
        refreshToken,
        user: userWithoutPassword,
      },
    });
  } catch (err) {
    return handleRouteError(err, 'Anmeldung fehlgeschlagen');
  }
}
