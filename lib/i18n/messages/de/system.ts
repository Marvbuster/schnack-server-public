import type { SystemErrorCode } from '../codes';

// DE = Quellsprache/SSOT (specs/i18n.md G2). Grandfathered System-Codes
// (specs/api-error-codes.md §2.4). UNREAD wird per apiError gesendet; die
// übrigen leben als rohe Literale im Edge-Layer (server.js/proxy.ts) — die
// Texte hier sind ihr kanonisches Pendant fürs Manifest + Parität.
export const system = {
  SRV_INTERNAL: 'Ein Fehler ist aufgetreten',
  UNREAD: 'Ankündigung muss zuerst gelesen werden',
  RATE_LIMITED: 'Zu viele Anfragen. Bitte später erneut.',
  PAYLOAD_TOO_LARGE: 'Payload zu groß',
  CLIENT_OUTDATED: 'Client-Version zu alt. Bitte App updaten.',
} satisfies Record<SystemErrorCode, string>;
