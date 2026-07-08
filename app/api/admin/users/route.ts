import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { hashPassword, validateEmail, validatePassword, normalizeEmail } from '@/lib/auth';
import { requireAdminApi, adminUnauthorizedResponse } from '@/lib/admin-auth';
import { cleanupStaleOnlineStatus } from '@/lib/presence';
import { handleRouteError } from '@/lib/route-utils';

const PAGE_SIZE = 20;

export async function GET(request: NextRequest) {
  try {
    requireAdminApi(request);
    await cleanupStaleOnlineStatus();

    const { searchParams } = request.nextUrl;
    const parsedPage = parseInt(searchParams.get('page') || '1', 10);
    // Sauberer Fallback: NaN (z. B. ?page=abc) oder < 1 → Seite 1 / skip 0.
    const page = Number.isNaN(parsedPage) ? 1 : Math.max(1, parsedPage);
    const search = searchParams.get('search') || '';

    const where = search
      ? {
          OR: [
            { name: { contains: search, mode: 'insensitive' as const } },
            { email: { contains: search, mode: 'insensitive' as const } },
          ],
        }
      : {};

    const [users, total] = await Promise.all([
      prisma.user.findMany({
        where,
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          isActive: true,
          isOnline: true,
          lastSeen: true,
          lastPlatform: true,
          lastApiVersion: true,
          lastAppVersion: true,
          lastAppBuild: true,
          lastUserAgent: true,
          createdAt: true,
          _count: { select: { sentMessages: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
      }),
      prisma.user.count({ where }),
    ]);

    return NextResponse.json({
      data: {
        users: users.map((u) => ({
          ...u,
          messageCount: u._count.sentMessages,
          _count: undefined,
        })),
        total,
        page,
        totalPages: Math.ceil(total / PAGE_SIZE),
      },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'AdminUnauthorized') {
      return adminUnauthorizedResponse();
    }
    return handleRouteError(err, 'Fehler beim Laden der Benutzer');
  }
}

export async function POST(request: NextRequest) {
  try {
    requireAdminApi(request);

    const { email: rawEmail, password, name } = await request.json();

    if (!rawEmail || !password || !name) {
      return NextResponse.json(
        { error: 'Name, E-Mail und Passwort sind erforderlich' },
        { status: 400 },
      );
    }

    const email = normalizeEmail(rawEmail);

    if (!validateEmail(email)) {
      return NextResponse.json({ error: 'Ungültige E-Mail-Adresse' }, { status: 400 });
    }

    const passwordError = validatePassword(password);
    if (passwordError) {
      return NextResponse.json({ error: passwordError }, { status: 400 });
    }

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      return NextResponse.json({ error: 'E-Mail bereits vergeben' }, { status: 409 });
    }

    const hashedPassword = await hashPassword(password);

    const user = await prisma.user.create({
      data: {
        email,
        password: hashedPassword,
        name,
        settings: { create: {} },
      },
      select: { id: true, email: true, name: true, role: true, createdAt: true },
    });

    return NextResponse.json({ data: user }, { status: 201 });
  } catch (err) {
    if (err instanceof Error && err.message === 'AdminUnauthorized') {
      return adminUnauthorizedResponse();
    }
    return handleRouteError(err, 'Benutzer konnte nicht erstellt werden');
  }
}
