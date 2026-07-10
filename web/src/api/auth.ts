// Auth-API: Refresh, Logout, Me.
import { apiFetch } from "./http";
import type { RefreshResponse, UserDTO } from "./types";

/** POST /api/auth/refresh — rotiert Access- + Refresh-Token. Unauth (Body trägt refreshToken). */
export function refresh(refreshToken: string): Promise<RefreshResponse> {
  return apiFetch<RefreshResponse>("/api/auth/refresh", {
    method: "POST",
    body: { refreshToken },
    auth: false,
  });
}

/** POST /api/auth/logout — revoked die Web-Session serverseitig (Bearer + refreshToken). */
export function logout(refreshToken: string): Promise<void> {
  return apiFetch<void>("/api/auth/logout", {
    method: "POST",
    body: { refreshToken },
  }).then(() => undefined);
}

/** GET /api/auth/me — aktuelles Profil. */
export function me(): Promise<UserDTO> {
  return apiFetch<UserDTO>("/api/auth/me", { method: "GET" });
}
