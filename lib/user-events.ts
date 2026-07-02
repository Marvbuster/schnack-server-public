import { prisma } from '@/lib/prisma';

/**
 * Benachrichtigt alle relevanten Clients über eine Profil-/Avatar-Änderung eines Users,
 * damit Avatare/Namen in Chat-Liste, Gruppen-Mitgliederlisten, Chat-Headern und der
 * Kontaktliste LIVE aktualisieren (analog `group:updated`).
 *
 * Empfänger (deduped):
 *  - alle aktiven Konversations-Räume des Users → Mit-Teilnehmer (1:1 + Gruppen)
 *  - die User-Räume aller Kontakte, die diesen User als Kontakt führen → Kontaktliste
 *  - der eigene User-Raum → weitere Geräte desselben Users
 *
 * Fire-and-forget: Fehler dürfen die auslösende Anfrage (z. B. Avatar-Upload) nie kippen.
 */
export async function emitUserUpdated(
  userId: string,
  patch: { avatarUrl?: string | null; name?: string; statusText?: string | null },
): Promise<void> {
  const io = (globalThis as any).io;
  if (!io) return;

  const payload = { userId, ...patch };

  const [convs, contacts] = await Promise.all([
    prisma.conversationParticipant.findMany({
      where: { userId, leftAt: null },
      select: { conversationId: true },
    }),
    prisma.contact.findMany({
      where: { contactId: userId },
      select: { userId: true },
    }),
  ]);

  const rooms = new Set<string>();
  rooms.add(`user:${userId}`);
  for (const c of convs) rooms.add(`conversation:${c.conversationId}`);
  for (const c of contacts) rooms.add(`user:${c.userId}`);

  for (const room of rooms) {
    io.to(room).emit('user:updated', payload);
  }
}
