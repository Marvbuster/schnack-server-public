import type { ContactErrorCode } from '../codes';

// FR abgeleitet aus DE, Register „tu" (specs/i18n-glossary.md §1/E7, §3 Contact).
// E-Mail mit Bindestrich (§4). Feldnamen (userId) bleiben unübersetzt (§2).
export const contacts = {
  CONTACT_IDENTIFIER_REQUIRED: 'E-mail ou userId requis',
  CONTACT_USER_NOT_FOUND: 'Utilisateur introuvable',
  CONTACT_SELF_ADD: "Tu ne peux pas t'ajouter toi-même comme contact",
  CONTACT_REQUEST_NOT_POSSIBLE: 'Demande de contact impossible',
  CONTACT_ALREADY_EXISTS: 'Ce contact existe déjà',
  CONTACT_NOT_FOUND: 'Contact introuvable',
  CONTACT_REQUEST_NOT_FOUND: 'Demande introuvable',
} satisfies Record<ContactErrorCode, string>;
