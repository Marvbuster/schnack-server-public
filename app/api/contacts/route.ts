import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest, normalizeEmail } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { USER_MINI_SELECT, mapContactEntry, type UserMini } from '@/lib/contacts';
import { maskPresence } from '@/lib/privacy';

// GET: List accepted contacts
export async function GET(request: NextRequest) {
  const auth = getAuthFromRequest(request);
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const contacts = await prisma.contact.findMany({
      where: { userId: auth.userId, status: 'ACCEPTED' },
      include: {
        contact: {
          select: USER_MINI_SELECT,
        },
      },
      orderBy: { contact: { name: 'asc' } },
    });

    const data = contacts.map((c) => mapContactEntry(c, c.contact as UserMini));

    return NextResponse.json({ data });
  } catch (err) {
    return handleRouteError(err, 'Kontakte konnten nicht geladen werden');
  }
}

// POST: Send a friend request by email or userId (creates a PENDING Contact row).
//   - existing outgoing PENDING       → idempotent, returns the same row
//   - existing ACCEPTED               → 409 (already a contact)
//   - reverse PENDING (mutual)        → auto-accept BOTH (mirror), emit contact:accepted
//   - reverse ACCEPTED, no own row    → restore own mirror row ACCEPTED
//   - either side blocked             → 403
//   - otherwise                       → create PENDING, emit contact:request
export async function POST(request: NextRequest) {
  const auth = getAuthFromRequest(request);
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const { email, userId: contactUserId } = await request.json();

    let targetUser;

    if (contactUserId) {
      targetUser = await prisma.user.findUnique({
        where: { id: contactUserId },
        select: { ...USER_MINI_SELECT, isDeleted: true },
      });
    } else if (email) {
      targetUser = await prisma.user.findUnique({
        where: { email: normalizeEmail(email) },
        select: { ...USER_MINI_SELECT, isDeleted: true },
      });
    } else {
      return NextResponse.json({ error: 'Email oder userId erforderlich' }, { status: 400 });
    }

    // Tombstoned (gelöschte) User sind für andere unsichtbar (Compliance §3).
    if (!targetUser || targetUser.isDeleted) {
      return NextResponse.json({ error: 'Nutzer nicht gefunden' }, { status: 404 });
    }

    if (targetUser.id === auth.userId) {
      return NextResponse.json({ error: 'Kann sich nicht selbst als Kontakt hinzufügen' }, { status: 400 });
    }

    const { isDeleted: _isDeleted, ...target } = targetUser as UserMini & { isDeleted: boolean };

    const [myRow, theirRow] = await Promise.all([
      prisma.contact.findUnique({
        where: { userId_contactId: { userId: auth.userId, contactId: target.id } },
      }),
      prisma.contact.findUnique({
        where: { userId_contactId: { userId: target.id, contactId: auth.userId } },
      }),
    ]);

    // Block guard (orthogonal to status): either side blocked → no new request.
    if (myRow?.isBlocked || theirRow?.isBlocked) {
      return NextResponse.json({ error: 'Kontaktanfrage nicht möglich' }, { status: 403 });
    }

    const io = (globalThis as any).io;

    // Already related from my side.
    if (myRow) {
      if (myRow.status === 'ACCEPTED') {
        return NextResponse.json({ error: 'Kontakt besteht bereits' }, { status: 409 });
      }
      // Outgoing PENDING already exists → idempotent.
      return NextResponse.json({ data: mapContactEntry(myRow, target) });
    }

    // Reverse row exists (no own row).
    if (theirRow) {
      // Mutual: both want each other → auto-accept both.
      // Reverse already ACCEPTED (one-sided after a prior removal) → restore my mirror.
      const me = await prisma.user.findUnique({
        where: { id: auth.userId },
        select: USER_MINI_SELECT,
      });

      const [, createdMine] = await prisma.$transaction([
        prisma.contact.update({
          where: { id: theirRow.id },
          data: { status: 'ACCEPTED' },
        }),
        prisma.contact.create({
          data: { userId: auth.userId, contactId: target.id, status: 'ACCEPTED' },
        }),
      ]);

      if (io && me) {
        io.to(`user:${target.id}`).emit('contact:accepted', {
          id: theirRow.id,
          contactId: auth.userId,
          // Presence maskieren + settings strippen — nie mit ausliefern (Spec §B2).
          user: maskPresence(me as UserMini),
        });
      }

      return NextResponse.json({ data: mapContactEntry(createdMine, target) });
    }

    // No relation yet → create a PENDING outgoing request.
    const created = await prisma.contact.create({
      data: { userId: auth.userId, contactId: target.id, status: 'PENDING' },
    });

    if (io) {
      const me = await prisma.user.findUnique({
        where: { id: auth.userId },
        select: USER_MINI_SELECT,
      });
      if (me) {
        io.to(`user:${target.id}`).emit('contact:request', {
          id: created.id,
          fromUserId: auth.userId,
          createdAt: created.createdAt,
          // Presence maskieren + settings strippen — nie mit ausliefern (Spec §B2).
          user: maskPresence(me as UserMini),
        });
      }
    }

    return NextResponse.json({ data: mapContactEntry(created, target) });
  } catch (err) {
    return handleRouteError(err, 'Kontakt konnte nicht hinzugefügt werden');
  }
}
