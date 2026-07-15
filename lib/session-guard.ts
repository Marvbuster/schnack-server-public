import { prisma } from '@/lib/prisma';

/**
 * Token-Widerruf (Audit #14/#16). Liefert true, wenn der Account existiert, AKTIV +
 * NICHT gelöscht ist und die Token-Version zur DB passt. Passwort-/E-Mail-Change und
 * Admin-Deaktivierung bumpen `User.tokenVersion` → bestehende Access-Tokens sofort ungültig.
 *
 * Bewusst als eigener, unabhängig mockbarer Seam ausgelagert: der universelle Auth-Pfad
 * (`getAuthFromRequest` + Socket-`io.use`) macht damit einen Per-Request-DB-Check, während
 * Unit-Tests diesen Seam zentral stubben (siehe __tests__/setup.ts) — sonst würde der Check
 * in jedem prisma-Mock landen. Alt-Tokens ohne Version (`?? 0`) matchen den Default 0.
 */
export async function assertSessionValid(
  userId: string,
  tokenVersion: number | undefined,
): Promise<boolean> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { isActive: true, isDeleted: true, tokenVersion: true },
  });
  return (
    !!user &&
    !user.isDeleted &&
    user.isActive &&
    (tokenVersion ?? 0) === user.tokenVersion
  );
}

/**
 * Trennt alle Live-Sockets eines Users (Token-Widerruf, Audit #14/#16). io.use prüft den
 * (revoked) Token erst beim nächsten CONNECT — ein BESTEHENDER Socket bliebe nach einem
 * tokenVersion-Bump sonst verbunden. `disconnectSockets(true)` kappt sie sofort; die Clients
 * reconnecten, ihr Refresh-Token ist ebenfalls revoked → Reconnect-Refresh wird abgelehnt →
 * sauberes Logout (iOS `shouldLogout`, Android `RefreshOutcome.Rejected`). No-op ohne io
 * (z. B. in Unit-Tests / bevor der Socket-Server hochgefahren ist).
 */
export function disconnectUserSockets(userId: string): void {
  const io = (globalThis as { io?: { to: (room: string) => { disconnectSockets: (close: boolean) => void } } }).io;
  io?.to(`user:${userId}`).disconnectSockets(true);
}
