import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Unit tests for the **legacy / cleartext branch** of `processImageUpload`
 * (`lib/upload/image.ts`).
 *
 * This file is deliberately distinct in mocking strategy from
 * `upload-s3.test.ts` (which mocks the AWS SDK network boundary and exercises
 * the encrypted/E2E branch). Here we:
 *
 *  - Mock the `./s3` module wholesale (`uploadToS3` + `buildS3Key`) so no AWS
 *    code runs at all — we assert on the keys/buffers/content-types handed to
 *    the upload boundary.
 *  - Provide a **fluent sharp mock** that records every `webp({ quality })`
 *    call and lets each test script the byte length returned by `toBuffer`,
 *    so we can drive the quality-reduction loop deterministically and probe
 *    its exact boundaries (`> MAX_SIZE`, floor `quality > 40`, `-5` step).
 *  - Mock `uuid` so `imageId` is deterministic.
 *
 * The legacy branch is selected when `thumbnailBuffer == null` (no encrypted
 * thumb supplied). See `image.ts`:
 *   const isEncrypted = thumbnailBuffer != null;
 */

const { sharpMock, uploadMock, buildKeyMock } = vi.hoisted(() => ({
  sharpMock: vi.fn(),
  uploadMock: vi.fn(),
  buildKeyMock: vi.fn(
    (conversationId: string, imageId: string, variant: string) =>
      `media/${conversationId}/${imageId}/${variant}.webp`,
  ),
}));

vi.mock('uuid', () => ({ v4: () => 'fixed-image-id-0000' }));

vi.mock('sharp', () => ({
  default: (...args: unknown[]) => sharpMock(...args),
}));

vi.mock('../lib/upload/s3', () => ({
  uploadToS3: (...args: unknown[]) => uploadMock(...args),
  buildS3Key: (...args: unknown[]) => (buildKeyMock as any)(...args),
}));

import { processImageUpload } from '../lib/upload/image';

const MAX_SIZE = 800 * 1024;

// MARK: - Fluent sharp mock

/**
 * Records of every pipeline that `sharp(buffer)` produced. Each entry captures
 * the `resize`/`webp` arguments and the byte length the pipeline ultimately
 * returned, so a test can reconstruct exactly which quality levels were tried.
 */
interface PipelineCall {
  resize?: { width: number; height: number; opts: unknown };
  /** All webp({ quality }) values seen on this pipeline, in order. */
  qualities: number[];
  /** The final quality used to produce the buffer. */
  quality: number;
  /** Bytes returned by toBuffer for this pipeline. */
  bytes: number;
  /** Whether resolveWithObject was requested. */
  resolveWithObject: boolean;
}

let pipelines: PipelineCall[];

/**
 * Configure the sharp mock.
 *
 * @param sizeForQuality maps the *original*-resize quality to the byte length
 *   `toBuffer` should report. Used to drive the quality loop. The thumbnail
 *   pipeline (resize THUMB_SIZE, fit:'cover') always returns a small fixed
 *   buffer.
 * @param dims the width/height reported on `info` for the original buffer.
 */
function setupSharp(
  sizeForQuality: (quality: number) => number,
  dims: { width: number; height: number } = { width: 1280, height: 720 },
) {
  pipelines = [];
  sharpMock.mockImplementation(() => {
    const call: PipelineCall = {
      qualities: [],
      quality: 80,
      bytes: 0,
      resolveWithObject: false,
    };
    pipelines.push(call);

    const pipeline: any = {
      resize(width: number, height: number, opts: unknown) {
        call.resize = { width, height, opts };
        return pipeline;
      },
      webp({ quality }: { quality: number }) {
        call.qualities.push(quality);
        call.quality = quality;
        return pipeline;
      },
      async toBuffer(opts?: { resolveWithObject?: boolean }) {
        // Thumbnail pipeline: resize(200,200,{fit:'cover'}) → fixed small blob.
        const isThumb = call.resize?.width === 200;
        const bytes = isThumb ? 1234 : sizeForQuality(call.quality);
        call.bytes = bytes;
        const data = Buffer.alloc(bytes, 7);
        if (opts?.resolveWithObject) {
          call.resolveWithObject = true;
          return {
            data,
            info: { width: dims.width, height: dims.height, format: 'webp' },
          };
        }
        return data;
      },
    };
    return pipeline;
  });
}

/** Pipelines that targeted the original (resize 1920), in creation order. */
function originalPipelines(): PipelineCall[] {
  return pipelines.filter((p) => p.resize?.width === 1920);
}

beforeEach(() => {
  sharpMock.mockReset();
  uploadMock.mockReset();
  buildKeyMock.mockClear();
  uploadMock.mockResolvedValue(undefined);
});

// MARK: - Branch selection

describe('processImageUpload — legacy branch selection', () => {
  it('takes the sharp path when no thumbnailBuffer is supplied (cleartext)', async () => {
    setupSharp(() => 10_000); // well under MAX_SIZE
    await processImageUpload(Buffer.from('raw-image'), 'conv-1');
    // sharp ran → legacy branch, not the encrypted short-circuit.
    expect(sharpMock).toHaveBeenCalled();
  });

  it('returns image/webp mimeType on the legacy path (server processed plaintext)', async () => {
    setupSharp(() => 10_000);
    const result = await processImageUpload(Buffer.from('raw'), 'conv-1');
    expect(result.mimeType).toBe('image/webp');
  });
});

// MARK: - Happy path

describe('processImageUpload — legacy happy path (first encode small enough)', () => {
  it('encodes once at quality 80 when under MAX_SIZE and uploads webp original + thumb', async () => {
    setupSharp(() => 100_000, { width: 1600, height: 900 });

    const result = await processImageUpload(Buffer.from('raw'), 'conv-9');

    const originals = originalPipelines();
    // Only ONE original encode → loop never ran.
    expect(originals).toHaveLength(1);
    expect(originals[0].qualities).toEqual([80]);

    // One original pipeline + one thumbnail pipeline = 2 sharp() calls total.
    expect(pipelines).toHaveLength(2);
    const thumb = pipelines.find((p) => p.resize?.width === 200);
    expect(thumb).toBeDefined();
    expect(thumb!.qualities).toEqual([60]);

    // Result reflects sharp `info` dims and processed byte length.
    expect(result.width).toBe(1600);
    expect(result.height).toBe(900);
    expect(result.size).toBe(100_000);
    expect(result.mimeType).toBe('image/webp');
    expect(result.imageId).toBe('fixed-image-id-0000');
  });

  it('resizes the original with fit:inside / withoutEnlargement at MAX_DIMENSION 1920', async () => {
    setupSharp(() => 50_000);
    await processImageUpload(Buffer.from('raw'), 'conv-1');
    const orig = originalPipelines()[0];
    expect(orig.resize).toEqual({
      width: 1920,
      height: 1920,
      opts: { fit: 'inside', withoutEnlargement: true },
    });
  });

  it('uploads original (image/webp) and thumb (image/webp) with the correct S3 keys', async () => {
    setupSharp(() => 50_000);
    await processImageUpload(Buffer.from('raw'), 'conv-42');

    expect(uploadMock).toHaveBeenCalledTimes(2);
    const calls = uploadMock.mock.calls;
    const byKey = new Map<string, { body: Buffer; ct: string }>();
    for (const [key, body, ct] of calls) {
      byKey.set(key as string, { body: body as Buffer, ct: ct as string });
    }
    expect([...byKey.keys()].sort()).toEqual([
      'media/conv-42/fixed-image-id-0000/original.webp',
      'media/conv-42/fixed-image-id-0000/thumb.webp',
    ]);
    // Both variants are webp on the legacy path.
    expect(byKey.get('media/conv-42/fixed-image-id-0000/original.webp')!.ct).toBe('image/webp');
    expect(byKey.get('media/conv-42/fixed-image-id-0000/thumb.webp')!.ct).toBe('image/webp');
    // Original body is the processed (50k) buffer; thumb is the small (1234) one.
    expect(byKey.get('media/conv-42/fixed-image-id-0000/original.webp')!.body.length).toBe(50_000);
    expect(byKey.get('media/conv-42/fixed-image-id-0000/thumb.webp')!.body.length).toBe(1234);
  });
});

// MARK: - Quality reduction loop

describe('processImageUpload — quality reduction loop', () => {
  it('does NOT loop when the first encode is exactly MAX_SIZE (boundary: > not >=)', async () => {
    // length === MAX_SIZE must NOT trigger the loop, because the condition is
    // `processed.data.length > MAX_SIZE`.
    setupSharp((q) => (q === 80 ? MAX_SIZE : 1));
    const result = await processImageUpload(Buffer.from('raw'), 'conv-b');

    const originals = originalPipelines();
    expect(originals).toHaveLength(1); // loop body never executed
    expect(originals[0].qualities).toEqual([80]);
    expect(result.size).toBe(MAX_SIZE);
  });

  it('loops once when first encode is MAX_SIZE + 1 (boundary: strictly greater)', async () => {
    // 80 → just over; 75 → under. One reduction step expected.
    setupSharp((q) => (q === 80 ? MAX_SIZE + 1 : 1));
    const result = await processImageUpload(Buffer.from('raw'), 'conv-b');

    const qualities = originalPipelines().map((p) => p.quality);
    expect(qualities).toEqual([80, 75]); // stepped down by 5 once
    expect(result.size).toBe(1);
  });

  it('decrements quality in steps of exactly 5 until under MAX_SIZE', async () => {
    // Over MAX_SIZE for 80,75,70; under at 65.
    const overSet = new Set([80, 75, 70]);
    setupSharp((q) => (overSet.has(q) ? MAX_SIZE + 1000 : 100));
    const result = await processImageUpload(Buffer.from('raw'), 'conv-c');

    const qualities = originalPipelines().map((p) => p.quality);
    expect(qualities).toEqual([80, 75, 70, 65]);
    // Result uses the last (passing) encode.
    expect(result.size).toBe(100);
  });

  it('stops at the quality floor 40 even if still over MAX_SIZE (quality > 40 guard)', async () => {
    // Always over MAX_SIZE → loop runs while quality > 40.
    // Sequence: start 80, then -5 each iteration while q>40:
    // 80 (>40 ✓ → 75) 75→70 70→65 65→60 60→55 55→50 50→45 45→40 (40>40 false → stop)
    setupSharp(() => MAX_SIZE + 1);
    const result = await processImageUpload(Buffer.from('raw'), 'conv-d');

    const qualities = originalPipelines().map((p) => p.quality);
    expect(qualities).toEqual([80, 75, 70, 65, 60, 55, 50, 45, 40]);
    // Last encode is quality 40; never goes to 35.
    expect(qualities[qualities.length - 1]).toBe(40);
    expect(qualities).not.toContain(35);
    // Result reflects the still-too-large final buffer (loop gives up, no error).
    expect(result.size).toBe(MAX_SIZE + 1);
    expect(result.mimeType).toBe('image/webp');
  });

  it('does not enter the loop body when quality starts at floor edge but size is fine', async () => {
    // Sanity: a single small encode → no stepping at all.
    setupSharp(() => 1);
    await processImageUpload(Buffer.from('raw'), 'conv-e');
    expect(originalPipelines().map((p) => p.quality)).toEqual([80]);
  });
});

// MARK: - resize options on looped + thumbnail pipelines

describe('processImageUpload — resize options are preserved on every pipeline', () => {
  it('applies fit:inside / withoutEnlargement:true on the loop re-encode too (line 65)', async () => {
    // Force the loop to run at least once so the in-loop resize (line 65) is
    // exercised, then assert its opts object — the first-encode assertion alone
    // (line 58) never covers the loop body's resize.
    setupSharp((q) => (q === 80 ? MAX_SIZE + 1 : 1));
    await processImageUpload(Buffer.from('raw'), 'conv-loop-resize');

    const originals = originalPipelines();
    expect(originals.length).toBeGreaterThanOrEqual(2); // 80 (over) + 75 (under)
    // EVERY original-resize pipeline (including the looped one) must carry the
    // full opts object — kills ObjectLiteral {} , fit:"" , withoutEnlargement:false.
    for (const p of originals) {
      expect(p.resize).toEqual({
        width: 1920,
        height: 1920,
        opts: { fit: 'inside', withoutEnlargement: true },
      });
    }
    // Specifically the SECOND (looped) pipeline.
    expect(originals[1].resize!.opts).toEqual({ fit: 'inside', withoutEnlargement: true });
  });

  it('resizes the thumbnail with fit:cover at THUMB_SIZE 200 (line 71 opts)', async () => {
    setupSharp(() => 10_000);
    await processImageUpload(Buffer.from('raw'), 'conv-thumb-resize');

    const thumb = pipelines.find((p) => p.resize?.width === 200)!;
    expect(thumb).toBeDefined();
    // Kills ObjectLiteral {} and StringLiteral fit:"" on the thumb resize.
    expect(thumb.resize).toEqual({
      width: 200,
      height: 200,
      opts: { fit: 'cover' },
    });
    expect((thumb.resize!.opts as { fit: string }).fit).toBe('cover');
  });
});

// MARK: - info vs metadata

describe('processImageUpload — info vs metadata (legacy uses sharp info, ignores caller metadata)', () => {
  it('reports width/height from sharp `info`, NOT from the passed metadata arg', async () => {
    setupSharp(() => 10_000, { width: 1024, height: 768 });
    // metadata is only meaningful on the encrypted branch; on the legacy branch
    // it is ignored because thumbnailBuffer is undefined → legacy path.
    const result = await processImageUpload(
      Buffer.from('raw'),
      'conv-x',
      undefined,
      { width: 9999, height: 8888 },
    );
    expect(result.width).toBe(1024);
    expect(result.height).toBe(768);
    expect(result.width).not.toBe(9999);
    expect(result.height).not.toBe(8888);
  });

  it('uses resolveWithObject only for the original encode (thumb uses plain toBuffer)', async () => {
    setupSharp(() => 10_000);
    await processImageUpload(Buffer.from('raw'), 'conv-x');
    const orig = originalPipelines()[0];
    const thumb = pipelines.find((p) => p.resize?.width === 200)!;
    expect(orig.resolveWithObject).toBe(true);
    expect(thumb.resolveWithObject).toBe(false);
  });
});

// MARK: - Security / leak / determinism

describe('processImageUpload — security & no-leak (legacy)', () => {
  it('never returns plaintext, password, or key material in the result object', async () => {
    setupSharp(() => 10_000);
    const result = await processImageUpload(Buffer.from('secret-pixels'), 'conv-1');
    const json = JSON.stringify(result);
    expect(json).not.toContain('secret-pixels');
    expect(json.toLowerCase()).not.toContain('password');
    expect(json.toLowerCase()).not.toContain('privatekey');
    // Result is a flat metadata object — only the documented fields.
    expect(Object.keys(result).sort()).toEqual(
      ['height', 'imageId', 'mimeType', 'size', 'width'].sort(),
    );
  });

  it('propagates upload failures instead of swallowing them', async () => {
    setupSharp(() => 10_000);
    uploadMock.mockRejectedValueOnce(new Error('s3 down'));
    await expect(
      processImageUpload(Buffer.from('raw'), 'conv-1'),
    ).rejects.toThrow('s3 down');
  });

  it('propagates sharp processing failures', async () => {
    sharpMock.mockReset();
    sharpMock.mockImplementation(() => ({
      resize() {
        return this;
      },
      webp() {
        return this;
      },
      async toBuffer() {
        throw new Error('Input buffer contains unsupported image format');
      },
    }));
    await expect(
      processImageUpload(Buffer.from('not-an-image'), 'conv-1'),
    ).rejects.toThrow('unsupported image format');
  });
});
