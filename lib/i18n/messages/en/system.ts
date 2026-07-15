import type { SystemErrorCode } from '../codes';

// EN abgeleitet aus DE gegen das Glossar (specs/i18n-glossary.md).
export const system = {
  SRV_INTERNAL: 'An error occurred',
  UNREAD: 'Announcement must be read first',
  RATE_LIMITED: 'Too many requests. Please try again later.',
  PAYLOAD_TOO_LARGE: 'Payload too large',
  CLIENT_OUTDATED: 'Client version too old. Please update the app.',
} satisfies Record<SystemErrorCode, string>;
