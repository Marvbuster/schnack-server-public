import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

// GET: Conversation detail
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: conversationId } = await params;

    const participant = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: auth.userId } },
    });

    if (!participant || participant.leftAt) {
      return NextResponse.json({ error: 'Kein Zugriff' }, { status: 403 });
    }

    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
      include: {
        participants: {
          where: { leftAt: null },
          include: {
            user: { select: { id: true, name: true, avatarUrl: true, isOnline: true } },
          },
        },
      },
    });

    if (!conversation) {
      return NextResponse.json({ error: 'Nicht gefunden' }, { status: 404 });
    }

    return NextResponse.json({
      data: {
        ...conversation,
        participants: conversation.participants.map((p) => ({
          ...p.user,
          role: p.role,
        })),
      },
    });
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
}

// PATCH: Update group info (admin only)
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: conversationId } = await params;
    const body = await request.json();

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
      return NextResponse.json({ error: 'Nur Admins können die Gruppe bearbeiten' }, { status: 403 });
    }

    const updateData: Record<string, unknown> = {};
    if ('name' in body) updateData.name = body.name;
    if ('description' in body) updateData.description = body.description;
    if ('avatarUrl' in body) updateData.avatarUrl = body.avatarUrl;

    const updated = await prisma.conversation.update({
      where: { id: conversationId },
      data: updateData,
    });

    const io = (globalThis as any).io;
    if (io) {
      io.to(`conversation:${conversationId}`).emit('group:updated', {
        conversationId, name: updated.name, description: updated.description,
      });
    }

    return NextResponse.json({ data: updated });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Gruppe konnte nicht aktualisiert werden');
  }
}
