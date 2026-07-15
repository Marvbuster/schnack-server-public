import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { apiError } from '@/lib/i18n';
import { handleRouteError } from '@/lib/route-utils';

// DELETE: Cancel an outgoing friend request.
//   [id] must be a PENDING row whose sender (userId) is me. The pending row is
//   deleted; the target is notified.
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await getAuthFromRequest(request);
  if (!auth) return apiError(request, 'AUTH_UNAUTHORIZED', 401);

  try {
    const { id } = await params;

    const pending = await prisma.contact.findFirst({
      where: { id, userId: auth.userId, status: 'PENDING' },
      select: { id: true, contactId: true },
    });

    if (!pending) {
      return apiError(request, 'CONTACT_REQUEST_NOT_FOUND', 404);
    }

    await prisma.contact.delete({ where: { id: pending.id } });

    const io = (globalThis as any).io;
    io?.to(`user:${pending.contactId}`).emit('contact:cancelled', {
      id: pending.id,
      fromUserId: auth.userId,
    });

    return NextResponse.json({ data: { success: true } });
  } catch (err) {
    return handleRouteError(request, err, 'Anfrage konnte nicht zurückgezogen werden');
  }
}
