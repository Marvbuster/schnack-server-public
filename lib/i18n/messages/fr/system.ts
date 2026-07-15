import type { SystemErrorCode } from '../codes';

// FR abgeleitet aus DE gegen das Glossar (specs/i18n-glossary.md). Register = tu (E7).
export const system = {
  SRV_INTERNAL: 'Une erreur est survenue',
  UNREAD: "L'annonce doit d'abord être lue",
  RATE_LIMITED: 'Trop de requêtes. Réessaie plus tard.',
  PAYLOAD_TOO_LARGE: 'Charge utile trop volumineuse',
  CLIENT_OUTDATED: "Version du client trop ancienne. Mets à jour l'application.",
} satisfies Record<SystemErrorCode, string>;
