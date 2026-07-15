// Client-Mapping Server-Error-Code → errors.*-Namespace (api-error-codes.md §5, i18n.md §3.2).
// DIE kanonische Web-Fehleranzeige: nie mehr den rohen Server-Text (deprecated `error`) blind
// zeigen, sondern in der aktiven UI-Locale übersetzen. `t` reicht der Aufrufer aus useI18n() durch
// (kein direkter Runtime-/Barrel-Zugriff — errors-Namespace-Ownership bleibt sauber).
import { errors as errorsDe } from "./locales/de/errors";
import type { MessageKey, MessageParams } from "./types";

type TranslateFn = (key: MessageKey, params?: MessageParams) => string;

/** Minimal-Form eines ApiError (src/api/http.ts) — ohne Import-Zyklus zur API-Schicht. */
export interface ApiErrorLike {
  code?: string;
  message?: string;
  status?: number;
}

// Bekannte errors.<code>-Keys (ohne `unknown`) aus dem DE-Katalog — Single Source of Truth.
const KNOWN_ERROR_CODES = new Set(
  Object.keys(errorsDe).filter((k) => k !== "unknown"),
);

/**
 * Übersetzt einen ApiError in einen anzeigefertigen String (api-error-codes.md §5):
 *  1. bekannter `code` → `errors.<code>` in der aktiven Locale,
 *  2. unbekannter/fehlender Code, aber Server-Text vorhanden → deprecated Roh-Fallback (E3),
 *  3. weder Mapping noch Text → `errors.unknown` mit Code/Status für Support-Screenshots.
 */
export function apiErrorText(t: TranslateFn, error: ApiErrorLike): string {
  const code = error.code?.toLowerCase();
  if (code && KNOWN_ERROR_CODES.has(code)) {
    return t(`errors.${code}` as MessageKey);
  }
  if (error.message && error.message.trim() !== "") {
    return error.message;
  }
  return t("errors.unknown", { code: String(error.code ?? error.status ?? "?") });
}
