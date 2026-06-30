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
