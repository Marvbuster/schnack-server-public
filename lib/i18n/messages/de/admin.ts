import type { AdminErrorCode } from '../codes';

// DE = Quellsprache/SSOT (specs/i18n.md G2). Admin-Konsole ist v1-Scope (E5).
// {max} = kanonischer Interpolations-Arg-Name (specs/i18n-keys.md §4).
// ADMIN_PASSWORD_INVALID: generischer Fallback-Text — der konkrete
// validatePassword-Wortlaut bleibt zur Laufzeit als deprecated `error`-Feld
// erhalten (lib/auth gehört zur Auth-/Account-Domäne).
export const admin = {
  ADMIN_UNAUTHORIZED: 'Nicht autorisiert',
  ADMIN_FORBIDDEN: 'Forbidden',
  ADMIN_LOGIN_MISSING_FIELDS: 'E-Mail und Passwort sind erforderlich',
  ADMIN_INVALID_CREDENTIALS: 'Ungültige Anmeldedaten',
  ADMIN_USER_MISSING_FIELDS: 'Name, E-Mail und Passwort sind erforderlich',
  ADMIN_USER_INVALID_EMAIL: 'Ungültige E-Mail-Adresse',
  ADMIN_USER_EMAIL_TAKEN: 'E-Mail bereits vergeben',
  ADMIN_USER_EMAIL_REGISTERED: 'Diese Email ist bereits registriert',
  ADMIN_PASSWORD_INVALID: 'Ungültiges Passwort',
  ADMIN_CANNOT_MODIFY_SELF: 'Du kannst dich nicht selbst ändern',
  ADMIN_CANNOT_DELETE_SELF: 'Du kannst dich nicht selbst löschen',
  ADMIN_NO_CHANGES: 'Keine Änderungen angegeben',
  ADMIN_USER_NOT_FOUND: 'Benutzer nicht gefunden',
  ADMIN_INVITE_EMAIL_REQUIRED: 'Gültige E-Mail-Adresse erforderlich',
  ADMIN_INVITE_USER_EXISTS: 'Benutzer mit dieser E-Mail existiert bereits',
  ADMIN_INVITE_ALREADY_OPEN: 'Offene Einladung für diese E-Mail existiert bereits',
  ADMIN_INVITE_NOT_FOUND: 'Einladung nicht gefunden',
  ADMIN_BROADCAST_MISSING_FIELDS: 'Titel und Text sind erforderlich',
  ADMIN_BROADCAST_TITLE_TOO_LONG: 'Titel darf höchstens {max} Zeichen haben',
  ADMIN_BROADCAST_CONTENT_TOO_LONG: 'Text darf höchstens {max} Zeichen haben',
  ADMIN_BROADCAST_INVALID_LINK: 'Link muss mit https:// beginnen',
  ADMIN_BROADCAST_INVALID_TTL: 'ttlHours muss größer als 0 sein',
  ADMIN_BROADCAST_INVALID_USERIDS: 'userIds muss ein Array sein',
  ADMIN_BROADCAST_NOT_FOUND: 'Ankündigung nicht gefunden',
} satisfies Record<AdminErrorCode, string>;
