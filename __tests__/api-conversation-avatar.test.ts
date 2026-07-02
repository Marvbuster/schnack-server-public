import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * Pure UNIT tests for POST /api/conversations/[id]/avatar/route.ts.
 *
 * IO is mocked:
 *  - `@/lib/prisma`      → in-memory mock (conversation + participant lookups)
 *  - `@/lib/upload/s3`   → uploadToS3 spy (no real S3)
 *  - `sharp`             → chainable no-op returning a fixed buffer (no real image needed)
 *
 * Auth is NOT mocked: a real signed JWT via the shared helpers exercises the
 * production `requireAuth` → 401 branch. `checkGroupRole` runs for real against
 * the mocked prisma (participant role lookup).
 *
 * These tests pin the spec's hard rules (specs/group-avatar.md):
 *  - 403 for < MODERATOR / non-member (no upload, no user mutation)
 *  - key shape `avatars/groups/{convId}/…` (NEVER `avatars/{userId}/`)
 *  - `prisma.user.update` is NEVER called (CLOBBER-VERBOT)
 *  - `group:updated` socket emit with the exact payload shape
 *  - response `{ data: { avatarUrl } }`
 */

const { uploadToS3, getSignedDownloadUrl, prismaMock } = vi.hoisted(() => ({
  uploadToS3: vi.fn(async () => undefined),
  getSignedDownloadUrl: vi.fn(async () => 'https://s3.example/signed/avatar.webp'),
  prismaMock: {
    conversation: { findUnique: vi.fn(), update: vi.fn() },
    conversationParticipant: { findUnique: vi.fn() },
    user: { update: vi.fn() },
  },
}));

vi.mock('@/lib/upload/s3', () => ({ uploadToS3, getSignedDownloadUrl }));

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }));

// sharp → chainable stub; avoids needing a decodable image buffer.
vi.mock('sharp', () => ({
  default: vi.fn(() => ({
    resize: vi.fn().mockReturnThis(),
    webp: vi.fn().mockReturnThis(),
    toBuffer: vi.fn(async () => Buffer.from('processed-webp-bytes')),
  })),
}));

import { POST, GET } from '@/app/api/conversations/[id]/avatar/route';
import { PATCH as patchConversation } from '@/app/api/conversations/[id]/route';
import { authedRequest, makeRequest, params, installIoSpy } from './helpers/request';

const CONV_ID = 'conv-123';
const USER_ID = 'user-abc';

function ctx() {
  return params({ id: CONV_ID });
}

/** Build a multipart body with an image `file` part. */
function imageForm(opts: { type?: string; size?: number } = {}): FormData {
  const { type = 'image/jpeg', size = 1024 } = opts;
  const file = new File([new Uint8Array(size)], 'avatar.jpg', { type });
  const form = new FormData();
  form.set('file', file);
  return form;
}

/** requester is an active MODERATOR of the group. */
function moderatorSetup() {
  prismaMock.conversation.findUnique.mockResolvedValue({
    id: CONV_ID,
    type: 'GROUP',
    name: 'Testgruppe',
    description: 'desc',
    avatarUrl: null,
  });
  prismaMock.conversationParticipant.findUnique.mockResolvedValue({
    conversationId: CONV_ID,
    userId: USER_ID,
    role: 'MODERATOR',
    leftAt: null,
  });
  prismaMock.conversation.update.mockImplementation(async ({ data }: any) => ({
    id: CONV_ID,
    type: 'GROUP',
    name: 'Testgruppe',
    description: 'desc',
    avatarUrl: data.avatarUrl,
  }));
}

function post(form: FormData) {
  return authedRequest(`/api/conversations/${CONV_ID}/avatar`, USER_ID, {
    method: 'POST',
    body: form,
  });
}

beforeEach(() => {
  prismaMock.conversation.findUnique.mockReset();
  prismaMock.conversation.update.mockReset();
  prismaMock.conversationParticipant.findUnique.mockReset();
  prismaMock.user.update.mockReset();
  uploadToS3.mockClear();
  getSignedDownloadUrl.mockClear();
});

describe('POST /api/conversations/[id]/avatar', () => {
  // ─── Auth (401) ──────────────────────────────────────────────────────────

  it('401 when no Authorization header', async () => {
    const res = await POST(
      makeRequest(`/api/conversations/${CONV_ID}/avatar`, {
        method: 'POST',
        body: imageForm(),
      }),
      ctx(),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Unauthorized' });
    expect(prismaMock.conversation.findUnique).not.toHaveBeenCalled();
    expect(uploadToS3).not.toHaveBeenCalled();
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  // ─── Not found (404) ─────────────────────────────────────────────────────

  it('404 when the conversation does not exist', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue(null);

    const res = await POST(post(imageForm()), ctx());

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Gruppe nicht gefunden' });
    expect(uploadToS3).not.toHaveBeenCalled();
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it('404 when the conversation is not a GROUP (e.g. DIRECT)', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({
      id: CONV_ID,
      type: 'DIRECT',
    });

    const res = await POST(post(imageForm()), ctx());

    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Gruppe nicht gefunden' });
    expect(uploadToS3).not.toHaveBeenCalled();
  });

  // ─── Permission (403) ────────────────────────────────────────────────────

  it('403 when the requester is only a MEMBER (< MODERATOR)', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({
      id: CONV_ID,
      type: 'GROUP',
    });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({
      conversationId: CONV_ID,
      userId: USER_ID,
      role: 'MEMBER',
      leftAt: null,
    });

    const res = await POST(post(imageForm()), ctx());

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Keine Berechtigung für diese Aktion' });
    // Nothing uploaded, no avatar mutated.
    expect(uploadToS3).not.toHaveBeenCalled();
    expect(prismaMock.conversation.update).not.toHaveBeenCalled();
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it('403 when the requester is not a member of the group (no leak)', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({
      id: CONV_ID,
      type: 'GROUP',
    });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue(null);

    const res = await POST(post(imageForm()), ctx());

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Kein Zugriff' });
    expect(uploadToS3).not.toHaveBeenCalled();
    expect(prismaMock.conversation.update).not.toHaveBeenCalled();
  });

  it('403 when the participant has left the group (leftAt set)', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({
      id: CONV_ID,
      type: 'GROUP',
    });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({
      conversationId: CONV_ID,
      userId: USER_ID,
      role: 'ADMIN',
      leftAt: new Date('2026-01-01T00:00:00Z'),
    });

    const res = await POST(post(imageForm()), ctx());

    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Kein Zugriff' });
    expect(uploadToS3).not.toHaveBeenCalled();
  });

  // ─── Validation (400 / 413) ──────────────────────────────────────────────

  it('400 when no file part is present', async () => {
    moderatorSetup();
    const res = await POST(post(new FormData()), ctx());
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Datei erforderlich' });
    expect(uploadToS3).not.toHaveBeenCalled();
  });

  it('413 when the file exceeds 10MB', async () => {
    moderatorSetup();
    const res = await POST(post(imageForm({ size: 10 * 1024 * 1024 + 1 })), ctx());
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'Datei zu groß (max 10MB)' });
    expect(uploadToS3).not.toHaveBeenCalled();
  });

  it('400 when the file is not an image', async () => {
    moderatorSetup();
    const res = await POST(post(imageForm({ type: 'application/pdf' })), ctx());
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Nur Bilddateien erlaubt' });
    expect(uploadToS3).not.toHaveBeenCalled();
  });

  // ─── Happy path (200) ────────────────────────────────────────────────────

  it('200 uploads under avatars/groups/{convId}/ and sets conversation.avatarUrl', async () => {
    moderatorSetup();

    const res = await POST(post(imageForm()), ctx());

    expect(res.status).toBe(200);
    const body = await res.json();

    // Key shape is conversation-scoped, webp, uuid filename.
    const key = body.data.avatarUrl as string;
    expect(key).toMatch(
      new RegExp(`^avatars/groups/${CONV_ID}/[0-9a-f-]{36}\\.webp$`),
    );

    // Uploaded to S3 with that exact key + webp content-type.
    expect(uploadToS3).toHaveBeenCalledTimes(1);
    expect(uploadToS3).toHaveBeenCalledWith(key, expect.any(Buffer), 'image/webp');

    // Persisted on the CONVERSATION, never the user.
    expect(prismaMock.conversation.update).toHaveBeenCalledWith({
      where: { id: CONV_ID },
      data: { avatarUrl: key },
    });
    expect(prismaMock.user.update).not.toHaveBeenCalled();

    // Response shape.
    expect(Object.keys(body.data)).toEqual(['avatarUrl']);
  });

  it('CLOBBER-VERBOT: user.avatarUrl is NEVER touched on the happy path', async () => {
    moderatorSetup();
    await POST(post(imageForm()), ctx());
    expect(prismaMock.user.update).not.toHaveBeenCalled();
  });

  it('emits group:updated to the conversation room with the exact payload', async () => {
    moderatorSetup();
    const io = installIoSpy();

    const res = await POST(post(imageForm()), ctx());
    const body = await res.json();

    const events = io.emittedTo(`conversation:${CONV_ID}`);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      room: `conversation:${CONV_ID}`,
      event: 'group:updated',
      payload: {
        conversationId: CONV_ID,
        name: 'Testgruppe',
        description: 'desc',
        avatarUrl: body.data.avatarUrl,
      },
    });

    io.restore();
  });

  it('ADMIN may also set the avatar (MODERATOR+ rank satisfied)', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({
      id: CONV_ID,
      type: 'GROUP',
      name: 'G',
      description: null,
      avatarUrl: null,
    });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({
      conversationId: CONV_ID,
      userId: USER_ID,
      role: 'ADMIN',
      leftAt: null,
    });
    prismaMock.conversation.update.mockImplementation(async ({ data }: any) => ({
      id: CONV_ID,
      type: 'GROUP',
      name: 'G',
      description: null,
      avatarUrl: data.avatarUrl,
    }));

    const res = await POST(post(imageForm()), ctx());
    expect(res.status).toBe(200);
    expect(uploadToS3).toHaveBeenCalledTimes(1);
  });

  // ─── Error masking (500) ─────────────────────────────────────────────────

  it('500 with generic message when S3 upload throws (no internal leak)', async () => {
    moderatorSetup();
    uploadToS3.mockRejectedValueOnce(new Error('s3 down: secret-host'));

    const res = await POST(post(imageForm()), ctx());

    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({ error: 'Gruppen-Avatar-Upload fehlgeschlagen' });
    expect(JSON.stringify(body)).not.toContain('secret-host');
    // Avatar was never persisted since upload failed.
    expect(prismaMock.conversation.update).not.toHaveBeenCalled();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// GET: löst conversation.avatarUrl → kurzlebige signierte URL (Anzeige-Resolver,
// den iOS AvatarImageLoader + Android AvatarKeyResolver für Gruppen aufrufen).
// ─────────────────────────────────────────────────────────────────────────────

function memberSetup(avatarUrl: string | null) {
  prismaMock.conversationParticipant.findUnique.mockResolvedValue({
    conversationId: CONV_ID,
    userId: USER_ID,
    role: 'MEMBER',
    leftAt: null,
  });
  prismaMock.conversation.findUnique.mockResolvedValue({ avatarUrl });
}

function getReq() {
  return authedRequest(`/api/conversations/${CONV_ID}/avatar`, USER_ID, { method: 'GET' });
}

describe('GET /api/conversations/[id]/avatar', () => {
  it('401 when no Authorization header', async () => {
    const res = await GET(
      makeRequest(`/api/conversations/${CONV_ID}/avatar`, { method: 'GET' }),
      ctx(),
    );
    expect(res.status).toBe(401);
  });

  it('403 when the requester is not an active member (no signing, no leak)', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue(null);
    const res = await GET(getReq(), ctx());
    expect(res.status).toBe(403);
    expect(getSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it('403 when the participant has left the group', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({
      conversationId: CONV_ID,
      userId: USER_ID,
      role: 'MEMBER',
      leftAt: new Date(),
    });
    const res = await GET(getReq(), ctx());
    expect(res.status).toBe(403);
    expect(getSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it('404 when the group has no avatar set', async () => {
    memberSetup(null);
    const res = await GET(getReq(), ctx());
    expect(res.status).toBe(404);
    expect(getSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it('200 signs the stored key for any active member — shape { url, expiresIn }', async () => {
    const key = `avatars/groups/${CONV_ID}/abc.webp`;
    memberSetup(key);
    const res = await GET(getReq(), ctx());
    expect(res.status).toBe(200);
    expect(getSignedDownloadUrl).toHaveBeenCalledWith(key);
    expect(await res.json()).toEqual({
      data: { url: 'https://s3.example/signed/avatar.webp', expiresIn: 3600 },
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// PATCH /api/conversations/[id]: avatarUrl darf NUR entfernt werden (null).
// Setzen läuft ausschließlich über POST /avatar — sonst könnte ein Moderator
// fremde S3-Keys eintragen, die der GET-Resolver dann signiert (Key-Confusion).
// ─────────────────────────────────────────────────────────────────────────────

describe('PATCH /api/conversations/[id] — avatarUrl-Härtung', () => {
  function patchReq(bodyObj: Record<string, unknown>) {
    return authedRequest(`/api/conversations/${CONV_ID}`, USER_ID, {
      method: 'PATCH',
      body: JSON.stringify(bodyObj),
      headers: { 'Content-Type': 'application/json' },
    });
  }

  it('400 when avatarUrl is a non-null string (no arbitrary key injection)', async () => {
    moderatorSetup();
    const res = await patchConversation(
      patchReq({ avatarUrl: 'avatars/some-other-user/stolen.webp' }),
      ctx(),
    );
    expect(res.status).toBe(400);
    expect(prismaMock.conversation.update).not.toHaveBeenCalled();
  });

  it('200 when avatarUrl is null — removal still works', async () => {
    moderatorSetup();
    const res = await patchConversation(patchReq({ avatarUrl: null }), ctx());
    expect(res.status).toBe(200);
    expect(prismaMock.conversation.update).toHaveBeenCalledWith({
      where: { id: CONV_ID },
      data: { avatarUrl: null },
    });
  });
});
