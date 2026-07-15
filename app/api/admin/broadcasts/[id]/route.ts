import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAdminApi, adminUnauthorizedResponse } from '@/lib/admin-auth';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

// GET /api/admin/broadcasts/[id] — Detail für die aufklappbare Historie:
// Volltext + Link + Empfängerliste mit Gelesen-/Entfernt-Status pro User.
// Lazy vom Client geladen (erst beim Aufklappen), Admin-Cookie-Auth.
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    requireAdminApi(request);
    const { id } = await params;

    const broadcast = await prisma.broadcast.findUnique({
      where: { id },
      select: {
        id: true,
        title: true,
        content: true,
        linkUrl: true,
        linkLabel: true,
        createdAt: true,
        expiresAt: true,
        recipients: {
          select: {
            userId: true,
            readAt: true,
            dismissedAt: true,
            user: { select: { name: true, email: true } },
          },
          orderBy: { readAt: { sort: 'desc', nulls: 'last' } },
        },
      },
    });

    if (!broadcast) {
      return apiError(request, 'ADMIN_BROADCAST_NOT_FOUND', 404);
    }

    return NextResponse.json({
      data: {
        id: broadcast.id,
        title: broadcast.title,
        content: broadcast.content,
        linkUrl: broadcast.linkUrl,
        linkLabel: broadcast.linkLabel,
        createdAt: broadcast.createdAt,
        expiresAt: broadcast.expiresAt,
        recipients: broadcast.recipients.map((r) => ({
          userId: r.userId,
          name: r.user.name,
          email: r.user.email,
          readAt: r.readAt,
          dismissedAt: r.dismissedAt,
        })),
      },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'AdminUnauthorized') {
      return adminUnauthorizedResponse(request);
    }
    return handleRouteError(request, err, 'Ankündigung konnte nicht geladen werden');
  }
}
