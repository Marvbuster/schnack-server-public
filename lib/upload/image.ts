import sharp from 'sharp';
import { v4 as uuidv4 } from 'uuid';
import { uploadToS3, buildS3Key } from './s3';

export interface ImageUploadResult {
  imageId: string;
  width: number;
  height: number;
  size: number;
  mimeType: string;
}

/**
 * Verarbeitet einen Bild-Upload.
 * Bei E2E-verschlüsselten Medien: Buffer ist encrypted → nur S3 Upload, kein Processing.
 * Bei Klartext (Legacy): sharp Processing wie bisher.
 */
export async function processImageUpload(
  buffer: Buffer,
  conversationId: string,
  thumbnailBuffer?: Buffer,
  metadata?: { width?: number; height?: number },
): Promise<ImageUploadResult> {
  const imageId = uuidv4();

  // Prüfen ob der Buffer ein gültiges Bild ist (= Klartext, Legacy)
  // Verschlüsselte Blobs haben keine gültige Bild-Signatur
  const isEncrypted = thumbnailBuffer != null;

  if (isEncrypted) {
    // E2E: Client liefert verschlüsseltes Original + Thumbnail
    const uploads = [
      uploadToS3(buildS3Key(conversationId, imageId, 'original'), buffer, 'application/octet-stream'),
    ];
    // Stryker disable next-line ConditionalExpression: inside this branch isEncrypted===true guarantees thumbnailBuffer != null, and a Buffer is always truthy → if(thumbnailBuffer) is invariantly true; equivalent to if(true).
    if (thumbnailBuffer) {
      uploads.push(
        uploadToS3(buildS3Key(conversationId, imageId, 'thumb'), thumbnailBuffer, 'application/octet-stream'),
      );
    }
    await Promise.all(uploads);

    return {
      imageId,
      width: metadata?.width ?? 0,
      height: metadata?.height ?? 0,
      size: buffer.length,
      mimeType: 'application/octet-stream',
    };
  }

  // Legacy: sharp Processing (Klartext-Bilder)
  const MAX_DIMENSION = 1920;
  const MAX_SIZE = 800 * 1024;
  const THUMB_SIZE = 200;

  let quality = 80;
  let processed = await sharp(buffer)
    .resize(MAX_DIMENSION, MAX_DIMENSION, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality })
    .toBuffer({ resolveWithObject: true });

  while (processed.data.length > MAX_SIZE && quality > 40) {
    quality -= 5;
    processed = await sharp(buffer)
      .resize(MAX_DIMENSION, MAX_DIMENSION, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality })
      .toBuffer({ resolveWithObject: true });
  }

  const thumbnail = await sharp(buffer)
    .resize(THUMB_SIZE, THUMB_SIZE, { fit: 'cover' })
    .webp({ quality: 60 })
    .toBuffer();

  await Promise.all([
    uploadToS3(buildS3Key(conversationId, imageId, 'original'), processed.data, 'image/webp'),
    uploadToS3(buildS3Key(conversationId, imageId, 'thumb'), thumbnail, 'image/webp'),
  ]);

  return {
    imageId,
    width: processed.info.width,
    height: processed.info.height,
    size: processed.data.length,
    mimeType: 'image/webp',
  };
}
