import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

// POST: Decline an incoming friend request.
//   [id] must be a PENDING row whose target (contactId) is me. The pending row
//   is deleted; the requester is notified.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = getAuthFromRequest(request);
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const { id } = await params;

    const pending = await prisma.contact.findFirst({
      where: { id, contactId: auth.userId, status: 'PENDING' },
      select: { id: true, userId: true },
    });

    if (!pending) {
      return NextResponse.json({ error: 'Anfrage nicht gefunden' }, { status: 404 });
    }

    await prisma.contact.delete({ where: { id: pending.id } });

    const io = (globalThis as any).io;
    io?.to(`user:${pending.userId}`).emit('contact:declined', {
      id: pending.id,
      byUserId: auth.userId,
    });

    return NextResponse.json({ data: { success: true } });
  } catch (err) {
    return handleRouteError(err, 'Anfrage konnte nicht abgelehnt werden');
  }
}
