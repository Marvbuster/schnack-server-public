import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

// POST: Add members to group
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: conversationId } = await params;
    const { userIds } = await request.json();

    if (!Array.isArray(userIds) || userIds.length === 0) {
      return NextResponse.json({ error: 'userIds Array erforderlich' }, { status: 400 });
    }

    // Verify group exists and user is admin
    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
    });

    if (!conversation || conversation.type !== 'GROUP') {
      return NextResponse.json({ error: 'Gruppe nicht gefunden' }, { status: 404 });
    }

    const requester = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: auth.userId } },
    });

    if (!requester || requester.leftAt || requester.role !== 'ADMIN') {
      return NextResponse.json({ error: 'Nur Admins können Mitglieder hinzufügen' }, { status: 403 });
    }

    // Add members
    const created = [];
    for (const userId of userIds) {
      const existing = await prisma.conversationParticipant.findUnique({
        where: { conversationId_userId: { conversationId, userId } },
      });

      if (existing && !existing.leftAt) continue; // Already member

      if (existing && existing.leftAt) {
        // Re-join
        await prisma.conversationParticipant.update({
          where: { id: existing.id },
          data: { leftAt: null, role: 'MEMBER', joinedAt: new Date() },
        });
      } else {
        await prisma.conversationParticipant.create({
          data: { conversationId, userId, role: 'MEMBER' },
        });
      }
      created.push(userId);
    }

    // System message
    if (created.length > 0) {
      const newUsers = await prisma.user.findMany({
        where: { id: { in: created } },
        select: { name: true },
      });
      const names = newUsers.map((u) => u.name).join(', ');

      await prisma.message.create({
        data: {
          conversationId,
          senderId: auth.userId,
          type: 'TEXT',
          content: `${names} wurde${created.length > 1 ? 'n' : ''} hinzugefügt`,
          contentType: 'system',
        },
      });

      // Notify via Socket
      const io = (globalThis as any).io;
      if (io) {
        for (const uid of created) {
          io.to(`user:${uid}`).emit('group:member-added', { conversationId, userId: uid, addedBy: auth.userId });
        }
      }
    }

    return NextResponse.json({ data: { added: created.length } });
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
          select: { id: true, name: true, email: true, avatarUrl: true, isOnline: true, lastSeen: true, statusText: true },
        },
      },
      orderBy: { role: 'asc' }, // ADMIN first
    });

    const data = members.map((m) => ({
      id: m.user.id,
      name: m.user.name,
      email: m.user.email,
      avatarUrl: m.user.avatarUrl,
      isOnline: m.user.isOnline,
      statusText: m.user.statusText,
      role: m.role,
      joinedAt: m.joinedAt,
    }));

    return NextResponse.json({ data });
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
}
