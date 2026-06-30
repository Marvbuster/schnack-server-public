import { prisma } from '@/lib/prisma';

const STALE_THRESHOLD_MS = 5 * 60 * 1000; // 5 Minuten

/**
 * Setzt User auf offline die seit >5 Min kein Socket-Event hatten.
 */
export async function cleanupStaleOnlineStatus(): Promise<void> {
  const threshold = new Date(Date.now() - STALE_THRESHOLD_MS);
  await prisma.user.updateMany({
    where: { isOnline: true, lastSeen: { lt: threshold } },
    data: { isOnline: false },
  });
}
