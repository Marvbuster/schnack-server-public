import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, ListObjectsV2Command, PutBucketLifecycleConfigurationCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

const BUCKET = process.env.S3_BUCKET || 'schnack-media';
const EXPIRY = parseInt(process.env.S3_SIGNED_URL_EXPIRY || '3600');

const s3 = new S3Client({
  endpoint: process.env.S3_ENDPOINT || 'https://s3.amazonaws.com',
  region: process.env.S3_REGION || 'ru-central1',
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY_ID || '',
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY || '',
  },
  forcePathStyle: true,
});

export function buildS3Key(
  conversationId: string,
  imageId: string,
  variant: 'original' | 'thumb',
): string {
  return `media/${conversationId}/${imageId}/${variant}.webp`;
}

export function buildVideoS3Key(
  conversationId: string,
  videoId: string,
  variant: 'original' | 'thumb',
): string {
  const ext = variant === 'original' ? 'mp4' : 'jpg';
  return `video/${conversationId}/${videoId}/${variant}.${ext}`;
}

export function buildFileS3Key(
  conversationId: string,
  fileId: string,
): string {
  return `file/${conversationId}/${fileId}/original.bin`;
}

const IMAGE_TTL_DAYS = parseInt(process.env.IMAGE_TTL_DAYS || '30');
const VIDEO_TTL_DAYS = parseInt(process.env.VIDEO_TTL_DAYS || '14');
const FILE_TTL_DAYS = parseInt(process.env.FILE_TTL_DAYS || '30');

export async function setMediaLifecycleRule(): Promise<void> {
  try {
    await s3.send(
      new PutBucketLifecycleConfigurationCommand({
        Bucket: BUCKET,
        LifecycleConfiguration: {
          Rules: [
            {
              ID: `expire-chat-media-${IMAGE_TTL_DAYS}d`,
              Status: 'Enabled',
              Expiration: { Days: IMAGE_TTL_DAYS },
              Filter: { Prefix: 'media/' },
            },
            {
              ID: `expire-chat-video-${VIDEO_TTL_DAYS}d`,
              Status: 'Enabled',
              Expiration: { Days: VIDEO_TTL_DAYS },
              Filter: { Prefix: 'video/' },
            },
            {
              ID: `expire-chat-file-${FILE_TTL_DAYS}d`,
              Status: 'Enabled',
              Expiration: { Days: FILE_TTL_DAYS },
              Filter: { Prefix: 'file/' },
            },
          ],
        },
      }),
    );
    console.log(`[S3] Lifecycle rules set: media/ ${IMAGE_TTL_DAYS}d, video/ ${VIDEO_TTL_DAYS}d, file/ ${FILE_TTL_DAYS}d`);
  } catch (err) {
    console.error('[S3] Failed to set lifecycle rule:', err);
  }
}

export async function uploadToS3(
  key: string,
  body: Buffer,
  contentType: string,
): Promise<void> {
  await s3.send(
    new PutObjectCommand({
      Bucket: BUCKET,
      Key: key,
      Body: body,
      ContentType: contentType,
    }),
  );
}

export async function getSignedDownloadUrl(key: string): Promise<string> {
  const command = new GetObjectCommand({
    Bucket: BUCKET,
    Key: key,
  });
  return getSignedUrl(s3, command, { expiresIn: EXPIRY });
}

export async function listS3Objects(prefix: string): Promise<string[]> {
  const result = await s3.send(
    new ListObjectsV2Command({
      Bucket: BUCKET,
      Prefix: prefix,
    }),
  );
  // Stryker disable next-line ArrayDeclaration: ?? [] only fires when Contents is nullish; the fallback array is immediately .map(o => o.Key) -> a string element has no .Key (undefined) and is dropped by .filter(Boolean), so any non-empty fallback yields the identical [] result. No observable behavior.
  return (result.Contents ?? [])
    .map((obj) => obj.Key!)
    .filter(Boolean)
    .sort((a, b) => b.localeCompare(a)); // neueste zuerst
}

export async function deleteFromS3(key: string): Promise<void> {
  await s3.send(
    new DeleteObjectCommand({
      Bucket: BUCKET,
      Key: key,
    }),
  );
}
