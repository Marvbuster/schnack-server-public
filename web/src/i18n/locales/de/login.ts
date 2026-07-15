// login — QR-Login-Card (Companion-Gerät-Modell). DE = SSOT.
export const login = {
  subtitle: "Am Computer / Tablet anmelden",
  qr_generating: "Code wird erzeugt…",
  qr_expired: "QR-Code abgelaufen",
  qr_declined: "Anmeldung abgelehnt",
  security_code_label: "Sicherheitscode",
  countdown: "Gültig noch {seconds}s",
  step_open: "Öffne Schnack auf deinem Handy",
  step_settings: "Einstellungen → „Browser Schnack“",
  step_scan: "Scanne diesen Code",
  waiting_hint: "Warte auf Bestätigung auf deinem Handy…",
  new_code_button: "Neuen Code erzeugen",
  auth_failed_error: "Anmeldung fehlgeschlagen — bitte erneut versuchen.",
  connection_error: "Verbindung zum Server fehlgeschlagen.",
} as const;

export type LoginMessages = Record<keyof typeof login, string>;
