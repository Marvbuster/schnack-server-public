// Server-seitiger Übersetzungs-Lookup (specs/i18n.md §4.1).

import type { Locale } from './locale';
import { DEFAULT_LOCALE, FALLBACK_LOCALE } from './locale';
import { format, type FormatArgs } from './format';
import { messages } from './messages';
import type { ErrorCode } from './messages/codes';

/**
 * Löst einen Error-Code in den lokalisierten Text auf und interpoliert Args.
 *
 * Fallback-Kette (nur auf Locale-Ebene — Per-Key-Fallback existiert nicht, die
 * Parität ist compile-time erzwungen, specs/i18n.md G2):
 *   angeforderte Locale → EN (FALLBACK_LOCALE) → DE (DEFAULT_LOCALE) → roher Code.
 * Der rohe Code ist nur ein theoretischer Notnagel; regulär hat jeder Code in
 * jeder Sprache einen Text.
 */
export function t(locale: Locale, code: ErrorCode, args?: FormatArgs): string {
  const template =
    messages[locale]?.[code] ??
    messages[FALLBACK_LOCALE][code] ??
    messages[DEFAULT_LOCALE][code] ??
    code;
  return format(template, args);
}
