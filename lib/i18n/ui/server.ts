// Server-only Locale-Ermittlung für die Web-UI-Surfaces (Admin-Konsole).
//
// specs/i18n.md §4.3: Admin nutzt die Browser-`Accept-Language` (kein
// Umschalter). `negotiateLocale` wertet zusätzlich `X-Locale` aus (hier praktisch
// irrelevant, da normale Browser-Navigation keinen solchen Header setzt) und
// fällt sonst auf `de` zurück (Bestand).
//
// Bewusst getrennt von ./index (das ist Server- UND Client-tauglich): dieses
// Modul importiert `next/headers` und ist damit nur in Server-Components nutzbar.

import { headers } from 'next/headers';
import { negotiateLocale, type Locale } from '../locale';

/** Verhandelt die UI-Locale des aktuellen Requests (Server Components). */
export async function getUiLocale(): Promise<Locale> {
  const h = await headers();
  return negotiateLocale({ headers: h as unknown as Headers });
}
