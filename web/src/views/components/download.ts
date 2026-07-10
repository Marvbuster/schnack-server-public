// Lädt einen bereits entschlüsselten Object-URL-Blob lokal herunter (programmatischer
// <a download>-Klick). Der Blob ist bereits im RAM (entschlüsselt) — kein erneuter Netz-/
// Krypto-Zugriff. Dateiendung aus dem MIME-Typ ableiten.
const MIME_EXT: Record<string, string> = {
  "image/webp": "webp",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/heic": "heic",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "application/octet-stream": "bin",
};

/** Ableitung „schnack-<id>.<ext>" aus imageId + MIME (Fallback ohne Endung, wenn unbekannt). */
export function mediaFilename(imageId: string, mimeType: string | null): string {
  const base = `schnack-${imageId.slice(0, 12)}`;
  const ext = mimeType ? MIME_EXT[mimeType] : undefined;
  return ext ? `${base}.${ext}` : base;
}

export function downloadObjectUrl(url: string, filename: string): void {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
