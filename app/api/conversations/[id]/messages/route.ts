import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { logger } from '@/lib/logger';
import { sendPushToConversation } from '@/lib/push';
import { handleRouteError, isValidIdentityKey } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

// GET: Paginated messages for conversation (cursor-based)
// Per-Recipient E2E: Returns the requesting user's own ciphertext
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await requireAuth(request);
    const { id: conversationId } = await params;
    const { searchParams } = new URL(request.url);
    const before = searchParams.get('before');
    const limit = Math.min(parseInt(searchParams.get('limit') || '50'), 100);

    const participant = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: auth.userId } },
    });

    // Nur-Lese-Archiv (Spec group-join-v2 §6): Ex-Mitglieder (leftAt != null) dürfen die
    // Historie weiter LESEN — nur die Participant-Row muss existieren (nie Mitglied → 403).
    // Neugerät = leerer Client-Cache, deshalb darf der Server das Archiv nicht verweigern.
    // Der Schreib-Pfad (POST) bleibt für Ex-Mitglieder gesperrt.
    if (!participant) {
      return apiError(request, 'CONV_FORBIDDEN', 403);
    }

    // FREEZE (Spec group-join-v2 §6): Ex-Mitglieder (leftAt != null) sehen NUR die
    // Historie VOR ihrem Austritt (createdAt < leftAt), gemergt mit dem before-Cursor
    // (beide Obergrenzen gelten → die frühere gewinnt).
    const isExMember = participant.leftAt != null;
    const upperBounds: number[] = [];
    if (before) upperBounds.push(new Date(before).getTime());
    if (isExMember) upperBounds.push((participant.leftAt as Date).getTime());
    const createdAtFilter =
      upperBounds.length > 0 ? { lt: new Date(Math.min(...upperBounds)) } : undefined;

    const messages = await prisma.message.findMany({
      where: {
        conversationId,
        ...(createdAtFilter ? { createdAt: createdAtFilter } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: limit + 1,
      select: {
        id: true,
        conversationId: true,
        senderId: true,
        type: true,
        content: true,
        contentType: true,
        senderKeyId: true,
        mediaUrl: true,
        mediaThumbnail: true,
        mediaMimeType: true,
        mediaSize: true,
        mediaFileName: true,
        mediaWidth: true,
        mediaHeight: true,
        mediaDuration: true,
        replyToId: true,
        isEdited: true,
        editedAt: true,
        isDeleted: true,
        // Invite-Invalidierung (specs/socket-events.md): null = nicht invalidiert.
        // Nur auf invite-Bubbles (type GAME) semantisch relevant.
        gameInviteCancelledAt: true,
        createdAt: true,
        // Reaktionen (specs/chat-messaging-v2.md §5.3): rohe Rows, createdAt asc —
        // der Client aggregiert selbst zu Badges. [] wenn keine.
        reactions: {
          select: { userId: true, emoji: true },
          orderBy: { createdAt: 'asc' },
        },
        // FREEZE (Spec §6): für Ex-Mitglieder KEINE receipts — der Häkchen-Zustand nach
        // dem Austritt geht sie nichts an; das Archiv zeigt eigene Nachrichten als „gesendet".
        ...(isExMember
          ? {}
          : {
              receipts: {
                select: { userId: true, deliveredAt: true, readAt: true },
              },
            }),
        // Per-Recipient: eigenen Ciphertext holen
        recipients: {
          where: { recipientId: auth.userId },
          select: { content: true, encMediaKey: true, x3dhHeader: true, senderIdentityKey: true },
          take: 1,
        },
        media: {
          select: { id: true, imageId: true, width: true, height: true, size: true, mimeType: true, position: true },
          orderBy: { position: 'asc' },
        },
      },
    });

    const hasMore = messages.length > limit;
    const raw = hasMore ? messages.slice(0, limit) : messages;

    // Merge per-recipient content into content field.
    // x3dh: opaker X3DH-Header (Spec §3.7) unverändert durchreichen (analog encMediaKey).
    const data = raw.map((msg) => {
      const rec = msg.recipients?.[0];
      return {
        ...msg,
        content: rec?.content ?? msg.content,
        encMediaKey: rec?.encMediaKey ?? null,
        x3dh: rec?.x3dhHeader ? JSON.parse(rec.x3dhHeader) : null,
        // Encryptor-Pubkey dieser Row (specs/e2e-multidevice-history.md §3) — null bei Alt-Nachrichten.
        senderIdentityKey: rec?.senderIdentityKey ?? null,
        recipients: undefined,
      };
    });

    return NextResponse.json({
      data: data.reverse(),
      pagination: {
        hasMore,
        // "before"-Pagination: der Cursor MUSS die ÄLTESTE Nachricht der Seite sein
        // (orderBy createdAt desc → raw[last]). raw[0] wäre die NEUESTE und würde jede
        // Folgeseite (before=nextCursor) um limit-1 Nachrichten überlappen lassen.
        nextCursor: hasMore ? raw[raw.length - 1].createdAt.toISOString() : null,
      },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return apiError(request, 'AUTH_UNAUTHORIZED', 401);
    }
    return handleRouteError(request, err, 'Fehler beim Laden der Nachrichten');
  }
}

// POST: Send message with per-recipient E2E encryption
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await requireAuth(request);
    const { id: conversationId } = await params;

    // Serverseitige Erzwingung (Spec group-join-v2 §6): wer die Gruppe verlassen
    // hat (leftAt != null) oder nie Mitglied war (keine Row), darf NICHT senden —
    // 403 VOR jeder Verarbeitung. Der Lese-/Delivered-Pfad bleibt (Archiv lesbar).
    const participant = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: auth.userId } },
    });

    if (!participant || participant.leftAt) {
      return apiError(request, 'GROUP_NOT_MEMBER', 403);
    }

    const body = await request.json();

    // System-Nachrichten (contentType 'system') werden AUSSCHLIESSLICH server-seitig erzeugt
    // (Call-Log, Gruppen-Events — lib/call-log.js, group-Routen). Ein Client darf sie NICHT
    // senden, sonst könnte ein Gruppenmitglied autoritative System-Bubbles fälschen (Audit #7).
    if (body.contentType === 'system') {
      return apiError(request, 'MSG_INVALID_REQUEST', 400);
    }

    const hasRecipients = Array.isArray(body.recipients) && body.recipients.length > 0;

    logger.msg(`Send: ${logger.userName(auth.userId)} → conv ${conversationId.slice(0, 8)}`, {
      type: body.type || 'TEXT',
      e2e: hasRecipients,
      recipients: hasRecipients ? body.recipients.length : 0,
    });

    // Format-Guard: senderIdentityKey (falls gesetzt) muss ein valider 32B-Base64-Pubkey sein.
    if (hasRecipients) {
      for (const r of body.recipients as { senderIdentityKey?: string }[]) {
        if (r.senderIdentityKey != null && !isValidIdentityKey(r.senderIdentityKey)) {
          return apiError(request, 'MSG_INVALID_IDENTITY_KEY', 400);
        }
      }
    }

    // Transaction: Message + MessageRecipient Rows
    const message = await prisma.$transaction(async (tx) => {
      const msg = await tx.message.create({
        data: {
          conversationId,
          senderId: auth.userId,
          type: body.type || 'TEXT',
          content: hasRecipients ? null : body.content,
          contentType: body.contentType || 'e2e',
          senderKeyId: body.senderKeyId,
          mediaUrl: body.mediaUrl,
          mediaThumbnail: body.mediaThumbnail,
          mediaMimeType: body.mediaMimeType,
          mediaSize: body.mediaSize,
          mediaFileName: body.mediaFileName,
          mediaWidth: body.mediaWidth,
          mediaHeight: body.mediaHeight,
          mediaDuration: body.mediaDuration,
          replyToId: body.replyToId,
        },
      });

      // Per-Recipient Ciphertexte speichern
      if (hasRecipients) {
        await tx.messageRecipient.createMany({
          data: body.recipients.map(
            (r: { userId: string; content: string; encMediaKey?: string; x3dh?: unknown; senderIdentityKey?: string }) => ({
              messageId: msg.id,
              recipientId: r.userId,
              content: r.content,
              encMediaKey: r.encMediaKey ?? null,
              // X3DH Initial-Header (Spec §3.7) opak als JSON persistieren; nur in Initial-Message gesetzt.
              x3dhHeader: r.x3dh != null ? JSON.stringify(r.x3dh) : null,
              // Encryptor-Pubkey dieser Row (specs/e2e-multidevice-history.md §3).
              senderIdentityKey: r.senderIdentityKey ?? null,
            }),
          ),
        });
      }

      // Multi-Image: MessageMedia Rows erstellen
      if (Array.isArray(body.mediaItems) && body.mediaItems.length > 0) {
        await tx.messageMedia.createMany({
          data: body.mediaItems.map((item: any, index: number) => ({
            messageId: msg.id,
            imageId: item.imageId,
            width: item.width,
            height: item.height,
            size: item.size,
            mimeType: item.mimeType,
            position: index,
          })),
        });
      }

      return msg;
    });

    // Auto-Unhide (specs/chat-messaging-v2.md §2.2, WhatsApp-Verhalten): ein
    // versteckter Chat taucht bei neuer Nachricht wieder auf. GROUP-safe:
    // Ex-Mitglieder haben leftAt != null und bleiben versteckt.
    await prisma.conversationParticipant.updateMany({
      where: { conversationId, leftAt: null, hiddenAt: { not: null } },
      data: { hiddenAt: null },
    });

    // Update conversation preview + timestamp
    await prisma.conversation.update({
      where: { id: conversationId },
      data: {
        lastMessageAt: message.createdAt,
        lastMessagePreview: null, // E2E: kein Plaintext in Conversation
      },
    });

    // Increment unread for other participants
    await prisma.conversationParticipant.updateMany({
      where: { conversationId, userId: { not: auth.userId } },
      data: { unreadCount: { increment: 1 } },
    });

    // Create delivery receipts
    const otherParticipants = await prisma.conversationParticipant.findMany({
      where: { conversationId, userId: { not: auth.userId }, leftAt: null },
    });

    if (otherParticipants.length > 0) {
      await prisma.messageReceipt.createMany({
        data: otherParticipants.map((p) => ({
          messageId: message.id,
          userId: p.userId,
        })),
      });
    }

    // Media Items für Socket-Payload laden (falls vorhanden)
    const mediaItems = await prisma.messageMedia.findMany({
      where: { messageId: message.id },
      select: { id: true, imageId: true, width: true, height: true, size: true, mimeType: true, position: true },
      orderBy: { position: 'asc' },
    });

    // Socket: Per-Recipient Delivery
    const io = (globalThis as any).io;
    if (io) {
      if (hasRecipients) {
        // Jeder Empfänger bekommt seinen eigenen Ciphertext
        for (const r of body.recipients as {
          userId: string;
          content: string;
          encMediaKey?: string;
          x3dh?: unknown;
          senderIdentityKey?: string;
        }[]) {
          if (r.userId === auth.userId) continue;
          const perUserPayload = {
            ...message,
            content: r.content,
            encMediaKey: r.encMediaKey ?? null,
            x3dh: r.x3dh ?? null,
            senderIdentityKey: r.senderIdentityKey ?? null,
            tempId: body.tempId,
            media: mediaItems,
          };
          io.to(`user:${r.userId}`).emit('message:new', perUserPayload);
        }
      } else {
        // Legacy: gleicher Content für alle
        const payload = { ...message, tempId: body.tempId, media: mediaItems };
        io.to(`conversation:${conversationId}`).emit('message:new', payload);
        for (const p of otherParticipants) {
          io.to(`user:${p.userId}`).emit('message:new', payload);
        }
      }
    }

    // Push an offline Empfänger
    const sender = await prisma.user.findUnique({
      where: { id: auth.userId },
      select: { name: true },
    });
    sendPushToConversation(conversationId, auth.userId, {
      title: sender?.name || 'Schnack',
      // Body („Neue Nachricht") wird pro Empfänger in dessen gespeicherter
      // Geräte-Locale gerendert (sendPushToConversation, specs/i18n.md G8/E9).
      conversationId,
      messageId: message.id,
      senderId: auth.userId,
      // Vorschau nur für TEXT — Medien bleiben generisch (Spec §5).
      messageType: message.type,
    }).catch((err) => console.error('[Push] Error:', err));

    // Response mit Receipts laden
    const fullMessage = await prisma.message.findUnique({
      where: { id: message.id },
      select: {
        id: true, conversationId: true, senderId: true, type: true,
        content: true, contentType: true, senderKeyId: true,
        mediaUrl: true, mediaThumbnail: true, mediaMimeType: true,
        mediaSize: true, mediaFileName: true, mediaWidth: true, mediaHeight: true, mediaDuration: true,
        replyToId: true, isEdited: true, isDeleted: true, createdAt: true,
        receipts: {
          select: { userId: true, deliveredAt: true, readAt: true },
        },
        media: {
          select: { id: true, imageId: true, width: true, height: true, size: true, mimeType: true, position: true },
          orderBy: { position: 'asc' },
        },
      },
    });

    const senderRecipient = hasRecipients
      ? body.recipients.find((r: { userId: string }) => r.userId === auth.userId)
      : null;
    const senderContent = senderRecipient?.content ?? fullMessage?.content;
    const senderEncMediaKey = senderRecipient?.encMediaKey ?? null;
    const senderIdentityKey = senderRecipient?.senderIdentityKey ?? null;

    return NextResponse.json({
      data: { ...fullMessage, content: senderContent, encMediaKey: senderEncMediaKey, senderIdentityKey },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return apiError(request, 'AUTH_UNAUTHORIZED', 401);
    }
    return handleRouteError(request, err, 'Nachricht konnte nicht gesendet werden');
  }
}
