// errors — Client-Strings zu Server-Error-Codes: errors.<code lowercased> + errors.unknown
// (api-error-codes.md §5). Nur Codes, die die Web-SPA über ihre API-Fläche (QR-Login-Channel +
// Infra-Layer server.js/proxy.ts/http.ts) tatsächlich erreichen kann. DE = SSOT.
export const errors = {
  // INVALID_KEY (400) — POST /api/auth/web/channel bei ungültigem webPub (grandfathered Code).
  invalid_key: "Ungültiger Schlüssel",
  // RATE_LIMITED (429) — server.js-Rate-Limiter trifft jede Anfrage (auch Channel-Erzeugung).
  rate_limited: "Zu viele Anfragen. Bitte später erneut.",
  // UPGRADE_REQUIRED (426) — http.ts markiert jede 426 so; Web-App ist zu alt.
  upgrade_required: "Bitte lade Schnack Web neu, um fortzufahren.",
  // Letzter Notnagel (api-error-codes.md §5.3): Code UND Server-Text fehlen/unbekannt.
  unknown: "Unbekannter Fehler ({code})",
} as const;

export type ErrorsMessages = Record<keyof typeof errors, string>;
