import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { maskPresence } from '@/lib/privacy';

// GET: Public user profile
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = getAuthFromRequest(request);
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const { id: userId } = await params;

    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        name: true,
        email: true,
        avatarUrl: true,
        statusText: true,
        isOnline: true,
        lastSeen: true,
        createdAt: true,
        settings: { select: { showOnlineStatus: true, showLastSeen: true } },
      },
    });

    if (!user) {
      return NextResponse.json({ error: 'Nutzer nicht gefunden' }, { status: 404 });
    }

    // Presence maskieren + settings-Relation NICHT ausliefern.
    const masked = maskPresence(user);

    // Check the relationship in my direction (accepted contact / outgoing request).
    const myRow = await prisma.contact.findUnique({
      where: {
        userId_contactId: { userId: auth.userId, contactId: userId },
      },
    });

    let requestPending = false;
    let requestDirection: 'incoming' | 'outgoing' | null = null;

    if (myRow?.status === 'PENDING') {
      requestPending = true;
      requestDirection = 'outgoing';
    } else if (myRow?.status !== 'ACCEPTED') {
      // No accepted row from my side → check for an incoming pending request.
      const theirRow = await prisma.contact.findUnique({
        where: {
          userId_contactId: { userId, contactId: auth.userId },
        },
      });
      if (theirRow?.status === 'PENDING') {
        requestPending = true;
        requestDirection = 'incoming';
      }
    }

    return NextResponse.json({
      data: {
        ...masked,
        isContact: myRow?.status === 'ACCEPTED',
        isBlocked: myRow?.isBlocked ?? false,
        requestPending,
        requestDirection,
      },
    });
  } catch (err) {
    return handleRouteError(err, 'Nutzer konnte nicht geladen werden');
  }
}
