import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { checkGroupRole } from '@/lib/group-permissions';
import { createGroupInvites, isHistoryShare } from '@/lib/group-invites';
import { apiError } from '@/lib/i18n';
import type { HistoryShare } from '@prisma/client';

// POST /api/conversations/[id]/invites — Mitglieder einladen (ersetzt Member-Add).
// Berechtigung wie das frühere Add (≥ MODERATOR). Mitgliedschaft entsteht NIE hier —
// nur der Accept legt einen ConversationParticipant an (Spec §0/§2).
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await requireAuth(request);
    const { id: conversationId } = await params;
    const body = await request.json();

    // Nicht-Array → 400 (wie Broadcast-Härtung: eine malformte Anfrage darf NICHT
    // still zu „lade alle" o. ä. degradieren).
    if (!Array.isArray(body.userIds)) {
      return apiError(request, 'GROUP_INVALID_REQUEST', 400);
    }
    if (body.userIds.some((id: unknown) => typeof id !== 'string')) {
      return apiError(request, 'GROUP_INVALID_REQUEST', 400);
    }
    const userIds: string[] = body.userIds;
    if (userIds.length === 0) {
      return apiError(request, 'GROUP_INVALID_REQUEST', 400);
    }

    const historyShare: HistoryShare = isHistoryShare(body.historyShare)
      ? body.historyShare
      : 'NONE';

    const conversation = await prisma.conversation.findUnique({ where: { id: conversationId } });
    if (!conversation || conversation.type !== 'GROUP') {
      return apiError(request, 'GROUP_NOT_FOUND', 404);
    }

    // Berechtigung: Admin ODER Moderator dürfen einladen (bestehende Add-Matrix).
    const perm = await checkGroupRole(conversationId, auth.userId, 'MODERATOR');
    if (!perm.ok) {
      return apiError(request, perm.code, perm.status);
    }

    // Geteilte Invite-Logik (Filter/Upsert/Emit/Push) — identisch zur Gründung (Spec §0.4).
    const invited = await createGroupInvites({
      conversationId,
      invitedUserIds: userIds,
      invitedBy: auth.userId,
      historyShare,
      conversation,
    });

    return NextResponse.json({ data: { invited } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return apiError(request, 'AUTH_UNAUTHORIZED', 401);
    }
    return handleRouteError(request, err, 'Einladung fehlgeschlagen');
  }
}

// GET /api/conversations/[id]/invites — ausstehende Einladungen der Gruppe (nur Mitglieder).
// Zusätzlich `pendingShares` für den Caller: von MIR eingeladene, beigetretene Nutzer,
// deren History-Re-Encrypt noch aussteht (Spec §3 Fan-out-Fallback).
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await requireAuth(request);
    const { id: conversationId } = await params;

    // Nur aktive Mitglieder.
    const participant = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: auth.userId } },
    });
    if (!participant || participant.leftAt) {
      return apiError(request, 'CONV_FORBIDDEN', 403);
    }

    const pending = await prisma.groupInvite.findMany({
      where: { conversationId, status: 'PENDING' },
      orderBy: { createdAt: 'desc' },
    });

    // Ausstehende Shares für den Caller: ACCEPTED-Invites von mir, noch nicht re-encrypted.
    const acceptedByMe = await prisma.groupInvite.findMany({
      where: { conversationId, invitedBy: auth.userId, status: 'ACCEPTED', historySharedAt: null, historyShare: { not: 'NONE' } },
    });

    // Namen (kein User-Relation am GroupInvite — Spec §1) + joinedAt der beigetretenen Nutzer.
    const nameIds = new Set<string>();
    for (const i of pending) { nameIds.add(i.invitedUserId); nameIds.add(i.invitedBy); }
    const users = await prisma.user.findMany({
      where: { id: { in: [...nameIds] } },
      select: { id: true, name: true },
    });
    const nameById = new Map(users.map((u) => [u.id, u.name]));

    const shareForUserIds = acceptedByMe.map((i) => i.invitedUserId);
    const shareParticipants = shareForUserIds.length
      ? await prisma.conversationParticipant.findMany({
          where: { conversationId, userId: { in: shareForUserIds }, leftAt: null },
          select: { userId: true, joinedAt: true },
        })
      : [];
    const joinedByUser = new Map(shareParticipants.map((p) => [p.userId, p.joinedAt]));

    const invites = pending.map((i) => ({
      id: i.id,
      invitedUserId: i.invitedUserId,
      invitedUserName: nameById.get(i.invitedUserId) ?? null,
      invitedByName: nameById.get(i.invitedBy) ?? null,
      historyShare: i.historyShare,
      createdAt: i.createdAt,
    }));

    const pendingShares = acceptedByMe
      .filter((i) => joinedByUser.has(i.invitedUserId)) // nur noch aktive Mitglieder
      .map((i) => ({
        inviteId: i.id,
        forUserId: i.invitedUserId,
        historyShare: i.historyShare,
        joinedAt: joinedByUser.get(i.invitedUserId)!,
      }));

    return NextResponse.json({ data: { invites, pendingShares } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return apiError(request, 'AUTH_UNAUTHORIZED', 401);
    }
    return handleRouteError(request, err, 'Einladungen konnten nicht geladen werden');
  }
}
