// errors (FR) — satisfies erzwingt Key-Parität mit DE. {code}-Platzhalter parität-relevant.
// Register: tu (i18n.md E7); kein « veuillez ».
import type { ErrorsMessages } from "../de/errors";

export const errors = {
  invalid_key: "Clé invalide",
  rate_limited: "Trop de requêtes. Réessaie plus tard.",
  upgrade_required: "Recharge Schnack Web pour continuer.",
  unknown: "Erreur inconnue ({code})",
} satisfies ErrorsMessages;
