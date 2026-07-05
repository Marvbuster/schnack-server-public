import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

// POST /api/invites/[id]/accept — der Eingeladene tritt bei (Spec §2).
// Die Mitgliedschaft (ConversationParticipant) entsteht AUSSCHLIESSLICH hier —
// in einer Transaktion mit dem Status-Wechsel PENDING → ACCEPTED.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: inviteId } = await params;

    const invite = await prisma.groupInvite.findUnique({ where: { id: inviteId } });

    // Nur der Eingeladene sieht/nutzt seine Einladung (sonst 404, nicht ausplaudern).
    if (!invite || invite.invitedUserId !== auth.userId) {
      return NextResponse.json({ error: 'Einladung nicht gefunden' }, { status: 404 });
    }
    if (invite.status !== 'PENDING') {
      return NextResponse.json({ error: 'Einladung ist nicht mehr offen' }, { status: 409 });
    }

    const conversationId = invite.conversationId;
    const now = new Date();

    // Race-Härtung: Der PENDING→ACCEPTED-Wechsel ist der atomare Gate INNERHALB der
    // Transaktion. Zwei parallele Accepts lesen beide oben PENDING; hier gewinnt genau
    // einer (`updateMany` matcht die Row → count===1), der andere sieht count===0 → 409.
    // Nur der Gewinner legt Participant + System-Message an → keine Doppel-System-Message.
    let won = false;
    await prisma.$transaction(async (tx) => {
      const claim = await tx.groupInvite.updateMany({
        where: { id: inviteId, invitedUserId: auth.userId, status: 'PENDING' },
        data: { status: 'ACCEPTED', respondedAt: now },
      });
      if (claim.count === 0) return; // verloren → won bleibt false
      won = true;

      const existing = await tx.conversationParticipant.findUnique({
        where: { conversationId_userId: { conversationId, userId: auth.userId } },
      });
      if (existing) {
        // Re-Join: bestehende (soft-left) Row reaktivieren; joinedAt neu setzen,
        // damit History-Sharing nur echte Historie vor DIESEM Beitritt teilt.
        // hiddenAt: null — ein Re-Invite nach „aus Verlauf entfernen" (Spec §6) darf
        // die Gruppe nicht dauerhaft unsichtbar lassen (Conversations-GET filtert hiddenAt).
        await tx.conversationParticipant.update({
          where: { id: existing.id },
          data: { leftAt: null, role: 'MEMBER', joinedAt: now, hiddenAt: null },
        });
      } else {
        await tx.conversationParticipant.create({
          data: { conversationId, userId: auth.userId, role: 'MEMBER', joinedAt: now },
        });
      }
    });

    // Verlierer des Races: kein Participant, keine System-Message, kein 500.
    if (!won) {
      return NextResponse.json({ error: 'Einladung ist nicht mehr offen' }, { status: 409 });
    }

    // System-Message „{Name} ist beigetreten".
    const user = await prisma.user.findUnique({
      where: { id: auth.userId },
      select: { name: true },
    });
    await prisma.message.create({
      data: {
        conversationId,
        senderId: auth.userId,
        type: 'TEXT',
        content: `${user?.name ?? 'Jemand'} ist beigetreten`,
        contentType: 'system',
      },
    });

    const io = (globalThis as any).io;
    if (io) {
      // Bestands-Clients refetchen (v0.19-Fix gegen „ohne den Neuen verschlüsseln").
      io.to(`conversation:${conversationId}`).emit('group:updated', { conversationId });
      // Der Neue holt die Conversation in seine Liste (bestehender Handler).
      io.to(`user:${auth.userId}`).emit('group:member-added', {
        conversationId, userId: auth.userId, addedBy: invite.invitedBy,
      });
      // History-Sharing: Einlader-Gerät zum Re-Encrypt-Fan-out auffordern.
      if (invite.historyShare !== 'NONE') {
        io.to(`user:${invite.invitedBy}`).emit('group:history-request', {
          inviteId, conversationId, forUserId: auth.userId, historyShare: invite.historyShare,
        });
      }
    }

    return NextResponse.json({ data: { conversationId } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Einladung konnte nicht angenommen werden');
  }
}
