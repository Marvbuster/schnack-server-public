// Chrome-Strings der Rechts-Seiten (Impressum / Datenschutz / Nutzungsbedingungen).
//
// Die eigentliche Rechts-PROSA liegt als Datei-pro-Locale-JSX in den jeweiligen
// Route-Ordnern (app/[lang]/<page>/content.tsx, specs/i18n.md §4.3) — hier NUR
// das Seiten-Chrome (Zurück-Link, Entwurf-Hinweis, Vorrangklausel).
//
// Convenience-Übersetzung (E6): DE bleibt SSOT + rechtsverbindlich; EN/FR tragen
// PFLICHT die Vorrangklausel „Die deutsche Fassung ist rechtsverbindlich."
// (specs/i18n-glossary.md §3). Register FR = tu (E7).

import type { Locale } from '../locale';

export interface LegalChrome {
  /** Label des Zurück-Links (Ziel = lokalisierte Startseite). */
  back: string;
  /** Entwurf-Banner (Datenschutz/Nutzungsbedingungen tragen `draft`). */
  draftNotice: string;
  /** Vorrangklausel — auf EN/FR-Fassungen Pflicht (E6). */
  prevailNotice: string;
}

export const legalChrome: Record<Locale, LegalChrome> = {
  de: {
    back: 'Zurück',
    draftNotice: 'Entwurf. Vor dem Produktivgang bitte juristisch prüfen lassen.',
    prevailNotice: 'Die deutsche Fassung ist rechtsverbindlich.',
  },
  en: {
    back: 'Back',
    draftNotice: 'Draft. Please have it reviewed by a lawyer before going live.',
    prevailNotice: 'The German version is legally binding.',
  },
  fr: {
    back: 'Retour',
    draftNotice: 'Brouillon. À faire vérifier par un juriste avant la mise en ligne.',
    prevailNotice: 'La version allemande fait foi.',
  },
};
