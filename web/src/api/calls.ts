// ICE-Server/TURN-Credentials (video-calls.md §4.1). Vor JEDEM Call frisch holen
// (Credentials sind kurzlebig, kein Caching über ttl hinaus).
import { ApiError, apiFetch } from "./http";

export interface IceServerDTO {
  urls: string[];
  username?: string;
  credential?: string;
}

export interface IceServersResponse {
  iceServers: IceServerDTO[];
  ttl: number;
}

/**
 * GET /api/calls/ice-servers.
 * `null` = 503 „Feature nicht verfügbar" (Self-Host ohne coturn) → Call-UI ausblenden,
 * kein Fehler-Toast (Spec §4.1). Andere Fehler werfen.
 */
export async function fetchIceServers(): Promise<IceServersResponse | null> {
  try {
    return await apiFetch<IceServersResponse>("/api/calls/ice-servers", { method: "GET" });
  } catch (e) {
    if (e instanceof ApiError && e.status === 503) return null;
    throw e;
  }
}
