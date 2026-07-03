import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { maskPresence } from '@/lib/privacy';

// POST: Create group conversation
export async function POST(request: NextRequest) {
  try {
    const auth = requireAuth(request);
    const { name, participantIds } = await request.json();

    if (!name?.trim()) {
      return NextResponse.json({ error: 'Gruppenname erforderlich' }, { status: 400 });
    }

    if (!Array.isArray(participantIds) || participantIds.length < 1) {
      return NextResponse.json(
        { error: 'Mindestens ein weiterer Teilnehmer erforderlich' },
        { status: 400 },
      );
    }

    // Fan-out-DoS begrenzen: jede spätere Nachricht erzeugt N DB-Writes/Socket-Emits/Pushes.
    const MAX_GROUP_PARTICIPANTS = parseInt(process.env.MAX_GROUP_PARTICIPANTS || '256');
    if (participantIds.length > MAX_GROUP_PARTICIPANTS) {
      return NextResponse.json(
        { error: `Maximal ${MAX_GROUP_PARTICIPANTS} Teilnehmer pro Gruppe` },
        { status: 400 },
      );
    }

    // Include creator in participants
    const allParticipantIds = [auth.userId, ...participantIds.filter((id: string) => id !== auth.userId)];

    // Verify all users exist
    const users = await prisma.user.findMany({
      where: { id: { in: allParticipantIds } },
      select: { id: true },
    });

    if (users.length !== allParticipantIds.length) {
      return NextResponse.json({ error: 'Ein oder mehrere Nutzer nicht gefunden' }, { status: 404 });
    }

    const conversation = await prisma.conversation.create({
      data: {
        type: 'GROUP',
        name: name.trim(),
        createdBy: auth.userId,
        participants: {
          create: allParticipantIds.map((userId: string) => ({
            userId,
            role: userId === auth.userId ? 'ADMIN' : 'MEMBER',
          })),
        },
      },
      include: {
        participants: {
          include: {
            user: {
              select: {
                id: true, name: true, avatarUrl: true, isOnline: true,
                // Nur für maskPresence (Spec §B2) — wird gestrippt, nie ausgeliefert.
                settings: { select: { showOnlineStatus: true, showLastSeen: true } },
              },
            },
          },
        },
      },
    });

    const mapped = {
      id: conversation.id,
      type: conversation.type,
      name: conversation.name,
      avatarUrl: conversation.avatarUrl,
      lastMessageAt: conversation.lastMessageAt,
      lastMessagePreview: null,
      unreadCount: 0,
      isPinned: false,
      isMuted: false,
      // maskPresence (Spec §B2) strippt settings + maskiert isOnline; Rolle bleibt.
      // `mapped` speist Response UND den group:created-Socket-Emit → beide maskiert.
      participants: conversation.participants.map((p) => ({
        ...maskPresence(p.user),
        role: p.role,
      })),
      createdAt: conversation.createdAt,
    };

    // Notify via Socket.io
    const io = (globalThis as any).io;
    if (io) {
      for (const pid of participantIds) {
        io.to(`user:${pid}`).emit('group:created', mapped);
      }
    }

    // System message
    await prisma.message.create({
      data: {
        conversationId: conversation.id,
        senderId: auth.userId,
        type: 'TEXT',
        content: `Gruppe "${name.trim()}" wurde erstellt`,
        contentType: 'system',
      },
    });

    return NextResponse.json({ data: mapped });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Gruppe konnte nicht erstellt werden');
  }
}
