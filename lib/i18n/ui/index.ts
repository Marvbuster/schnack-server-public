// UI-i18n-Gerüst für die Server-Web-Surfaces (Landingpage + Admin-Konsole).
//
// Abgrenzung: Dies ist NICHT der API-Fehler-Contract (der läuft über Codes +
// `apiError()`, s. ../index.ts). Hier liegen die Namespaces `common`, `site`,
// `admin` für gerenderte UI-Texte der Next-Seiten.
//
// STAGE 1 = nur Gerüst: `common.*` ist die fertige Startmenge (../ui/common.ts),
// `site.*`/`admin.*` sind leere Stubs. Die Massen-Extraktion + Übersetzung ist
// Stage-2-Arbeit (specs/i18n.md §4.3). Wiring in die Seiten (Provider einhängen,
// `useUiI18n()` verwenden) erfolgt dort — die Runtime hier ist bereits nutzbar.

import type { Locale } from '../locale';
import { commonMessages, COMMON_KEYS, type CommonKey } from './common';
import { siteMessages, SITE_KEYS, type SiteKey } from './site';
import { adminMessages, type AdminKey } from './admin';
import { format, type FormatArgs } from '../format';

export { commonMessages, COMMON_KEYS, type CommonKey };
export { siteMessages, SITE_KEYS, type SiteKey };
export { adminMessages, type AdminKey };

/** Alle bekannten UI-Keys (Stage 1: praktisch nur `common.*`). */
export type UiKey = CommonKey | SiteKey | AdminKey;

/** Gemergte UI-Message-Tabelle pro Locale. */
export const uiMessages = {
  de: { ...commonMessages.de, ...siteMessages.de, ...adminMessages.de },
  en: { ...commonMessages.en, ...siteMessages.en, ...adminMessages.en },
  fr: { ...commonMessages.fr, ...siteMessages.fr, ...adminMessages.fr },
} satisfies Record<Locale, Record<string, string>>;

/**
 * Löst einen UI-Key in der gegebenen Locale auf (Fallback: roher Key, damit
 * fehlende Keys im Gerüst sichtbar sind statt still zu verschwinden).
 * Server- UND Client-tauglich (reine Funktion, kein React-State).
 */
export function tUi(locale: Locale, key: UiKey, args?: FormatArgs): string {
  const table = uiMessages[locale] as Record<string, string>;
  const template = table[key] ?? uiMessages.en[key as CommonKey] ?? key;
  return format(template, args);
}
