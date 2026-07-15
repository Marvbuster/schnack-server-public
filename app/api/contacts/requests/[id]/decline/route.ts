import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { apiError } from '@/lib/i18n';
import { handleRouteError } from '@/lib/route-utils';

// POST: Decline an incoming friend request.
//   [id] must be a PENDING row whose target (contactId) is me. The pending row
//   is deleted; the requester is notified.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await getAuthFromRequest(request);
  if (!auth) return apiError(request, 'AUTH_UNAUTHORIZED', 401);

  try {
    const { id } = await params;

    const pending = await prisma.contact.findFirst({
      where: { id, contactId: auth.userId, status: 'PENDING' },
      select: { id: true, userId: true },
    });

    if (!pending) {
      return apiError(request, 'CONTACT_REQUEST_NOT_FOUND', 404);
    }

    await prisma.contact.delete({ where: { id: pending.id } });

    const io = (globalThis as any).io;
    io?.to(`user:${pending.userId}`).emit('contact:declined', {
      id: pending.id,
      byUserId: auth.userId,
    });

    return NextResponse.json({ data: { success: true } });
  } catch (err) {
    return handleRouteError(request, err, 'Anfrage konnte nicht abgelehnt werden');
  }
}
