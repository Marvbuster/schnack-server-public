import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { logger } from '@/lib/logger';
import { handleRouteError, isValidIdentityKey } from '@/lib/route-utils';

// Edit-Fenster (specs/chat-messaging-v2.md §3.1): nur der Absender, nur
// innerhalb von 10 Minuten nach createdAt (Server-Uhr maßgeblich).
const EDIT_WINDOW_MS = 10 * 60 * 1000;

type EditRecipient = {
  userId: string;
  content: string;
  senderIdentityKey?: string;
  x3dh?: unknown;
};

// PATCH: Eigene TEXT-Nachricht bearbeiten (specs/chat-messaging-v2.md §3).
// Der Client verschlüsselt den neuen Klartext für JEDEN Empfänger neu
// (derselbe per-recipient-E2E-Pfad wie beim Senden, inkl. eigener Self-Row);
// der Server ersetzt nur die Ciphertexte. KEIN Push, kein unreadCount.
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; messageId: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: conversationId, messageId } = await params;

    // IDOR-Guard: Message muss existieren UND zu dieser Conversation gehören.
    const message = await prisma.message.findUnique({ where: { id: messageId } });
    if (!message || message.conversationId !== conversationId) {
      return NextResponse.json({ error: 'Nachricht nicht gefunden' }, { status: 404 });
    }

    if (message.senderId !== auth.userId) {
      return NextResponse.json(
        { error: 'Nur der Absender kann Nachrichten bearbeiten' },
        { status: 403 },
      );
    }

    if (Date.now() - message.createdAt.getTime() >= EDIT_WINDOW_MS) {
      return NextResponse.json({ error: 'Bearbeitungszeitraum abgelaufen' }, { status: 403 });
    }

    if (message.isDeleted || message.type !== 'TEXT' || message.contentType === 'system') {
      return NextResponse.json(
        { error: 'Nachricht kann nicht bearbeitet werden' },
        { status: 400 },
      );
    }

    const body = await request.json();
    const recipients = body?.recipients as EditRecipient[] | undefined;
    if (!Array.isArray(recipients) || recipients.length === 0) {
      return NextResponse.json({ error: 'recipients Array erforderlich' }, { status: 400 });
    }

    // Shape-Guard (Spec §3.1): userId + content müssen pro Element Strings sein.
    // Ohne den Guard würde ein fehlendes userId zu `where: { recipientId: undefined }`
    // führen — Prisma ignoriert undefined im where und updateMany träfe ALLE Rows.
    for (const r of recipients) {
      if (typeof r?.userId !== 'string' || typeof r?.content !== 'string') {
        return NextResponse.json(
          { error: 'recipients[]: userId und content müssen Strings sein' },
          { status: 400 },
        );
      }
      // Format-Guard wie in der Send-Route (specs/e2e-multidevice-history.md §3.2).
      if (r.senderIdentityKey != null && !isValidIdentityKey(r.senderIdentityKey)) {
        return NextResponse.json(
          { error: 'senderIdentityKey muss ein Base64-kodierter 32-Byte-Pubkey sein' },
          { status: 400 },
        );
      }
    }

    logger.msg(`Edit: ${logger.userName(auth.userId)} → msg ${messageId.slice(0, 8)}`, {
      recipients: recipients.length,
    });

    const editedAt = new Date();

    // userIds, deren MessageRecipient-Row WIRKLICH aktualisiert wurde (count > 0).
    // Unbekannte userIds (keine Row = kein Teilnehmer) bekommen KEIN Event —
    // sonst ließe sich message:edited an beliebige User schleusen (Spec §3.2).
    const updatedUserIds = new Set<string>();

    await prisma.$transaction(async (tx) => {
      for (const r of recipients) {
        // updateMany statt update: unbekannte userIds (keine bestehende Row)
        // werden lautlos ignoriert (Spec §3.1). senderIdentityKey/x3dhHeader
        // nur überschreiben, wenn im Request gesetzt.
        const { count } = await tx.messageRecipient.updateMany({
          where: { messageId, recipientId: r.userId },
          data: {
            content: r.content,
            ...(r.senderIdentityKey != null ? { senderIdentityKey: r.senderIdentityKey } : {}),
            ...(r.x3dh != null ? { x3dhHeader: JSON.stringify(r.x3dh) } : {}),
          },
        });
        if (count > 0) updatedUserIds.add(r.userId);
      }
      await tx.message.update({
        where: { id: messageId },
        data: { isEdited: true, editedAt },
      });
    });

    // Socket message:edited — per Empfänger an user:<uid> (exkl. Sender),
    // jeder mit SEINEM Ciphertext (Spec §3.2). Persistenz ist bereits erfolgt.
    const io = (globalThis as any).io;
    if (io) {
      for (const r of recipients) {
        if (r.userId === auth.userId || !updatedUserIds.has(r.userId)) continue;
        io.to(`user:${r.userId}`).emit('message:edited', {
          messageId,
          conversationId,
          content: r.content,
          senderIdentityKey: r.senderIdentityKey ?? null,
          x3dh: r.x3dh ?? null,
          isEdited: true,
          editedAt: editedAt.toISOString(),
        });
      }
    }

    return NextResponse.json({ data: { id: messageId, isEdited: true, editedAt } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Nachricht konnte nicht bearbeitet werden');
  }
}

// DELETE: Eigene Nachricht löschen (soft delete, KEIN Zeitfenster — Spec
// chat-messaging-v2 §3.5). Setzt isDeleted/deletedAt und entfernt die Inhalte:
// per-recipient Ciphertexte, Plaintext-Fallback, Reactions (sonst Badges an der
// „gelöscht"-Bubble), MessageMedia-Rows + media-Metafelder (S3-Blobs bleiben —
// verschlüsselt, ohne Key wertlos; Aufräumen via Lifecycle).
// Socket message:deleted an ALLE aktiven Teilnehmer INKL. Actor (Multi-Device,
// analog reaction-Events) — Payload identisch zum bestehenden server.js-Relay.
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; messageId: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: conversationId, messageId } = await params;

    const message = await prisma.message.findUnique({ where: { id: messageId } });
    if (!message || message.conversationId !== conversationId) {
      return NextResponse.json({ error: 'Nachricht nicht gefunden' }, { status: 404 });
    }

    if (message.senderId !== auth.userId) {
      return NextResponse.json(
        { error: 'Nur der Absender kann Nachrichten löschen' },
        { status: 403 },
      );
    }

    const deletedAt = new Date();

    await prisma.$transaction(async (tx) => {
      // Inhalt entfernen: per-recipient Ciphertexte weg, Plaintext-Fallback weg.
      await tx.messageRecipient.deleteMany({ where: { messageId } });
      // Reactions weg — sonst blieben Badges an der „gelöscht"-Bubble hängen.
      await tx.messageReaction.deleteMany({ where: { messageId } });
      // Media-Referenzen weg (Multi-Image-Rows + Metafelder der Message).
      await tx.messageMedia.deleteMany({ where: { messageId } });
      await tx.message.update({
        where: { id: messageId },
        data: {
          isDeleted: true,
          deletedAt,
          content: null,
          mediaUrl: null,
          mediaThumbnail: null,
          mediaMimeType: null,
          mediaSize: null,
          mediaFileName: null,
          mediaDuration: null,
          mediaWidth: null,
          mediaHeight: null,
        },
      });
    });

    // INKL. Actor: Zweitgeräte des Senders müssen die Bubble ebenfalls auf
    // „gelöscht" stellen (Multi-Device, analog message:reaction-*).
    const io = (globalThis as any).io;
    if (io) {
      const activeParticipants = await prisma.conversationParticipant.findMany({
        where: { conversationId, leftAt: null },
        select: { userId: true },
      });
      for (const p of activeParticipants) {
        io.to(`user:${p.userId}`).emit('message:deleted', { messageId, conversationId });
      }
    }

    return NextResponse.json({ data: { id: messageId, isDeleted: true, deletedAt } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Nachricht konnte nicht gelöscht werden');
  }
}
