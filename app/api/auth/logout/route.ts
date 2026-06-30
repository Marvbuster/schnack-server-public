import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

export async function POST(request: NextRequest) {
  const user = getAuthFromRequest(request);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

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
    return handleRouteError(err, 'Logout fehlgeschlagen');
  }
}
