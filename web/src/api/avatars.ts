// Avatar-Resolver: der Server liefert `avatarUrl` als ROHEN S3-Key
// (`avatars/{userId}/…` = User, `avatars/groups/{convId}/…` = Gruppe). Der Browser
// kann an eine auth-pflichtige Route KEINEN Bearer per <img src> senden — deshalb wird
// der Key zuerst über den passenden Endpoint (mit Bearer via apiFetch) in eine
// kurzlebige SIGNIERTE S3-URL aufgelöst; die ist public und geht direkt ins <img>.
// Parität zum iOS-`AvatarImageLoader`/Android-`AvatarKeyResolver`.
import { apiFetch } from "./http";

interface SignedURL {
  url: string;
  expiresIn?: number;
}

interface Entry {
  url: string;
  expiresAt: number;
}

const cache = new Map<string, Entry>();
const inFlight = new Map<string, Promise<string | null>>();

function endpointFor(key: string): string | null {
  if (key.startsWith("avatars/groups/")) {
    const convId = key.slice("avatars/groups/".length).split("/")[0];
    return convId ? `/api/conversations/${convId}/avatar` : null;
  }
  if (key.startsWith("avatars/")) {
    const userId = key.slice("avatars/".length).split("/")[0];
    return userId ? `/api/users/me/avatar?userId=${encodeURIComponent(userId)}` : null;
  }
  return null;
}

/** Löst einen Avatar-Key in eine signierte URL auf (gecacht, coalesced). null bei Fehler. */
export async function resolveAvatarUrl(key: string): Promise<string | null> {
  if (/^https?:/.test(key)) return key;

  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.url;

  const running = inFlight.get(key);
  if (running) return running;

  const endpoint = endpointFor(key);
  if (!endpoint) return null;

  const task = (async () => {
    try {
      const data = await apiFetch<SignedURL>(endpoint);
      if (!data?.url) return null;
      // Etwas vor Ablauf verwerfen; Default 1h, wenn der Server keine TTL nennt.
      const ttlMs = (data.expiresIn ?? 3600) * 1000;
      cache.set(key, { url: data.url, expiresAt: Date.now() + ttlMs - 30_000 });
      return data.url;
    } catch {
      return null;
    } finally {
      inFlight.delete(key);
    }
  })();

  inFlight.set(key, task);
  return task;
}

/** Beim Logout: gecachte signierte URLs verwerfen (kein Cross-Account-Rest). */
export function clearAvatarCache(): void {
  cache.clear();
  inFlight.clear();
}
