import type { ContactErrorCode } from '../codes';

// EN abgeleitet aus DE (specs/i18n-glossary.md §1 „you", §3 Contact).
// Feldnamen (userId) bleiben unübersetzt (§2).
export const contacts = {
  CONTACT_IDENTIFIER_REQUIRED: 'Email or userId required',
  CONTACT_USER_NOT_FOUND: 'User not found',
  CONTACT_SELF_ADD: "You can't add yourself as a contact",
  CONTACT_REQUEST_NOT_POSSIBLE: 'Contact request not possible',
  CONTACT_ALREADY_EXISTS: 'Contact already exists',
  CONTACT_NOT_FOUND: 'Contact not found',
  CONTACT_REQUEST_NOT_FOUND: 'Request not found',
} satisfies Record<ContactErrorCode, string>;
