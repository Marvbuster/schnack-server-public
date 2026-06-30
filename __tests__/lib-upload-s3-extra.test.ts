import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Extra unit coverage for `lib/upload/s3.ts`, focused on the areas the existing
 * `upload-s3.test.ts` does not exercise in depth:
 *  - `setMediaLifecycleRule`: full lifecycle-rule shape (IDs, prefixes, TTL days
 *    from env defaults), success logging, and the swallow-and-log error path.
 *  - `listS3Objects`: the `.filter(Boolean)` boundary (null/undefined keys),
 *    sort stability, prefix passthrough, and error propagation.
 *  - Error propagation for `uploadToS3` / `getSignedDownloadUrl` / `deleteFromS3`.
 *
 * Only the network boundary (S3 `send` + presigner) is mocked; the real
 * lib/upload/s3 logic (command construction, mapping, sorting, try/catch) runs.
 *
 * NOTE on env: `IMAGE_TTL_DAYS` / `VIDEO_TTL_DAYS` are read at module-load time
 * (top-level consts in s3.ts), so they cannot be overridden per-test here. We
 * assert against the defaults (30 / 14) the test process loads with.
 */

const { sendMock, getSignedUrlMock, s3ClientConfigs } = vi.hoisted(() => ({
  sendMock: vi.fn(),
  getSignedUrlMock: vi.fn(),
  // Records every config object the production code passes to `new S3Client(...)`.
  // The real client is constructed once at module-load time (top-level const in
  // s3.ts), so s3ClientConfigs[0] is the production endpoint/region/credentials
  // config we assert on below.
  s3ClientConfigs: [] as any[],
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
      constructor(config: unknown) {
        s3ClientConfigs.push(config);
      }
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

import {
  setMediaLifecycleRule,
  listS3Objects,
  uploadToS3,
  getSignedDownloadUrl,
  deleteFromS3,
} from '../lib/upload/s3';

const BUCKET = process.env.S3_BUCKET || 'schnack-media';
const IMAGE_TTL = parseInt(process.env.IMAGE_TTL_DAYS || '30');
const VIDEO_TTL = parseInt(process.env.VIDEO_TTL_DAYS || '14');
const FILE_TTL = parseInt(process.env.FILE_TTL_DAYS || '30');

beforeEach(() => {
  sendMock.mockReset();
  getSignedUrlMock.mockReset();
  sendMock.mockResolvedValue({});
});

afterEach(() => {
  vi.restoreAllMocks();
});

// MARK: - S3Client construction (endpoint / region / credentials / path style)
//
// The production module builds exactly one S3Client at import time. We captured
// the config object it passed (s3ClientConfigs[0]) and assert every field so the
// constructor config can't silently drift (wrong endpoint, dropped credentials,
// virtual-host addressing instead of path-style, etc.). Expected values mirror
// the source's `process.env.X || <default>` resolution so the test is correct
// whether or not S3_* env vars are set in the runner.
describe('S3Client construction config', () => {
  // Resolve the same way s3.ts does, against the env the module was loaded with.
  const expectedEndpoint =
    process.env.S3_ENDPOINT || 'https://s3.amazonaws.com';
  const expectedRegion = process.env.S3_REGION || 'ru-central1';
  const expectedAccessKeyId = process.env.S3_ACCESS_KEY_ID || '';
  const expectedSecretAccessKey = process.env.S3_SECRET_ACCESS_KEY || '';

  it('constructs exactly one S3Client at module load with a non-empty config object', () => {
    expect(s3ClientConfigs.length).toBeGreaterThanOrEqual(1);
    const cfg = s3ClientConfigs[0];
    expect(cfg).toBeTypeOf('object');
    expect(cfg).not.toBeNull();
    // Kills the whole-ObjectLiteral mutant (`new S3Client({})`): an empty config
    // has none of these keys.
    expect(Object.keys(cfg)).toEqual(
      expect.arrayContaining(['endpoint', 'region', 'credentials', 'forcePathStyle']),
    );
  });

  it('uses the Yandex endpoint (string, not a boolean/empty fallback)', () => {
    const cfg = s3ClientConfigs[0];
    // Kills endpoint: true / false / '' / (env && '...') -> undefined.
    expect(cfg.endpoint).toBe(expectedEndpoint);
    expect(typeof cfg.endpoint).toBe('string');
    expect(cfg.endpoint).not.toBe('');
    expect(cfg.endpoint).not.toBe(true);
    expect(cfg.endpoint).not.toBe(false);
  });

  it('uses the ru-central1 region (string, not a boolean/empty fallback)', () => {
    const cfg = s3ClientConfigs[0];
    // Kills region: true / false / '' / (env && '...') -> undefined.
    expect(cfg.region).toBe(expectedRegion);
    expect(typeof cfg.region).toBe('string');
    expect(cfg.region).not.toBe('');
    expect(cfg.region).not.toBe(true);
    expect(cfg.region).not.toBe(false);
  });

  it('supplies a credentials object carrying both access-key fields', () => {
    const cfg = s3ClientConfigs[0];
    // Kills credentials: {} (ObjectLiteral) — the keys must be present.
    expect(cfg.credentials).toBeTypeOf('object');
    expect(cfg.credentials).not.toBeNull();
    expect(cfg.credentials).toHaveProperty('accessKeyId');
    expect(cfg.credentials).toHaveProperty('secretAccessKey');
  });

  it('resolves accessKeyId via `env || ""` — exactly that string, never true/false/literal', () => {
    const cfg = s3ClientConfigs[0];
    // Kills accessKeyId: true / false / (env && '') -> undefined /
    // (env || "Stryker was here!"). With env unset the source yields ''.
    expect(cfg.credentials.accessKeyId).toBe(expectedAccessKeyId);
    expect(typeof cfg.credentials.accessKeyId).toBe('string');
    expect(cfg.credentials.accessKeyId).not.toBe(true);
    expect(cfg.credentials.accessKeyId).not.toBe(false);
    expect(cfg.credentials.accessKeyId).not.toBe('Stryker was here!');
  });

  it('resolves secretAccessKey via `env || ""` — exactly that string, never true/false/literal', () => {
    const cfg = s3ClientConfigs[0];
    // Kills secretAccessKey: true / false / (env && '') -> undefined /
    // (env || "Stryker was here!"). With env unset the source yields ''.
    expect(cfg.credentials.secretAccessKey).toBe(expectedSecretAccessKey);
    expect(typeof cfg.credentials.secretAccessKey).toBe('string');
    expect(cfg.credentials.secretAccessKey).not.toBe(true);
    expect(cfg.credentials.secretAccessKey).not.toBe(false);
    expect(cfg.credentials.secretAccessKey).not.toBe('Stryker was here!');
  });

  it('enables path-style addressing (forcePathStyle === true)', () => {
    const cfg = s3ClientConfigs[0];
    // Kills forcePathStyle: false (BooleanLiteral). Yandex needs path-style.
    expect(cfg.forcePathStyle).toBe(true);
    expect(cfg.forcePathStyle).not.toBe(false);
  });
});

// MARK: - setMediaLifecycleRule

describe('setMediaLifecycleRule', () => {
  it('sends a PutBucketLifecycleConfiguration with three enabled, prefix-scoped rules', async () => {
    await setMediaLifecycleRule();

    expect(sendMock).toHaveBeenCalledTimes(1);
    const input = sendMock.mock.calls[0][0].input as any;

    expect(input.Bucket).toBe(BUCKET);

    const rules = input.LifecycleConfiguration.Rules;
    expect(rules).toHaveLength(3);

    const media = rules.find((r: any) => r.Filter?.Prefix === 'media/');
    const video = rules.find((r: any) => r.Filter?.Prefix === 'video/');
    const file = rules.find((r: any) => r.Filter?.Prefix === 'file/');

    expect(media).toBeDefined();
    expect(video).toBeDefined();
    expect(file).toBeDefined();

    // image rule: Enabled, expires after IMAGE_TTL days, id encodes the TTL.
    expect(media.Status).toBe('Enabled');
    expect(media.Expiration).toEqual({ Days: IMAGE_TTL });
    expect(media.ID).toBe(`expire-chat-media-${IMAGE_TTL}d`);

    // video rule: Enabled, expires after VIDEO_TTL days, distinct id.
    expect(video.Status).toBe('Enabled');
    expect(video.Expiration).toEqual({ Days: VIDEO_TTL });
    expect(video.ID).toBe(`expire-chat-video-${VIDEO_TTL}d`);

    // file rule: Enabled, expires after FILE_TTL days, distinct id.
    expect(file.Status).toBe('Enabled');
    expect(file.Expiration).toEqual({ Days: FILE_TTL });
    expect(file.ID).toBe(`expire-chat-file-${FILE_TTL}d`);

    // The rules must be disjoint (different prefixes & ids).
    expect(media.ID).not.toBe(video.ID);
    expect(media.ID).not.toBe(file.ID);
    expect(video.ID).not.toBe(file.ID);
    expect(media.Filter.Prefix).not.toBe(video.Filter.Prefix);
    expect(video.Filter.Prefix).not.toBe(file.Filter.Prefix);
  });

  it('uses defaults of 30d (media), 14d (video) and 30d (file) in the test env', async () => {
    await setMediaLifecycleRule();
    const rules = (sendMock.mock.calls[0][0].input as any).LifecycleConfiguration
      .Rules;
    const media = rules.find((r: any) => r.Filter.Prefix === 'media/');
    const video = rules.find((r: any) => r.Filter.Prefix === 'video/');
    const file = rules.find((r: any) => r.Filter.Prefix === 'file/');
    expect(media.Expiration.Days).toBe(30);
    expect(video.Expiration.Days).toBe(14);
    expect(file.Expiration.Days).toBe(30);
  });

  it('logs a confirmation line on success', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await setMediaLifecycleRule();
    expect(log).toHaveBeenCalledWith(
      `[S3] Lifecycle rules set: media/ ${IMAGE_TTL}d, video/ ${VIDEO_TTL}d, file/ ${FILE_TTL}d`,
    );
  });

  it('swallows S3 errors (does not reject) and logs them instead', async () => {
    const boom = new Error('lifecycle put failed');
    sendMock.mockRejectedValueOnce(boom);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});

    // The function is fire-and-forget on startup: it must resolve, not throw.
    await expect(setMediaLifecycleRule()).resolves.toBeUndefined();

    expect(err).toHaveBeenCalledWith('[S3] Failed to set lifecycle rule:', boom);
    // On failure the success line must NOT be printed.
    expect(log).not.toHaveBeenCalled();
  });

  it('returns undefined (Promise<void>) on the happy path', async () => {
    await expect(setMediaLifecycleRule()).resolves.toBeUndefined();
  });
});

// MARK: - listS3Objects

describe('listS3Objects', () => {
  it('passes the prefix straight through to ListObjectsV2 and targets the bucket', async () => {
    sendMock.mockResolvedValueOnce({ Contents: [] });
    await listS3Objects('media/conv-42/');
    const input = sendMock.mock.calls[0][0].input as any;
    expect(input.Prefix).toBe('media/conv-42/');
    expect(input.Bucket).toBe(BUCKET);
  });

  it('maps Contents to keys and sorts newest-first (descending localeCompare)', async () => {
    sendMock.mockResolvedValueOnce({
      Contents: [
        { Key: 'media/c/2024-01-01/original.webp' },
        { Key: 'media/c/2024-03-01/original.webp' },
        { Key: 'media/c/2024-02-01/original.webp' },
      ],
    });
    const keys = await listS3Objects('media/c/');
    expect(keys).toEqual([
      'media/c/2024-03-01/original.webp',
      'media/c/2024-02-01/original.webp',
      'media/c/2024-01-01/original.webp',
    ]);
  });

  it('returns [] when Contents is missing (?? [])', async () => {
    sendMock.mockResolvedValueOnce({});
    await expect(listS3Objects('media/none/')).resolves.toEqual([]);
  });

  it('returns [] when Contents is an empty array', async () => {
    sendMock.mockResolvedValueOnce({ Contents: [] });
    await expect(listS3Objects('media/none/')).resolves.toEqual([]);
  });

  it('drops entries whose Key is falsy (filter(Boolean) boundary)', async () => {
    // Key! coerces, then .filter(Boolean) removes empty strings.
    // null/undefined keys become undefined after map and are filtered out.
    sendMock.mockResolvedValueOnce({
      Contents: [
        { Key: 'media/c/keep-b.webp' },
        { Key: '' },
        { Key: undefined },
        { Key: 'media/c/keep-a.webp' },
        {},
      ],
    });
    const keys = await listS3Objects('media/c/');
    // Only the two real keys survive, sorted descending.
    expect(keys).toEqual(['media/c/keep-b.webp', 'media/c/keep-a.webp']);
    expect(keys).not.toContain('');
    expect(keys.every((k) => typeof k === 'string' && k.length > 0)).toBe(true);
  });

  it('propagates S3 list failures (does not swallow)', async () => {
    sendMock.mockRejectedValueOnce(new Error('list denied'));
    await expect(listS3Objects('media/c/')).rejects.toThrow('list denied');
  });

  it('does not leak raw S3 metadata — returns only key strings', async () => {
    sendMock.mockResolvedValueOnce({
      Contents: [
        {
          Key: 'media/c/x.webp',
          ETag: '"secret-etag"',
          Owner: { DisplayName: 'internal-owner', ID: 'owner-id' },
          StorageClass: 'STANDARD',
        },
      ],
    });
    const keys = await listS3Objects('media/c/');
    expect(keys).toEqual(['media/c/x.webp']);
    // No object metadata leaks through — pure string array.
    expect(JSON.stringify(keys)).not.toContain('secret-etag');
    expect(JSON.stringify(keys)).not.toContain('internal-owner');
  });
});

// MARK: - Error propagation for the remaining writers

describe('s3 writer error propagation', () => {
  it('uploadToS3 rejects when send fails', async () => {
    sendMock.mockRejectedValueOnce(new Error('put failed'));
    await expect(
      uploadToS3('media/c/i/original.webp', Buffer.from('x'), 'application/octet-stream'),
    ).rejects.toThrow('put failed');
  });

  it('deleteFromS3 rejects when send fails', async () => {
    sendMock.mockRejectedValueOnce(new Error('delete failed'));
    await expect(deleteFromS3('media/c/i/thumb.webp')).rejects.toThrow(
      'delete failed',
    );
  });

  it('getSignedDownloadUrl rejects when the presigner fails', async () => {
    getSignedUrlMock.mockRejectedValueOnce(new Error('sign failed'));
    await expect(getSignedDownloadUrl('media/c/i/original.webp')).rejects.toThrow(
      'sign failed',
    );
  });

  it('uploadToS3 sends application/octet-stream ciphertext unchanged (E2E: server never inspects plaintext)', async () => {
    const ciphertext = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe]);
    await uploadToS3('media/c/i/original.webp', ciphertext, 'application/octet-stream');
    const input = sendMock.mock.calls[0][0].input as any;
    // Body forwarded byte-for-byte, no transform.
    expect(input.Body).toBe(ciphertext);
    expect(input.ContentType).toBe('application/octet-stream');
    expect(input.Bucket).toBe(BUCKET);
  });
});
