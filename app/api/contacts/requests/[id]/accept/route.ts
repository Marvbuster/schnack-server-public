import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { apiError } from '@/lib/i18n';
import { handleRouteError } from '@/lib/route-utils';
import { USER_MINI_SELECT, mapContactEntry, type UserMini } from '@/lib/contacts';
import { maskPresence } from '@/lib/privacy';

// POST: Accept an incoming friend request.
//   [id] must be a PENDING row whose target (contactId) is me.
//   Creates the mirror row {userId: me, contactId: requester, ACCEPTED} and sets
//   the original row to ACCEPTED (two-row mirror), then notifies the requester.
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
      include: { user: { select: USER_MINI_SELECT } }, // the requester
    });

    if (!pending) {
      return apiError(request, 'CONTACT_REQUEST_NOT_FOUND', 404);
    }

    const requester = pending.user as UserMini;

    // Mirror row in my direction + flip the original to ACCEPTED (atomic).
    const [, mine] = await prisma.$transaction([
      prisma.contact.update({
        where: { id: pending.id },
        data: { status: 'ACCEPTED' },
      }),
      prisma.contact.upsert({
        where: {
          userId_contactId: { userId: auth.userId, contactId: pending.userId },
        },
        update: { status: 'ACCEPTED' },
        create: { userId: auth.userId, contactId: pending.userId, status: 'ACCEPTED' },
      }),
    ]);

    // Notify the requester that their contact (= me) is now accepted.
    const io = (globalThis as any).io;
    if (io) {
      const me = await prisma.user.findUnique({
        where: { id: auth.userId },
        select: USER_MINI_SELECT,
      });
      if (me) {
        io.to(`user:${pending.userId}`).emit('contact:accepted', {
          id: pending.id,
          contactId: auth.userId,
          // Presence maskieren + settings strippen — nie mit ausliefern (Spec §B2).
          user: maskPresence(me as UserMini),
        });
      }
    }

    return NextResponse.json({ data: mapContactEntry(mine, requester) });
  } catch (err) {
    return handleRouteError(request, err, 'Anfrage konnte nicht angenommen werden');
  }
}
