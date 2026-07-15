// login (EN) — satisfies erzwingt Key-Parität mit DE.
import type { LoginMessages } from "../de/login";

export const login = {
  subtitle: "Log in on your computer / tablet",
  qr_generating: "Generating code…",
  qr_expired: "QR code expired",
  qr_declined: "Login declined",
  security_code_label: "Security code",
  countdown: "Valid for {seconds}s",
  step_open: "Open Schnack on your phone",
  step_settings: "Settings → “Browser Schnack”",
  step_scan: "Scan this code",
  waiting_hint: "Waiting for confirmation on your phone…",
  new_code_button: "Generate new code",
  auth_failed_error: "Login failed — please try again.",
  connection_error: "Couldn't connect to the server.",
} satisfies LoginMessages;
