// Push-Template-Lookup in der gespeicherten Geräte-Locale (specs/i18n.md G8/§3.3,
// Entscheidung E9). Getrennt von `t()` (Error-Codes), weil Push-Texte nicht aus
// der Request-Locale, sondern aus der beim Register gespeicherten Locale gerendert
// werden — der auslösende Request (z. B. Nachricht senden) gehört dem ABSENDER,
// die Push-Sprache aber dem EMPFÄNGER.

import type { Locale } from './locale';
import { DEFAULT_LOCALE, FALLBACK_LOCALE, isSupportedLocale } from './locale';
import { format, type FormatArgs } from './format';
import { pushTemplates } from './messages/push-templates';
import type { PushTemplateKey } from './messages/codes';

/**
 * Löst die für den Push zu nutzende Locale aus dem gespeicherten Feld auf.
 * Fehlt sie (Altclient ohne `locale`-Feld) oder ist sie unbekannt → `de`
 * (Bestandsverhalten, specs/i18n.md G8/G2). Rein defensiv, kein Throw.
 */
export function resolvePushLocale(stored: string | null | undefined): Locale {
  return isSupportedLocale(stored) ? stored : DEFAULT_LOCALE;
}

/**
 * Rendert einen Push-Template-Text in der gegebenen Locale und interpoliert Args.
 *
 * Fallback-Kette (nur auf Locale-Ebene — Per-Key-Fallback existiert nicht, die
 * Parität ist compile-time erzwungen, specs/i18n.md G2):
 *   gewünschte Locale → EN (FALLBACK_LOCALE) → DE (DEFAULT_LOCALE) → roher Key.
 */
export function pushText(
  locale: Locale,
  key: PushTemplateKey,
  args?: FormatArgs,
): string {
  const template =
    pushTemplates[locale]?.[key] ??
    pushTemplates[FALLBACK_LOCALE][key] ??
    pushTemplates[DEFAULT_LOCALE][key] ??
    key;
  return format(template, args);
}
