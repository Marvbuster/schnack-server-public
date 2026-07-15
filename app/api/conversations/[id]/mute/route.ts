import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

// PATCH: Chat stummschalten / Stummschaltung aufheben (specs/mute-conversation.md §3).
//   Body: { mutedUntil: <ISO> | null }  — null = aufheben.
//   Nur Push wird unterdrückt (Server-Filter in lib/push/apns.ts); In-App bleibt normal.
//   "Für immer" = Client schickt das Sentinel-Fern-Datum (9999-12-31) — valide Zukunft.
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await requireAuth(request);
    const { id: conversationId } = await params;

    // Body muss valides JSON sein und das Feld `mutedUntil` EXPLIZIT tragen (null = aufheben).
    // Ein fehlerhafter/leerer Body darf nicht still als Unmute durchrutschen.
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return apiError(request, 'CONV_INVALID_REQUEST', 400);
    }
    if (typeof body !== 'object' || body === null || !('mutedUntil' in body)) {
      return apiError(request, 'CONV_INVALID_REQUEST', 400);
    }
    const raw = (body as { mutedUntil: unknown }).mutedUntil;

    // null → aufheben. Sonst: valides ISO-Datum in der Zukunft.
    let mutedUntil: Date | null = null;
    if (raw !== null) {
      if (typeof raw !== 'string') {
        return apiError(request, 'CONV_INVALID_REQUEST', 400);
      }
      const parsed = new Date(raw);
      if (Number.isNaN(parsed.getTime())) {
        return apiError(request, 'CONV_INVALID_REQUEST', 400);
      }
      if (parsed.getTime() <= Date.now()) {
        return apiError(request, 'CONV_INVALID_REQUEST', 400);
      }
      mutedUntil = parsed;
    }

    // Nur aktive Teilnehmer dürfen stummschalten (kein Archiv/verlassene Gruppe).
    const participant = await prisma.conversationParticipant.findFirst({
      where: { conversationId, userId: auth.userId, leftAt: null },
      select: { id: true },
    });
    if (!participant) {
      return apiError(request, 'CONV_FORBIDDEN', 403);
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
      return apiError(request, 'AUTH_UNAUTHORIZED', 401);
    }
    return handleRouteError(request, err, 'Stummschaltung konnte nicht geändert werden');
  }
}
