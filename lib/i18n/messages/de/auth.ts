import type { AuthErrorCode } from '../codes';

// DE = Quellsprache/SSOT (specs/i18n.md G2). Texte glossar-konform
// (specs/i18n-glossary.md §6: knapp, sachlich, "du" nur wo der Nutzer adressiert wird).
export const auth = {
  AUTH_UNAUTHORIZED: 'Nicht autorisiert',
  AUTH_INVALID_CREDENTIALS: 'Ungültige Anmeldedaten',
  AUTH_MISSING_CREDENTIALS: 'E-Mail und Passwort sind erforderlich',
  AUTH_USER_NOT_FOUND: 'Nutzer nicht gefunden',
  AUTH_REFRESH_TOKEN_REQUIRED: 'Refresh Token erforderlich',
  AUTH_REFRESH_TOKEN_INVALID: 'Ungültiger oder abgelaufener Refresh Token',
  AUTH_ACCOUNT_DISABLED: 'Konto ist deaktiviert',
  INVITE_ONLY: 'Registrierung nur per Einladung',
} satisfies Record<AuthErrorCode, string>;
