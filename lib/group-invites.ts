import { HistoryShare } from '@prisma/client';
import { prisma } from './prisma';
import { sendGroupInvitePush } from './push';

/**
 * Gruppen-Einladung v2 (specs/group-join-v2.md). Server-seitige Helfer für das
 * byte-genaue Feld-Kontrakt (§4) — geteilt zwischen POST-Emit und GET /api/invites.
 */

export const HISTORY_SHARE_VALUES = ['NONE', 'LAST_100', 'ALL'] as const;

export function isHistoryShare(value: unknown): value is HistoryShare {
  return typeof value === 'string' && (HISTORY_SHARE_VALUES as readonly string[]).includes(value);
}

/** Invite-Objekt (§4): GET /api/invites-Zeile UND `group:invite`-Socket-Payload. */
export function buildInviteObject(
  invite: { id: string; conversationId: string; historyShare: HistoryShare; createdAt: Date },
  conv: { name: string | null; avatarUrl: string | null },
  memberCount: number,
  invitedByName: string | null,
) {
  return {
    id: invite.id,
    conversationId: invite.conversationId,
    groupName: conv.name,
    groupAvatarUrl: conv.avatarUrl,
    memberCount,
    invitedByName,
    historyShare: invite.historyShare,
    createdAt: invite.createdAt,
  };
}

/**
 * Erzeugt GroupInvites (PENDING) für eine Menge Nutzer und feuert pro neuem Invite
 * den `group:invite`-Socket (§4-Payload) + Push. Geteilte Invite-Logik zwischen
 * `POST /api/conversations/[id]/invites` (Mitglieder einladen) und
 * `POST /api/conversations/group` (Gründung: initiale Mitglieder werden eingeladen,
 * nicht direkt hinzugefügt — Spec §0.4). Mitgliedschaft entsteht NIE hier, nur der
 * Accept legt einen ConversationParticipant an (Spec §0/§2).
 *
 * Semantik (identisch zum bisherigen Invite-Pfad):
 *  - unbekannte User-IDs, der Einlader selbst und Duplikate werden still gefiltert
 *  - bereits AKTIVE Mitglieder werden still übersprungen
 *  - bestehende PENDING-Invite → nicht doppeln; DECLINED/ACCEPTED → zurück auf PENDING
 *
 * @returns Anzahl tatsächlich (neu/re-)erzeugter Invites.
 */
export async function createGroupInvites(opts: {
  conversationId: string;
  invitedUserIds: string[];
  invitedBy: string;
  historyShare: HistoryShare;
  conversation: { name: string | null; avatarUrl: string | null };
}): Promise<number> {
  const { conversationId, invitedBy, historyShare, conversation } = opts;

  // Duplikate + der Einlader selbst raus.
  const userIds = [...new Set(opts.invitedUserIds)].filter((id) => id !== invitedBy);
  if (userIds.length === 0) return 0;

  // Unbekannte IDs still ignorieren (nur existierende User).
  const known = await prisma.user.findMany({
    where: { id: { in: userIds } },
    select: { id: true },
  });
  const knownIds = new Set(known.map((u) => u.id));

  // Bereits AKTIVE Mitglieder still ignorieren.
  const activeParticipants = await prisma.conversationParticipant.findMany({
    where: { conversationId, userId: { in: userIds }, leftAt: null },
    select: { userId: true },
  });
  const activeIds = new Set(activeParticipants.map((p) => p.userId));

  // Kandidaten: existierend, nicht aktiv.
  const candidateIds = userIds.filter((id) => knownIds.has(id) && !activeIds.has(id));
  if (candidateIds.length === 0) return 0;

  // Bestehende PENDING-Invites nicht doppeln; DECLINED/ACCEPTED-Rows → zurück auf PENDING.
  const existing = await prisma.groupInvite.findMany({
    where: { conversationId, invitedUserId: { in: candidateIds } },
  });
  const byUser = new Map(existing.map((i) => [i.invitedUserId, i]));
  const now = new Date();

  const created: {
    id: string;
    conversationId: string;
    historyShare: HistoryShare;
    createdAt: Date;
    invitedUserId: string;
  }[] = [];
  for (const uid of candidateIds) {
    const prev = byUser.get(uid);
    if (prev && prev.status === 'PENDING') continue; // schon offen → nicht doppeln

    const invite = await prisma.groupInvite.upsert({
      where: { conversationId_invitedUserId: { conversationId, invitedUserId: uid } },
      create: { conversationId, invitedUserId: uid, invitedBy, historyShare, status: 'PENDING' },
      // Re-Invite nach Decline/Accept: Row zurück auf PENDING, respondedAt/historySharedAt zurücksetzen.
      update: { invitedBy, historyShare, status: 'PENDING', respondedAt: null, historySharedAt: null, createdAt: now },
    });
    created.push({ ...invite });
  }

  if (created.length === 0) return 0;

  const memberCount = await prisma.conversationParticipant.count({
    where: { conversationId, leftAt: null },
  });
  const inviter = await prisma.user.findUnique({
    where: { id: invitedBy },
    select: { name: true },
  });
  const inviterName = inviter?.name ?? null;

  const io = (globalThis as any).io;
  for (const invite of created) {
    const inviteObject = buildInviteObject(invite, conversation, memberCount, inviterName);
    if (io) io.to(`user:${invite.invitedUserId}`).emit('group:invite', inviteObject);
  }

  // Push (Titel „Gruppen-Einladung", Body „{Einlader} hat dich in ‚{Gruppe}' eingeladen").
  // Ein Push pro Invite, da die Data-Payload die inviteId trägt.
  await Promise.allSettled(
    created.map((invite) =>
      sendGroupInvitePush([invite.invitedUserId], inviterName ?? '', conversation.name ?? '', invite.id),
    ),
  );

  return created.length;
}
