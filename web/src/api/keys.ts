// Key-Bundle-Abruf mit 5-Minuten-Cache + gezielter Invalidierung (Refetch-on-Fail).
// Web lädt NUR fremde Bundles (Consumer); es lädt NIE ein eigenes Bundle hoch und
// ruft NIE /claim auf (X3DH deaktiviert).
import { apiFetch } from "./http";
import type { KeyBundleDTO } from "./types";

const CACHE_TTL_MS = 5 * 60 * 1000;

interface CacheEntry {
  bundle: KeyBundleDTO;
  fetchedAt: number;
}

const cache = new Map<string, CacheEntry>();

export async function fetchBundle(userId: string): Promise<KeyBundleDTO> {
  const cached = cache.get(userId);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.bundle;
  }
  const bundle = await apiFetch<KeyBundleDTO>(`/api/keys/bundle/${encodeURIComponent(userId)}`, {
    method: "GET",
  });
  cache.set(userId, { bundle, fetchedAt: Date.now() });
  return bundle;
}

/** Cache für einen User verwerfen (nach Decrypt-Fehler → EINMAL frisch laden). */
export function invalidateBundle(userId: string): void {
  cache.delete(userId);
}

/** Kompletten Cache leeren (z.B. bei Logout). */
export function clearBundleCache(): void {
  cache.clear();
}
