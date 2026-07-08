import crypto from 'node:crypto';
import { prisma } from '@/lib/prisma';

/**
 * Helfer für den QR-Web-Login-Channel (specs/web-messenger-qr-login.md §4.1).
 *
 * Der Server bleibt blind: er speichert NIE das `channelSecret` im Klartext,
 * sondern nur dessen SHA-256-Hash (`secretHash`). Der Poll wird über den
 * `X-Channel-Secret`-Header gegated; nur wer das Secret hat (der Browser, der
 * den Channel erzeugt hat), kann Status/Tokens abholen.
 *
 * Wird ausschließlich von den API-Routen importiert (nicht von `server.js`) →
 * kein zusätzlicher COPY-Schritt im Dockerfile-Prod-Stage nötig.
 */

/** TTL eines Channels: 120 Sekunden ab Erzeugung (§2.3). AUTHORIZED verlängert NICHT. */
export const WEB_LOGIN_CHANNEL_TTL_MS = 120_000;

/** Lazy-Cleanup-Grenze: Channels, die seit > 1h abgelaufen sind, werden entfernt. */
const CLEANUP_GRACE_MS = 60 * 60 * 1000;

/** Maximale Länge der Browser-Selbstauskunft (`deviceInfo`), serverseitig gekappt. */
export const WEB_LOGIN_DEVICE_INFO_MAX = 64;

/** SHA-256-Hex des channelSecret. In der DB liegt NUR dieser Wert, nie das Secret. */
export function hashChannelSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret, 'utf8').digest('hex');
}

/**
 * Erzeugt ein neues, header-sicheres Channel-Secret (base64url, 43 Zeichen, ohne
 * Padding) + dessen Hash. Nur der Klartext geht an den Browser; nur der Hash in die DB.
 */
export function generateChannelSecret(): { secret: string; secretHash: string } {
  const secret = crypto.randomBytes(32).toString('base64url');
  return { secret, secretHash: hashChannelSecret(secret) };
}

/** Prüft (timing-sicher), ob ein präsentiertes Secret zum gespeicherten Hash passt. */
export function channelSecretMatches(
  presented: string | null | undefined,
  secretHash: string,
): boolean {
  if (typeof presented !== 'string' || presented.length === 0) return false;
  const a = Buffer.from(hashChannelSecret(presented), 'utf8');
  const b = Buffer.from(secretHash, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/** Ob der Channel (nach Wanduhr) abgelaufen ist. */
export function isExpired(channel: { expiresAt: Date }, now: Date = new Date()): boolean {
  return now.getTime() > channel.expiresAt.getTime();
}

/** Kappt + filtert die Browser-Selbstauskunft auf druckbare Zeichen, max. 64 Zeichen. */
export function sanitizeDeviceInfo(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  // C0-Steuerzeichen (0x00–0x1F) und DEL (0x7F) entfernen, druckbare Zeichen behalten.
  // eslint-disable-next-line no-control-regex
  const cleaned = value.replace(/[\x00-\x1F\x7F]/g, '').trim();
  if (cleaned.length === 0) return null;
  return cleaned.slice(0, WEB_LOGIN_DEVICE_INFO_MAX);
}

/**
 * Lazy-Cleanup (kein Cron): entfernt Channels, die seit über einer Stunde
 * abgelaufen sind. Wird bei jedem Channel-Create aufgerufen.
 */
export async function cleanupExpiredChannels(now: Date = new Date()): Promise<void> {
  await prisma.webLoginChannel.deleteMany({
    where: { expiresAt: { lt: new Date(now.getTime() - CLEANUP_GRACE_MS) } },
  });
}
