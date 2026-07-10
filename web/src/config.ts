// Zentrale Konfiguration. Werte aus Build-Env (Vite) mit sicheren Defaults.

// Basis-URL des Servers. Trailing Slash wird entfernt (Normalisierung wie QR-apiUrl-Check).
// PROD-Default = same-origin (leer): der Server serviert das SPA selbst unter <server>/app,
// REST läuft dann relativ (`${API_URL}${path}` = `/api/...`), Socket auf gleicher Origin.
// DEV bleibt auf localhost:3003 (Vite :5173 → Server :3003, cross-origin).
// VITE_API_URL überschreibt beides (z. B. Sub-Domain-Setup).
const raw =
  (import.meta.env.VITE_API_URL as string | undefined) ??
  (import.meta.env.PROD ? "" : "http://localhost:3003");
export const API_URL: string = raw.replace(/\/+$/, "");

// Wird bei JEDEM REST-Request als X-API-Version-Header gesendet (426-Gate).
// Muss >= MIN_CLIENT_VERSION (0.9.0) sein.
export const WEB_CLIENT_API_VERSION = "0.22.0";

// Verbindliches Poll-Intervall für den QR-Login-Channel (§4.3). Kein Backoff nötig.
export const POLL_INTERVAL_MS = 1500;

// QR-Login-Protokoll.
export const QR_PROTOCOL_VERSION = 1;
export const QR_TYPE = "schnack-web-login";

// IndexedDB-Name für die at-rest-verschlüsselte Identity/Refresh-Ablage (§5.6).
export const IDB_DB_NAME = "schnack-web";
