import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

// GET /api/broadcasts — meine AKTIVEN Ankündigungen (Spec §2, Client).
// Filter: dismissedAt == null UND (expiresAt == null ODER expiresAt > now).
// Felder exakt Spec §6 (Broadcast-Objekt inkl. readAt), neueste zuerst.
export async function GET(request: NextRequest) {
  try {
    const auth = await requireAuth(request);
    const now = new Date();

    const rows = await prisma.broadcastRecipient.findMany({
      where: {
        userId: auth.userId,
        dismissedAt: null,
        broadcast: {
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
      },
      select: {
        readAt: true,
        broadcast: {
          select: {
            id: true,
            title: true,
            content: true,
            linkUrl: true,
            linkLabel: true,
            createdAt: true,
            expiresAt: true,
          },
        },
      },
      orderBy: { broadcast: { createdAt: 'desc' } },
    });

    const data = rows.map((r) => ({
      id: r.broadcast.id,
      title: r.broadcast.title,
      content: r.broadcast.content,
      linkUrl: r.broadcast.linkUrl,
      linkLabel: r.broadcast.linkLabel,
      createdAt: r.broadcast.createdAt,
      expiresAt: r.broadcast.expiresAt,
      readAt: r.readAt,
    }));

    return NextResponse.json({ data });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return apiError(request, 'AUTH_UNAUTHORIZED', 401);
    }
    return handleRouteError(request, err, 'Fehler beim Laden der Ankündigungen');
  }
}
