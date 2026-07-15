import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAdminApi, adminUnauthorizedResponse } from '@/lib/admin-auth';
import { cleanupStaleOnlineStatus } from '@/lib/presence';
import { handleRouteError } from '@/lib/route-utils';

export async function GET(request: NextRequest) {
  try {
    requireAdminApi(request);

    await cleanupStaleOnlineStatus();

    const [totalUsers, activeUsers, onlineUsers, totalMessages, totalConversations] =
      await Promise.all([
        prisma.user.count(),
        prisma.user.count({ where: { isActive: true } }),
        prisma.user.count({ where: { isOnline: true } }),
        prisma.message.count(),
        prisma.conversation.count(),
      ]);

    return NextResponse.json({
      data: { totalUsers, activeUsers, onlineUsers, totalMessages, totalConversations },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'AdminUnauthorized') {
      return adminUnauthorizedResponse(request);
    }
    return handleRouteError(request, err, 'Fehler beim Laden der Statistiken');
  }
}
