// location — Standort-Sharing (specs/location-sharing.md §4, Text-Keys exakt). DE = SSOT.
export const location = {
  preview: "Standort",
  preview_live: "Live-Standort",
  share_current: "Aktuellen Standort senden",
  share_live: "Live-Standort teilen",
  duration_15m: "15 Minuten",
  duration_1h: "1 Stunde",
  duration_8h: "8 Stunden",
  live_badge: "Live",
  live_remaining: "noch {time}",
  // Restlaufzeit-Bausteine (identisch zur iOS/Android-Formatierung „7 h 59 min" / „42 min").
  remaining_hm: "{h} h {m} min",
  remaining_m: "{m} min",
  remaining_lt_min: "< 1 min",
  stop_sharing: "Teilen beenden",
  live_ended: "Live-Standort beendet",
  // Spec §5: Permission verweigert → Aktion mit klarem Hinweis abbrechen, NICHTS senden.
  permission_denied: "Standortzugriff verweigert — es wurde nichts gesendet.",
  // Geolocation OK, aber Senden/Netz schlug fehl → generischer Hinweis (es wurde nichts gesendet).
  send_error: "Standort konnte nicht gesendet werden.",
} as const;

export type LocationMessages = Record<keyof typeof location, string>;
