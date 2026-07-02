import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import {
  hashPassword,
  generateAccessToken,
  validateEmail,
  validatePassword,
  normalizeEmail,
} from '@/lib/auth';
import { v4 as uuidv4 } from 'uuid';
import { handleRouteError } from '@/lib/route-utils';

export async function POST(request: NextRequest) {
  try {
    const { email: rawEmail, password, name } = await request.json();

    // Validate input
    if (!rawEmail || !password || !name) {
      return NextResponse.json(
        { error: 'Email, Passwort und Name sind erforderlich' },
        { status: 400 },
      );
    }

    const email = normalizeEmail(rawEmail);

    if (!validateEmail(email)) {
      return NextResponse.json(
        { error: 'Ungültige Email-Adresse' },
        { status: 400 },
      );
    }

    const passwordError = validatePassword(password);
    if (passwordError) {
      return NextResponse.json({ error: passwordError }, { status: 400 });
    }

    // Check uniqueness
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      return NextResponse.json(
        { error: 'Diese Email ist bereits registriert' },
        { status: 409 },
      );
    }

    // Create user + settings
    const hashedPassword = await hashPassword(password);
    const user = await prisma.user.create({
      data: {
        email,
        password: hashedPassword,
        name,
        settings: { create: {} },
      },
      select: {
        id: true,
        email: true,
        name: true,
        avatarUrl: true,
        statusText: true,
        createdAt: true,
      },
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

    return NextResponse.json({
      data: {
        token,
        refreshToken,
        user,
      },
    });
  } catch (err) {
    return handleRouteError(err, 'Registrierung fehlgeschlagen');
  }
}
