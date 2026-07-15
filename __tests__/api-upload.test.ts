import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRequest, authHeader } from './helpers/request';

/**
 * Pure UNIT tests for the media upload routes.
 *
 * Boundaries mocked (no real server / DB / S3 / sharp / fetch):
 *  - `@/lib/prisma`            → membership lookup (conversationParticipant)
 *  - `@/lib/upload/image`      → `processImageUpload` (image route delegates here)
 *  - `@/lib/upload/s3`         → `uploadToS3` + key builders (video route uses these)
 *  - `uuid`                    → deterministic `videoId`
 *
 * The real `@/lib/auth` (JWT) and `@/lib/route-utils` (error shaper) run.
 *
 * Verified contract (read from app/api/upload/{image,video}/route.ts):
 *  - Auth: Bearer JWT → 401 `Unauthorized` when missing/invalid.
 *  - 400 when `conversationId` (image) / `file`+`conversationId` (video) missing.
 *  - 403 `Kein Zugriff` when not a participant OR `leftAt` set.
 *  - 413 size guard (image `Datei zu groß`, video `Video zu groß`).
 *  - Image: NO MIME check (encrypted blobs). Video: `video/` MIME guard +
 *    duration guard (max 180s → 3 Minuten).
 *  - Tenant scope: membership keyed by {conversationId, auth.userId} — the user
 *    id comes from the JWT, never from the body → IDOR-safe.
 *  - Response leaks no secrets/plaintext (E2E: server stores opaque blobs).
 */

// --- Hoisted mock fns (created before module-level imports execute) ---------
const {
  participantFindUnique,
  processImageUploadMock,
  uploadToS3Mock,
  buildVideoS3KeyMock,
  uuidMock,
} = vi.hoisted(() => ({
  participantFindUnique: vi.fn(),
  processImageUploadMock: vi.fn(),
  uploadToS3Mock: vi.fn(),
  buildVideoS3KeyMock: vi.fn(),
  uuidMock: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({
  prisma: {
    conversationParticipant: {
      findUnique: participantFindUnique,
    },
  },
}));

vi.mock('@/lib/upload/image', () => ({
  processImageUpload: processImageUploadMock,
}));

vi.mock('@/lib/upload/s3', () => ({
  uploadToS3: uploadToS3Mock,
  buildVideoS3Key: buildVideoS3KeyMock,
}));

vi.mock('uuid', () => ({
  v4: uuidMock,
}));

// The routes read MAX_SIZE from env at module-load time
// (`const MAX_SIZE = parseInt(process.env.MAX_FILE_SIZE || '...')`). The size
// guard uses the *actual* parsed File.size (which survives multipart round-trip,
// unlike a faked `size` property), so we shrink the limits via hoisted env
// assignment to tiny values — that lets a few-byte blob trip the 413 path
// without allocating real 50/100 MB buffers. The asserted error text is
// recomputed from these same constants (see `imageMaxMb`/`videoMaxMb`) so the
// messages stay in lock-step with the limits.
const { IMAGE_MAX, VIDEO_MAX } = vi.hoisted(() => {
  const IMAGE_MAX = 64; // bytes
  const VIDEO_MAX = 128; // bytes
  process.env.MAX_FILE_SIZE = String(IMAGE_MAX);
  process.env.MAX_VIDEO_SIZE = String(VIDEO_MAX);
  return { IMAGE_MAX, VIDEO_MAX };
});

// Mirror of the route's own message arithmetic: `Math.round(MAX / 1024 / 1024)`.
const imageMaxMb = Math.round(IMAGE_MAX / 1024 / 1024); // → 0
const videoMaxMb = Math.round(VIDEO_MAX / 1024 / 1024); // → 0

import { POST as imagePOST } from '@/app/api/upload/image/route';
import { POST as videoPOST } from '@/app/api/upload/video/route';

// --- Fixtures ---------------------------------------------------------------

const USER_ID = 'user-robin';
const OTHER_USER = 'user-mallory';
const CONV_ID = 'conv-123';
const FIXED_UUID = 'fixed-uuid-0000';

/** A participant present in the conversation (not left). */
const ACTIVE_PARTICIPANT = {
  conversationId: CONV_ID,
  userId: USER_ID,
  leftAt: null,
};

/** Build a multipart NextRequest authenticated as `userId`. */
function uploadRequest(
  url: string,
  fd: FormData,
  userId: string | null = USER_ID,
) {
  return makeRequest(url, {
    method: 'POST',
    body: fd,
    headers: userId ? authHeader(userId) : {},
  });
}

/** Build a File from raw bytes (encrypted blob ≈ random bytes). */
function fileOf(
  bytes: number | Uint8Array,
  name: string,
  type: string,
): File {
  const data =
    typeof bytes === 'number' ? new Uint8Array(bytes) : bytes;
  return new File([data.buffer as ArrayBuffer], name, { type });
}

beforeEach(() => {
  vi.clearAllMocks();
  participantFindUnique.mockResolvedValue(ACTIVE_PARTICIPANT);
  uuidMock.mockReturnValue(FIXED_UUID);
  uploadToS3Mock.mockResolvedValue(undefined);
  buildVideoS3KeyMock.mockImplementation(
    (conv: string, id: string, variant: string) =>
      `video/${conv}/${id}/${variant}.${variant === 'original' ? 'mp4' : 'jpg'}`,
  );
  processImageUploadMock.mockResolvedValue({
    imageId: FIXED_UUID,
    width: 0,
    height: 0,
    size: 42,
    mimeType: 'application/octet-stream',
  });
});

// ===========================================================================
// IMAGE: POST /api/upload/image
// ===========================================================================

describe('POST /api/upload/image', () => {
  // --- Auth -----------------------------------------------------------------

  it('401 Unauthorized when no Bearer token', async () => {
    const fd = new FormData();
    fd.append('conversationId', CONV_ID);
    fd.append('file', fileOf(10, 'a.bin', 'application/octet-stream'));

    const res = await imagePOST(uploadRequest('/api/upload/image', fd, null));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Nicht autorisiert', code: 'AUTH_UNAUTHORIZED' });
    // Short-circuit: membership never queried.
    expect(participantFindUnique).not.toHaveBeenCalled();
  });

  it('401 Unauthorized when token invalid', async () => {
    const fd = new FormData();
    fd.append('conversationId', CONV_ID);
    fd.append('file', fileOf(10, 'a.bin', 'application/octet-stream'));

    const req = makeRequest('/api/upload/image', {
      method: 'POST',
      body: fd,
      headers: { Authorization: 'Bearer not.a.jwt' },
    });
    const res = await imagePOST(req);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Nicht autorisiert', code: 'AUTH_UNAUTHORIZED' });
  });

  // --- Validation -----------------------------------------------------------

  it('400 when conversationId missing', async () => {
    const fd = new FormData();
    fd.append('file', fileOf(10, 'a.bin', 'application/octet-stream'));

    const res = await imagePOST(uploadRequest('/api/upload/image', fd));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'conversationId erforderlich',
      code: 'MEDIA_CONVERSATION_ID_REQUIRED',
    });
    expect(processImageUploadMock).not.toHaveBeenCalled();
  });

  it('400 when no file field present', async () => {
    const fd = new FormData();
    fd.append('conversationId', CONV_ID);

    const res = await imagePOST(uploadRequest('/api/upload/image', fd));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'Mindestens eine Datei erforderlich',
      code: 'MEDIA_NO_FILES',
    });
  });

  it('400 when more than 10 files (MAX_FILES boundary)', async () => {
    const fd = new FormData();
    fd.append('conversationId', CONV_ID);
    for (let i = 0; i < 11; i++) {
      fd.append('file', fileOf(5, `f${i}.bin`, 'application/octet-stream'));
    }

    const res = await imagePOST(uploadRequest('/api/upload/image', fd));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'Maximal 10 Dateien',
      code: 'MEDIA_TOO_MANY_FILES',
    });
    expect(processImageUploadMock).not.toHaveBeenCalled();
  });

  it('exactly 10 files is allowed (boundary, not > MAX_FILES)', async () => {
    const fd = new FormData();
    fd.append('conversationId', CONV_ID);
    for (let i = 0; i < 10; i++) {
      fd.append('file', fileOf(5, `f${i}.bin`, 'application/octet-stream'));
    }

    const res = await imagePOST(uploadRequest('/api/upload/image', fd));
    expect(res.status).toBe(200);
    expect(processImageUploadMock).toHaveBeenCalledTimes(10);
  });

  // --- Membership / tenant scope -------------------------------------------

  it('403 Kein Zugriff when user is not a participant', async () => {
    participantFindUnique.mockResolvedValue(null);
    const fd = new FormData();
    fd.append('conversationId', CONV_ID);
    fd.append('file', fileOf(10, 'a.bin', 'application/octet-stream'));

    const res = await imagePOST(uploadRequest('/api/upload/image', fd));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Kein Zugriff', code: 'MEDIA_ACCESS_DENIED' });
    expect(processImageUploadMock).not.toHaveBeenCalled();
  });

  it('403 Kein Zugriff when participant has left (leftAt set)', async () => {
    participantFindUnique.mockResolvedValue({
      ...ACTIVE_PARTICIPANT,
      leftAt: new Date(),
    });
    const fd = new FormData();
    fd.append('conversationId', CONV_ID);
    fd.append('file', fileOf(10, 'a.bin', 'application/octet-stream'));

    const res = await imagePOST(uploadRequest('/api/upload/image', fd));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Kein Zugriff', code: 'MEDIA_ACCESS_DENIED' });
  });

  it('membership is keyed by JWT userId, NOT a body value (IDOR-safe)', async () => {
    // Even if the request authenticates as USER_ID, the where-clause userId
    // must be the token subject — never something attacker-controllable.
    const fd = new FormData();
    fd.append('conversationId', CONV_ID);
    fd.append('userId', OTHER_USER); // attacker tries to inject
    fd.append('file', fileOf(10, 'a.bin', 'application/octet-stream'));

    await imagePOST(uploadRequest('/api/upload/image', fd, USER_ID));

    expect(participantFindUnique).toHaveBeenCalledWith({
      where: {
        conversationId_userId: { conversationId: CONV_ID, userId: USER_ID },
      },
    });
  });

  // --- Size guard -----------------------------------------------------------

  it('413 when a file exceeds MAX_SIZE', async () => {
    // Real bytes: File.size is read from the multipart-parsed blob, so a faked
    // `size` property would not survive — use IMAGE_MAX+1 actual bytes.
    const big = fileOf(IMAGE_MAX + 1, 'big.bin', 'application/octet-stream');
    const fd = new FormData();
    fd.append('conversationId', CONV_ID);
    fd.append('file', big);

    const res = await imagePOST(uploadRequest('/api/upload/image', fd));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({
      error: `Datei zu groß (max ${imageMaxMb}MB)`,
      code: 'MEDIA_FILE_TOO_LARGE',
    });
    expect(processImageUploadMock).not.toHaveBeenCalled();
  });

  it('accepts a file exactly at MAX_SIZE (boundary, not > )', async () => {
    const atLimit = fileOf(IMAGE_MAX, 'edge.bin', 'application/octet-stream');
    const fd = new FormData();
    fd.append('conversationId', CONV_ID);
    fd.append('file', atLimit);

    const res = await imagePOST(uploadRequest('/api/upload/image', fd));
    expect(res.status).toBe(200);
  });

  // --- Happy path + E2E semantics ------------------------------------------

  it('200 single file → unwrapped result object (E2E: opaque mimeType)', async () => {
    const fd = new FormData();
    fd.append('conversationId', CONV_ID);
    fd.append('file', fileOf(new Uint8Array([1, 2, 3]), 'enc.bin', 'application/octet-stream'));

    const res = await imagePOST(uploadRequest('/api/upload/image', fd));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      data: {
        imageId: FIXED_UUID,
        width: 0,
        height: 0,
        size: 42,
        mimeType: 'application/octet-stream',
      },
    });
    expect(processImageUploadMock).toHaveBeenCalledTimes(1);
  });

  it('NO MIME-type check — a non-image type is still accepted (encrypted blob)', async () => {
    const fd = new FormData();
    fd.append('conversationId', CONV_ID);
    // Deliberately a bogus content-type: image route must not reject on MIME.
    fd.append('file', fileOf(10, 'enc.dat', 'application/x-not-an-image'));

    const res = await imagePOST(uploadRequest('/api/upload/image', fd));
    expect(res.status).toBe(200);
    expect(processImageUploadMock).toHaveBeenCalledTimes(1);
  });

  it('200 multiple files → array result; thumbnail+dimensions forwarded', async () => {
    const fd = new FormData();
    fd.append('conversationId', CONV_ID);
    fd.append('file', fileOf(10, 'a.bin', 'application/octet-stream'));
    fd.append('file', fileOf(10, 'b.bin', 'application/octet-stream'));
    fd.append('thumbnail', fileOf(4, 'thumb.bin', 'application/octet-stream'));
    fd.append('width', '640');
    fd.append('height', '480');

    const res = await imagePOST(uploadRequest('/api/upload/image', fd));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(Array.isArray(json.data)).toBe(true);
    expect(json.data).toHaveLength(2);

    // metadata + thumbnail buffer forwarded to processImageUpload.
    expect(processImageUploadMock).toHaveBeenCalledTimes(2);
    const callArgs = processImageUploadMock.mock.calls[0];
    expect(callArgs[1]).toBe(CONV_ID); // conversationId
    expect(Buffer.isBuffer(callArgs[2])).toBe(true); // thumbnailBuffer present
    expect(callArgs[3]).toEqual({ width: 640, height: 480 });
  });

  it('width/height omitted → undefined metadata forwarded', async () => {
    const fd = new FormData();
    fd.append('conversationId', CONV_ID);
    fd.append('file', fileOf(10, 'a.bin', 'application/octet-stream'));

    await imagePOST(uploadRequest('/api/upload/image', fd));
    const callArgs = processImageUploadMock.mock.calls[0];
    expect(callArgs[2]).toBeUndefined(); // no thumbnail
    expect(callArgs[3]).toEqual({ width: undefined, height: undefined });
  });

  // --- Error masking --------------------------------------------------------

  it('500 with generic message when processImageUpload throws (no leak)', async () => {
    processImageUploadMock.mockRejectedValue(
      new Error('S3 secretAccessKey=topsecret leaked internals'),
    );
    const fd = new FormData();
    fd.append('conversationId', CONV_ID);
    fd.append('file', fileOf(10, 'a.bin', 'application/octet-stream'));

    const res = await imagePOST(uploadRequest('/api/upload/image', fd));
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json).toEqual({ error: 'Ein Fehler ist aufgetreten', code: 'SRV_INTERNAL' });
    // Internal error detail must not leak to the client.
    expect(JSON.stringify(json)).not.toContain('topsecret');
    expect(JSON.stringify(json)).not.toContain('secretAccessKey');
  });
});

// ===========================================================================
// VIDEO: POST /api/upload/video
// ===========================================================================

describe('POST /api/upload/video', () => {
  function videoFd(opts: {
    file?: File | null;
    conversationId?: string | null;
    thumbnail?: File | null;
    duration?: string;
    width?: string;
    height?: string;
  } = {}) {
    const fd = new FormData();
    const file =
      opts.file === undefined
        ? fileOf(new Uint8Array([9, 8, 7]), 'clip.mp4', 'video/mp4')
        : opts.file;
    if (file) fd.append('file', file);
    const conv =
      opts.conversationId === undefined ? CONV_ID : opts.conversationId;
    if (conv) fd.append('conversationId', conv);
    if (opts.thumbnail) fd.append('thumbnail', opts.thumbnail);
    if (opts.duration !== undefined) fd.append('duration', opts.duration);
    if (opts.width !== undefined) fd.append('width', opts.width);
    if (opts.height !== undefined) fd.append('height', opts.height);
    return fd;
  }

  // --- Auth -----------------------------------------------------------------

  it('401 Unauthorized when no Bearer token', async () => {
    const res = await videoPOST(
      uploadRequest('/api/upload/video', videoFd(), null),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Nicht autorisiert', code: 'AUTH_UNAUTHORIZED' });
    expect(participantFindUnique).not.toHaveBeenCalled();
  });

  // --- Validation -----------------------------------------------------------

  it('400 when file missing', async () => {
    const res = await videoPOST(
      uploadRequest('/api/upload/video', videoFd({ file: null })),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'file und conversationId erforderlich',
      code: 'MEDIA_VIDEO_INVALID_REQUEST',
    });
  });

  it('400 when conversationId missing', async () => {
    const res = await videoPOST(
      uploadRequest('/api/upload/video', videoFd({ conversationId: null })),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'file und conversationId erforderlich',
      code: 'MEDIA_VIDEO_INVALID_REQUEST',
    });
  });

  // --- Membership -----------------------------------------------------------

  it('403 Kein Zugriff when not a participant', async () => {
    participantFindUnique.mockResolvedValue(null);
    const res = await videoPOST(uploadRequest('/api/upload/video', videoFd()));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Kein Zugriff', code: 'MEDIA_ACCESS_DENIED' });
    expect(uploadToS3Mock).not.toHaveBeenCalled();
  });

  it('403 Kein Zugriff when participant left (leftAt set)', async () => {
    participantFindUnique.mockResolvedValue({
      ...ACTIVE_PARTICIPANT,
      leftAt: new Date(),
    });
    const res = await videoPOST(uploadRequest('/api/upload/video', videoFd()));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Kein Zugriff', code: 'MEDIA_ACCESS_DENIED' });
  });

  it('membership keyed by JWT userId, not body (IDOR-safe)', async () => {
    const fd = videoFd();
    fd.append('userId', OTHER_USER);
    await videoPOST(uploadRequest('/api/upload/video', fd, USER_ID));
    expect(participantFindUnique).toHaveBeenCalledWith({
      where: {
        conversationId_userId: { conversationId: CONV_ID, userId: USER_ID },
      },
    });
  });

  // --- Size guard -----------------------------------------------------------

  it('413 when file exceeds MAX_SIZE (size guard precedes MIME guard)', async () => {
    const big = fileOf(VIDEO_MAX + 1, 'big.mp4', 'video/mp4');
    const res = await videoPOST(
      uploadRequest('/api/upload/video', videoFd({ file: big })),
    );
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({
      error: `Video zu groß (max ${videoMaxMb}MB)`,
      code: 'MEDIA_VIDEO_TOO_LARGE',
    });
    expect(uploadToS3Mock).not.toHaveBeenCalled();
  });

  // --- MIME guard -----------------------------------------------------------

  it('400 Nur Videodateien erlaubt when not a video/* type', async () => {
    const res = await videoPOST(
      uploadRequest('/api/upload/video', videoFd({
        file: fileOf(10, 'enc.bin', 'application/octet-stream'),
      })),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'Nur Videodateien erlaubt',
      code: 'MEDIA_INVALID_VIDEO_TYPE',
    });
    expect(uploadToS3Mock).not.toHaveBeenCalled();
  });

  // --- Duration guard -------------------------------------------------------

  it('400 when duration exceeds MAX_DURATION (> 180s → "3 Minuten")', async () => {
    const res = await videoPOST(
      uploadRequest('/api/upload/video', videoFd({ duration: '181' })),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'Video zu lang (max 3 Minuten)',
      code: 'MEDIA_VIDEO_TOO_LONG',
    });
    expect(uploadToS3Mock).not.toHaveBeenCalled();
  });

  it('exactly 180s duration is allowed (boundary, not > )', async () => {
    const res = await videoPOST(
      uploadRequest('/api/upload/video', videoFd({ duration: '180' })),
    );
    expect(res.status).toBe(200);
  });

  // --- Happy path -----------------------------------------------------------

  it('200 uploads original only when no thumbnail; deterministic videoId', async () => {
    const res = await videoPOST(
      uploadRequest('/api/upload/video', videoFd({
        duration: '12',
        width: '1280',
        height: '720',
      })),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      data: {
        videoId: FIXED_UUID,
        width: 1280,
        height: 720,
        duration: 12,
        size: 3, // bytes of [9,8,7]
        mimeType: 'video/mp4',
      },
    });
    // Only the original variant uploaded.
    expect(uploadToS3Mock).toHaveBeenCalledTimes(1);
    expect(buildVideoS3KeyMock).toHaveBeenCalledWith(CONV_ID, FIXED_UUID, 'original');
    // S3 key for original is built; original content type passed through.
    expect(uploadToS3Mock.mock.calls[0][0]).toBe(
      `video/${CONV_ID}/${FIXED_UUID}/original.mp4`,
    );
    expect(uploadToS3Mock.mock.calls[0][2]).toBe('video/mp4');
  });

  it('200 uploads original + thumbnail when an image/* thumbnail is provided', async () => {
    const res = await videoPOST(
      uploadRequest('/api/upload/video', videoFd({
        thumbnail: fileOf(4, 'thumb.jpg', 'image/jpeg'),
        duration: '5',
      })),
    );
    expect(res.status).toBe(200);
    expect(uploadToS3Mock).toHaveBeenCalledTimes(2);
    expect(buildVideoS3KeyMock).toHaveBeenCalledWith(CONV_ID, FIXED_UUID, 'thumb');
    // Thumbnail content type forwarded.
    const thumbCall = uploadToS3Mock.mock.calls.find((c) =>
      String(c[0]).endsWith('thumb.jpg'),
    );
    expect(thumbCall?.[2]).toBe('image/jpeg');
  });

  it('non-image thumbnail is ignored (only original uploaded)', async () => {
    const res = await videoPOST(
      uploadRequest('/api/upload/video', videoFd({
        thumbnail: fileOf(4, 'thumb.bin', 'application/octet-stream'),
        duration: '5',
      })),
    );
    expect(res.status).toBe(200);
    expect(uploadToS3Mock).toHaveBeenCalledTimes(1);
  });

  it('omitted width/height/duration default to 0', async () => {
    const res = await videoPOST(uploadRequest('/api/upload/video', videoFd()));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.width).toBe(0);
    expect(json.data.height).toBe(0);
    expect(json.data.duration).toBe(0);
  });

  // --- E2E / no-leak --------------------------------------------------------

  it('response carries only opaque metadata — no plaintext/secret fields', async () => {
    const res = await videoPOST(uploadRequest('/api/upload/video', videoFd()));
    const json = await res.json();
    const keys = Object.keys(json.data).sort();
    expect(keys).toEqual(
      ['duration', 'height', 'mimeType', 'size', 'videoId', 'width'].sort(),
    );
    const blob = JSON.stringify(json);
    expect(blob).not.toMatch(/password|passwordHash|privateKey|secret/i);
  });

  // --- Error masking --------------------------------------------------------

  it('500 generic message when S3 upload throws (no internal leak)', async () => {
    uploadToS3Mock.mockRejectedValue(
      new Error('AccessDenied secretAccessKey=topsecret'),
    );
    const res = await videoPOST(
      uploadRequest('/api/upload/video', videoFd({ duration: '5' })),
    );
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json).toEqual({ error: 'Ein Fehler ist aufgetreten', code: 'SRV_INTERNAL' });
    expect(JSON.stringify(json)).not.toContain('topsecret');
  });
});
