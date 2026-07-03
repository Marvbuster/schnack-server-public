import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

// POST /api/messages/delivered — Batch-Zustellbestätigung (Spec §A1).
//
// Für Aufrufer OHNE Socket-Verbindung (iOS Notification Service Extension,
// Android FCM-Handler) und für den History-Fetch. Setzt `deliveredAt` auf den
// eigenen Receipts des Callers und ackt jeweils den Sender byte-identisch zum
// Socket-Pfad (`server.js` message:delivered → message:delivered-ack).
export async function POST(request: NextRequest) {
  try {
    const auth = requireAuth(request);
    const body = await request.json();

    const messageIds: unknown = body?.messageIds;
    if (
      !Array.isArray(messageIds) ||
      messageIds.length === 0 ||
      messageIds.length > 200 ||
      !messageIds.every((id) => typeof id === 'string')
    ) {
      return NextResponse.json(
        { error: 'messageIds (1–200 Strings) erforderlich' },
        { status: 400 },
      );
    }

    // 1. Nachrichten laden (nur Metadaten für Ack + Sender-Filter).
    const messages = await prisma.message.findMany({
      where: { id: { in: messageIds } },
      select: { id: true, senderId: true, conversationId: true },
    });

    // 2. Eigene Nachrichten ignorieren.
    const foreign = messages.filter((m) => m.senderId !== auth.userId);
    if (foreign.length === 0) {
      return NextResponse.json({ data: { updated: 0 } });
    }
    const foreignIds = foreign.map((m) => m.id);

    // 3. Vorab die Receipts des Callers mit deliveredAt == null ermitteln — nur
    //    für DIESE wird geackt (Idempotenz, keine Doppel-Acks beim 2. Call).
    const pending = await prisma.messageReceipt.findMany({
      where: { messageId: { in: foreignIds }, userId: auth.userId, deliveredAt: null },
      select: { messageId: true },
    });
    const pendingIds = new Set(pending.map((r) => r.messageId));
    if (pendingIds.size === 0) {
      return NextResponse.json({ data: { updated: 0 } });
    }

    // 4. Nur die eigenen, noch nicht zugestellten Receipts setzen (userId im WHERE
    //    → fremde Receipts sind nicht erreichbar, keine Membership-Prüfung nötig).
    const now = new Date();
    await prisma.messageReceipt.updateMany({
      where: { messageId: { in: [...pendingIds] }, userId: auth.userId, deliveredAt: null },
      data: { deliveredAt: now },
    });

    // 5. Pro tatsächlich aktualisierter Message den Sender benachrichtigen —
    //    Payload byte-identisch zum Socket-Pfad (server.js:234-239).
    const io = (globalThis as any).io;
    if (io) {
      for (const m of foreign) {
        if (!pendingIds.has(m.id)) continue;
        io.to(`user:${m.senderId}`).emit('message:delivered-ack', {
          messageId: m.id,
          conversationId: m.conversationId,
          userId: auth.userId,
          deliveredAt: now.toISOString(),
        });
      }
    }

    return NextResponse.json({ data: { updated: pendingIds.size } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Zustellbestätigung fehlgeschlagen');
  }
}
