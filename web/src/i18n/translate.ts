// Übersetzungs-Kern: Lookup + {name}-Interpolation + CLDR-Plural. Framework-frei, testbar.
import { messages } from "./locales";
import type { Locale, MessageKey, MessageParams } from "./types";

/** Technischer Fallback (i18n.md G2/E1): fehlt ein Key in der aktiven Locale → EN. */
const FALLBACK: Locale = "en";

/** Flache Namespace-Tabellen zur Laufzeit (Keys können Punkte enthalten: `delete.confirm`). */
type FlatTable = Record<string, string | undefined>;

function lookup(locale: Locale, key: string): string | undefined {
  const dot = key.indexOf(".");
  if (dot < 0) return undefined;
  const ns = key.slice(0, dot);
  const rest = key.slice(dot + 1);
  const localeTables = messages[locale] as Record<string, FlatTable>;
  return localeTables[ns]?.[rest];
}

/** Ersetzt `{name}`-Platzhalter; unbekannte Platzhalter bleiben unverändert stehen. */
function interpolate(raw: string, params?: MessageParams): string {
  if (!params) return raw;
  return raw.replace(/\{(\w+)\}/g, (match, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
  );
}

/** Übersetzt einen Key in der gegebenen Locale (mit EN-Fallback und Key-als-letzter-Notnagel). */
export function translate(locale: Locale, key: MessageKey, params?: MessageParams): string {
  const raw = lookup(locale, key) ?? lookup(FALLBACK, key) ?? key;
  return interpolate(raw, params);
}

/**
 * CLDR-Plural (i18n.md G4): wählt die Kategorie via Intl.PluralRules und liest den
 * Sub-Key `<baseKey>.<category>` (z. B. `chats.typing.other`). Kein `if count === 1`.
 * `count` wird automatisch als Interpolationsparameter bereitgestellt.
 */
export function translatePlural(
  locale: Locale,
  baseKey: string,
  count: number,
  params?: MessageParams,
): string {
  const category = new Intl.PluralRules(locale).select(count);
  const raw =
    lookup(locale, `${baseKey}.${category}`) ??
    lookup(locale, `${baseKey}.other`) ??
    lookup(FALLBACK, `${baseKey}.${category}`) ??
    lookup(FALLBACK, `${baseKey}.other`) ??
    baseKey;
  return interpolate(raw, { count, ...params });
}
