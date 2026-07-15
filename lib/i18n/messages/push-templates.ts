// Statisches Barrel der Push-Templates (specs/i18n.md G8/§4.1). Analog zum
// Error-Message-Barrel (index.ts), aber getrennt: Push-Texte sind KEINE
// Error-Codes. Der abschließende `satisfies Record<Locale, Record<PushTemplateKey,
// string>>` erzwingt Key-Parität über de/en/fr COMPILE-TIME — fehlt ein Template
// in einer Sprache, schlägt bereits `next build`/`tsc` fehl.

import type { Locale } from '../locale';
import type { PushTemplateKey } from './codes';

import { pushTemplates as de } from './de/push-templates';
import { pushTemplates as en } from './en/push-templates';
import { pushTemplates as fr } from './fr/push-templates';

export const pushTemplates = {
  de,
  en,
  fr,
} satisfies Record<Locale, Record<PushTemplateKey, string>>;
