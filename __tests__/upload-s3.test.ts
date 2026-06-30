import { describe, it, expect, vi, beforeEach } from 'vitest';

// --- AWS SDK mocks ---------------------------------------------------------
// We mock only the network boundary (the S3 client's `send` + presigner), so
// the real lib/upload logic (key building, command construction, result
// mapping, sorting) still executes and is what we actually assert on.

// vi.mock factories are hoisted above top-level consts, and the S3Client is
// instantiated at module-load time inside lib/upload/s3.ts. So the mock fns
// must be created via vi.hoisted to exist before that import runs.
const { sendMock, getSignedUrlMock, sharpMock } = vi.hoisted(() => ({
  sendMock: vi.fn(),
  getSignedUrlMock: vi.fn(),
  sharpMock: vi.fn(),
}));

vi.mock('@aws-sdk/client-s3', () => {
  class FakeCommand {
    input: unknown;
    constructor(input: unknown) {
      this.input = input;
    }
  }
  return {
    S3Client: class {
      send = sendMock;
    },
    PutObjectCommand: class extends FakeCommand {},
    GetObjectCommand: class extends FakeCommand {},
    DeleteObjectCommand: class extends FakeCommand {},
    ListObjectsV2Command: class extends FakeCommand {},
    PutBucketLifecycleConfigurationCommand: class extends FakeCommand {},
  };
});

vi.mock('@aws-sdk/s3-request-presigner', () => ({
  getSignedUrl: (...args: unknown[]) => getSignedUrlMock(...args),
}));

// sharp is only used on the legacy/cleartext branch of processImageUpload.
// The encrypted branch (the E2E path we care about) must NOT touch it; we
// assert that by spying and expecting zero calls.
vi.mock('sharp', () => ({ default: (...args: unknown[]) => sharpMock(...args) }));

import {
  buildS3Key,
  buildVideoS3Key,
  uploadToS3,
  getSignedDownloadUrl,
  listS3Objects,
  deleteFromS3,
} from '../lib/upload/s3';
import { processImageUpload } from '../lib/upload/image';

beforeEach(() => {
  sendMock.mockReset();
  getSignedUrlMock.mockReset();
  sharpMock.mockReset();
  sendMock.mockResolvedValue({});
});

describe('buildS3Key', () => {
  it('builds correct S3 key for original', () => {
    const key = buildS3Key('conv-123', 'img-456', 'original');
    expect(key).toBe('media/conv-123/img-456/original.webp');
  });

  it('builds correct S3 key for thumbnail', () => {
    const key = buildS3Key('conv-123', 'img-456', 'thumb');
    expect(key).toBe('media/conv-123/img-456/thumb.webp');
  });

  it('handles UUIDs correctly', () => {
    const convId = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
    const imgId = 'f0e1d2c3-b4a5-6789-0abc-def123456789';
    const key = buildS3Key(convId, imgId, 'original');
    expect(key).toContain(convId);
    expect(key).toContain(imgId);
    expect(key.endsWith('/original.webp')).toBe(true);
  });
});

describe('buildVideoS3Key', () => {
  it('uses video/ prefix and mp4 extension for the original', () => {
    const key = buildVideoS3Key('conv-1', 'vid-9', 'original');
    expect(key).toBe('video/conv-1/vid-9/original.mp4');
  });

  it('uses jpg extension for the thumbnail (not mp4)', () => {
    const key = buildVideoS3Key('conv-1', 'vid-9', 'thumb');
    expect(key).toBe('video/conv-1/vid-9/thumb.jpg');
  });

  it('keeps image and video namespaces disjoint', () => {
    const img = buildS3Key('c', 'x', 'original');
    const vid = buildVideoS3Key('c', 'x', 'original');
    expect(img.startsWith('media/')).toBe(true);
    expect(vid.startsWith('video/')).toBe(true);
    expect(img).not.toBe(vid);
  });
});

describe('uploadToS3', () => {
  it('issues a PutObject with the given key, body and content type', async () => {
    const body = Buffer.from('hello');
    await uploadToS3('media/c/i/original.webp', body, 'image/webp');

    expect(sendMock).toHaveBeenCalledTimes(1);
    const cmd = sendMock.mock.calls[0][0];
    expect(cmd.input).toMatchObject({
      Key: 'media/c/i/original.webp',
      Body: body,
      ContentType: 'image/webp',
    });
    // Bucket defaults to schnack-media when S3_BUCKET is unset in tests.
    expect(cmd.input.Bucket).toBe(process.env.S3_BUCKET || 'schnack-media');
  });

  it('propagates S3 failures instead of swallowing them', async () => {
    sendMock.mockRejectedValueOnce(new Error('s3 down'));
    await expect(
      uploadToS3('k', Buffer.from('x'), 'application/octet-stream'),
    ).rejects.toThrow('s3 down');
  });
});

describe('getSignedDownloadUrl', () => {
  it('returns a presigned GET url for the key', async () => {
    getSignedUrlMock.mockResolvedValueOnce('https://signed.example/obj?sig=abc');
    const url = await getSignedDownloadUrl('media/c/i/original.webp');

    expect(url).toBe('https://signed.example/obj?sig=abc');
    expect(getSignedUrlMock).toHaveBeenCalledTimes(1);
    const getCommand = getSignedUrlMock.mock.calls[0][1];
    expect(getCommand.input.Key).toBe('media/c/i/original.webp');
    const opts = getSignedUrlMock.mock.calls[0][2];
    // expiresIn comes from S3_SIGNED_URL_EXPIRY (default 3600).
    expect(opts.expiresIn).toBe(parseInt(process.env.S3_SIGNED_URL_EXPIRY || '3600'));
  });
});

describe('listS3Objects', () => {
  it('maps keys and sorts newest-first (descending)', async () => {
    sendMock.mockResolvedValueOnce({
      Contents: [
        { Key: 'media/c/a/original.webp' },
        { Key: 'media/c/c/original.webp' },
        { Key: 'media/c/b/original.webp' },
      ],
    });
    const keys = await listS3Objects('media/c/');
    expect(keys).toEqual([
      'media/c/c/original.webp',
      'media/c/b/original.webp',
      'media/c/a/original.webp',
    ]);
    expect(sendMock.mock.calls[0][0].input.Prefix).toBe('media/c/');
  });

  it('returns an empty array when the bucket has no matching objects', async () => {
    sendMock.mockResolvedValueOnce({});
    await expect(listS3Objects('media/empty/')).resolves.toEqual([]);
  });
});

describe('deleteFromS3', () => {
  it('issues a DeleteObject for the key', async () => {
    await deleteFromS3('media/c/i/thumb.webp');
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock.mock.calls[0][0].input.Key).toBe('media/c/i/thumb.webp');
  });
});

describe('processImageUpload (E2E / encrypted branch)', () => {
  it('uploads encrypted original + thumb as octet-stream without touching sharp', async () => {
    const original = Buffer.from('encrypted-original-bytes');
    const thumb = Buffer.from('encrypted-thumb');

    const result = await processImageUpload(original, 'conv-77', thumb, {
      width: 800,
      height: 600,
    });

    // No image processing on the encrypted path — server never sees plaintext.
    expect(sharpMock).not.toHaveBeenCalled();

    // Two uploads: original + thumb.
    expect(sendMock).toHaveBeenCalledTimes(2);
    const inputs = sendMock.mock.calls.map((c) => c[0].input);
    const keys = inputs.map((i) => i.Key).sort();
    expect(keys).toEqual([
      `media/conv-77/${result.imageId}/original.webp`,
      `media/conv-77/${result.imageId}/thumb.webp`,
    ]);
    inputs.forEach((i) => expect(i.ContentType).toBe('application/octet-stream'));

    // Result reports octet-stream and the real ciphertext length.
    expect(result.mimeType).toBe('application/octet-stream');
    expect(result.size).toBe(original.length);
    expect(result.width).toBe(800);
    expect(result.height).toBe(600);
    expect(result.imageId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('defaults width/height to 0 when no metadata is supplied', async () => {
    const result = await processImageUpload(
      Buffer.from('orig'),
      'conv-77',
      Buffer.from('thumb'),
    );
    expect(result.width).toBe(0);
    expect(result.height).toBe(0);
    expect(sharpMock).not.toHaveBeenCalled();
  });

  it('generates a unique imageId per call', async () => {
    const a = await processImageUpload(Buffer.from('o'), 'c', Buffer.from('t'));
    const b = await processImageUpload(Buffer.from('o'), 'c', Buffer.from('t'));
    expect(a.imageId).not.toBe(b.imageId);
  });
});
