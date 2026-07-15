import { prisma } from '@/lib/prisma';
import type { ErrorCode } from '@/lib/i18n';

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
  | { ok: false; status: number; code: ErrorCode };

/**
 * Prüft, dass `userId` aktives Mitglied der Gruppe ist UND seine Rolle mindestens
 * `minRole` erreicht. Gibt bei Erfolg die Rolle zurück, sonst ein {status,code}-Objekt
 * (i18n-Contract, specs/api-error-codes.md §1 — die Route macht daraus `apiError()`).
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
    return { ok: false, status: 403, code: 'CONV_FORBIDDEN' };
  }
  if (rankOf(participant.role) < GROUP_ROLE_RANK[minRole]) {
    return { ok: false, status: 403, code: 'GROUP_FORBIDDEN' };
  }
  return { ok: true, role: participant.role as GroupRoleName };
}
