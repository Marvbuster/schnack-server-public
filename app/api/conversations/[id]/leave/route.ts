import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

// POST: Leave group
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: conversationId } = await params;

    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
    });

    if (!conversation || conversation.type !== 'GROUP') {
      return NextResponse.json({ error: 'Gruppe nicht gefunden' }, { status: 404 });
    }

    const participant = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: auth.userId } },
    });

    if (!participant || participant.leftAt) {
      return NextResponse.json({ error: 'Du bist kein Mitglied dieser Gruppe' }, { status: 400 });
    }

    // Gründer-Schutz: der Gründer kann die Gruppe nur verlassen, wenn es noch einen
    // WEITEREN aktiven Admin gibt — sonst stünde die Gruppe ohne Admin da.
    if (conversation.createdBy === auth.userId) {
      const otherAdmins = await prisma.conversationParticipant.count({
        where: { conversationId, leftAt: null, role: 'ADMIN', userId: { not: auth.userId } },
      });
      if (otherAdmins === 0) {
        return NextResponse.json({ error: 'Bestimme zuerst einen anderen Admin, bevor du die Gruppe verlässt.' }, { status: 400 });
      }
    }

    // Mark as left
    await prisma.conversationParticipant.update({
      where: { id: participant.id },
      data: { leftAt: new Date() },
    });

    // Verlässt ein ADMIN und bleibt KEIN weiterer Admin: Nachfolger befördern —
    // bevorzugt den ältesten MODERATOR, sonst das älteste verbleibende Mitglied.
    if (participant.role === 'ADMIN') {
      const remainingAdmins = await prisma.conversationParticipant.count({
        where: { conversationId, leftAt: null, role: 'ADMIN' },
      });
      if (remainingAdmins === 0) {
        const moderators = await prisma.conversationParticipant.findMany({
          where: { conversationId, leftAt: null, role: 'MODERATOR' },
          orderBy: { joinedAt: 'asc' },
          take: 1,
        });
        const successor = moderators[0] ?? (
          await prisma.conversationParticipant.findMany({
            where: { conversationId, leftAt: null },
            orderBy: { joinedAt: 'asc' },
            take: 1,
          })
        )[0];
        if (successor) {
          await prisma.conversationParticipant.update({
            where: { id: successor.id },
            data: { role: 'ADMIN' },
          });
        }
      }
    }

    // System message
    const user = await prisma.user.findUnique({
      where: { id: auth.userId },
      select: { name: true },
    });

    await prisma.message.create({
      data: {
        conversationId,
        senderId: auth.userId,
        type: 'TEXT',
        content: `${user?.name} hat die Gruppe verlassen`,
        contentType: 'system',
      },
    });

    const io = (globalThis as any).io;
    if (io) {
      io.to(`conversation:${conversationId}`).emit('group:member-left', {
        conversationId, userId: auth.userId,
      });
    }

    return NextResponse.json({ data: { success: true } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Gruppe konnte nicht verlassen werden');
  }
}
