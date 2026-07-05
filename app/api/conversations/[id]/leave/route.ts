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

    // Lebenszyklus §7 (REVIDIERT 04.07.): Leave löscht NIE — auch das letzte
    // Mitglied verlässt normal und behält sein Server-Archiv (die Cascade hätte
    // sonst auch die Archive aller FRÜHER Ausgetretenen zerstört). Die endgültige
    // Löschung passiert in der hide-Route, sobald ALLE Rows leftAt+hiddenAt haben.
    // Admin-Regel: Admin darf nur gehen, wenn ein weiterer Admin bleibt — AUSSER
    // er ist das letzte verbliebene aktive Mitglied.
    const activeOthers = await prisma.conversationParticipant.count({
      where: { conversationId, leftAt: null, userId: { not: auth.userId } },
    });

    if (activeOthers > 0 && participant.role === 'ADMIN') {
      const otherAdmins = await prisma.conversationParticipant.count({
        where: { conversationId, leftAt: null, role: 'ADMIN', userId: { not: auth.userId } },
      });
      if (otherAdmins === 0) {
        return NextResponse.json(
          { error: 'Bestimme zuerst einen anderen Admin, bevor du die Gruppe verlässt.' },
          { status: 400 },
        );
      }
    }

    // Mark as left
    await prisma.conversationParticipant.update({
      where: { id: participant.id },
      data: { leftAt: new Date() },
    });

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
