import type { KeysErrorCode } from '../codes';

// EN abgeleitet aus DE (specs/i18n-glossary.md §3 Key/Key backup, PreKey unübersetzt).
// Feldnamen (oneTimePreKeys, encryptedKey, salt) bleiben unübersetzt (§2).
export const keys = {
  KEYS_BUNDLE_INCOMPLETE: 'All key bundle fields are required',
  KEYS_BUNDLE_NOT_FOUND: 'No key bundle available for this user',
  KEYS_PREKEYS_REQUIRED: 'oneTimePreKeys array required',
  KEYS_TOO_MANY_PREKEYS: 'Maximum {max} keys per call',
  KEYS_BACKUP_INCOMPLETE: 'encryptedKey and salt required',
  KEYS_BACKUP_NOT_FOUND: 'No backup available',
} satisfies Record<KeysErrorCode, string>;
