'use client';

// Minimaler Client-Provider für die Web-UI-i18n (Landingpage/Admin).
//
// GERÜST (Stage 1): stellt Context + `useUiI18n()` bereit, wird aber noch NICHT
// in die Seiten eingehängt (kein Massen-Umbau in diesem Setup-Task). Stage 2
// hängt den Provider in `app/(site)/layout.tsx` bzw. `app/admin/layout.tsx` ein
// und ersetzt die hartkodierten Texte durch `t(...)`-Aufrufe.
//
// Locale-Ermittlung server-seitig via negotiateLocale (Accept-Language des
// Browsers, specs/i18n.md §4.3 „kein Umschalter" für Admin) → als `locale`-Prop
// in den Provider gereicht. Für die Landingpage kommt in Stage 2 zusätzlich der
// Footer-Umschalter dazu.

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { DEFAULT_LOCALE, type Locale } from '../locale';
import { tUi, type UiKey } from './index';
import type { FormatArgs } from '../format';

export interface UiI18n {
  locale: Locale;
  t: (key: UiKey, args?: FormatArgs) => string;
}

const UiI18nContext = createContext<UiI18n | null>(null);

export function UiI18nProvider({
  locale,
  children,
}: {
  locale: Locale;
  children: ReactNode;
}) {
  const value = useMemo<UiI18n>(
    () => ({ locale, t: (key, args) => tUi(locale, key, args) }),
    [locale],
  );
  return <UiI18nContext.Provider value={value}>{children}</UiI18nContext.Provider>;
}

/**
 * Zugriff auf die aktive UI-Locale + Übersetzungsfunktion. Fällt außerhalb eines
 * Providers auf DEFAULT_LOCALE zurück (robust während des Stage-1-Gerüsts, in dem
 * der Provider noch nicht überall eingehängt ist).
 */
export function useUiI18n(): UiI18n {
  const ctx = useContext(UiI18nContext);
  if (ctx) return ctx;
  return { locale: DEFAULT_LOCALE, t: (key, args) => tUi(DEFAULT_LOCALE, key, args) };
}
