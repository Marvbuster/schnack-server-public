// errors (EN) — satisfies erzwingt Key-Parität mit DE. {code}-Platzhalter parität-relevant.
import type { ErrorsMessages } from "../de/errors";

export const errors = {
  invalid_key: "Invalid key",
  rate_limited: "Too many requests. Try again later.",
  upgrade_required: "Please reload Schnack Web to continue.",
  unknown: "Unknown error ({code})",
} satisfies ErrorsMessages;
