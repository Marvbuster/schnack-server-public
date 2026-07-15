import { NextResponse } from 'next/server';
import { apiError } from './i18n';

/**
 * Generischer Fehler-Responder für unerwartete Route-Exceptions
 * (specs/i18n.md G7/§3.2, specs/api-error-codes.md — Code `SRV_INTERNAL`).
 *
 * Liefert den stabilen Contract-Code `SRV_INTERNAL` plus eine lokalisierte,
 * GENERISCHE Meldung ("Ein Fehler ist aufgetreten"/EN/FR, gem. negotiateLocale).
 * Der bisherige deutsche Kontext-Text (`msg`) ist ab jetzt REIN ein Server-LOG —
 * er ist NIE user-facing (verhinderte zuvor lokalisierte 500er: EN/FR-Clients
 * sahen deutschen Kontexttext). Neue Clients mappen `code → errors.srv_internal`
 * in ihrer App-Sprache; der `error`-Text bleibt deprecated Fallback.
 *
 * @param req    Request (für die Locale-Verhandlung des Fallback-Textes)
 * @param err    die geworfene Exception (nur ins Server-Log, nie in die Response)
 * @param msg    deutscher Kontext fürs Server-Log (`[API] ${msg}:`)
 * @param status HTTP-Status (Default 500)
 */
export function handleRouteError(
  req: { headers: Headers },
  err: unknown,
  msg: string,
  status = 500,
): NextResponse {
  console.error(`[API] ${msg}:`, err);
  return apiError(req, 'SRV_INTERNAL', status);
}

/**
 * Prisma P2025 = "record to update/delete does not exist". Erkennt diesen Fehler
 * an seinem `code`, ohne den vollen Prisma-Client-Typ importieren zu müssen.
 */
export function isRecordNotFound(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: unknown }).code === 'P2025'
  );
}

/**
 * Validiert den Encryptor-Identity-Pubkey einer MessageRecipient-Row:
 * Base64, das EXAKT 32 Bytes (Curve25519-Pubkey) dekodiert. Verhindert, dass
 * beliebige Blobs als `senderIdentityKey` persistiert werden
 * (specs/e2e-multidevice-history.md §3.2). Der Server bleibt blind — er prüft
 * nur das FORMAT, nicht die kryptografische Gültigkeit.
 */
/**
 * Reaction-Emoji-Validierung (specs/chat-messaging-v2.md §5.1, Regel §4.1 Punkt 4):
 * genau EIN Extended-Grapheme-Cluster (Intl.Segmenter), dessen erster Unicode-
 * Scalar `Emoji_Presentation=Yes` hat ODER (`Emoji=Yes` UND der Cluster besteht
 * aus mehr als einem Scalar — deckt VS16-Formen ❤️ und Keycaps 1️⃣ ab, schließt
 * nackte Ziffern/#/&#42;/ASCII als Einzel-Scalar-Cluster aus).
 *
 * Längen-Cap 32 UTF-16-Units: eine ZWJ-Kette zählt als EIN Grapheme-Cluster und
 * wäre sonst beliebig lang aufblasbar (DoS auf DB/Payload). 32 deckt jedes
 * legitime Emoji ab (längste ZWJ-Familien ≈ 25 Units).
 */
export function isSingleEmoji(value: unknown): boolean {
  if (typeof value !== 'string' || value.length === 0 || value.length > 32) return false;
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const clusters = Array.from(segmenter.segment(value));
  if (clusters.length !== 1) return false;
  const scalars = Array.from(clusters[0].segment); // Code-Point-Iteration
  const first = scalars[0];
  if (/^\p{Emoji_Presentation}$/u.test(first)) return true;
  return scalars.length > 1 && /^\p{Emoji}$/u.test(first);
}

export function isValidIdentityKey(value: unknown): boolean {
  if (typeof value !== 'string' || value.length === 0) return false;
  try {
    const buf = Buffer.from(value, 'base64');
    // Re-Encode-Abgleich (padding-agnostisch) fängt Nicht-Base64-Müll ab.
    return buf.length === 32 && buf.toString('base64').replace(/=+$/, '') === value.replace(/=+$/, '');
  } catch {
    return false;
  }
}
