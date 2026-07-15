// Locale-Typen + Verhandlung (specs/i18n.md §3.1, G2, bestätigte Entscheidung E1).
//
// Bewusst OHNE i18n-Library (Next-16-Fork; next-intl & Co. ungetestet, AGENTS.md).
// Rein request-basiert, kein Server-State.

/** Unterstützte Sprachen v1 (specs/i18n.md G1). Reihenfolge = keine Priorität. */
export const SUPPORTED_LOCALES = ['de', 'en', 'fr'] as const;

export type Locale = (typeof SUPPORTED_LOCALES)[number];

/**
 * Default für Requests OHNE jeden Locale-Hinweis (alte Clients) = `de`
 * (Bestandsverhalten, Bestandsnutzer sind deutsch — specs/i18n.md G2).
 */
export const DEFAULT_LOCALE: Locale = 'de';

/**
 * Technischer Fallback für angeforderte, aber NICHT unterstützte Sprachen
 * (z. B. es/it) = `en` (specs/i18n.md G2/E1).
 */
export const FALLBACK_LOCALE: Locale = 'en';

export function isSupportedLocale(value: unknown): value is Locale {
  return (
    typeof value === 'string' &&
    (SUPPORTED_LOCALES as readonly string[]).includes(value)
  );
}

/**
 * Wertet einen `Accept-Language`-Header aus (q-Values, `de-DE`→`de`).
 *
 * Rückgabe:
 *  - beste unterstützte Sprache, wenn eine gematcht wird
 *  - `FALLBACK_LOCALE` (`en`), wenn zwar Sprachen angefordert wurden, aber KEINE
 *    unterstützt ist ("angeforderte, aber nicht unterstützte Locale → en")
 *  - `null`, wenn der Header leer/unbrauchbar ist (→ Aufrufer nutzt DEFAULT_LOCALE)
 */
export function parseAcceptLanguage(header: string | null): Locale | null {
  if (!header) return null;

  const entries = header
    .split(',')
    .map((part) => {
      const [langRaw, ...params] = part.trim().split(';');
      const lang = langRaw.trim().toLowerCase();
      if (!lang || lang === '*') return null;
      // q-Value extrahieren (Default 1.0), fehlerhafte q → 0 (ans Ende).
      let q = 1;
      for (const p of params) {
        const m = p.trim().match(/^q=([0-9.]+)$/i);
        if (m) {
          const parsed = Number.parseFloat(m[1]);
          q = Number.isFinite(parsed) ? parsed : 0;
        }
      }
      return { lang, q };
    })
    .filter((e): e is { lang: string; q: number } => e !== null)
    .sort((a, b) => b.q - a.q);

  if (entries.length === 0) return null;

  for (const { lang } of entries) {
    const primary = lang.split('-')[0];
    if (isSupportedLocale(primary)) return primary;
  }

  // Es wurden Sprachen angefordert, aber keine ist unterstützt → EN.
  return FALLBACK_LOCALE;
}

/**
 * Verhandelt die Antwort-Locale eines Requests.
 *
 * Priorität (specs/i18n.md §3.1):
 *   `X-Locale` > `Accept-Language` (q-Values) > Default `de`.
 *
 * - `X-Locale` mit unbekanntem Wert → wie NICHT gesetzt behandelt (fällt auf
 *   Accept-Language durch).
 * - Accept-Language mit angeforderter, aber nicht unterstützter Sprache → `en`.
 * - Kein Hinweis → `de`.
 *
 * Nimmt bewusst nur `{ headers }` entgegen (Request/NextRequest kompatibel,
 * triviale Testbarkeit).
 */
export function negotiateLocale(req: { headers: Headers }): Locale {
  const xLocale = req.headers.get('x-locale');
  if (xLocale) {
    const norm = xLocale.trim().toLowerCase();
    if (isSupportedLocale(norm)) return norm;
    // Unbekannter X-Locale-Wert → ignorieren, weiter zu Accept-Language.
  }

  const fromAcceptLanguage = parseAcceptLanguage(req.headers.get('accept-language'));
  if (fromAcceptLanguage) return fromAcceptLanguage;

  return DEFAULT_LOCALE;
}
