import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

// POST /api/broadcasts/[id]/dismiss — X in der Übersicht (Spec §2, Client).
// Zwangslese SERVERSEITIG: 409 { error, code: "UNREAD" } wenn readAt == null.
// Sonst dismissedAt setzen (idempotent). 404 ohne Recipient-Eintrag.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await requireAuth(request);
    const { id: broadcastId } = await params;

    const recipient = await prisma.broadcastRecipient.findUnique({
      where: { broadcastId_userId: { broadcastId, userId: auth.userId } },
      select: { readAt: true, dismissedAt: true },
    });

    if (!recipient) {
      return apiError(request, 'ADMIN_BROADCAST_NOT_FOUND', 404);
    }

    // Zwangslese: ungelesene Broadcasts dürfen nicht entfernt werden.
    if (recipient.readAt == null) {
      return apiError(request, 'UNREAD', 409);
    }

    // Idempotent: bereits entfernt → bestehendes dismissedAt zurückgeben.
    if (recipient.dismissedAt) {
      return NextResponse.json({ data: { dismissedAt: recipient.dismissedAt } });
    }

    const now = new Date();
    await prisma.broadcastRecipient.update({
      where: { broadcastId_userId: { broadcastId, userId: auth.userId } },
      data: { dismissedAt: now },
    });

    return NextResponse.json({ data: { dismissedAt: now } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return apiError(request, 'AUTH_UNAUTHORIZED', 401);
    }
    return handleRouteError(request, err, 'Ankündigung konnte nicht entfernt werden');
  }
}
