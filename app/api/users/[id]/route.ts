import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { maskPresence } from '@/lib/privacy';
import { apiError } from '@/lib/i18n';

// GET: Public user profile
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await getAuthFromRequest(request);
  if (!auth) return apiError(request, 'AUTH_UNAUTHORIZED', 401);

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
      return apiError(request, 'ACCOUNT_USER_NOT_FOUND', 404);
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

    // E-Mail ist PII und darf nicht an jeden Auth-Nutzer preisgegeben werden (Audit #44):
    // nur der Nutzer selbst oder ein AKZEPTIERTER Kontakt bekommt sie zu sehen.
    const canSeeEmail = auth.userId === userId || myRow?.status === 'ACCEPTED';
    const { email: _email, ...publicProfile } = masked as typeof masked & { email?: string };

    return NextResponse.json({
      data: {
        ...publicProfile,
        ...(canSeeEmail ? { email: _email } : {}),
        isContact: myRow?.status === 'ACCEPTED',
        isBlocked: myRow?.isBlocked ?? false,
        requestPending,
        requestDirection,
      },
    });
  } catch (err) {
    return handleRouteError(request, err, 'Nutzer konnte nicht geladen werden');
  }
}
