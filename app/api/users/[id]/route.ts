import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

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
      },
    });

    if (!user) {
      return NextResponse.json({ error: 'Nutzer nicht gefunden' }, { status: 404 });
    }

    // Check if already a contact
    const contact = await prisma.contact.findUnique({
      where: {
        userId_contactId: { userId: auth.userId, contactId: userId },
      },
    });

    return NextResponse.json({
      data: {
        ...user,
        isContact: !!contact,
        isBlocked: contact?.isBlocked ?? false,
      },
    });
  } catch (err) {
    return handleRouteError(err, 'Nutzer konnte nicht geladen werden');
  }
}
