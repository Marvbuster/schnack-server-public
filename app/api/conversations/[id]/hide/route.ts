import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

// POST: Verlassene Gruppe aus dem eigenen Verlauf entfernen (Spec group-join-v2 §6).
// Setzt hiddenAt auf der eigenen Participant-Row → Conversations-GET blendet sie aus.
// Nur erlaubt, wenn man die Gruppe zuvor verlassen hat (leftAt != null); idempotent.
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

    // Ausblenden nur für bereits verlassene Gruppen — aktive Mitgliedschaft muss
    // erst über /leave beendet werden.
    if (!participant.leftAt) {
      return NextResponse.json({ error: 'Verlasse die Gruppe zuerst' }, { status: 400 });
    }

    // Idempotent: erneutes Ausblenden ist ein No-Op-artiges Update.
    await prisma.conversationParticipant.update({
      where: { id: participant.id },
      data: { hiddenAt: new Date() },
    });

    // Lebenszyklus §7 (04.07.): Die endgültige Löschung passiert HIER — sobald
    // NIEMAND mehr das Archiv will (alle Rows leftAt UND hiddenAt gesetzt),
    // wird die Gruppe samt aller Kopien cascade-gelöscht. Solange auch nur
    // einer „Behalten" gewählt hat (hiddenAt null), bleibt alles stehen.
    const stillWanted = await prisma.conversationParticipant.count({
      where: {
        conversationId,
        OR: [{ leftAt: null }, { hiddenAt: null }],
      },
    });
    if (stillWanted === 0) {
      await prisma.conversation.delete({ where: { id: conversationId } });
      const io = (globalThis as any).io;
      if (io) {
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
