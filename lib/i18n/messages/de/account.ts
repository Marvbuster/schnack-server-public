import type { AccountErrorCode } from '../codes';

// DE = Quellsprache/SSOT (specs/i18n.md G2). Glossar-konform
// (specs/i18n-glossary.md §3 Konto/E-Mail/Passwort, §6 Server-Fehlerton).
// DE-Wortlaut = heutiger Code (verbatim); „Email"/„Avatar-Key" bleiben so.
// ACCOUNT_PASSWORD_INVALID = generischer Fallback — der konkrete
// validatePassword-Wortlaut bleibt zur Laufzeit als deprecated `error`-Feld.
export const account = {
  ACCOUNT_NAME_REQUIRED: 'Name darf nicht leer sein',
  ACCOUNT_USER_NOT_FOUND: 'Nutzer nicht gefunden',
  ACCOUNT_ALREADY_DELETED: 'Konto bereits gelöscht',
  ACCOUNT_CURRENT_PASSWORD_WRONG: 'Aktuelles Passwort ist falsch',
  ACCOUNT_PASSWORD_INVALID: 'Ungültiges Passwort',
  ACCOUNT_PASSWORD_UNCHANGED: 'Neues Passwort muss sich vom alten unterscheiden',
  ACCOUNT_EMAIL_INVALID: 'Ungültige Email-Adresse',
  ACCOUNT_EMAIL_UNCHANGED: 'Das ist bereits deine Email-Adresse',
  ACCOUNT_EMAIL_TAKEN: 'Diese Email ist bereits registriert',
  ACCOUNT_AVATAR_FILE_REQUIRED: 'Datei erforderlich',
  ACCOUNT_AVATAR_TOO_LARGE: 'Datei zu groß (max 10MB)',
  ACCOUNT_AVATAR_INVALID_TYPE: 'Nur Bilddateien erlaubt',
  ACCOUNT_AVATAR_ACCESS_DENIED: 'Kein Zugriff',
  ACCOUNT_AVATAR_NOT_FOUND: 'Kein Avatar vorhanden',
  ACCOUNT_AVATAR_INVALID_KEY: 'Ungültiger Avatar-Key',
} satisfies Record<AccountErrorCode, string>;
