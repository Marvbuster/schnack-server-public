import { describe, it, expect } from 'vitest';
import {
  negotiateLocale,
  parseAcceptLanguage,
  isSupportedLocale,
  t,
  format,
  apiError,
  messages,
  ALL_CODES,
  SUPPORTED_LOCALES,
  pushText,
  resolvePushLocale,
  pushTemplates,
  PUSH_TEMPLATE_KEYS,
} from '@/lib/i18n';

/**
 * Unit-Tests der Server-i18n-Runtime (specs/i18n.md §4, §8.1 „Server").
 * Deckt Locale-Negotiation (q-Values, X-Locale-Override, Fallbacks),
 * Interpolation, Code-Parität über de/en/fr und apiError-Shape ab.
 */

function reqWith(headers: Record<string, string>): { headers: Headers } {
  return { headers: new Headers(headers) };
}

describe('negotiateLocale', () => {
  it('kein Hinweis → DE (Bestand)', () => {
    expect(negotiateLocale(reqWith({}))).toBe('de');
  });

  it('X-Locale hat Vorrang vor Accept-Language', () => {
    expect(
      negotiateLocale(reqWith({ 'X-Locale': 'fr', 'Accept-Language': 'en' })),
    ).toBe('fr');
  });

  it('X-Locale case-insensitiv + getrimmt', () => {
    expect(negotiateLocale(reqWith({ 'X-Locale': '  FR ' }))).toBe('fr');
  });

  it('unbekannter X-Locale → wie nicht gesetzt (fällt auf Accept-Language)', () => {
    expect(
      negotiateLocale(reqWith({ 'X-Locale': 'es', 'Accept-Language': 'de' })),
    ).toBe('de');
  });

  it('unbekannter X-Locale ohne Accept-Language → DE', () => {
    expect(negotiateLocale(reqWith({ 'X-Locale': 'es' }))).toBe('de');
  });

  it('Accept-Language mit Region (de-DE) → de', () => {
    expect(negotiateLocale(reqWith({ 'Accept-Language': 'de-DE,de;q=0.9' }))).toBe('de');
  });

  it('Accept-Language q-Values korrekt sortiert', () => {
    expect(
      negotiateLocale(reqWith({ 'Accept-Language': 'en;q=0.3, fr;q=0.9' })),
    ).toBe('fr');
  });

  it('angeforderte, aber nicht unterstützte Sprache → EN (Fallback)', () => {
    expect(negotiateLocale(reqWith({ 'Accept-Language': 'es-ES,it;q=0.8' }))).toBe('en');
  });
});

describe('parseAcceptLanguage', () => {
  it('leerer/fehlender Header → null', () => {
    expect(parseAcceptLanguage(null)).toBeNull();
    expect(parseAcceptLanguage('')).toBeNull();
  });

  it('Wildcard-only → null', () => {
    expect(parseAcceptLanguage('*')).toBeNull();
  });
});

describe('isSupportedLocale', () => {
  it('erkennt unterstützte Locales', () => {
    expect(isSupportedLocale('de')).toBe(true);
    expect(isSupportedLocale('en')).toBe(true);
    expect(isSupportedLocale('fr')).toBe(true);
    expect(isSupportedLocale('es')).toBe(false);
    expect(isSupportedLocale(42)).toBe(false);
  });
});

describe('format', () => {
  it('interpoliert {name}-Platzhalter', () => {
    expect(format('max {max} MB', { max: 10 })).toBe('max 10 MB');
  });
  it('lässt unbekannte Platzhalter stehen', () => {
    expect(format('hi {name}', {})).toBe('hi {name}');
  });
  it('ohne Args unverändert', () => {
    expect(format('plain')).toBe('plain');
  });
});

describe('t', () => {
  it('löst Code in der angeforderten Locale auf', () => {
    expect(t('de', 'AUTH_UNAUTHORIZED')).toBe('Nicht autorisiert');
    expect(t('en', 'AUTH_UNAUTHORIZED')).toBe('Unauthorized');
    expect(t('fr', 'AUTH_UNAUTHORIZED')).toBe('Non autorisé');
  });
});

describe('Message-Parität (specs/i18n.md §8.1)', () => {
  it('jeder Code existiert in de/en/fr mit nicht-leerem Text', () => {
    for (const locale of SUPPORTED_LOCALES) {
      for (const code of ALL_CODES) {
        const text = (messages[locale] as Record<string, string>)[code];
        expect(text, `${locale}/${code}`).toBeTruthy();
      }
    }
  });

  it('keine Duplikat-Codes in der Registry', () => {
    expect(new Set(ALL_CODES).size).toBe(ALL_CODES.length);
  });

  it('Platzhalter-Multiset identisch über de/en/fr (specs/i18n.md §8.1)', () => {
    const placeholders = (s: string) =>
      (s.match(/\{(\w+)\}/g) ?? []).sort().join(',');
    for (const code of ALL_CODES) {
      const de = placeholders((messages.de as Record<string, string>)[code]);
      const en = placeholders((messages.en as Record<string, string>)[code]);
      const fr = placeholders((messages.fr as Record<string, string>)[code]);
      expect(en, `en/${code}`).toBe(de);
      expect(fr, `fr/${code}`).toBe(de);
    }
  });
});

describe('resolvePushLocale', () => {
  it('unterstützte Locale bleibt erhalten', () => {
    expect(resolvePushLocale('fr')).toBe('fr');
    expect(resolvePushLocale('en')).toBe('en');
  });
  it('fehlende/unbekannte Locale → DE (Bestandsverhalten, G8)', () => {
    expect(resolvePushLocale(null)).toBe('de');
    expect(resolvePushLocale(undefined)).toBe('de');
    expect(resolvePushLocale('es')).toBe('de');
  });
});

describe('pushText (Push-Templates, specs/i18n.md G8/E9)', () => {
  it('rendert das Message-Body-Template je Locale', () => {
    expect(pushText('de', 'new_message')).toBe('Neue Nachricht');
    expect(pushText('en', 'new_message')).toBe('New message');
    expect(pushText('fr', 'new_message')).toBe('Nouveau message');
  });

  it('interpoliert {inviterName}/{groupName} im Gruppen-Einladungs-Body', () => {
    expect(
      pushText('en', 'group_invite_body', { inviterName: 'Anna', groupName: 'Team' }),
    ).toBe("Anna invited you to 'Team'");
    expect(
      pushText('de', 'group_invite_body', { inviterName: 'Anna', groupName: 'Team' }),
    ).toBe("Anna hat dich in ‚Team' eingeladen");
  });
});

describe('Push-Template-Parität (specs/i18n.md §8.1)', () => {
  const placeholders = (s: string) => (s.match(/\{(\w+)\}/g) ?? []).sort();

  it('jedes Template existiert in de/en/fr mit nicht-leerem Text', () => {
    for (const locale of SUPPORTED_LOCALES) {
      for (const key of PUSH_TEMPLATE_KEYS) {
        const text = (pushTemplates[locale] as Record<string, string>)[key];
        expect(text, `${locale}/${key}`).toBeTruthy();
      }
    }
  });

  it('Placeholder-Multiset identisch über de/en/fr', () => {
    for (const key of PUSH_TEMPLATE_KEYS) {
      const de = placeholders(pushTemplates.de[key]);
      expect(placeholders(pushTemplates.en[key]), `en/${key}`).toEqual(de);
      expect(placeholders(pushTemplates.fr[key]), `fr/${key}`).toEqual(de);
    }
  });
});

describe('apiError', () => {
  it('liefert { error, code } mit korrektem Status + lokalisiertem Fallback', async () => {
    const res = apiError(reqWith({ 'X-Locale': 'en' }), 'AUTH_UNAUTHORIZED', 401);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Unauthorized', code: 'AUTH_UNAUTHORIZED' });
  });

  it('erlaubt strukturierte Zusatzfelder', async () => {
    const res = apiError(reqWith({}), 'PUSH_INVALID_REQUEST', 400, undefined, {
      retryAfter: 5,
    });
    expect((await res.json()).retryAfter).toBe(5);
  });
});
