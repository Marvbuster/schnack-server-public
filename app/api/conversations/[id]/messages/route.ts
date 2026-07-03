import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { logger } from '@/lib/logger';
import { sendPushToConversation } from '@/lib/push';
import { handleRouteError } from '@/lib/route-utils';

// GET: Paginated messages for conversation (cursor-based)
// Per-Recipient E2E: Returns the requesting user's own ciphertext
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: conversationId } = await params;
    const { searchParams } = new URL(request.url);
    const before = searchParams.get('before');
    const limit = Math.min(parseInt(searchParams.get('limit') || '50'), 100);

    const participant = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: auth.userId } },
    });

    if (!participant || participant.leftAt) {
      return NextResponse.json({ error: 'Kein Zugriff' }, { status: 403 });
    }

    const messages = await prisma.message.findMany({
      where: {
        conversationId,
        ...(before ? { createdAt: { lt: new Date(before) } } : {}),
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
        isDeleted: true,
        createdAt: true,
        receipts: {
          select: { userId: true, deliveredAt: true, readAt: true },
        },
        // Per-Recipient: eigenen Ciphertext holen
        recipients: {
          where: { recipientId: auth.userId },
          select: { content: true, encMediaKey: true, x3dhHeader: true },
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
        recipients: undefined,
      };
    });

    return NextResponse.json({
      data: data.reverse(),
      pagination: {
        hasMore,
        nextCursor: hasMore ? raw[0].createdAt.toISOString() : null,
      },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Fehler beim Laden der Nachrichten');
  }
}

// POST: Send message with per-recipient E2E encryption
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: conversationId } = await params;
    const body = await request.json();

    const participant = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: auth.userId } },
    });

    if (!participant || participant.leftAt) {
      return NextResponse.json({ error: 'Kein Zugriff' }, { status: 403 });
    }

    const hasRecipients = Array.isArray(body.recipients) && body.recipients.length > 0;

    logger.msg(`Send: ${logger.userName(auth.userId)} → conv ${conversationId.slice(0, 8)}`, {
      type: body.type || 'TEXT',
      e2e: hasRecipients,
      recipients: hasRecipients ? body.recipients.length : 0,
    });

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
            (r: { userId: string; content: string; encMediaKey?: string; x3dh?: unknown }) => ({
              messageId: msg.id,
              recipientId: r.userId,
              content: r.content,
              encMediaKey: r.encMediaKey ?? null,
              // X3DH Initial-Header (Spec §3.7) opak als JSON persistieren; nur in Initial-Message gesetzt.
              x3dhHeader: r.x3dh != null ? JSON.stringify(r.x3dh) : null,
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
        }[]) {
          if (r.userId === auth.userId) continue;
          const perUserPayload = {
            ...message,
            content: r.content,
            encMediaKey: r.encMediaKey ?? null,
            x3dh: r.x3dh ?? null,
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
      body: 'Neue Nachricht',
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

    return NextResponse.json({
      data: { ...fullMessage, content: senderContent, encMediaKey: senderEncMediaKey },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Nachricht konnte nicht gesendet werden');
  }
}
