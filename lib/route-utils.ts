import { NextResponse } from 'next/server';

export function handleRouteError(err: unknown, msg: string, status = 500): NextResponse {
  console.error(`[API] ${msg}:`, err);
  return NextResponse.json({ error: msg }, { status });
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
