import type { WebloginErrorCode } from '../codes';

// EN abgeleitet aus DE (specs/i18n-glossary.md §1 „you", §3 Key).
export const webLogin = {
  INVALID_KEY: 'Invalid key',
  CHANNEL_EXPIRED: 'Channel expired',
  CHANNEL_GONE: 'Channel already used',
  CHANNEL_ALREADY_USED: 'Channel already used',
  WEBLOGIN_NOT_FOUND: 'Not found',
} satisfies Record<WebloginErrorCode, string>;
