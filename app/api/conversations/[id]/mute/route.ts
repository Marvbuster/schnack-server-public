import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

// PATCH: Chat stummschalten / Stummschaltung aufheben (specs/mute-conversation.md §3).
//   Body: { mutedUntil: <ISO> | null }  — null = aufheben.
//   Nur Push wird unterdrückt (Server-Filter in lib/push/apns.ts); In-App bleibt normal.
//   "Für immer" = Client schickt das Sentinel-Fern-Datum (9999-12-31) — valide Zukunft.
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: conversationId } = await params;

    // Body muss valides JSON sein und das Feld `mutedUntil` EXPLIZIT tragen (null = aufheben).
    // Ein fehlerhafter/leerer Body darf nicht still als Unmute durchrutschen.
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Ungültiger Body' }, { status: 400 });
    }
    if (typeof body !== 'object' || body === null || !('mutedUntil' in body)) {
      return NextResponse.json({ error: 'mutedUntil fehlt' }, { status: 400 });
    }
    const raw = (body as { mutedUntil: unknown }).mutedUntil;

    // null → aufheben. Sonst: valides ISO-Datum in der Zukunft.
    let mutedUntil: Date | null = null;
    if (raw !== null) {
      if (typeof raw !== 'string') {
        return NextResponse.json({ error: 'mutedUntil muss ISO-String oder null sein' }, { status: 400 });
      }
      const parsed = new Date(raw);
      if (Number.isNaN(parsed.getTime())) {
        return NextResponse.json({ error: 'Ungültiges Datum' }, { status: 400 });
      }
      if (parsed.getTime() <= Date.now()) {
        return NextResponse.json({ error: 'mutedUntil muss in der Zukunft liegen' }, { status: 400 });
      }
      mutedUntil = parsed;
    }

    // Nur aktive Teilnehmer dürfen stummschalten (kein Archiv/verlassene Gruppe).
    const participant = await prisma.conversationParticipant.findFirst({
      where: { conversationId, userId: auth.userId, leftAt: null },
      select: { id: true },
    });
    if (!participant) {
      return NextResponse.json({ error: 'Kein Zugriff' }, { status: 403 });
    }

    await prisma.conversationParticipant.update({
      where: { id: participant.id },
      data: { mutedUntil },
    });

    const isMuted = mutedUntil !== null && mutedUntil.getTime() > Date.now();
    return NextResponse.json({
      data: {
        conversationId,
        mutedUntil: mutedUntil ? mutedUntil.toISOString() : null,
        isMuted,
      },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Stummschaltung konnte nicht geändert werden');
  }
}
