import type { KeysErrorCode } from '../codes';

// FR abgeleitet aus DE, Register „tu" (specs/i18n-glossary.md §1/E7).
// Schlüssel = clé, Key-Backup = sauvegarde des clés, PreKey unübersetzt (§3).
// Feldnamen (oneTimePreKeys, encryptedKey, salt) bleiben unübersetzt (§2).
export const keys = {
  KEYS_BUNDLE_INCOMPLETE: 'Tous les champs du bundle de clés sont requis',
  KEYS_BUNDLE_NOT_FOUND: 'Aucun bundle de clés pour cet utilisateur',
  KEYS_PREKEYS_REQUIRED: 'Tableau oneTimePreKeys requis',
  KEYS_TOO_MANY_PREKEYS: 'Maximum {max} clés par appel',
  KEYS_BACKUP_INCOMPLETE: 'encryptedKey et salt requis',
  KEYS_BACKUP_NOT_FOUND: 'Aucune sauvegarde disponible',
} satisfies Record<KeysErrorCode, string>;
