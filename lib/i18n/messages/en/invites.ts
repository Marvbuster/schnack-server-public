import type { InviteErrorCode } from '../codes';

// EN abgeleitet aus DE (specs/i18n-glossary.md §1 „you", §3 Invite).
export const invites = {
  INVITE_NOT_FOUND: 'Invite not found',
  INVITE_ALREADY_USED: 'Invite has already been used',
  INVITE_EXPIRED: 'Invite has expired',
  INVITE_REGISTRATION_FIELDS_REQUIRED: 'Name, password and password confirmation are required',
  INVITE_PASSWORD_MISMATCH: "Passwords don't match",
  INVITE_PASSWORD_INVALID: 'Invalid password',
  INVITE_USER_EXISTS: 'User already exists',
  INVITE_NOT_OPEN: 'Invite is no longer open',
} satisfies Record<InviteErrorCode, string>;
