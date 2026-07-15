import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Pure UNIT tests for GET /api/media/[id]/route.ts.
 *
 * Everything that touches IO is mocked:
 *  - `@/lib/prisma`            → in-memory mock (message / messageMedia / participant lookups)
 *  - `@/lib/upload/s3`         → fake signed-URL builder + key builders (real key shape kept)
 *
 * Auth is NOT mocked: we use a real signed JWT via the shared helpers, so the
 * `requireAuth` → 401 branch is exercised against the production `lib/auth.ts`.
 *
 * The handler signs a download URL only AFTER the membership check, so these
 * tests pin: no URL leak to non-members / left members, 404 vs 403 ordering,
 * legacy-vs-MessageMedia fallback, thumb normalisation, video/image key
 * routing, the env-driven `expiresIn`, and that no secrets leak in responses.
 */

// MARK: - Hoisted mocks (vi.mock factories are hoisted above imports)

const { getSignedDownloadUrl, prismaMock } = vi.hoisted(() => ({
  getSignedDownloadUrl: vi.fn(
    async (key: string) => `https://signed.example/${key}?sig=FAKE`,
  ),
  prismaMock: {
    message: { findFirst: vi.fn() },
    messageMedia: { findFirst: vi.fn() },
    conversationParticipant: { findUnique: vi.fn() },
  },
}));

// S3 mock — mirror real key shape so key-routing assertions are meaningful.
vi.mock('@/lib/upload/s3', () => ({
  buildS3Key: (conversationId: string, imageId: string, variant: string) =>
    `media/${conversationId}/${imageId}/${variant}.webp`,
  buildVideoS3Key: (conversationId: string, videoId: string, variant: string) =>
    `video/${conversationId}/${videoId}/${variant}.${variant === 'original' ? 'mp4' : 'jpg'}`,
  buildFileS3Key: (conversationId: string, fileId: string) =>
    `file/${conversationId}/${fileId}/original.bin`,
  getSignedDownloadUrl,
}));

vi.mock('@/lib/prisma', () => ({
  prisma: prismaMock,
}));

// Imported AFTER the mocks are registered.
import { GET } from '@/app/api/media/[id]/route';
import { authedRequest, makeRequest, params } from './helpers/request';

const CONV_ID = 'conv-123';
const USER_ID = 'user-abc';
const MEDIA_ID = 'media-xyz';

function resetMocks() {
  prismaMock.message.findFirst.mockReset();
  prismaMock.messageMedia.findFirst.mockReset();
  prismaMock.conversationParticipant.findUnique.mockReset();
  getSignedDownloadUrl.mockClear();
  getSignedDownloadUrl.mockImplementation(
    async (key: string) => `https://signed.example/${key}?sig=FAKE`,
  );
}

/** Build the `{ params }` arg the dynamic handler expects. */
function ctx(id = MEDIA_ID) {
  return params({ id });
}

/** Default: legacy IMAGE message found, requester is an active participant. */
function happyImageSetup() {
  prismaMock.message.findFirst.mockResolvedValue({
    conversationId: CONV_ID,
    type: 'IMAGE',
  });
  prismaMock.conversationParticipant.findUnique.mockResolvedValue({
    conversationId: CONV_ID,
    userId: USER_ID,
    leftAt: null,
  });
}

beforeEach(() => {
  resetMocks();
  delete process.env.S3_SIGNED_URL_EXPIRY;
});

afterEach(() => {
  vi.useRealTimers();
});

describe('GET /api/media/[id]', () => {
  // ─── Auth (401) ──────────────────────────────────────────────────────────

  it('401 when no Authorization header (requireAuth throws Unauthorized)', async () => {
    const res = await GET(makeRequest(`/api/media/${MEDIA_ID}`), ctx());
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Nicht autorisiert', code: 'AUTH_UNAUTHORIZED' });
    // Short-circuit: nothing was looked up, nothing signed.
    expect(prismaMock.message.findFirst).not.toHaveBeenCalled();
    expect(getSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it('401 when the bearer token is invalid', async () => {
    const res = await GET(
      makeRequest(`/api/media/${MEDIA_ID}`, {
        headers: { Authorization: 'Bearer not-a-real-jwt' },
      }),
      ctx(),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Nicht autorisiert', code: 'AUTH_UNAUTHORIZED' });
    expect(getSignedDownloadUrl).not.toHaveBeenCalled();
  });

  // ─── Not found (404) ─────────────────────────────────────────────────────

  it('404 when neither a legacy message nor a MessageMedia row matches', async () => {
    prismaMock.message.findFirst.mockResolvedValue(null);
    prismaMock.messageMedia.findFirst.mockResolvedValue(null);

    const res = await GET(authedRequest(`/api/media/${MEDIA_ID}`, USER_ID), ctx());

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Medium nicht gefunden', code: 'MEDIA_NOT_FOUND' });
    // SECURITY: access check is never reached, and crucially no URL is signed.
    expect(prismaMock.conversationParticipant.findUnique).not.toHaveBeenCalled();
    expect(getSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it('404 looks media up by the exact mediaId (no IDOR via body) on both tables', async () => {
    prismaMock.message.findFirst.mockResolvedValue(null);
    prismaMock.messageMedia.findFirst.mockResolvedValue(null);

    await GET(authedRequest(`/api/media/${MEDIA_ID}`, USER_ID), ctx());

    expect(prismaMock.message.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { mediaUrl: MEDIA_ID } }),
    );
    expect(prismaMock.messageMedia.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { imageId: MEDIA_ID } }),
    );
  });

  // ─── Access (403) ────────────────────────────────────────────────────────

  it('403 when the requester is not a participant (no URL leak)', async () => {
    prismaMock.message.findFirst.mockResolvedValue({
      conversationId: CONV_ID,
      type: 'IMAGE',
    });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue(null);

    const res = await GET(authedRequest(`/api/media/${MEDIA_ID}`, USER_ID), ctx());

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Kein Zugriff', code: 'MEDIA_ACCESS_DENIED' });
    // SECURITY: signing happens strictly after the membership check.
    expect(getSignedDownloadUrl).not.toHaveBeenCalled();
  });

  // ─── FREEZE for ex-members (Spec group-join-v2 §6) ───────────────────────
  // An ex-member (leftAt set) keeps read access to the archive, but ONLY to media
  // from messages created BEFORE they left (createdAt < leftAt). Later media → 403.

  it('200 archive download for an ex-member when the message pre-dates leftAt (createdAt < leftAt)', async () => {
    prismaMock.message.findFirst.mockResolvedValue({
      conversationId: CONV_ID,
      type: 'IMAGE',
      createdAt: new Date('2026-05-31T00:00:00Z'), // BEFORE leftAt
    });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({
      conversationId: CONV_ID,
      userId: USER_ID,
      leftAt: new Date('2026-06-01T00:00:00Z'),
    });

    const res = await GET(authedRequest(`/api/media/${MEDIA_ID}`, USER_ID), ctx());

    expect(res.status).toBe(200);
    expect(getSignedDownloadUrl).toHaveBeenCalledWith(
      `media/${CONV_ID}/${MEDIA_ID}/original.webp`,
    );
  });

  it('403 FREEZE: ex-member cannot download media created AT/AFTER leftAt (createdAt >= leftAt)', async () => {
    prismaMock.message.findFirst.mockResolvedValue({
      conversationId: CONV_ID,
      type: 'IMAGE',
      createdAt: new Date('2026-06-02T00:00:00Z'), // AFTER leftAt
    });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({
      conversationId: CONV_ID,
      userId: USER_ID,
      leftAt: new Date('2026-06-01T00:00:00Z'),
    });

    const res = await GET(authedRequest(`/api/media/${MEDIA_ID}`, USER_ID), ctx());

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Kein Zugriff', code: 'MEDIA_ACCESS_DENIED' });
    // SECURITY: no signed URL leaks for frozen (post-leave) media.
    expect(getSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it('403 FREEZE boundary: createdAt EXACTLY equal to leftAt is NOT before → denied', async () => {
    const boundary = new Date('2026-06-01T00:00:00Z');
    prismaMock.message.findFirst.mockResolvedValue({
      conversationId: CONV_ID,
      type: 'IMAGE',
      createdAt: boundary,
    });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({
      conversationId: CONV_ID,
      userId: USER_ID,
      leftAt: boundary,
    });

    const res = await GET(authedRequest(`/api/media/${MEDIA_ID}`, USER_ID), ctx());

    expect(res.status).toBe(403);
    expect(getSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it('403 FREEZE via MessageMedia fallback: nested createdAt >= leftAt is also denied', async () => {
    prismaMock.message.findFirst.mockResolvedValue(null);
    prismaMock.messageMedia.findFirst.mockResolvedValue({
      message: { conversationId: CONV_ID, type: 'IMAGE', createdAt: new Date('2026-06-05T00:00:00Z') },
    });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({
      conversationId: CONV_ID,
      userId: USER_ID,
      leftAt: new Date('2026-06-01T00:00:00Z'),
    });

    const res = await GET(authedRequest(`/api/media/${MEDIA_ID}`, USER_ID), ctx());

    expect(res.status).toBe(403);
    expect(getSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it('access check is scoped to the requester userId (tenant scope, no IDOR)', async () => {
    happyImageSetup();

    await GET(authedRequest(`/api/media/${MEDIA_ID}`, USER_ID), ctx());

    expect(prismaMock.conversationParticipant.findUnique).toHaveBeenCalledWith({
      where: {
        conversationId_userId: {
          conversationId: CONV_ID,
          userId: USER_ID, // taken from JWT, never from the request/body
        },
      },
    });
  });

  // ─── Happy path: legacy IMAGE ────────────────────────────────────────────

  it('200 signs an image "original" URL for a member (legacy mediaUrl path)', async () => {
    happyImageSetup();

    const res = await GET(authedRequest(`/api/media/${MEDIA_ID}`, USER_ID), ctx());

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.expiresIn).toBe(3600); // default
    expect(getSignedDownloadUrl).toHaveBeenCalledWith(
      `media/${CONV_ID}/${MEDIA_ID}/original.webp`,
    );
    expect(body.data.url).toBe(
      `https://signed.example/media/${CONV_ID}/${MEDIA_ID}/original.webp?sig=FAKE`,
    );
    // messageMedia fallback must NOT be queried once legacy message matched.
    expect(prismaMock.messageMedia.findFirst).not.toHaveBeenCalled();
  });

  // ─── thumb normalisation ─────────────────────────────────────────────────

  it('?type=thumb normalises to the thumb image variant', async () => {
    happyImageSetup();

    await GET(authedRequest(`/api/media/${MEDIA_ID}?type=thumb`, USER_ID), ctx());

    expect(getSignedDownloadUrl).toHaveBeenCalledWith(
      `media/${CONV_ID}/${MEDIA_ID}/thumb.webp`,
    );
  });

  it('?type=thumbs (plural) is also normalised to thumb', async () => {
    happyImageSetup();

    await GET(authedRequest(`/api/media/${MEDIA_ID}?type=thumbs`, USER_ID), ctx());

    expect(getSignedDownloadUrl).toHaveBeenCalledWith(
      `media/${CONV_ID}/${MEDIA_ID}/thumb.webp`,
    );
  });

  it('unknown ?type=garbage falls back to original', async () => {
    happyImageSetup();

    await GET(authedRequest(`/api/media/${MEDIA_ID}?type=garbage`, USER_ID), ctx());

    expect(getSignedDownloadUrl).toHaveBeenCalledWith(
      `media/${CONV_ID}/${MEDIA_ID}/original.webp`,
    );
  });

  it('missing type param defaults to original', async () => {
    happyImageSetup();

    await GET(authedRequest(`/api/media/${MEDIA_ID}`, USER_ID), ctx());

    expect(getSignedDownloadUrl).toHaveBeenCalledWith(
      `media/${CONV_ID}/${MEDIA_ID}/original.webp`,
    );
  });

  // ─── Video key routing ───────────────────────────────────────────────────

  it('VIDEO message routes the original to the video/.mp4 key', async () => {
    prismaMock.message.findFirst.mockResolvedValue({
      conversationId: CONV_ID,
      type: 'VIDEO',
    });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({
      conversationId: CONV_ID,
      userId: USER_ID,
      leftAt: null,
    });

    await GET(authedRequest(`/api/media/${MEDIA_ID}`, USER_ID), ctx());

    expect(getSignedDownloadUrl).toHaveBeenCalledWith(
      `video/${CONV_ID}/${MEDIA_ID}/original.mp4`,
    );
  });

  it('VIDEO thumb routes to the video/.jpg key', async () => {
    prismaMock.message.findFirst.mockResolvedValue({
      conversationId: CONV_ID,
      type: 'VIDEO',
    });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({
      conversationId: CONV_ID,
      userId: USER_ID,
      leftAt: null,
    });

    await GET(authedRequest(`/api/media/${MEDIA_ID}?type=thumb`, USER_ID), ctx());

    expect(getSignedDownloadUrl).toHaveBeenCalledWith(
      `video/${CONV_ID}/${MEDIA_ID}/thumb.jpg`,
    );
  });

  // ─── DOCUMENT key routing ────────────────────────────────────────────────

  it('DOCUMENT message routes to the file/original.bin key', async () => {
    prismaMock.message.findFirst.mockResolvedValue({
      conversationId: CONV_ID,
      type: 'DOCUMENT',
    });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({
      conversationId: CONV_ID,
      userId: USER_ID,
      leftAt: null,
    });

    await GET(authedRequest(`/api/media/${MEDIA_ID}`, USER_ID), ctx());

    expect(getSignedDownloadUrl).toHaveBeenCalledWith(
      `file/${CONV_ID}/${MEDIA_ID}/original.bin`,
    );
  });

  it('DOCUMENT ignores ?type=thumb — always serves original.bin', async () => {
    prismaMock.message.findFirst.mockResolvedValue({
      conversationId: CONV_ID,
      type: 'DOCUMENT',
    });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({
      conversationId: CONV_ID,
      userId: USER_ID,
      leftAt: null,
    });

    await GET(authedRequest(`/api/media/${MEDIA_ID}?type=thumb`, USER_ID), ctx());

    expect(getSignedDownloadUrl).toHaveBeenCalledWith(
      `file/${CONV_ID}/${MEDIA_ID}/original.bin`,
    );
  });

  it('DOCUMENT via MessageMedia fallback honours the nested type', async () => {
    prismaMock.message.findFirst.mockResolvedValue(null);
    prismaMock.messageMedia.findFirst.mockResolvedValue({
      message: { conversationId: CONV_ID, type: 'DOCUMENT' },
    });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({
      conversationId: CONV_ID,
      userId: USER_ID,
      leftAt: null,
    });

    await GET(authedRequest(`/api/media/${MEDIA_ID}`, USER_ID), ctx());

    expect(getSignedDownloadUrl).toHaveBeenCalledWith(
      `file/${CONV_ID}/${MEDIA_ID}/original.bin`,
    );
  });

  // ─── MessageMedia fallback (multi-image) ─────────────────────────────────

  it('200 via MessageMedia fallback when no legacy message matches', async () => {
    prismaMock.message.findFirst.mockResolvedValue(null);
    prismaMock.messageMedia.findFirst.mockResolvedValue({
      message: { conversationId: CONV_ID, type: 'IMAGE' },
    });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({
      conversationId: CONV_ID,
      userId: USER_ID,
      leftAt: null,
    });

    const res = await GET(authedRequest(`/api/media/${MEDIA_ID}`, USER_ID), ctx());

    expect(res.status).toBe(200);
    expect(getSignedDownloadUrl).toHaveBeenCalledWith(
      `media/${CONV_ID}/${MEDIA_ID}/original.webp`,
    );
  });

  it('MessageMedia fallback honours the nested message type (VIDEO)', async () => {
    prismaMock.message.findFirst.mockResolvedValue(null);
    prismaMock.messageMedia.findFirst.mockResolvedValue({
      message: { conversationId: CONV_ID, type: 'VIDEO' },
    });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({
      conversationId: CONV_ID,
      userId: USER_ID,
      leftAt: null,
    });

    await GET(authedRequest(`/api/media/${MEDIA_ID}`, USER_ID), ctx());

    expect(getSignedDownloadUrl).toHaveBeenCalledWith(
      `video/${CONV_ID}/${MEDIA_ID}/original.mp4`,
    );
  });

  // ─── expiresIn from env ──────────────────────────────────────────────────

  it('expiresIn reflects S3_SIGNED_URL_EXPIRY env override', async () => {
    process.env.S3_SIGNED_URL_EXPIRY = '900';
    happyImageSetup();

    const res = await GET(authedRequest(`/api/media/${MEDIA_ID}`, USER_ID), ctx());
    const body = await res.json();

    expect(body.data.expiresIn).toBe(900);
  });

  // ─── Error masking (500) ─────────────────────────────────────────────────

  it('500 with generic message when the DB lookup throws (no internal leak)', async () => {
    prismaMock.message.findFirst.mockRejectedValue(new Error('db exploded: secret-host'));

    const res = await GET(authedRequest(`/api/media/${MEDIA_ID}`, USER_ID), ctx());

    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ error: 'Ein Fehler ist aufgetreten', code: 'SRV_INTERNAL' });
    // The raw error string must not bleed into the response.
    expect(JSON.stringify(body)).not.toContain('secret-host');
  });

  it('500 when signing itself fails (URL never partially returned)', async () => {
    happyImageSetup();
    getSignedDownloadUrl.mockRejectedValueOnce(new Error('s3 down'));

    const res = await GET(authedRequest(`/api/media/${MEDIA_ID}`, USER_ID), ctx());

    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      error: 'Ein Fehler ist aufgetreten',
      code: 'SRV_INTERNAL',
    });
  });

  // ─── Secret-leak guards on the happy path ────────────────────────────────

  it('successful response leaks no secrets (only url + expiresIn)', async () => {
    happyImageSetup();

    const res = await GET(authedRequest(`/api/media/${MEDIA_ID}`, USER_ID), ctx());
    const body = await res.json();
    const blob = JSON.stringify(body);

    expect(Object.keys(body.data).sort()).toEqual(['expiresIn', 'url']);
    expect(blob).not.toMatch(/password/i);
    expect(blob).not.toMatch(/passwordHash/i);
    expect(blob).not.toMatch(/privateKey/i);
    expect(blob).not.toMatch(/secretAccessKey/i);
    // E2E: the server never returns plaintext media — only an opaque signed URL.
    expect(body.data.url).toMatch(/^https:\/\/signed\.example\//);
  });
});
