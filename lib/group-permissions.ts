import { prisma } from '@/lib/prisma';

/**
 * Rollen-Hierarchie für Gruppen (Conversations mit type='GROUP').
 * ADMIN > MODERATOR > MEMBER. Server ist die EINZIGE Quelle der Wahrheit für
 * Berechtigungen — Clients spiegeln die Matrix nur kosmetisch (Buttons ein/ausblenden).
 *
 * Permission-Matrix (siehe specs/group-management.md):
 *   - Info bearbeiten / Mitglied hinzufügen / Mitglied (MEMBER) entfernen  → ≥ MODERATOR
 *   - Rolle setzen (promote/demote) / Gruppe löschen                       → ADMIN
 *   - Entfernen eines Mitglieds erfordert zusätzlich requester-Rang > Ziel-Rang
 */
export type GroupRoleName = 'ADMIN' | 'MODERATOR' | 'MEMBER';

export const GROUP_ROLE_RANK: Record<GroupRoleName, number> = {
  MEMBER: 1,
  MODERATOR: 2,
  ADMIN: 3,
};

export function rankOf(role: string): number {
  return GROUP_ROLE_RANK[role as GroupRoleName] ?? 0;
}

export type GroupPermission =
  | { ok: true; role: GroupRoleName }
  | { ok: false; status: number; error: string };

/**
 * Prüft, dass `userId` aktives Mitglied der Gruppe ist UND seine Rolle mindestens
 * `minRole` erreicht. Gibt bei Erfolg die Rolle zurück, sonst ein {status,error}-Objekt
 * (Route gibt es direkt als NextResponse aus — passt zum bestehenden Inline-Stil).
 */
export async function checkGroupRole(
  conversationId: string,
  userId: string,
  minRole: GroupRoleName,
): Promise<GroupPermission> {
  const participant = await prisma.conversationParticipant.findUnique({
    where: { conversationId_userId: { conversationId, userId } },
  });

  if (!participant || participant.leftAt) {
    return { ok: false, status: 403, error: 'Kein Zugriff' };
  }
  if (rankOf(participant.role) < GROUP_ROLE_RANK[minRole]) {
    return { ok: false, status: 403, error: 'Keine Berechtigung für diese Aktion' };
  }
  return { ok: true, role: participant.role as GroupRoleName };
}
