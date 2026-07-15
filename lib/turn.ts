import { createHmac } from 'crypto';

/**
 * TURN-Credential-Berechnung für GET /api/calls/ice-servers
 * (specs/video-calls.md §4 — coturn `use-auth-secret` / TURN-REST-API-Konvention).
 *
 * Kurzlebige HMAC-Credentials statt statischem TURN-Passwort:
 *   username   = "<expiryUnixTs>:<userId>"
 *   credential = base64( HMAC-SHA1( key=TURN_SECRET, message=username ) )
 *
 * HMAC-**SHA1** ist von coturn vorgegeben (kein frei wählbarer Hash). coturn
 * prüft den Ablauf selbst (expiry in der Vergangenheit → 401 auf Allocation) —
 * der Server braucht keine eigene Ablauf-Logik.
 *
 * TURN_SECRET/TURN_HOST kommen AUSSCHLIESSLICH aus ENV — nie hardcoded
 * (OSS-Mirror-Leak-Gefahr, specs/video-calls.md §10).
 */

export interface TurnConfig {
  host: string;
  secret: string;
  /** Credential-Gültigkeit in Sekunden (TURN_TTL, default 3600). */
  ttl: number;
}

export interface IceServerEntry {
  urls: string[];
  username?: string;
  credential?: string;
}

export interface IceServersResponse {
  iceServers: IceServerEntry[];
  ttl: number;
}

const DEFAULT_TTL = 3600;

/**
 * Liest die TURN-Konfiguration aus ENV. `null`, wenn TURN_SECRET oder
 * TURN_HOST fehlen (Self-Host ohne coturn) → Endpoint antwortet 503.
 * Ungültige/negative TURN_TTL fällt auf 3600 zurück (nie NaN in die Response).
 */
export function readTurnEnv(
  env: Record<string, string | undefined> = process.env,
): TurnConfig | null {
  const host = env.TURN_HOST;
  const secret = env.TURN_SECRET;
  if (!host || !secret) return null;
  const parsed = parseInt(env.TURN_TTL || '', 10);
  const ttl = Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_TTL;
  return { host, secret, ttl };
}

/**
 * Kurzlebige TURN-Credentials (normativ, §4.2):
 *   expiry     = floor(nowMs/1000) + ttl   (Unix-Sekunden, Ablaufzeitpunkt)
 *   username   = `${expiry}:${userId}`     (ASCII, Doppelpunkt-getrennt)
 *   credential = Standard-Base64 (mit Padding) des HMAC-SHA1 über username
 */
export function computeTurnCredentials(
  userId: string,
  cfg: TurnConfig,
  nowMs: number = Date.now(),
): { username: string; credential: string } {
  const expiry = Math.floor(nowMs / 1000) + cfg.ttl;
  const username = `${expiry}:${userId}`;
  const credential = createHmac('sha1', cfg.secret).update(username).digest('base64');
  return { username, credential };
}

/**
 * Baut den `data`-Body von GET /api/calls/ice-servers (§4.1) — direkt in
 * `RTCPeerConnection(configuration:)` einsetzbar. STUN-Eintrag ohne
 * Credentials, TURN/TURNS-Eintrag mit kurzlebigen HMAC-Creds.
 * v1: TURNS auf Port 5349 (443-via-Traefik-SNI ist spätere Härtung, §4.3).
 */
export function buildIceServersResponse(
  userId: string,
  cfg: TurnConfig,
  nowMs: number = Date.now(),
): IceServersResponse {
  const { username, credential } = computeTurnCredentials(userId, cfg, nowMs);
  return {
    iceServers: [
      { urls: [`stun:${cfg.host}:3478`] },
      {
        urls: [
          `turn:${cfg.host}:3478?transport=udp`,
          `turn:${cfg.host}:3478?transport=tcp`,
          `turns:${cfg.host}:5349?transport=tcp`,
        ],
        username,
        credential,
      },
    ],
    ttl: cfg.ttl,
  };
}
