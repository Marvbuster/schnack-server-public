import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { hashPassword, validateEmail, validatePassword, normalizeEmail } from '@/lib/auth';
import { requireAdminApi, adminUnauthorizedResponse } from '@/lib/admin-auth';
import { cleanupStaleOnlineStatus } from '@/lib/presence';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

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
      return adminUnauthorizedResponse(request);
    }
    return handleRouteError(request, err, 'Fehler beim Laden der Benutzer');
  }
}

export async function POST(request: NextRequest) {
  try {
    requireAdminApi(request);

    const { email: rawEmail, password, name } = await request.json();

    if (!rawEmail || !password || !name) {
      return apiError(request, 'ADMIN_USER_MISSING_FIELDS', 400);
    }

    const email = normalizeEmail(rawEmail);

    if (!validateEmail(email)) {
      return apiError(request, 'ADMIN_USER_INVALID_EMAIL', 400);
    }

    const passwordError = validatePassword(password);
    if (passwordError) {
      // Der konkrete validatePassword-Wortlaut (Auth-/Account-Domäne) bleibt als
      // deprecated `error`-Fallback; der Contract-Code ist ADMIN_PASSWORD_INVALID.
      return NextResponse.json(
        { error: passwordError, code: 'ADMIN_PASSWORD_INVALID' },
        { status: 400 },
      );
    }

    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      return apiError(request, 'ADMIN_USER_EMAIL_TAKEN', 409);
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
      return adminUnauthorizedResponse(request);
    }
    return handleRouteError(request, err, 'Benutzer konnte nicht erstellt werden');
  }
}
