import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

// POST /api/invites/[id]/decline — der Eingeladene lehnt ab (Spec §2).
// Idempotent auf DECLINED; auf ACCEPTED (bereits beigetreten) → 409.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await requireAuth(request);
    const { id: inviteId } = await params;

    const invite = await prisma.groupInvite.findUnique({ where: { id: inviteId } });

    if (!invite || invite.invitedUserId !== auth.userId) {
      return apiError(request, 'INVITE_NOT_FOUND', 404);
    }
    // Bereits abgelehnt → idempotenter Erfolg (kein doppeltes respondedAt-Setzen).
    if (invite.status === 'DECLINED') {
      return NextResponse.json({ data: { success: true } });
    }
    if (invite.status !== 'PENDING') {
      return apiError(request, 'INVITE_NOT_OPEN', 409);
    }

    await prisma.groupInvite.update({
      where: { id: inviteId },
      data: { status: 'DECLINED', respondedAt: new Date() },
    });

    return NextResponse.json({ data: { success: true } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return apiError(request, 'AUTH_UNAUTHORIZED', 401);
    }
    return handleRouteError(request, err, 'Einladung konnte nicht abgelehnt werden');
  }
}
