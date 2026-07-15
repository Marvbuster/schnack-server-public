// Hybrid-Fehler-Response-Helper (specs/i18n.md G7/§3.2, specs/api-error-codes.md §1,
// bestätigte Entscheidung E3).
//
// Contract: JEDE Fehler-Response bekommt einen stabilen `code` (SCREAMING_SNAKE);
// Clients mappen `code → errors.*` in der App-Sprache. Der `error`-Text bleibt als
// DEPRECATED Fallback erhalten (server-seitig via negotiateLocale lokalisiert) —
// für alte Clients, unbekannte Codes und die Web-Invite-Page.
//
// Ab Stage 1 gilt: keine handgebauten `NextResponse.json({ error: '…' })` mehr in
// migrierten Pfaden — ausschließlich `apiError()` (Guard: scripts/i18n-guard.mjs).

import { NextResponse } from 'next/server';
import { negotiateLocale } from './locale';
import { t } from './t';
import type { FormatArgs } from './format';
import type { ErrorCode } from './messages/codes';

export interface ApiErrorBody {
  /** DEPRECATED Fallback-Text (lokalisiert gem. negotiateLocale). */
  error: string;
  /** Stabiler Contract-Code (specs/api-error-codes.md). */
  code: ErrorCode;
}

/**
 * Erzeugt eine standardisierte Fehler-Response `{ error, code }`.
 *
 * @param req    Request (für die Locale-Verhandlung — X-Locale > Accept-Language > de)
 * @param code   stabiler Error-Code (Contract, Glossar-konformer Text in messages/)
 * @param status HTTP-Status
 * @param args   optionale {name}-Interpolations-Args
 * @param extra  optionale strukturierte Zusatzfelder (z. B. `retryAfter`), specs/api-error-codes.md §1
 */
export function apiError(
  req: { headers: Headers },
  code: ErrorCode,
  status: number,
  args?: FormatArgs,
  extra?: Record<string, unknown>,
): NextResponse<ApiErrorBody> {
  const locale = negotiateLocale(req);
  return NextResponse.json(
    { error: t(locale, code, args), code, ...extra },
    { status },
  );
}
