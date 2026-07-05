import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAdminApi, adminUnauthorizedResponse } from '@/lib/admin-auth';
import { sendBroadcastPush } from '@/lib/push';
import { handleRouteError } from '@/lib/route-utils';

const TITLE_MAX = 120;
const CONTENT_MAX = 4000;

// POST /api/admin/broadcasts — Ankündigung anlegen + verteilen (Spec §2).
// Bewusst NICHT E2E (Server ist Autor). Erzeugt Broadcast + Recipient-Rows,
// emittet `broadcast:new` an jeden `user:{userId}`-Room und schickt Push.
export async function POST(request: NextRequest) {
  try {
    const admin = requireAdminApi(request);
    const body = await request.json();

    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    const content = typeof body?.content === 'string' ? body.content.trim() : '';

    if (!title || !content) {
      return NextResponse.json({ error: 'Titel und Text sind erforderlich' }, { status: 400 });
    }
    if (title.length > TITLE_MAX) {
      return NextResponse.json(
        { error: `Titel darf höchstens ${TITLE_MAX} Zeichen haben` },
        { status: 400 },
      );
    }
    if (content.length > CONTENT_MAX) {
      return NextResponse.json(
        { error: `Text darf höchstens ${CONTENT_MAX} Zeichen haben` },
        { status: 400 },
      );
    }

    // linkUrl: optional, aber wenn gesetzt MUSS es https:// sein.
    let linkUrl: string | null = null;
    if (body?.linkUrl != null && body.linkUrl !== '') {
      if (typeof body.linkUrl !== 'string' || !body.linkUrl.startsWith('https://')) {
        return NextResponse.json({ error: 'Link muss mit https:// beginnen' }, { status: 400 });
      }
      linkUrl = body.linkUrl;
    }

    const linkLabel =
      typeof body?.linkLabel === 'string' && body.linkLabel.trim() ? body.linkLabel.trim() : null;

    // ttlHours: optional; wenn gesetzt Zahl > 0 → expiresAt = now + ttlHours.
    let expiresAt: Date | null = null;
    if (body?.ttlHours != null) {
      const ttlHours = Number(body.ttlHours);
      if (!Number.isFinite(ttlHours) || ttlHours <= 0) {
        return NextResponse.json({ error: 'ttlHours muss größer als 0 sein' }, { status: 400 });
      }
      expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000);
    }

    // Empfänger bestimmen: userIds weggelassen/null → alle User; sonst nur
    // existierende IDs (unbekannte still ignorieren). Ein gesetztes, aber
    // malformtes userIds (String/Objekt) darf NICHT still im Alle-Zweig landen —
    // sonst broadcastet ein kaputter Admin-Request versehentlich an alle.
    if (body?.userIds != null && !Array.isArray(body.userIds)) {
      return NextResponse.json({ error: 'userIds muss ein Array sein' }, { status: 400 });
    }
    let recipientIds: string[];
    if (Array.isArray(body?.userIds)) {
      const requested = body.userIds.filter((id: unknown): id is string => typeof id === 'string');
      if (requested.length === 0) {
        recipientIds = [];
      } else {
        const existing = await prisma.user.findMany({
          where: { id: { in: requested } },
          select: { id: true },
        });
        recipientIds = existing.map((u) => u.id);
      }
    } else {
      const all = await prisma.user.findMany({ select: { id: true } });
      recipientIds = all.map((u) => u.id);
    }

    // Transaktion: schlägt createMany fehl, bleibt kein verwaister Broadcast
    // (0 Empfänger) in der Admin-Historie zurück.
    const broadcast = await prisma.$transaction(async (tx) => {
      const created = await tx.broadcast.create({
        data: { title, content, linkUrl, linkLabel, expiresAt, createdBy: admin.userId },
      });
      if (recipientIds.length > 0) {
        await tx.broadcastRecipient.createMany({
          data: recipientIds.map((userId) => ({ broadcastId: created.id, userId })),
        });
      }
      return created;
    });

    // Socket: `broadcast:new` an jeden Empfänger-Room (kein readAt — ist neu).
    const io = (globalThis as any).io;
    if (io) {
      const payload = {
        id: broadcast.id,
        title: broadcast.title,
        content: broadcast.content,
        linkUrl: broadcast.linkUrl,
        linkLabel: broadcast.linkLabel,
        createdAt: broadcast.createdAt,
        expiresAt: broadcast.expiresAt,
      };
      for (const userId of recipientIds) {
        io.to(`user:${userId}`).emit('broadcast:new', payload);
      }
    }

    // Push (fire-and-forget) — Titel „Ankündigung", Body = broadcast.title.
    sendBroadcastPush(recipientIds, broadcast.title, broadcast.id).catch((err) =>
      console.error('[Broadcast][Push] Error:', err),
    );

    return NextResponse.json({
      data: { id: broadcast.id, recipientCount: recipientIds.length },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'AdminUnauthorized') {
      return adminUnauthorizedResponse();
    }
    return handleRouteError(err, 'Ankündigung konnte nicht erstellt werden');
  }
}

// GET /api/admin/broadcasts — Liste (neueste zuerst) mit Statistik (Spec §2).
export async function GET(request: NextRequest) {
  try {
    requireAdminApi(request);

    const broadcasts = await prisma.broadcast.findMany({
      orderBy: { createdAt: 'desc' },
      select: { id: true, title: true, createdAt: true, expiresAt: true },
    });

    const ids = broadcasts.map((b) => b.id);

    // recipientCount pro Broadcast.
    const recipientGroups =
      ids.length > 0
        ? await prisma.broadcastRecipient.groupBy({
            by: ['broadcastId'],
            where: { broadcastId: { in: ids } },
            _count: { _all: true },
          })
        : [];
    const readGroups =
      ids.length > 0
        ? await prisma.broadcastRecipient.groupBy({
            by: ['broadcastId'],
            where: { broadcastId: { in: ids }, readAt: { not: null } },
            _count: { _all: true },
          })
        : [];
    const dismissedGroups =
      ids.length > 0
        ? await prisma.broadcastRecipient.groupBy({
            by: ['broadcastId'],
            where: { broadcastId: { in: ids }, dismissedAt: { not: null } },
            _count: { _all: true },
          })
        : [];

    const recipientMap = new Map(recipientGroups.map((g) => [g.broadcastId, g._count._all]));
    const readMap = new Map(readGroups.map((g) => [g.broadcastId, g._count._all]));
    const dismissedMap = new Map(dismissedGroups.map((g) => [g.broadcastId, g._count._all]));

    const data = broadcasts.map((b) => ({
      id: b.id,
      title: b.title,
      createdAt: b.createdAt,
      expiresAt: b.expiresAt,
      recipientCount: recipientMap.get(b.id) ?? 0,
      readCount: readMap.get(b.id) ?? 0,
      dismissedCount: dismissedMap.get(b.id) ?? 0,
    }));

    return NextResponse.json({ data });
  } catch (err) {
    if (err instanceof Error && err.message === 'AdminUnauthorized') {
      return adminUnauthorizedResponse();
    }
    return handleRouteError(err, 'Fehler beim Laden der Ankündigungen');
  }
}
