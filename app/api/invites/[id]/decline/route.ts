import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

// POST /api/invites/[id]/decline — der Eingeladene lehnt ab (Spec §2).
// Idempotent auf DECLINED; auf ACCEPTED (bereits beigetreten) → 409.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: inviteId } = await params;

    const invite = await prisma.groupInvite.findUnique({ where: { id: inviteId } });

    if (!invite || invite.invitedUserId !== auth.userId) {
      return NextResponse.json({ error: 'Einladung nicht gefunden' }, { status: 404 });
    }
    // Bereits abgelehnt → idempotenter Erfolg (kein doppeltes respondedAt-Setzen).
    if (invite.status === 'DECLINED') {
      return NextResponse.json({ data: { success: true } });
    }
    if (invite.status !== 'PENDING') {
      return NextResponse.json({ error: 'Einladung ist nicht mehr offen' }, { status: 409 });
    }

    await prisma.groupInvite.update({
      where: { id: inviteId },
      data: { status: 'DECLINED', respondedAt: new Date() },
    });

    return NextResponse.json({ data: { success: true } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Einladung konnte nicht abgelehnt werden');
  }
}
