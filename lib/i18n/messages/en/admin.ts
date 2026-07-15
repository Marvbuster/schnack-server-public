import type { AdminErrorCode } from '../codes';

// EN abgeleitet aus DE gegen das Glossar (specs/i18n-glossary.md §3/§4).
// „Ankündigung" = Announcement, „Einladung" = Invite. Feldnamen (ttlHours,
// userIds) bleiben unübersetzt (§2).
export const admin = {
  ADMIN_UNAUTHORIZED: 'Unauthorized',
  ADMIN_FORBIDDEN: 'Forbidden',
  ADMIN_LOGIN_MISSING_FIELDS: 'Email and password are required',
  ADMIN_INVALID_CREDENTIALS: 'Invalid credentials',
  ADMIN_USER_MISSING_FIELDS: 'Name, email and password are required',
  ADMIN_USER_INVALID_EMAIL: 'Invalid email address',
  ADMIN_USER_EMAIL_TAKEN: 'Email already taken',
  ADMIN_USER_EMAIL_REGISTERED: 'This email is already registered',
  ADMIN_PASSWORD_INVALID: 'Invalid password',
  ADMIN_CANNOT_MODIFY_SELF: "You can't change your own account",
  ADMIN_CANNOT_DELETE_SELF: "You can't delete your own account",
  ADMIN_NO_CHANGES: 'No changes provided',
  ADMIN_USER_NOT_FOUND: 'User not found',
  ADMIN_INVITE_EMAIL_REQUIRED: 'A valid email address is required',
  ADMIN_INVITE_USER_EXISTS: 'A user with this email already exists',
  ADMIN_INVITE_ALREADY_OPEN: 'An open invite for this email already exists',
  ADMIN_INVITE_NOT_FOUND: 'Invite not found',
  ADMIN_BROADCAST_MISSING_FIELDS: 'Title and text are required',
  ADMIN_BROADCAST_TITLE_TOO_LONG: 'Title may be at most {max} characters',
  ADMIN_BROADCAST_CONTENT_TOO_LONG: 'Text may be at most {max} characters',
  ADMIN_BROADCAST_INVALID_LINK: 'Link must start with https://',
  ADMIN_BROADCAST_INVALID_TTL: 'ttlHours must be greater than 0',
  ADMIN_BROADCAST_INVALID_USERIDS: 'userIds must be an array',
  ADMIN_BROADCAST_NOT_FOUND: 'Announcement not found',
} satisfies Record<AdminErrorCode, string>;
