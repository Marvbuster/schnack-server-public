import type { InviteErrorCode } from '../codes';

// DE = Quellsprache/SSOT (specs/i18n.md G2). Glossar-konform
// (specs/i18n-glossary.md §3 Einladung/Invite, §6 Server-Fehlerton).
// INVITE_PASSWORD_INVALID = generischer Fallback — der konkrete
// validatePassword-Wortlaut bleibt zur Laufzeit als deprecated `error`-Feld.
export const invites = {
  INVITE_NOT_FOUND: 'Einladung nicht gefunden',
  INVITE_ALREADY_USED: 'Einladung wurde bereits eingelöst',
  INVITE_EXPIRED: 'Einladung ist abgelaufen',
  INVITE_REGISTRATION_FIELDS_REQUIRED: 'Name, Passwort und Passwort-Bestätigung sind erforderlich',
  INVITE_PASSWORD_MISMATCH: 'Passwörter stimmen nicht überein',
  INVITE_PASSWORD_INVALID: 'Ungültiges Passwort',
  INVITE_USER_EXISTS: 'Benutzer existiert bereits',
  INVITE_NOT_OPEN: 'Einladung ist nicht mehr offen',
} satisfies Record<InviteErrorCode, string>;
