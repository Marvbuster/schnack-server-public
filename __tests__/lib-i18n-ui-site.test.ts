import { describe, it, expect } from 'vitest';
import {
  siteMessages,
  SITE_KEYS,
  tUi,
} from '@/lib/i18n/ui';
import { SUPPORTED_LOCALES, type Locale } from '@/lib/i18n';

/**
 * Paritäts-/Placeholder-Tests des `site.*`-Namespace (Landingpage, specs/i18n.md
 * §8.1 „Server"). Key-Parität ist bereits compile-time via `satisfies` gesichert;
 * hier zusätzlich: keine Leerstrings, identisches Platzhalter-Multiset über de/en/fr,
 * und funktionierende Interpolation.
 */

// Extrahiert das sortierte Multiset der {name}-Platzhalter eines Templates.
function placeholders(s: string): string[] {
  return (s.match(/\{(\w+)\}/g) ?? []).sort();
}

describe('site messages — Parität & Placeholder', () => {
  it('jeder SITE_KEY liegt in de/en/fr nicht-leer vor', () => {
    for (const locale of SUPPORTED_LOCALES) {
      const table = siteMessages[locale] as Record<string, string>;
      for (const key of SITE_KEYS) {
        expect(table[key], `${locale}/${key}`).toBeTruthy();
        expect(table[key].trim().length, `${locale}/${key} leer`).toBeGreaterThan(0);
      }
    }
  });

  it('Platzhalter-Multiset ist über de/en/fr identisch', () => {
    for (const key of SITE_KEYS) {
      const de = placeholders(siteMessages.de[key]);
      const en = placeholders(siteMessages.en[key]);
      const fr = placeholders(siteMessages.fr[key]);
      expect(en, `en ${key}`).toEqual(de);
      expect(fr, `fr ${key}`).toEqual(de);
    }
  });

  it('version_note interpoliert {version} in allen Locales', () => {
    for (const locale of SUPPORTED_LOCALES as readonly Locale[]) {
      const out = tUi(locale, 'site.home.version_note', { version: 'v1.0 (Build 24)' });
      expect(out).toContain('v1.0 (Build 24)');
      expect(out).not.toContain('{version}');
    }
  });

  it('tUi fällt für fehlende Locale-Werte auf EN zurück (kein roher Key bei Bestand)', () => {
    expect(tUi('fr', 'site.nav.a11y')).toBe('Sections');
  });
});
