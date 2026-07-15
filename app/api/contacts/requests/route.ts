import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { apiError } from '@/lib/i18n';
import { handleRouteError } from '@/lib/route-utils';
import { USER_MINI_SELECT, mapRequestEntry, type UserMini } from '@/lib/contacts';

// GET: List pending friend requests (combined incoming + outgoing, single call).
//   incoming = rows where I am the target  (contactId = me, status = PENDING)
//   outgoing = rows where I am the sender  (userId    = me, status = PENDING)
export async function GET(request: NextRequest) {
  const auth = await getAuthFromRequest(request);
  if (!auth) return apiError(request, 'AUTH_UNAUTHORIZED', 401);

  try {
    const [incomingRows, outgoingRows] = await Promise.all([
      prisma.contact.findMany({
        where: { contactId: auth.userId, status: 'PENDING' },
        include: { user: { select: USER_MINI_SELECT } }, // the requester
        orderBy: { createdAt: 'desc' },
      }),
      prisma.contact.findMany({
        where: { userId: auth.userId, status: 'PENDING' },
        include: { contact: { select: USER_MINI_SELECT } }, // the target
        orderBy: { createdAt: 'desc' },
      }),
    ]);

    const incoming = incomingRows.map((r) =>
      mapRequestEntry(r, 'incoming', r.user as UserMini),
    );
    const outgoing = outgoingRows.map((r) =>
      mapRequestEntry(r, 'outgoing', r.contact as UserMini),
    );

    return NextResponse.json({ data: { incoming, outgoing } });
  } catch (err) {
    return handleRouteError(request, err, 'Anfragen konnten nicht geladen werden');
  }
}
