import type { PushErrorCode } from '../codes';

// Feldnamen (token, platform) bleiben unübersetzt (specs/i18n-glossary.md §2/§6).
export const push = {
  PUSH_INVALID_REQUEST: 'token und platform erforderlich',
  PUSH_INVALID_PLATFORM: 'platform muss "ios" oder "android" sein',
} satisfies Record<PushErrorCode, string>;
