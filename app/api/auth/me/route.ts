import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

export async function GET(request: NextRequest) {
  const auth = await getAuthFromRequest(request);
  if (!auth) return apiError(request, 'AUTH_UNAUTHORIZED', 401);

  try {
    const user = await prisma.user.findUnique({
      where: { id: auth.userId },
      select: {
        id: true,
        email: true,
        name: true,
        avatarUrl: true,
        statusText: true,
        lastSeen: true,
        isOnline: true,
        createdAt: true,
      },
    });

    if (!user) {
      return apiError(request, 'AUTH_USER_NOT_FOUND', 404);
    }

    return NextResponse.json({ data: user });
  } catch (err) {
    return handleRouteError(request, err, 'Nutzer konnte nicht geladen werden');
  }
}
