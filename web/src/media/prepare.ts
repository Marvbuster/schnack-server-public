// Browser-seitige Medien-Aufbereitung VOR der Verschlüsselung. Bilder werden auf max. 1920px
// heruntergerechnet + ein 200px-Thumbnail erzeugt (wie die Apps); Videos werden roh übernommen
// (kein Transcoding — bewusste Scope-Entscheidung) + Thumbnail/Metadaten aus einem <video>-Frame.
// Ausgabe sind reine Plaintext-Bytes; die Verschlüsselung (sealWire) macht der Aufrufer.

export interface PreparedMedia {
  kind: "IMAGE" | "VIDEO";
  original: Uint8Array; // Plaintext-Bytes (Bild re-encodiert / Video verbatim)
  originalMime: string; // echter MIME des Originals (z.B. image/webp, video/mp4)
  thumb: Uint8Array; // Plaintext-Thumbnail-Bytes (JPEG/WebP)
  width: number;
  height: number;
  duration?: number; // Sekunden (nur Video)
  previewUrl: string; // lokaler Object-URL fürs optimistische Rendern (Aufrufer gibt frei)
}

const IMAGE_MAX = 1920;
const THUMB_MAX = 200;
const VIDEO_THUMB_MAX = 320;

async function blobBytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

/** canvas.toBlob als Promise; versucht WebP, fällt auf JPEG zurück (ältere Safari). */
function canvasToBlob(canvas: HTMLCanvasElement, quality: number): Promise<{ blob: Blob; mime: string }> {
  return new Promise((resolve, reject) => {
    const done = (mime: string) => (blob: Blob | null) =>
      blob ? resolve({ blob, mime }) : reject(new Error("toBlob leer"));
    canvas.toBlob((b) => {
      if (b && b.type === "image/webp") return done("image/webp")(b);
      // WebP nicht unterstützt → JPEG.
      canvas.toBlob(done("image/jpeg"), "image/jpeg", quality);
    }, "image/webp", quality);
  });
}

function scaled(w: number, h: number, max: number): { w: number; h: number } {
  if (w <= max && h <= max) return { w, h };
  const r = Math.min(max / w, max / h);
  return { w: Math.round(w * r), h: Math.round(h * r) };
}

function drawCover(img: CanvasImageSource, sw: number, sh: number, size: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const r = Math.max(size / sw, size / sh);
  const dw = sw * r;
  const dh = sh * r;
  ctx.drawImage(img, (size - dw) / 2, (size - dh) / 2, dw, dh);
  return canvas;
}

export async function prepareImage(file: File): Promise<PreparedMedia> {
  const previewUrl = URL.createObjectURL(file);
  const img = new Image();
  img.src = previewUrl;
  await img.decode();
  const sw = img.naturalWidth;
  const sh = img.naturalHeight;

  // Original (heruntergerechnet).
  const dim = scaled(sw, sh, IMAGE_MAX);
  const oc = document.createElement("canvas");
  oc.width = dim.w;
  oc.height = dim.h;
  oc.getContext("2d")!.drawImage(img, 0, 0, dim.w, dim.h);
  const orig = await canvasToBlob(oc, 0.82);

  // Thumbnail (Cover-Crop).
  const tc = drawCover(img, sw, sh, Math.min(THUMB_MAX, sw, sh));
  const thumb = await canvasToBlob(tc, 0.6);

  return {
    kind: "IMAGE",
    original: await blobBytes(orig.blob),
    originalMime: orig.mime,
    thumb: await blobBytes(thumb.blob),
    width: dim.w,
    height: dim.h,
    previewUrl,
  };
}

export async function prepareVideo(file: File): Promise<PreparedMedia> {
  const previewUrl = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.src = previewUrl;
  video.muted = true;
  video.playsInline = true;

  await new Promise<void>((resolve, reject) => {
    video.onloadedmetadata = () => resolve();
    video.onerror = () => reject(new Error("Video konnte nicht gelesen werden"));
  });

  const sw = video.videoWidth || 0;
  const sh = video.videoHeight || 0;
  const duration = Number.isFinite(video.duration) ? Math.round(video.duration) : 0;

  // Auf einen frühen Frame springen und als Thumbnail zeichnen.
  await new Promise<void>((resolve) => {
    video.onseeked = () => resolve();
    video.currentTime = Math.min(0.1, (video.duration || 1) / 2);
  });
  const dim = scaled(sw || VIDEO_THUMB_MAX, sh || VIDEO_THUMB_MAX, VIDEO_THUMB_MAX);
  const tc = document.createElement("canvas");
  tc.width = dim.w;
  tc.height = dim.h;
  tc.getContext("2d")!.drawImage(video, 0, 0, dim.w, dim.h);
  const thumb = await canvasToBlob(tc, 0.6);

  return {
    kind: "VIDEO",
    original: await blobBytes(file), // verbatim, kein Transcoding
    originalMime: file.type || "video/mp4",
    thumb: await blobBytes(thumb.blob),
    width: sw,
    height: sh,
    duration,
    previewUrl,
  };
}

/** Wählt anhand des MIME den richtigen Prepare-Pfad. Wirft bei nicht unterstütztem Typ. */
export function prepareMedia(file: File): Promise<PreparedMedia> {
  if (file.type.startsWith("image/")) return prepareImage(file);
  if (file.type.startsWith("video/")) return prepareVideo(file);
  return Promise.reject(new Error(`Nicht unterstützter Medientyp: ${file.type || "unbekannt"}`));
}
