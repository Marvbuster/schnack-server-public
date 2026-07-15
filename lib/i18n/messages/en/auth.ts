import type { AuthErrorCode } from '../codes';

// EN — abgeleitete Übersetzung (specs/i18n-glossary.md §1: neutral-informell, "you").
export const auth = {
  AUTH_UNAUTHORIZED: 'Unauthorized',
  AUTH_INVALID_CREDENTIALS: 'Invalid credentials',
  AUTH_MISSING_CREDENTIALS: 'Email and password are required',
  AUTH_USER_NOT_FOUND: 'User not found',
  AUTH_REFRESH_TOKEN_REQUIRED: 'Refresh token required',
  AUTH_REFRESH_TOKEN_INVALID: 'Invalid or expired refresh token',
  AUTH_ACCOUNT_DISABLED: 'Account is disabled',
  INVITE_ONLY: 'Registration is invite-only',
} satisfies Record<AuthErrorCode, string>;
