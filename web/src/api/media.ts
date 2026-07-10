// Media-Loader: der Nachrichten-Media-Blob liegt AES-GCM-verschlüsselt auf S3
// (Wire-Format nonce(12)||ct||tag(16), roh). Ablauf: signierte S3-URL über den
// auth-pflichtigen Endpoint holen (Bearer via apiFetch) → verschlüsselten Blob laden
// (signierte URL = public) → mit dem Nachrichten-Media-Key entschlüsseln → Object-URL.
// Parität zu iOS `AvatarImageLoader`/`CryptoService.decryptMedia` + Android-Pendant.
import { openWire } from "../crypto/wire";
import { apiFetch } from "./http";

interface SignedURL {
  url: string;
}

const cache = new Map<string, string>(); // "<imageId>:<type>" → Object-URL
const inFlight = new Map<string, Promise<string | null>>();

/**
 * Entschlüsselt ein Nachrichten-Medium und liefert eine Object-URL (fürs `<img>`/`<video>`).
 * `mediaKey` = 32B (aus `decryptIncomingMediaKey`). null bei Fehler. Gecacht + coalesced.
 */
export async function loadDecryptedMedia(
  imageId: string,
  type: "original" | "thumb",
  mediaKey: Uint8Array,
  mimeType: string | null,
): Promise<string | null> {
  const k = `${imageId}:${type}`;
  const cached = cache.get(k);
  if (cached) return cached;
  const running = inFlight.get(k);
  if (running) return running;

  const task = (async () => {
    try {
      const signed = await apiFetch<SignedURL>(`/api/media/${encodeURIComponent(imageId)}?type=${type}`);
      if (!signed?.url) return null;
      const res = await fetch(signed.url); // signierte URL — kein Bearer
      if (!res.ok) return null;
      const encrypted = new Uint8Array(await res.arrayBuffer());
      const plain = await openWire(encrypted, mediaKey);
      // Uint8Array<ArrayBufferLike> ist in neueren TS-libs kein gültiger BlobPart mehr —
      // einen exakten ArrayBuffer-Ausschnitt übergeben.
      const buf = plain.buffer.slice(
        plain.byteOffset,
        plain.byteOffset + plain.byteLength,
      ) as ArrayBuffer;
      const blob = new Blob([buf], { type: mimeType ?? "application/octet-stream" });
      const url = URL.createObjectURL(blob);
      cache.set(k, url);
      return url;
    } catch {
      return null;
    } finally {
      inFlight.delete(k);
    }
  })();

  inFlight.set(k, task);
  return task;
}

/** Beim Logout: entschlüsselte Blob-URLs freigeben (kein Cross-Account-Rest). */
export function clearMediaCache(): void {
  for (const url of cache.values()) URL.revokeObjectURL(url);
  cache.clear();
  inFlight.clear();
}
