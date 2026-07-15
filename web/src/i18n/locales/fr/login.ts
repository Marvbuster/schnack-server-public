// login (FR) — satisfies erzwingt Key-Parität mit DE. Register „tu".
import type { LoginMessages } from "../de/login";

export const login = {
  subtitle: "Connecte-toi sur ton ordinateur / ta tablette",
  qr_generating: "Génération du code…",
  qr_expired: "QR code expiré",
  qr_declined: "Connexion refusée",
  security_code_label: "Code de sécurité",
  countdown: "Valable encore {seconds} s",
  step_open: "Ouvre Schnack sur ton téléphone",
  step_settings: "Réglages → « Browser Schnack »",
  step_scan: "Scanne ce code",
  waiting_hint: "En attente de confirmation sur ton téléphone…",
  new_code_button: "Générer un nouveau code",
  auth_failed_error: "Échec de la connexion — réessaie.",
  connection_error: "Impossible de se connecter au serveur.",
} satisfies LoginMessages;
