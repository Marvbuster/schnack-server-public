import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

export async function POST(request: NextRequest) {
  const user = await getAuthFromRequest(request);
  if (!user) return apiError(request, 'AUTH_UNAUTHORIZED', 401);

  try {
    const { refreshToken } = await request.json();

    if (refreshToken) {
      await prisma.refreshToken.updateMany({
        where: { token: refreshToken, userId: user.userId },
        data: { revokedAt: new Date() },
      });
    }

    // Mark user offline
    await prisma.user.update({
      where: { id: user.userId },
      data: { isOnline: false, lastSeen: new Date() },
    });

    return NextResponse.json({ data: { success: true } });
  } catch (err) {
    return handleRouteError(request, err, 'Logout fehlgeschlagen');
  }
}
