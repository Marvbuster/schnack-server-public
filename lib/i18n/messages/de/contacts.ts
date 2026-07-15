import type { ContactErrorCode } from '../codes';

// DE = Quellsprache/SSOT (specs/i18n.md G2). Glossar-konform
// (specs/i18n-glossary.md §3 Kontakt, §6 Server-Fehlertexte).
// Feldnamen (userId) bleiben unübersetzt (§2).
export const contacts = {
  CONTACT_IDENTIFIER_REQUIRED: 'Email oder userId erforderlich',
  CONTACT_USER_NOT_FOUND: 'Nutzer nicht gefunden',
  CONTACT_SELF_ADD: 'Kann sich nicht selbst als Kontakt hinzufügen',
  CONTACT_REQUEST_NOT_POSSIBLE: 'Kontaktanfrage nicht möglich',
  CONTACT_ALREADY_EXISTS: 'Kontakt besteht bereits',
  CONTACT_NOT_FOUND: 'Kontakt nicht gefunden',
  CONTACT_REQUEST_NOT_FOUND: 'Anfrage nicht gefunden',
} satisfies Record<ContactErrorCode, string>;
