import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { buildInviteObject } from '@/lib/group-invites';
import { apiError } from '@/lib/i18n';

// GET /api/invites — offene (PENDING) Gruppen-Einladungen des Callers, neueste zuerst.
// Feld-Kontrakt = Invite-Objekt (Spec §4), identisch zum `group:invite`-Socket-Payload.
export async function GET(request: NextRequest) {
  try {
    const auth = await requireAuth(request);

    const invites = await prisma.groupInvite.findMany({
      where: { invitedUserId: auth.userId, status: 'PENDING' },
      orderBy: { createdAt: 'desc' },
    });

    if (invites.length === 0) {
      return NextResponse.json({ data: [] });
    }

    const conversationIds = [...new Set(invites.map((i) => i.conversationId))];
    const inviterIds = [...new Set(invites.map((i) => i.invitedBy))];

    const conversations = await prisma.conversation.findMany({
      where: { id: { in: conversationIds } },
      select: { id: true, name: true, avatarUrl: true },
    });
    const convById = new Map(conversations.map((c) => [c.id, c]));

    // Aktive Mitgliederzahl je Gruppe.
    const memberCounts = await prisma.conversationParticipant.groupBy({
      by: ['conversationId'],
      where: { conversationId: { in: conversationIds }, leftAt: null },
      _count: { _all: true },
    });
    const countByConv = new Map(memberCounts.map((m) => [m.conversationId, m._count._all]));

    const inviters = await prisma.user.findMany({
      where: { id: { in: inviterIds } },
      select: { id: true, name: true },
    });
    const nameById = new Map(inviters.map((u) => [u.id, u.name]));

    const data = invites
      .filter((i) => convById.has(i.conversationId))
      .map((i) =>
        buildInviteObject(
          i,
          convById.get(i.conversationId)!,
          countByConv.get(i.conversationId) ?? 0,
          nameById.get(i.invitedBy) ?? null,
        ),
      );

    return NextResponse.json({ data });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return apiError(request, 'AUTH_UNAUTHORIZED', 401);
    }
    return handleRouteError(request, err, 'Einladungen konnten nicht geladen werden');
  }
}
