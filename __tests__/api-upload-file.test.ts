import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeRequest, authHeader } from './helpers/request';

/**
 * Pure UNIT tests for POST /api/upload/file (generic E2E file transfer).
 *
 * Boundaries mocked (no real server / DB / S3):
 *  - `@/lib/prisma`     → membership lookup (conversationParticipant)
 *  - `@/lib/upload/s3`  → `uploadToS3` + `buildFileS3Key` (real key shape kept)
 *  - `uuid`             → deterministic `fileId`
 *
 * The real `@/lib/auth` (JWT) and `@/lib/route-utils` (error shaper) run.
 *
 * Verified contract (specs/file-transfer.md §3):
 *  - Auth: Bearer JWT → 401 `Unauthorized`.
 *  - 400 when conversationId / file / fileName / mimeType missing.
 *  - 403 `Kein Zugriff` when not a participant OR `leftAt` set.
 *  - 413 size guard (default 50MB, env `MAX_FILE_SIZE`). NO MIME check.
 *  - S3 key `file/{conversationId}/{fileId}/original.bin`, ContentType
 *    `application/octet-stream` (opaque E2E blob).
 *  - Response: `{ data: { fileId, fileName, mimeType, size } }` (wrapped like image/video, NO DB write).
 *  - Membership keyed by JWT userId, never a body field → IDOR-safe.
 */

const {
  participantFindUnique,
  uploadToS3Mock,
  buildFileS3KeyMock,
  uuidMock,
} = vi.hoisted(() => ({
  participantFindUnique: vi.fn(),
  uploadToS3Mock: vi.fn(),
  buildFileS3KeyMock: vi.fn(),
  uuidMock: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({
  prisma: {
    conversationParticipant: {
      findUnique: participantFindUnique,
    },
  },
}));

vi.mock('@/lib/upload/s3', () => ({
  uploadToS3: uploadToS3Mock,
  buildFileS3Key: buildFileS3KeyMock,
}));

vi.mock('uuid', () => ({
  v4: uuidMock,
}));

// Shrink the size limit so a few-byte blob can trip the 413 path without
// allocating a real 50 MB buffer. The asserted error text is recomputed from
// the same constant so it stays in lock-step.
const { FILE_MAX } = vi.hoisted(() => {
  const FILE_MAX = 64; // bytes
  process.env.MAX_FILE_SIZE = String(FILE_MAX);
  return { FILE_MAX };
});
const fileMaxMb = Math.round(FILE_MAX / 1024 / 1024); // → 0

import { POST as filePOST } from '@/app/api/upload/file/route';

const USER_ID = 'user-robin';
const OTHER_USER = 'user-mallory';
const CONV_ID = 'conv-123';
const FIXED_UUID = 'fixed-uuid-0000';

const ACTIVE_PARTICIPANT = {
  conversationId: CONV_ID,
  userId: USER_ID,
  leftAt: null,
};

function uploadRequest(fd: FormData, userId: string | null = USER_ID) {
  return makeRequest('/api/upload/file', {
    method: 'POST',
    body: fd,
    headers: userId ? authHeader(userId) : {},
  });
}

function fileOf(bytes: number | Uint8Array, name: string, type: string): File {
  const data = typeof bytes === 'number' ? new Uint8Array(bytes) : bytes;
  return new File([data.buffer as ArrayBuffer], name, { type });
}

/** A complete, valid multipart body. */
function validFd(overrides: Partial<{
  file: File | null;
  conversationId: string | null;
  fileName: string | null;
  mimeType: string | null;
  size: string | null;
}> = {}) {
  const fd = new FormData();
  const file = overrides.file === undefined
    ? fileOf(new Uint8Array([1, 2, 3]), 'enc.bin', 'application/octet-stream')
    : overrides.file;
  if (file) fd.append('file', file);
  const conv = overrides.conversationId === undefined ? CONV_ID : overrides.conversationId;
  if (conv) fd.append('conversationId', conv);
  const fileName = overrides.fileName === undefined ? 'Rechnung.pdf' : overrides.fileName;
  if (fileName) fd.append('fileName', fileName);
  const mimeType = overrides.mimeType === undefined ? 'application/pdf' : overrides.mimeType;
  if (mimeType) fd.append('mimeType', mimeType);
  const size = overrides.size === undefined ? '123456' : overrides.size;
  if (size) fd.append('size', size);
  return fd;
}

beforeEach(() => {
  vi.clearAllMocks();
  participantFindUnique.mockResolvedValue(ACTIVE_PARTICIPANT);
  uuidMock.mockReturnValue(FIXED_UUID);
  uploadToS3Mock.mockResolvedValue(undefined);
  buildFileS3KeyMock.mockImplementation(
    (conv: string, id: string) => `file/${conv}/${id}/original.bin`,
  );
});

describe('POST /api/upload/file', () => {
  // --- Auth -----------------------------------------------------------------

  it('401 Unauthorized when no Bearer token', async () => {
    const res = await filePOST(uploadRequest(validFd(), null));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Nicht autorisiert', code: 'AUTH_UNAUTHORIZED' });
    expect(participantFindUnique).not.toHaveBeenCalled();
  });

  it('401 Unauthorized when token invalid', async () => {
    const req = makeRequest('/api/upload/file', {
      method: 'POST',
      body: validFd(),
      headers: { Authorization: 'Bearer not.a.jwt' },
    });
    const res = await filePOST(req);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Nicht autorisiert', code: 'AUTH_UNAUTHORIZED' });
  });

  // --- Validation -----------------------------------------------------------

  it('400 when file missing', async () => {
    const res = await filePOST(uploadRequest(validFd({ file: null })));
    expect(res.status).toBe(400);
    expect(uploadToS3Mock).not.toHaveBeenCalled();
  });

  it('400 when conversationId missing', async () => {
    const res = await filePOST(uploadRequest(validFd({ conversationId: null })));
    expect(res.status).toBe(400);
    expect(participantFindUnique).not.toHaveBeenCalled();
  });

  it('400 when fileName missing', async () => {
    const res = await filePOST(uploadRequest(validFd({ fileName: null })));
    expect(res.status).toBe(400);
    expect(uploadToS3Mock).not.toHaveBeenCalled();
  });

  it('400 when mimeType missing', async () => {
    const res = await filePOST(uploadRequest(validFd({ mimeType: null })));
    expect(res.status).toBe(400);
    expect(uploadToS3Mock).not.toHaveBeenCalled();
  });

  // --- Membership / tenant scope -------------------------------------------

  it('403 Kein Zugriff when user is not a participant', async () => {
    participantFindUnique.mockResolvedValue(null);
    const res = await filePOST(uploadRequest(validFd()));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Kein Zugriff', code: 'MEDIA_ACCESS_DENIED' });
    expect(uploadToS3Mock).not.toHaveBeenCalled();
  });

  it('403 Kein Zugriff when participant has left (leftAt set)', async () => {
    participantFindUnique.mockResolvedValue({
      ...ACTIVE_PARTICIPANT,
      leftAt: new Date(),
    });
    const res = await filePOST(uploadRequest(validFd()));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Kein Zugriff', code: 'MEDIA_ACCESS_DENIED' });
  });

  it('membership is keyed by JWT userId, NOT a body value (IDOR-safe)', async () => {
    const fd = validFd();
    fd.append('userId', OTHER_USER); // attacker tries to inject
    await filePOST(uploadRequest(fd, USER_ID));
    expect(participantFindUnique).toHaveBeenCalledWith({
      where: {
        conversationId_userId: { conversationId: CONV_ID, userId: USER_ID },
      },
    });
  });

  // --- Size guard -----------------------------------------------------------

  it('413 when the file exceeds MAX_FILE_SIZE', async () => {
    const big = fileOf(FILE_MAX + 1, 'big.bin', 'application/octet-stream');
    const res = await filePOST(uploadRequest(validFd({ file: big })));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({
      error: `Datei zu groß (max ${fileMaxMb}MB)`,
      code: 'MEDIA_FILE_TOO_LARGE',
    });
    expect(uploadToS3Mock).not.toHaveBeenCalled();
  });

  it('accepts a file exactly at MAX_FILE_SIZE (boundary, not > )', async () => {
    const atLimit = fileOf(FILE_MAX, 'edge.bin', 'application/octet-stream');
    const res = await filePOST(uploadRequest(validFd({ file: atLimit })));
    expect(res.status).toBe(200);
  });

  // --- Happy path + E2E semantics ------------------------------------------

  it('200 returns { data: { fileId, fileName, mimeType, size } } (wrapped, like image/video)', async () => {
    const res = await filePOST(uploadRequest(validFd()));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual({
      data: {
        fileId: FIXED_UUID,
        fileName: 'Rechnung.pdf',
        mimeType: 'application/pdf',
        size: 123456,
      },
    });
  });

  it('uploads to file/{conv}/{fileId}/original.bin as application/octet-stream', async () => {
    await filePOST(uploadRequest(validFd()));
    expect(buildFileS3KeyMock).toHaveBeenCalledWith(CONV_ID, FIXED_UUID);
    expect(uploadToS3Mock).toHaveBeenCalledTimes(1);
    expect(uploadToS3Mock.mock.calls[0][0]).toBe(
      `file/${CONV_ID}/${FIXED_UUID}/original.bin`,
    );
    expect(Buffer.isBuffer(uploadToS3Mock.mock.calls[0][1])).toBe(true);
    expect(uploadToS3Mock.mock.calls[0][2]).toBe('application/octet-stream');
  });

  it('NO MIME-type check — any mimeType value is accepted (E2E opaque blob)', async () => {
    const res = await filePOST(
      uploadRequest(validFd({ mimeType: 'application/x-arbitrary' })),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).data.mimeType).toBe('application/x-arbitrary');
    // S3 ContentType is always octet-stream regardless of the declared mimeType.
    expect(uploadToS3Mock.mock.calls[0][2]).toBe('application/octet-stream');
  });

  it('size defaults to 0 when omitted', async () => {
    const res = await filePOST(uploadRequest(validFd({ size: null })));
    expect(res.status).toBe(200);
    expect((await res.json()).data.size).toBe(0);
  });

  // --- Error masking --------------------------------------------------------

  it('500 with generic message when S3 upload throws (no internal leak)', async () => {
    uploadToS3Mock.mockRejectedValue(
      new Error('AccessDenied secretAccessKey=topsecret'),
    );
    const res = await filePOST(uploadRequest(validFd()));
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json).toEqual({ error: 'Ein Fehler ist aufgetreten', code: 'SRV_INTERNAL' });
    expect(JSON.stringify(json)).not.toContain('topsecret');
    expect(JSON.stringify(json)).not.toContain('secretAccessKey');
  });
});
