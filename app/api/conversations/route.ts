import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { maskPresence } from '@/lib/privacy';

// GET: List conversations for current user
export async function GET(request: NextRequest) {
  const auth = getAuthFromRequest(request);
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const participants = await prisma.conversationParticipant.findMany({
      where: { userId: auth.userId, leftAt: null },
      include: {
        conversation: {
          include: {
            participants: {
              where: { leftAt: null },
              include: {
                user: {
                  select: {
                    id: true, name: true, avatarUrl: true, isOnline: true, lastSeen: true,
                    settings: { select: { showOnlineStatus: true, showLastSeen: true } },
                  },
                },
              },
            },
            messages: {
              orderBy: { createdAt: 'desc' },
              take: 1,
              select: {
                content: true,
                senderId: true,
                contentType: true,
                recipients: {
                  where: { recipientId: auth.userId },
                  select: { content: true },
                  take: 1,
                },
              },
            },
          },
        },
      },
      orderBy: { conversation: { lastMessageAt: { sort: 'desc', nulls: 'last' } } },
    });

    const conversations = participants.map((p) => {
      const lastMsg = p.conversation.messages[0];
      return {
        id: p.conversation.id,
        type: p.conversation.type,
        name: p.conversation.name,
        avatarUrl: p.conversation.avatarUrl,
        lastMessageAt: p.conversation.lastMessageAt,
        lastMessagePreview: lastMsg?.recipients?.[0]?.content ?? lastMsg?.content ?? null,
        lastMessageSenderId: lastMsg?.senderId ?? null,
        unreadCount: p.unreadCount,
        isPinned: p.isPinned,
        isMuted: p.isMuted,
        participants: p.conversation.participants.map((pp) => maskPresence(pp.user)),
        createdAt: p.conversation.createdAt,
      };
    });

    return NextResponse.json({ data: conversations });
  } catch (err) {
    return handleRouteError(err, 'Konversationen konnten nicht geladen werden');
  }
}

// POST: Create 1:1 conversation
export async function POST(request: NextRequest) {
  const auth = getAuthFromRequest(request);
  if (!auth) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const { participantId } = await request.json();

    if (!participantId) {
      return NextResponse.json({ error: 'participantId erforderlich' }, { status: 400 });
    }

    if (participantId === auth.userId) {
      return NextResponse.json({ error: 'Kann keine Konversation mit sich selbst erstellen' }, { status: 400 });
    }

    // Check if 1:1 conversation already exists
    const existing = await prisma.conversation.findFirst({
      where: {
        type: 'DIRECT',
        AND: [
          { participants: { some: { userId: auth.userId, leftAt: null } } },
          { participants: { some: { userId: participantId, leftAt: null } } },
        ],
      },
      include: {
        participants: {
          where: { leftAt: null },
          include: {
            user: {
              select: {
                id: true, name: true, avatarUrl: true, isOnline: true,
                settings: { select: { showOnlineStatus: true, showLastSeen: true } },
              },
            },
          },
        },
      },
    });

    if (existing) {
      const mapped = {
        ...existing,
        participants: existing.participants.map((pp: any) => maskPresence(pp.user)),
      };
      return NextResponse.json({ data: mapped });
    }

    // Create new conversation
    const conversation = await prisma.conversation.create({
      data: {
        type: 'DIRECT',
        createdBy: auth.userId,
        participants: {
          create: [
            { userId: auth.userId, role: 'MEMBER' },
            { userId: participantId, role: 'MEMBER' },
          ],
        },
      },
      include: {
        participants: {
          include: {
            user: {
              select: {
                id: true, name: true, avatarUrl: true, isOnline: true, lastSeen: true,
                settings: { select: { showOnlineStatus: true, showLastSeen: true } },
              },
            },
          },
        },
      },
    });

    // Map to same shape as GET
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
      participants: conversation.participants.map((pp) => maskPresence(pp.user)),
      createdAt: conversation.createdAt,
    };

    return NextResponse.json({ data: mapped });
  } catch (err) {
    return handleRouteError(err, 'Fehler beim Erstellen der Konversation');
  }
}
