import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { API_URL } from "./config";
import "./styles/global.css";

// Theme nach Server-URL (Parität zu den Apps: Dev = Blau, sonst Teal). Dev-Erkennung
// per Host: localhost / 127.* / ngrok / „dev". Alles andere → Teal (Prod-Signaturfarbe).
function isDevUrl(url: string): boolean {
  try {
    const host = new URL(url).host.toLowerCase();
    return /localhost|127\.0\.0\.1|ngrok|(^|[.-])dev([.-]|$)/.test(host);
  } catch {
    return false;
  }
}
// Leerer API_URL (same-origin-PROD) ⇒ Origin des Browsers zur Dev-Erkennung nutzen.
document.documentElement.dataset.theme = isDevUrl(API_URL || window.location.origin)
  ? "blue"
  : "teal";

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("#root nicht gefunden");

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
