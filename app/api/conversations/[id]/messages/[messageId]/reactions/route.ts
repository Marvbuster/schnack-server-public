import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError, isSingleEmoji } from '@/lib/route-utils';

/**
 * Reaktionen (specs/chat-messaging-v2.md §5) — EINE Reaction pro User pro
 * Message. Emojis sind Klartext-Metadaten (bewusst NICHT E2E). Kein Push,
 * kein unreadCount, kein lastMessageAt-Update.
 *
 * Gemeinsame Guards für POST + DELETE:
 *  403 "Kein Zugriff"              — kein aktiver Teilnehmer (keine Row oder leftAt != null)
 *  404 "Nachricht nicht gefunden"  — Message fehlt oder gehört nicht zu dieser Conversation (IDOR)
 */
async function guardAccess(
  conversationId: string,
  messageId: string,
  userId: string,
): Promise<
  | { ok: true; message: { isDeleted: boolean; contentType: string } }
  | { ok: false; res: NextResponse }
> {
  const participant = await prisma.conversationParticipant.findUnique({
    where: { conversationId_userId: { conversationId, userId } },
  });
  if (!participant || participant.leftAt) {
    return { ok: false, res: NextResponse.json({ error: 'Kein Zugriff' }, { status: 403 }) };
  }

  const message = await prisma.message.findUnique({
    where: { id: messageId },
    select: { conversationId: true, isDeleted: true, contentType: true },
  });
  if (!message || message.conversationId !== conversationId) {
    return {
      ok: false,
      res: NextResponse.json({ error: 'Nachricht nicht gefunden' }, { status: 404 }),
    };
  }

  return { ok: true, message };
}

/** Reaction-Event an user:<uid> JEDES aktiven Teilnehmers, INKL. Actor (Multi-Device). */
async function emitToActiveParticipants(
  conversationId: string,
  event: string,
  payload: Record<string, unknown>,
) {
  const io = (globalThis as any).io;
  if (!io) return;
  const active = await prisma.conversationParticipant.findMany({
    where: { conversationId, leftAt: null },
    select: { userId: true },
  });
  for (const p of active) {
    io.to(`user:${p.userId}`).emit(event, payload);
  }
}

// POST: Reaction setzen/ersetzen — reiner Upsert (KEIN Toggle serverseitig;
// die Entfernen-Semantik liegt im Client, Spec §5.4).
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; messageId: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: conversationId, messageId } = await params;

    const guard = await guardAccess(conversationId, messageId, auth.userId);
    if (!guard.ok) return guard.res;

    if (guard.message.isDeleted || guard.message.contentType === 'system') {
      return NextResponse.json(
        { error: 'Auf diese Nachricht kann nicht reagiert werden' },
        { status: 400 },
      );
    }

    const body = await request.json();
    const emoji = body?.emoji;
    if (!isSingleEmoji(emoji)) {
      return NextResponse.json({ error: 'emoji muss ein einzelnes Emoji sein' }, { status: 400 });
    }

    await prisma.messageReaction.upsert({
      where: { messageId_userId: { messageId, userId: auth.userId } },
      create: { messageId, userId: auth.userId, emoji },
      update: { emoji },
    });

    // Semantik set/replace: Clients ersetzen eine evtl. vorhandene Reaction dieses Users.
    await emitToActiveParticipants(conversationId, 'message:reaction-added', {
      messageId,
      conversationId,
      userId: auth.userId,
      emoji,
    });

    return NextResponse.json({ data: { messageId, userId: auth.userId, emoji } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Reaktion konnte nicht gespeichert werden');
  }
}

// DELETE: Eigene Reaction entfernen — idempotent (deleteMany), kein Body.
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; messageId: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: conversationId, messageId } = await params;

    const guard = await guardAccess(conversationId, messageId, auth.userId);
    if (!guard.ok) return guard.res;

    const { count } = await prisma.messageReaction.deleteMany({
      where: { messageId, userId: auth.userId },
    });

    // Nur emittieren, wenn tatsächlich etwas entfernt wurde (idempotenter No-Op sonst).
    if (count > 0) {
      await emitToActiveParticipants(conversationId, 'message:reaction-removed', {
        messageId,
        conversationId,
        userId: auth.userId,
      });
    }

    return NextResponse.json({ data: { success: true } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Reaktion konnte nicht entfernt werden');
  }
}
