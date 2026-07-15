// location (EN) — satisfies erzwingt Key-Parität mit DE.
import type { LocationMessages } from "../de/location";

export const location = {
  preview: "Location",
  preview_live: "Live location",
  share_current: "Send current location",
  share_live: "Share live location",
  duration_15m: "15 minutes",
  duration_1h: "1 hour",
  duration_8h: "8 hours",
  live_badge: "Live",
  live_remaining: "{time} left",
  remaining_hm: "{h} h {m} min",
  remaining_m: "{m} min",
  remaining_lt_min: "< 1 min",
  stop_sharing: "Stop sharing",
  live_ended: "Live location ended",
  permission_denied: "Location access denied — nothing was sent.",
  send_error: "Location could not be sent.",
} satisfies LocationMessages;
