import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { checkGroupRole } from '@/lib/group-permissions';
import { createGroupInvites, isHistoryShare } from '@/lib/group-invites';
import type { HistoryShare } from '@prisma/client';

// POST /api/conversations/[id]/invites — Mitglieder einladen (ersetzt Member-Add).
// Berechtigung wie das frühere Add (≥ MODERATOR). Mitgliedschaft entsteht NIE hier —
// nur der Accept legt einen ConversationParticipant an (Spec §0/§2).
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: conversationId } = await params;
    const body = await request.json();

    // Nicht-Array → 400 (wie Broadcast-Härtung: eine malformte Anfrage darf NICHT
    // still zu „lade alle" o. ä. degradieren).
    if (!Array.isArray(body.userIds)) {
      return NextResponse.json({ error: 'userIds erforderlich' }, { status: 400 });
    }
    if (body.userIds.some((id: unknown) => typeof id !== 'string')) {
      return NextResponse.json({ error: 'userIds dürfen nur Strings sein' }, { status: 400 });
    }
    const userIds: string[] = body.userIds;
    if (userIds.length === 0) {
      return NextResponse.json({ error: 'userIds erforderlich' }, { status: 400 });
    }

    const historyShare: HistoryShare = isHistoryShare(body.historyShare)
      ? body.historyShare
      : 'NONE';

    const conversation = await prisma.conversation.findUnique({ where: { id: conversationId } });
    if (!conversation || conversation.type !== 'GROUP') {
      return NextResponse.json({ error: 'Gruppe nicht gefunden' }, { status: 404 });
    }

    // Berechtigung: Admin ODER Moderator dürfen einladen (bestehende Add-Matrix).
    const perm = await checkGroupRole(conversationId, auth.userId, 'MODERATOR');
    if (!perm.ok) {
      return NextResponse.json({ error: perm.error }, { status: perm.status });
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
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Einladung fehlgeschlagen');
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
    const auth = requireAuth(request);
    const { id: conversationId } = await params;

    // Nur aktive Mitglieder.
    const participant = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: auth.userId } },
    });
    if (!participant || participant.leftAt) {
      return NextResponse.json({ error: 'Kein Zugriff' }, { status: 403 });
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
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Einladungen konnten nicht geladen werden');
  }
}
