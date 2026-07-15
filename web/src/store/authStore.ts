// Auth-Store (Zustand). Access-JWT + Identity leben NUR im RAM; der RefreshToken und die
// verschlüsselte Identity liegen at-rest in IndexedDB (§5.6). KEIN Devtools-Middleware —
// Identity/Payload dürfen nie in einem Devtools-Log erscheinen.
import { create } from "zustand";
import { logout as apiLogout, me as apiMe, refresh as apiRefresh } from "../api/auth";
import { clearAvatarCache } from "../api/avatars";
import { clearBundleCache } from "../api/keys";
import { clearMediaCache } from "../api/media";
import { ApiError, setRefreshHandler, setTokenProvider } from "../api/http";
import type { PollAuthorized, UserDTO } from "../api/types";
import { decryptIdentityPayload } from "../crypto/webLogin";
import * as identityStore from "../crypto/identity";
import { connectSocket, disconnectSocket } from "../socket/socketClient";

export type AuthStatus = "loading" | "loggedOut" | "loggedIn";

interface AuthState {
  status: AuthStatus;
  token: string | null; // nur RAM
  user: UserDTO | null;
  identityPriv: Uint8Array | null; // nur RAM (für History-Decrypt)
  init: () => Promise<void>;
  loadMe: () => Promise<void>;
  completeLogin: (
    poll: PollAuthorized,
    webEphPriv: Uint8Array,
  ) => Promise<{ ok: true } | { ok: false; reason: string }>;
  logout: () => Promise<void>;
}

// RefreshToken NICHT im reaktiven State (kein versehentliches Rendern/Logging).
let currentRefreshToken: string | null = null;

// Single-Flight für init(): React StrictMode ruft den Mount-Effect DOPPELT auf → zwei
// parallele init() mit demselben Refresh-Token. Der Server ROTIERT den Token, der zweite
// Call bekäme 401 und würde die Session wipen (→ „nach jedem Reload ausgeloggt"). Der
// Guard stellt sicher, dass nur EIN Restore-Refresh läuft.
let initPromise: Promise<void> | null = null;

export const useAuthStore = create<AuthState>((set) => ({
  status: "loading",
  token: null,
  user: null,
  identityPriv: null,

  /** App-Start: gespeicherte Session laden → Refresh → loggedIn, sonst loggedOut. Single-Flight. */
  init: () => {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      const stored = await identityStore.load();
      if (!stored) {
        set({ status: "loggedOut" });
        return;
      }
      currentRefreshToken = stored.refreshToken;
      try {
        const res = await apiRefresh(stored.refreshToken);
        currentRefreshToken = res.refreshToken;
        await identityStore.updateRefreshToken(res.refreshToken);
        set({ token: res.token, identityPriv: stored.identityPriv, status: "loggedIn" });
        connectSocket(res.token);
        // user via /me nachladen erfolgt in der Shell (W2); hier reicht der Auth-Zustand.
      } catch (e) {
        // NUR bei echtem Token-Reject (401/403) die Session wipen. Transiente Fehler
        // (Netz weg, ngrok-Kaltstart, Server-5xx) dürfen die Identity NICHT löschen —
        // sonst kostet ein einziger Blip beim Reload die ganze Sitzung (Android-Lektion:
        // Transient ≠ Rejected). Bei transient bleibt die Identity in IDB → nächster
        // Reload/Retry stellt die Sitzung wieder her.
        const rejected = e instanceof ApiError && (e.status === 401 || e.status === 403);
        if (rejected) {
          await identityStore.clear();
          currentRefreshToken = null;
          set({ token: null, user: null, identityPriv: null, status: "loggedOut" });
        } else {
          set({ status: "loggedOut" });
        }
      }
    })().finally(() => {
      initPromise = null;
    });
    return initPromise;
  },

  /** Lädt das eigene Profil (nach Reload/Refresh, wo init den User nicht setzt). */
  loadMe: async () => {
    if (useAuthStore.getState().user) return;
    try {
      const user = await apiMe();
      set({ user });
    } catch {
      /* best effort — Shell bleibt nutzbar, Name ggf. leer */
    }
  },

  /**
   * Schließt den QR-Login ab: Identity entschlüsseln, verifizieren, persistieren.
   * Bei Fehler wird NICHTS persistiert und das erhaltene refreshToken best-effort revoked.
   */
  completeLogin: async (poll, webEphPriv) => {
    try {
      const payload = await decryptIdentityPayload(
        poll.encryptedPayload,
        webEphPriv,
        poll.phoneEphPub,
      );
      if (payload.userId !== poll.user.id) {
        throw new Error("userId-Mismatch");
      }
      await identityStore.store(payload.identityPriv, poll.refreshToken);
      currentRefreshToken = poll.refreshToken;
      set({
        token: poll.token,
        user: poll.user,
        identityPriv: payload.identityPriv,
        status: "loggedIn",
      });
      connectSocket(poll.token);
      return { ok: true };
    } catch (e) {
      // Aufräumen: erhaltenes Token serverseitig revoken (best effort), nichts speichern.
      try {
        await apiLogout(poll.refreshToken);
      } catch {
        /* ignore */
      }
      return { ok: false, reason: e instanceof Error ? e.message : "unbekannt" };
    }
  },

  /** Logout: Server-Revoke + komplettes IDB-Wipe. */
  logout: async () => {
    const rt = currentRefreshToken;
    if (rt) {
      try {
        await apiLogout(rt);
      } catch {
        /* best effort */
      }
    }
    disconnectSocket();
    clearBundleCache();
    clearAvatarCache();
    clearMediaCache();
    await identityStore.clear();
    currentRefreshToken = null;
    set({ token: null, user: null, identityPriv: null, status: "loggedOut" });
  },
}));

// http.ts mit Token-Provider + Refresh-Hook verdrahten (kein Zirkularimport).
setTokenProvider(() => useAuthStore.getState().token);

setRefreshHandler(async () => {
  if (!currentRefreshToken) return false;
  try {
    const res = await apiRefresh(currentRefreshToken);
    currentRefreshToken = res.refreshToken;
    await identityStore.updateRefreshToken(res.refreshToken);
    useAuthStore.setState({ token: res.token });
    if (useAuthStore.getState().status === "loggedIn") connectSocket(res.token);
    return true;
  } catch (e) {
    // Token-Widerruf (Audit #14/#16): lehnt der Server den Refresh explizit ab (401/403 —
    // Refresh-Token revoked/abgelaufen, z. B. nach Passwort-/E-Mail-Change auf dem Handy), ist
    // die Session tot → sauber ausloggen. Transiente Netz-/Serverfehler behalten die Session
    // (kein Logout-Loop bei kurzer Offline-Phase).
    if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
      void useAuthStore.getState().logout();
    }
    return false;
  }
});
