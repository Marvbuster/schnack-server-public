import type { AccountErrorCode } from '../codes';

// EN abgeleitet aus DE (specs/i18n-glossary.md §1 „you", §4 Email ohne Bindestrich).
export const account = {
  ACCOUNT_NAME_REQUIRED: "Name can't be empty",
  ACCOUNT_USER_NOT_FOUND: 'User not found',
  ACCOUNT_ALREADY_DELETED: 'Account already deleted',
  ACCOUNT_CURRENT_PASSWORD_WRONG: 'Current password is incorrect',
  ACCOUNT_PASSWORD_INVALID: 'Invalid password',
  ACCOUNT_PASSWORD_UNCHANGED: 'New password must be different from the old one',
  ACCOUNT_EMAIL_INVALID: 'Invalid email address',
  ACCOUNT_EMAIL_UNCHANGED: "That's already your email address",
  ACCOUNT_EMAIL_TAKEN: 'This email is already registered',
  ACCOUNT_AVATAR_FILE_REQUIRED: 'File required',
  ACCOUNT_AVATAR_TOO_LARGE: 'File too large (max 10MB)',
  ACCOUNT_AVATAR_INVALID_TYPE: 'Only image files allowed',
  ACCOUNT_AVATAR_ACCESS_DENIED: 'No access',
  ACCOUNT_AVATAR_NOT_FOUND: 'No avatar available',
  ACCOUNT_AVATAR_INVALID_KEY: 'Invalid avatar key',
} satisfies Record<AccountErrorCode, string>;
