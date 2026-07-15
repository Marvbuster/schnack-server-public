import type { WebloginErrorCode } from '../codes';

// FR abgeleitet aus DE, Register „tu" (specs/i18n-glossary.md §1/E7, §3 Clé).
export const webLogin = {
  INVALID_KEY: 'Clé invalide',
  CHANNEL_EXPIRED: 'Canal expiré',
  CHANNEL_GONE: 'Canal déjà utilisé',
  CHANNEL_ALREADY_USED: 'Canal déjà utilisé',
  WEBLOGIN_NOT_FOUND: 'Introuvable',
} satisfies Record<WebloginErrorCode, string>;
