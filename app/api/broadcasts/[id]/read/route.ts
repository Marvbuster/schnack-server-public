import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

// POST /api/broadcasts/[id]/read — Detail-Ansicht geöffnet (Spec §2, Client).
// Idempotent: readAt nur setzen wenn null. 404 ohne Recipient-Eintrag.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await requireAuth(request);
    const { id: broadcastId } = await params;

    const recipient = await prisma.broadcastRecipient.findUnique({
      where: { broadcastId_userId: { broadcastId, userId: auth.userId } },
      select: { readAt: true },
    });

    if (!recipient) {
      return apiError(request, 'ADMIN_BROADCAST_NOT_FOUND', 404);
    }

    // Idempotent: bereits gelesen → bestehendes readAt zurückgeben.
    if (recipient.readAt) {
      return NextResponse.json({ data: { readAt: recipient.readAt } });
    }

    const now = new Date();
    await prisma.broadcastRecipient.update({
      where: { broadcastId_userId: { broadcastId, userId: auth.userId } },
      data: { readAt: now },
    });

    return NextResponse.json({ data: { readAt: now } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return apiError(request, 'AUTH_UNAUTHORIZED', 401);
    }
    return handleRouteError(request, err, 'Ankündigung konnte nicht als gelesen markiert werden');
  }
}
