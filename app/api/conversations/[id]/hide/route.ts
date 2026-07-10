import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError, isRecordNotFound } from '@/lib/route-utils';

// POST: Konversation aus dem eigenen Verlauf entfernen.
// GROUP (Spec group-join-v2 §6): nur erlaubt, wenn man die Gruppe zuvor
//   verlassen hat (leftAt != null); idempotent.
// DIRECT (Spec chat-messaging-v2 §2.1): jederzeit erlaubt — setzt NUR hiddenAt,
//   leftAt bleibt null (User bleibt aktiver Teilnehmer + Empfänger). Auto-Unhide
//   bei neuer Aktivität übernehmen die Messages-/Conversations-POST-Routen (§2.2).
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: conversationId } = await params;

    const participant = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: auth.userId } },
    });

    if (!participant) {
      return NextResponse.json({ error: 'Konversation nicht gefunden' }, { status: 404 });
    }

    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
      select: { type: true },
    });
    if (!conversation) {
      return NextResponse.json({ error: 'Konversation nicht gefunden' }, { status: 404 });
    }
    const isDirect = conversation.type === 'DIRECT';

    // GROUP: Ausblenden nur für bereits verlassene Gruppen — aktive Mitgliedschaft
    // muss erst über /leave beendet werden. DIRECT kennt kein leave (Spec §2.1).
    if (!isDirect && !participant.leftAt) {
      return NextResponse.json({ error: 'Verlasse die Gruppe zuerst' }, { status: 400 });
    }

    // Idempotent: erneutes Ausblenden ist ein No-Op-artiges Update.
    await prisma.conversationParticipant.update({
      where: { id: participant.id },
      data: { hiddenAt: new Date() },
    });

    // Endgültige Löschung, sobald NIEMAND mehr das Archiv will:
    //  GROUP (Lebenszyklus §7, 04.07.): alle Rows leftAt UND hiddenAt gesetzt.
    //  DIRECT (chat-messaging-v2 §2.1): alle Rows hiddenAt gesetzt (leftAt ist
    //  bei DIRECT immer null und zählt nicht).
    const stillWanted = await prisma.conversationParticipant.count({
      where: isDirect
        ? { conversationId, hiddenAt: null }
        : {
            conversationId,
            OR: [{ leftAt: null }, { hiddenAt: null }],
          },
    });
    if (stillWanted === 0) {
      // Doppel-Race (zwei letzte Hider gleichzeitig): der zweite delete wirft
      // P2025 — idempotent als Erfolg werten (Conversation IST weg), nur das
      // Event nicht doppelt emittieren (der Gewinner hat es schon gesendet).
      let didDelete = true;
      try {
        await prisma.conversation.delete({ where: { id: conversationId } });
      } catch (err) {
        if (!isRecordNotFound(err)) throw err;
        didDelete = false;
      }
      const io = (globalThis as any).io;
      if (io && didDelete) {
        // Für weitere eingeloggte Geräte des letzten Hiders.
        io.to(`user:${auth.userId}`).emit('group:deleted', { conversationId });
      }
      return NextResponse.json({ data: { success: true, deleted: true } });
    }

    return NextResponse.json({ data: { success: true } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Konversation konnte nicht ausgeblendet werden');
  }
}
