import type { KeysErrorCode } from '../codes';

// DE = Quellsprache/SSOT (specs/i18n.md G2). Glossar-konform
// (specs/i18n-glossary.md §3 Schlüssel/Key-Backup/PreKey, §6 Server-Fehlertexte).
// Feldnamen (oneTimePreKeys, encryptedKey, salt) bleiben unübersetzt (§2).
// {max} = kanonischer Arg-Name (specs/i18n-keys.md §4).
export const keys = {
  KEYS_BUNDLE_INCOMPLETE: 'Alle Key-Bundle-Felder sind erforderlich',
  KEYS_BUNDLE_NOT_FOUND: 'Kein Key-Bundle für diesen Nutzer vorhanden',
  KEYS_PREKEYS_REQUIRED: 'oneTimePreKeys Array erforderlich',
  KEYS_TOO_MANY_PREKEYS: 'Maximal {max} Keys pro Aufruf',
  KEYS_BACKUP_INCOMPLETE: 'encryptedKey und salt erforderlich',
  KEYS_BACKUP_NOT_FOUND: 'Kein Backup vorhanden',
} satisfies Record<KeysErrorCode, string>;
