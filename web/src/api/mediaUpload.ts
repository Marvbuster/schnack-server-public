// Lädt ein verschlüsseltes Medium hoch. Original + Thumbnail sind bereits mit dem mediaKey
// verschlüsselt (nonce||ct||tag, roh). WICHTIG (Server-Contract, lib/upload/image.ts):
//   • Das mitgeschickte `thumbnail`-Feld ist das Signal für „E2E, verbatim ablegen" — ohne
//     Thumbnail jagt der Server `sharp` über den Blob und zerstört den Ciphertext.
//   • Der Video-Endpoint verlangt `file.type = video/*` → der Upload-Blob trägt diesen MIME
//     (die Bytes sind trotzdem verschlüsselt; der echte MIME steht zusätzlich in der Nachricht).
import type { MediaUploadResult } from "./types";
import { apiFetch } from "./http";

/** Uint8Array → Blob mit gegebenem MIME (exakter ArrayBuffer-Ausschnitt). */
function toBlob(bytes: Uint8Array, mime: string): Blob {
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return new Blob([buf], { type: mime });
}

export async function uploadEncryptedImage(
  conversationId: string,
  encOriginal: Uint8Array,
  encThumb: Uint8Array,
  width: number,
  height: number,
): Promise<MediaUploadResult> {
  const fd = new FormData();
  fd.append("conversationId", conversationId);
  fd.append("file", toBlob(encOriginal, "application/octet-stream"), "original.enc");
  fd.append("thumbnail", toBlob(encThumb, "application/octet-stream"), "thumb.enc");
  fd.append("width", String(width));
  fd.append("height", String(height));
  return apiFetch<MediaUploadResult>("/api/upload/image", { method: "POST", body: fd });
}

// Die Video-Route liefert `videoId` (nicht `imageId`) und speichert das Thumbnail NUR, wenn
// dessen MIME mit `image/` beginnt — beides hier berücksichtigt.
interface VideoUploadResponse {
  videoId: string;
  width: number;
  height: number;
  duration: number;
  size: number;
  mimeType: string;
}

export async function uploadEncryptedVideo(
  conversationId: string,
  encOriginal: Uint8Array,
  encThumb: Uint8Array,
  originalMime: string,
  width: number,
  height: number,
  duration: number,
): Promise<MediaUploadResult> {
  const fd = new FormData();
  fd.append("conversationId", conversationId);
  // Server prüft file.type.startsWith('video/') → den echten Video-MIME setzen.
  fd.append("file", toBlob(encOriginal, originalMime || "video/mp4"), "original.enc");
  // Server speichert den Thumb NUR bei image/*-MIME (Bytes sind trotzdem verschlüsselt,
  // Empfänger entschlüsseln mit dem mediaKey — der Content-Type ist für E2E irrelevant).
  fd.append("thumbnail", toBlob(encThumb, "image/jpeg"), "thumb.enc");
  fd.append("width", String(width));
  fd.append("height", String(height));
  fd.append("duration", String(duration));
  const r = await apiFetch<VideoUploadResponse>("/api/upload/video", { method: "POST", body: fd });
  // videoId → imageId normalisieren; mediaUrl der Nachricht = diese id (media/[id]-Route
  // baut daraus buildVideoS3Key, wenn message.type === "VIDEO").
  return { imageId: r.videoId, width: r.width, height: r.height, size: r.size, mimeType: r.mimeType };
}
