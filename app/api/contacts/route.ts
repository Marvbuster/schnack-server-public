import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

// GET: List contacts
export async function GET(request: NextRequest) {
  const auth = getAuthFromRequest(request);
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const contacts = await prisma.contact.findMany({
      where: { userId: auth.userId },
      include: {
        contact: {
          select: {
            id: true,
            name: true,
            email: true,
            avatarUrl: true,
            statusText: true,
            isOnline: true,
            lastSeen: true,
          },
        },
      },
      orderBy: { contact: { name: 'asc' } },
    });

    const data = contacts.map((c) => ({
      id: c.id,
      contactId: c.contactId,
      nickname: c.nickname,
      isBlocked: c.isBlocked,
      isFavorite: c.isFavorite,
      user: c.contact,
    }));

    return NextResponse.json({ data });
  } catch (err) {
    return handleRouteError(err, 'Kontakte konnten nicht geladen werden');
  }
}

// POST: Add contact by email or userId
export async function POST(request: NextRequest) {
  const auth = getAuthFromRequest(request);
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const { email, userId: contactUserId } = await request.json();

    let targetUser;

    if (contactUserId) {
      targetUser = await prisma.user.findUnique({
        where: { id: contactUserId },
        select: { id: true, name: true, email: true, avatarUrl: true, statusText: true },
      });
    } else if (email) {
      targetUser = await prisma.user.findUnique({
        where: { email },
        select: { id: true, name: true, email: true, avatarUrl: true, statusText: true },
      });
    } else {
      return NextResponse.json({ error: 'Email oder userId erforderlich' }, { status: 400 });
    }

    if (!targetUser) {
      return NextResponse.json({ error: 'Nutzer nicht gefunden' }, { status: 404 });
    }

    if (targetUser.id === auth.userId) {
      return NextResponse.json({ error: 'Kann sich nicht selbst als Kontakt hinzufügen' }, { status: 400 });
    }

    const contact = await prisma.contact.upsert({
      where: {
        userId_contactId: { userId: auth.userId, contactId: targetUser.id },
      },
      update: {},
      create: { userId: auth.userId, contactId: targetUser.id },
      include: {
        contact: {
          select: { id: true, name: true, email: true, avatarUrl: true, statusText: true },
        },
      },
    });

    return NextResponse.json({
      data: {
        id: contact.id,
        contactId: contact.contactId,
        user: contact.contact,
      },
    });
  } catch (err) {
    return handleRouteError(err, 'Kontakt konnte nicht hinzugefügt werden');
  }
}
