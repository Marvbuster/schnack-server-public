// location (FR) — satisfies erzwingt Key-Parität mit DE.
import type { LocationMessages } from "../de/location";

export const location = {
  preview: "Position",
  preview_live: "Position en direct",
  share_current: "Envoyer la position actuelle",
  share_live: "Partager la position en direct",
  duration_15m: "15 minutes",
  duration_1h: "1 heure",
  duration_8h: "8 heures",
  live_badge: "En direct",
  live_remaining: "{time} restant",
  remaining_hm: "{h} h {m} min",
  remaining_m: "{m} min",
  remaining_lt_min: "< 1 min",
  stop_sharing: "Arrêter le partage",
  live_ended: "Partage terminé",
  permission_denied: "Accès à la position refusé — rien n'a été envoyé.",
  send_error: "Impossible d'envoyer la position.",
} satisfies LocationMessages;
