import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth, normalizeEmail } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { checkGroupRole } from '@/lib/group-permissions';
import { maskPresence } from '@/lib/privacy';

// POST: Add members to group
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: conversationId } = await params;
    const body = await request.json();
    const userIds: string[] = Array.isArray(body.userIds) ? body.userIds : [];
    const emails: string[] = Array.isArray(body.emails) ? body.emails : [];

    if (userIds.length === 0 && emails.length === 0) {
      return NextResponse.json({ error: 'userIds oder emails erforderlich' }, { status: 400 });
    }

    // Verify group exists
    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
    });

    if (!conversation || conversation.type !== 'GROUP') {
      return NextResponse.json({ error: 'Gruppe nicht gefunden' }, { status: 404 });
    }

    // Permission: Admin ODER Moderator dürfen Mitglieder hinzufügen
    const perm = await checkGroupRole(conversationId, auth.userId, 'MODERATOR');
    if (!perm.ok) {
      return NextResponse.json({ error: perm.error }, { status: perm.status });
    }

    // E-Mails → existierende User auflösen. Gruppen-Add hat KEINE Freundschaftsanfrage
    // (Gruppen sind anonymer) und macht den User NICHT zum Direktkontakt.
    // Unbekannte Adressen landen in `notFound` (Teil-Erfolg statt Hard-404).
    const notFound: string[] = [];
    const targetIds = new Set<string>(userIds);
    for (const email of emails) {
      const user = await prisma.user.findUnique({ where: { email: normalizeEmail(email) }, select: { id: true } });
      if (user) targetIds.add(user.id);
      else notFound.push(email);
    }

    // Mitglieder hinzufügen (immer als MEMBER; bereits aktive → alreadyMembers; soft-left → re-join)
    const addedUserIds: string[] = [];
    const alreadyMembers: string[] = [];
    for (const userId of targetIds) {
      const existing = await prisma.conversationParticipant.findUnique({
        where: { conversationId_userId: { conversationId, userId } },
      });

      if (existing && !existing.leftAt) { alreadyMembers.push(userId); continue; }

      if (existing && existing.leftAt) {
        await prisma.conversationParticipant.update({
          where: { id: existing.id },
          data: { leftAt: null, role: 'MEMBER', joinedAt: new Date() },
        });
      } else {
        await prisma.conversationParticipant.create({
          data: { conversationId, userId, role: 'MEMBER' },
        });
      }
      addedUserIds.push(userId);
    }

    // System message + Socket-Notify nur für tatsächlich Hinzugefügte
    if (addedUserIds.length > 0) {
      const newUsers = await prisma.user.findMany({
        where: { id: { in: addedUserIds } },
        select: { name: true },
      });
      const names = newUsers.map((u) => u.name).join(', ');

      await prisma.message.create({
        data: {
          conversationId,
          senderId: auth.userId,
          type: 'TEXT',
          content: `${names} wurde${addedUserIds.length > 1 ? 'n' : ''} hinzugefügt`,
          contentType: 'system',
        },
      });

      const io = (globalThis as any).io;
      if (io) {
        for (const uid of addedUserIds) {
          io.to(`user:${uid}`).emit('group:member-added', { conversationId, userId: uid, addedBy: auth.userId });
        }
      }
    }

    return NextResponse.json({ data: { added: addedUserIds.length, addedUserIds, alreadyMembers, notFound } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Mitglieder konnten nicht hinzugefügt werden');
  }
}

// GET: List members with roles
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: conversationId } = await params;

    // Verify user is member
    const participant = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: auth.userId } },
    });

    if (!participant || participant.leftAt) {
      return NextResponse.json({ error: 'Kein Zugriff' }, { status: 403 });
    }

    const members = await prisma.conversationParticipant.findMany({
      where: { conversationId, leftAt: null },
      include: {
        user: {
          select: {
            id: true, name: true, email: true, avatarUrl: true, isOnline: true, lastSeen: true, statusText: true,
            settings: { select: { showOnlineStatus: true, showLastSeen: true } },
          },
        },
      },
      orderBy: { role: 'asc' }, // ADMIN first
    });

    const data = members.map((m) => {
      const u = maskPresence(m.user);
      return {
        id: u.id,
        name: u.name,
        email: u.email,
        avatarUrl: u.avatarUrl,
        isOnline: u.isOnline,
        statusText: u.statusText,
        role: m.role,
        joinedAt: m.joinedAt,
      };
    });

    return NextResponse.json({ data });
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
}
