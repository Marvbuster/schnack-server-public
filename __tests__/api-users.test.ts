import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  authedRequest,
  makeRequest,
  params,
  MALFORMED_BODY,
} from './helpers/request';

/**
 * Pure unit tests for the `/api/users/*` route handlers.
 *
 * Boundaries mocked: `@/lib/prisma`, `@/lib/upload/s3`, `sharp`, `uuid`.
 * Auth (`@/lib/auth`) is the REAL implementation — the helper signs valid
 * JWTs that `requireAuth` accepts, so unauthenticated paths are exercised by
 * simply omitting the Bearer token.
 *
 * No live server, no DB, no network.
 */

// MARK: - Hoisted mock fns

const {
  userFindUnique,
  userUpdate,
  refreshTokenUpdateMany,
  contactFindUnique,
  settingsFindUnique,
  settingsCreate,
  settingsUpsert,
  participantFindFirst,
  uploadToS3Mock,
  getSignedDownloadUrlMock,
  listS3ObjectsMock,
  sharpMock,
  uuidMock,
} = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
  userUpdate: vi.fn(),
  refreshTokenUpdateMany: vi.fn(),
  contactFindUnique: vi.fn(),
  participantFindFirst: vi.fn(),
  settingsFindUnique: vi.fn(),
  settingsCreate: vi.fn(),
  settingsUpsert: vi.fn(),
  uploadToS3Mock: vi.fn(),
  getSignedDownloadUrlMock: vi.fn(),
  listS3ObjectsMock: vi.fn(),
  sharpMock: vi.fn(),
  uuidMock: vi.fn(),
}));

vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findUnique: userFindUnique, update: userUpdate },
    // Token-Widerruf (Audit #16): email/password-Change revoked jetzt bestehende Sessions.
    refreshToken: { updateMany: refreshTokenUpdateMany },
    contact: { findUnique: contactFindUnique },
    conversationParticipant: { findFirst: participantFindFirst },
    userSettings: {
      findUnique: settingsFindUnique,
      create: settingsCreate,
      upsert: settingsUpsert,
    },
  },
}));

vi.mock('@/lib/upload/s3', () => ({
  uploadToS3: (...a: unknown[]) => uploadToS3Mock(...a),
  getSignedDownloadUrl: (...a: unknown[]) => getSignedDownloadUrlMock(...a),
  listS3Objects: (...a: unknown[]) => listS3ObjectsMock(...a),
}));

vi.mock('sharp', () => ({ default: (...a: unknown[]) => sharpMock(...a) }));
vi.mock('uuid', () => ({ v4: (...a: unknown[]) => uuidMock(...a) }));

// MARK: - Handler imports (after mocks)

import { GET as getUserById } from '@/app/api/users/[id]/route';
import { PATCH as patchMe } from '@/app/api/users/me/route';
import {
  GET as getSettings,
  PATCH as patchSettings,
} from '@/app/api/users/me/settings/route';
import {
  POST as postAvatar,
  GET as getAvatar,
  PATCH as patchAvatar,
} from '@/app/api/users/me/avatar/route';
import { PATCH as patchEmail } from '@/app/api/users/me/email/route';
import { PATCH as patchPassword } from '@/app/api/users/me/password/route';

// bcryptjs hash of 'Correct1!' — comparePassword runs the REAL bcrypt.
import bcrypt from 'bcryptjs';

const USER_ID = 'user-1';
const OTHER_ID = 'user-2';
const CORRECT_PW = 'Correct1!';
let PW_HASH = '';

beforeEach(async () => {
  vi.clearAllMocks();
  if (!PW_HASH) PW_HASH = await bcrypt.hash(CORRECT_PW, 4);
});

// =========================================================================
// GET /api/users/[id]
// =========================================================================

describe('GET /api/users/[id]', () => {
  it('401 when unauthenticated (no Bearer)', async () => {
    const res = await getUserById(
      makeRequest('/api/users/user-2'),
      params({ id: OTHER_ID }),
    );
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe('AUTH_UNAUTHORIZED');
    expect(userFindUnique).not.toHaveBeenCalled();
  });

  it('404 when user does not exist', async () => {
    userFindUnique.mockResolvedValue(null);
    const res = await getUserById(
      authedRequest('/api/users/user-2', USER_ID),
      params({ id: OTHER_ID }),
    );
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('ACCOUNT_USER_NOT_FOUND');
  });

  it('200 returns public profile + isContact/isBlocked, NO passwordHash leak', async () => {
    userFindUnique.mockResolvedValue({
      id: OTHER_ID,
      name: 'Anna',
      email: 'anna@test.de',
      avatarUrl: 'avatars/user-2/x.webp',
      statusText: 'hi',
      isOnline: true,
      lastSeen: null,
      createdAt: new Date('2020-01-01'),
    });
    // isContact is now ACCEPTED-only; a pending row would NOT count.
    contactFindUnique.mockResolvedValue({ status: 'ACCEPTED', isBlocked: true });

    const res = await getUserById(
      authedRequest('/api/users/user-2', USER_ID),
      params({ id: OTHER_ID }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.isContact).toBe(true);
    expect(body.data.isBlocked).toBe(true);
    expect(body.data.requestPending).toBe(false);
    expect(body.data.requestDirection).toBeNull();
    // Leak guard: select never includes password — assert the whole payload.
    const serialized = JSON.stringify(body);
    expect(serialized).not.toMatch(/password/i);
    expect(serialized).not.toMatch(/privateKey/i);
  });

  it('200 isContact=false / isBlocked=false when no contact row', async () => {
    userFindUnique.mockResolvedValue({
      id: OTHER_ID,
      name: 'Anna',
      email: 'anna@test.de',
      avatarUrl: null,
      statusText: null,
      isOnline: false,
      lastSeen: null,
      createdAt: new Date('2020-01-01'),
    });
    contactFindUnique.mockResolvedValue(null);

    const res = await getUserById(
      authedRequest('/api/users/user-2', USER_ID),
      params({ id: OTHER_ID }),
    );
    const body = await res.json();
    expect(body.data.isContact).toBe(false);
    expect(body.data.isBlocked).toBe(false);
    expect(body.data.requestPending).toBe(false);
    expect(body.data.requestDirection).toBeNull();
  });

  it('requestPending=outgoing when my row is PENDING (isContact stays false)', async () => {
    userFindUnique.mockResolvedValue({
      id: OTHER_ID,
      name: 'Anna',
      email: 'anna@test.de',
      avatarUrl: null,
      statusText: null,
      isOnline: false,
      lastSeen: null,
      createdAt: new Date('2020-01-01'),
    });
    // My own row toward them is a pending outgoing request.
    contactFindUnique.mockResolvedValue({ status: 'PENDING', isBlocked: false });

    const res = await getUserById(
      authedRequest('/api/users/user-2', USER_ID),
      params({ id: OTHER_ID }),
    );
    const body = await res.json();
    expect(body.data.isContact).toBe(false);
    expect(body.data.requestPending).toBe(true);
    expect(body.data.requestDirection).toBe('outgoing');
  });

  it('requestPending=incoming when no own row but a reverse PENDING row exists', async () => {
    userFindUnique.mockResolvedValue({
      id: OTHER_ID,
      name: 'Anna',
      email: 'anna@test.de',
      avatarUrl: null,
      statusText: null,
      isOnline: false,
      lastSeen: null,
      createdAt: new Date('2020-01-01'),
    });
    // myRow (first lookup) = null → fall through to reverse lookup = PENDING.
    contactFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ status: 'PENDING', isBlocked: false });

    const res = await getUserById(
      authedRequest('/api/users/user-2', USER_ID),
      params({ id: OTHER_ID }),
    );
    const body = await res.json();
    expect(body.data.isContact).toBe(false);
    expect(body.data.requestPending).toBe(true);
    expect(body.data.requestDirection).toBe('incoming');
    // The reverse lookup is scoped target→me.
    expect(contactFindUnique).toHaveBeenLastCalledWith({
      where: { userId_contactId: { userId: OTHER_ID, contactId: USER_ID } },
    });
  });

  it('scopes the contact lookup to the requesting user (userId from token, not body)', async () => {
    userFindUnique.mockResolvedValue({
      id: OTHER_ID,
      name: 'Anna',
      email: 'anna@test.de',
      avatarUrl: null,
      statusText: null,
      isOnline: false,
      lastSeen: null,
      createdAt: new Date(),
    });
    contactFindUnique.mockResolvedValue(null);

    await getUserById(
      authedRequest('/api/users/user-2', USER_ID),
      params({ id: OTHER_ID }),
    );
    expect(contactFindUnique).toHaveBeenCalledWith({
      where: { userId_contactId: { userId: USER_ID, contactId: OTHER_ID } },
    });
  });

  it('DB error in handler → 500 (not masked as 401)', async () => {
    userFindUnique.mockRejectedValue(new Error('db down'));
    const res = await getUserById(
      authedRequest('/api/users/user-2', USER_ID),
      params({ id: OTHER_ID }),
    );
    // Auth succeeded; only the DB query failed → handleRouteError 500.
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('SRV_INTERNAL');
  });
});

// =========================================================================
// GET /api/users/[id] — presence masking (Spec §B2)
// =========================================================================

describe('GET /api/users/[id] — presence masking (Spec §B2)', () => {
  function userRow(settings: unknown) {
    return {
      id: OTHER_ID,
      name: 'Anna',
      email: 'anna@test.de',
      avatarUrl: null,
      statusText: null,
      isOnline: true,
      lastSeen: new Date('2026-01-01T00:00:00Z'),
      createdAt: new Date('2020-01-01'),
      settings,
    };
  }

  it('OFF: showOnlineStatus=false → isOnline:false; showLastSeen=false → lastSeen:null', async () => {
    userFindUnique.mockResolvedValue(userRow({ showOnlineStatus: false, showLastSeen: false }));
    contactFindUnique.mockResolvedValue(null);
    const body = await (
      await getUserById(authedRequest('/api/users/user-2', USER_ID), params({ id: OTHER_ID }))
    ).json();
    expect(body.data.isOnline).toBe(false);
    expect(body.data.lastSeen).toBeNull();
  });

  it('ON: settings true → presence passes through unchanged', async () => {
    userFindUnique.mockResolvedValue(userRow({ showOnlineStatus: true, showLastSeen: true }));
    contactFindUnique.mockResolvedValue(null);
    const body = await (
      await getUserById(authedRequest('/api/users/user-2', USER_ID), params({ id: OTHER_ID }))
    ).json();
    expect(body.data.isOnline).toBe(true);
    expect(body.data.lastSeen).toBe('2026-01-01T00:00:00.000Z');
  });

  it('DEFAULT: no settings row → presence visible (schema-default true)', async () => {
    userFindUnique.mockResolvedValue(userRow(null));
    contactFindUnique.mockResolvedValue(null);
    const body = await (
      await getUserById(authedRequest('/api/users/user-2', USER_ID), params({ id: OTHER_ID }))
    ).json();
    expect(body.data.isOnline).toBe(true);
    expect(body.data.lastSeen).toBe('2026-01-01T00:00:00.000Z');
  });

  it('selects settings for masking but never delivers the relation on the wire', async () => {
    userFindUnique.mockResolvedValue(userRow({ showOnlineStatus: false, showLastSeen: false }));
    contactFindUnique.mockResolvedValue(null);
    const res = await getUserById(
      authedRequest('/api/users/user-2', USER_ID),
      params({ id: OTHER_ID }),
    );
    const body = await res.json();
    expect(body.data).not.toHaveProperty('settings');
    expect(JSON.stringify(body)).not.toMatch(/showOnlineStatus|showLastSeen/);
    // The select DOES carry the settings relation (needed to mask).
    const sel = userFindUnique.mock.calls.at(-1)![0].select;
    expect(sel.settings).toEqual({ select: { showOnlineStatus: true, showLastSeen: true } });
  });
});

// =========================================================================
// PATCH /api/users/me  (mass-assignment whitelist + tenant scope)
// =========================================================================

describe('PATCH /api/users/me', () => {
  it('401 when unauthenticated', async () => {
    const res = await patchMe(
      makeRequest('/api/users/me', { method: 'PATCH', body: { name: 'x' } }),
    );
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe('AUTH_UNAUTHORIZED');
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it('updates only whitelisted name/statusText, scoped to auth.userId (IDOR-safe)', async () => {
    userUpdate.mockResolvedValue({
      id: USER_ID,
      email: 'a@test.de',
      name: 'New',
      avatarUrl: null,
      statusText: 'st',
    });
    const res = await patchMe(
      authedRequest('/api/users/me', USER_ID, {
        method: 'PATCH',
        body: {
          name: 'New',
          statusText: 'st',
          // mass-assignment attempts — must be dropped:
          id: OTHER_ID,
          email: 'attacker@evil.de',
          password: 'hacked',
          isOnline: true,
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(userUpdate).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { name: 'New', statusText: 'st' },
      select: expect.any(Object),
    });
    // The forbidden fields never reach Prisma:
    const data = userUpdate.mock.calls[0][0].data;
    expect(data).not.toHaveProperty('id');
    expect(data).not.toHaveProperty('email');
    expect(data).not.toHaveProperty('password');
    expect(data).not.toHaveProperty('isOnline');
  });

  it('400 when name present but empty/whitespace (no DB-constraint 500)', async () => {
    for (const badName of ['', '   ', '\t\n']) {
      const res = await patchMe(
        authedRequest('/api/users/me', USER_ID, {
          method: 'PATCH',
          body: { name: badName },
        }),
      );
      expect(res.status).toBe(400);
      expect((await res.json()).code).toBe('ACCOUNT_NAME_REQUIRED');
    }
    // Never reaches Prisma:
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it('400 when name present but null (Android explicitNulls) — no 500', async () => {
    const res = await patchMe(
      authedRequest('/api/users/me', USER_ID, {
        method: 'PATCH',
        body: { name: null },
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('ACCOUNT_NAME_REQUIRED');
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it('omitted fields produce an empty update data object', async () => {
    userUpdate.mockResolvedValue({ id: USER_ID });
    await patchMe(
      authedRequest('/api/users/me', USER_ID, { method: 'PATCH', body: {} }),
    );
    expect(userUpdate.mock.calls[0][0].data).toEqual({});
  });

  it('response never leaks password fields', async () => {
    userUpdate.mockResolvedValue({
      id: USER_ID,
      email: 'a@test.de',
      name: 'New',
      avatarUrl: null,
      statusText: null,
    });
    const res = await patchMe(
      authedRequest('/api/users/me', USER_ID, {
        method: 'PATCH',
        body: { name: 'New' },
      }),
    );
    expect(JSON.stringify(await res.json())).not.toMatch(/password/i);
  });

  it('500 with generic message when DB update fails (handleRouteError)', async () => {
    userUpdate.mockRejectedValue(new Error('constraint'));
    const res = await patchMe(
      authedRequest('/api/users/me', USER_ID, {
        method: 'PATCH',
        body: { name: 'New' },
      }),
    );
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('SRV_INTERNAL');
  });

  it('malformed JSON body → 500 (json() throws → handleRouteError, not masked as 401)', async () => {
    const res = await patchMe(
      authedRequest('/api/users/me', USER_ID, {
        method: 'PATCH',
        body: MALFORMED_BODY,
      }),
    );
    // Auth succeeded; the SyntaxError from request.json() is a server-side
    // failure → 500, consistent with the [id] and settings routes.
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('SRV_INTERNAL');
  });
});

// =========================================================================
// GET /api/users/me/settings  (lazy-create)
// =========================================================================

describe('GET /api/users/me/settings', () => {
  it('401 when unauthenticated', async () => {
    const res = await getSettings(makeRequest('/api/users/me/settings'));
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe('AUTH_UNAUTHORIZED');
  });

  it('returns existing settings (no create)', async () => {
    settingsFindUnique.mockResolvedValue({
      showLastSeen: false,
      showOnlineStatus: true,
      showReadReceipts: false,
      notificationSound: true,
      notificationPreview: false,
    });
    const res = await getSettings(authedRequest('/api/users/me/settings', USER_ID));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.showLastSeen).toBe(false);
    expect(settingsCreate).not.toHaveBeenCalled();
  });

  it('lazy-creates settings scoped to auth.userId when none exist', async () => {
    settingsFindUnique.mockResolvedValue(null);
    settingsCreate.mockResolvedValue({
      showLastSeen: true,
      showOnlineStatus: true,
      showReadReceipts: true,
      notificationSound: true,
      notificationPreview: true,
    });
    const res = await getSettings(authedRequest('/api/users/me/settings', USER_ID));
    expect(res.status).toBe(200);
    expect(settingsCreate).toHaveBeenCalledWith({ data: { userId: USER_ID } });
  });

  it('DB error → 500 (not masked as 401)', async () => {
    settingsFindUnique.mockRejectedValue(new Error('db down'));
    const res = await getSettings(authedRequest('/api/users/me/settings', USER_ID));
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('SRV_INTERNAL');
  });
});

// =========================================================================
// PATCH /api/users/me/settings  (whitelist + scope)
// =========================================================================

describe('PATCH /api/users/me/settings', () => {
  it('401 when unauthenticated', async () => {
    const res = await patchSettings(
      makeRequest('/api/users/me/settings', {
        method: 'PATCH',
        body: { showLastSeen: false },
      }),
    );
    expect(res.status).toBe(401);
  });

  it('upserts only whitelisted fields, dropping unknown/forbidden keys', async () => {
    settingsUpsert.mockResolvedValue({
      showLastSeen: false,
      showOnlineStatus: true,
      showReadReceipts: true,
      notificationSound: true,
      notificationPreview: true,
    });
    await patchSettings(
      authedRequest('/api/users/me/settings', USER_ID, {
        method: 'PATCH',
        body: {
          showLastSeen: false,
          // forbidden / unknown — must be dropped:
          userId: OTHER_ID,
          id: 'evil',
          isAdmin: true,
          notificationVolume: 11,
        },
      }),
    );
    const call = settingsUpsert.mock.calls[0][0];
    expect(call.where).toEqual({ userId: USER_ID });
    expect(call.update).toEqual({ showLastSeen: false });
    expect(call.create).toEqual({ userId: USER_ID, showLastSeen: false });
    expect(call.update).not.toHaveProperty('userId');
    expect(call.update).not.toHaveProperty('isAdmin');
    expect(call.update).not.toHaveProperty('notificationVolume');
  });

  it('returns the projected settings shape (no extra fields)', async () => {
    settingsUpsert.mockResolvedValue({
      showLastSeen: true,
      showOnlineStatus: true,
      showReadReceipts: true,
      notificationSound: true,
      notificationPreview: true,
      showPushPreview: false,
      // server-only field must not be echoed:
      userId: USER_ID,
    });
    const res = await patchSettings(
      authedRequest('/api/users/me/settings', USER_ID, {
        method: 'PATCH',
        body: { showLastSeen: true },
      }),
    );
    const body = await res.json();
    expect(Object.keys(body.data).sort()).toEqual(
      [
        'notificationPreview',
        'notificationSound',
        'showLastSeen',
        'showOnlineStatus',
        'showReadReceipts',
        'showPushPreview',
      ].sort(),
    );
    expect(body.data).not.toHaveProperty('userId');
  });

  it('accepts showPushPreview (opt-in push preview) into update/create', async () => {
    settingsUpsert.mockResolvedValue({
      showLastSeen: true,
      showOnlineStatus: true,
      showReadReceipts: true,
      notificationSound: true,
      notificationPreview: true,
      showPushPreview: true,
    });
    await patchSettings(
      authedRequest('/api/users/me/settings', USER_ID, {
        method: 'PATCH',
        body: { showPushPreview: true },
      }),
    );
    const call = settingsUpsert.mock.calls[0][0];
    expect(call.update).toEqual({ showPushPreview: true });
    expect(call.create).toEqual({ userId: USER_ID, showPushPreview: true });
  });

  it('malformed JSON → 500 (json() throws SyntaxError → handleRouteError)', async () => {
    const res = await patchSettings(
      authedRequest('/api/users/me/settings', USER_ID, {
        method: 'PATCH',
        body: MALFORMED_BODY,
      }),
    );
    // Auth succeeded; request.json() throws a SyntaxError → 500, not 401.
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('SRV_INTERNAL');
  });
});

// =========================================================================
// POST /api/users/me/avatar
// =========================================================================

function avatarForm(file: File | null): FormData {
  const fd = new FormData();
  if (file) fd.set('file', file);
  return fd;
}

describe('POST /api/users/me/avatar', () => {
  it('401 when unauthenticated', async () => {
    const req = makeRequest('/api/users/me/avatar', {
      method: 'POST',
      body: avatarForm(new File([new Uint8Array([1])], 'a.png', { type: 'image/png' })),
    });
    const res = await postAvatar(req);
    expect(res.status).toBe(401);
  });

  it('400 when no file provided', async () => {
    const req = authedRequest('/api/users/me/avatar', USER_ID, {
      method: 'POST',
      body: avatarForm(null),
    });
    const res = await postAvatar(req);
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('ACCOUNT_AVATAR_FILE_REQUIRED');
  });

  it('413 when file exceeds 10MB', async () => {
    const big = new File([new Uint8Array(11 * 1024 * 1024)], 'big.png', {
      type: 'image/png',
    });
    const req = authedRequest('/api/users/me/avatar', USER_ID, {
      method: 'POST',
      body: avatarForm(big),
    });
    const res = await postAvatar(req);
    expect(res.status).toBe(413);
    expect((await res.json()).code).toBe('ACCOUNT_AVATAR_TOO_LARGE');
  });

  it('400 when file is not an image', async () => {
    const txt = new File([new Uint8Array([1, 2, 3])], 'a.txt', {
      type: 'text/plain',
    });
    const req = authedRequest('/api/users/me/avatar', USER_ID, {
      method: 'POST',
      body: avatarForm(txt),
    });
    const res = await postAvatar(req);
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('ACCOUNT_AVATAR_INVALID_TYPE');
  });

  it('200 processes image, uploads under avatars/<userId>/ and stores key', async () => {
    uuidMock.mockReturnValue('AVATAR-UUID');
    sharpMock.mockReturnValue({
      resize: () => ({
        webp: () => ({ toBuffer: async () => Buffer.from('webp-bytes') }),
      }),
    });
    uploadToS3Mock.mockResolvedValue(undefined);
    userUpdate.mockResolvedValue({});

    const img = new File([new Uint8Array([1, 2, 3])], 'a.png', { type: 'image/png' });
    const req = authedRequest('/api/users/me/avatar', USER_ID, {
      method: 'POST',
      body: avatarForm(img),
    });
    const res = await postAvatar(req);
    expect(res.status).toBe(200);
    const body = await res.json();
    const expectedKey = `avatars/${USER_ID}/AVATAR-UUID.webp`;
    expect(body.data.avatarUrl).toBe(expectedKey);
    // Path-ownership: the S3 key is namespaced to the authed user.
    expect(uploadToS3Mock).toHaveBeenCalledWith(
      expectedKey,
      expect.any(Buffer),
      'image/webp',
    );
    expect(userUpdate).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { avatarUrl: expectedKey },
    });
  });

  it('500 when S3 upload fails (handleRouteError)', async () => {
    uuidMock.mockReturnValue('AVATAR-UUID');
    sharpMock.mockReturnValue({
      resize: () => ({
        webp: () => ({ toBuffer: async () => Buffer.from('x') }),
      }),
    });
    uploadToS3Mock.mockRejectedValue(new Error('s3 down'));

    const img = new File([new Uint8Array([1])], 'a.png', { type: 'image/png' });
    const req = authedRequest('/api/users/me/avatar', USER_ID, {
      method: 'POST',
      body: avatarForm(img),
    });
    const res = await postAvatar(req);
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('SRV_INTERNAL');
  });
});

// =========================================================================
// GET /api/users/me/avatar
// =========================================================================

describe('GET /api/users/me/avatar', () => {
  it('401 when unauthenticated', async () => {
    const res = await getAvatar(makeRequest('/api/users/me/avatar'));
    expect(res.status).toBe(401);
  });

  it('403 when requesting a foreign avatar without contact OR shared conversation', async () => {
    contactFindUnique.mockResolvedValue(null);
    participantFindFirst.mockResolvedValue(null); // keine gemeinsame Konversation
    const res = await getAvatar(
      authedRequest(`/api/users/me/avatar?userId=${OTHER_ID}`, USER_ID),
    );
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('ACCOUNT_AVATAR_ACCESS_DENIED');
    expect(getSignedDownloadUrlMock).not.toHaveBeenCalled();
  });

  it('200 for a non-contact foreign avatar when sharing an active conversation (group member)', async () => {
    contactFindUnique.mockResolvedValue(null); // kein Kontakt …
    participantFindFirst.mockResolvedValue({ conversationId: 'shared-conv' }); // … aber gemeinsame Gruppe
    userFindUnique.mockResolvedValue({ avatarUrl: `avatars/${OTHER_ID}/x.webp` });
    getSignedDownloadUrlMock.mockResolvedValue('https://s3.example/signed.webp');
    const res = await getAvatar(
      authedRequest(`/api/users/me/avatar?userId=${OTHER_ID}`, USER_ID),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).data.url).toBe('https://s3.example/signed.webp');
  });

  it('404 when own avatarUrl is null', async () => {
    userFindUnique.mockResolvedValue({ avatarUrl: null });
    const res = await getAvatar(authedRequest('/api/users/me/avatar', USER_ID));
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('ACCOUNT_AVATAR_NOT_FOUND');
  });

  it('200 returns a signed url + expiresIn for own avatar', async () => {
    userFindUnique.mockResolvedValue({ avatarUrl: `avatars/${USER_ID}/a.webp` });
    getSignedDownloadUrlMock.mockResolvedValue('https://signed.example/a');
    const res = await getAvatar(authedRequest('/api/users/me/avatar', USER_ID));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.url).toBe('https://signed.example/a');
    expect(body.data.expiresIn).toBe(3600);
  });

  it('200 list=true returns gallery scoped to avatars/<userId>/', async () => {
    listS3ObjectsMock.mockResolvedValue([
      `avatars/${USER_ID}/a.webp`,
      `avatars/${USER_ID}/b.webp`,
    ]);
    getSignedDownloadUrlMock.mockResolvedValue('https://signed/x');
    const res = await getAvatar(
      authedRequest('/api/users/me/avatar?list=true', USER_ID),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toHaveLength(2);
    expect(listS3ObjectsMock).toHaveBeenCalledWith(`avatars/${USER_ID}/`);
  });

  it('contact lookup for a foreign avatar is scoped to the requester', async () => {
    contactFindUnique.mockResolvedValue({ id: 'c1' });
    userFindUnique.mockResolvedValue({ avatarUrl: `avatars/${OTHER_ID}/a.webp` });
    getSignedDownloadUrlMock.mockResolvedValue('https://signed/x');
    await getAvatar(
      authedRequest(`/api/users/me/avatar?userId=${OTHER_ID}`, USER_ID),
    );
    expect(contactFindUnique).toHaveBeenCalledWith({
      where: { userId_contactId: { userId: USER_ID, contactId: OTHER_ID } },
    });
  });
});

// =========================================================================
// PATCH /api/users/me/avatar  (select from gallery — path-ownership)
// =========================================================================

describe('PATCH /api/users/me/avatar', () => {
  it('401 when unauthenticated', async () => {
    const res = await patchAvatar(
      makeRequest('/api/users/me/avatar', {
        method: 'PATCH',
        body: { avatarKey: `avatars/${USER_ID}/a.webp` },
      }),
    );
    expect(res.status).toBe(401);
  });

  it('400 when avatarKey missing', async () => {
    const res = await patchAvatar(
      authedRequest('/api/users/me/avatar', USER_ID, {
        method: 'PATCH',
        body: {},
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('ACCOUNT_AVATAR_INVALID_KEY');
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it('400 path-ownership: rejects key under another user prefix (IDOR-safe)', async () => {
    const res = await patchAvatar(
      authedRequest('/api/users/me/avatar', USER_ID, {
        method: 'PATCH',
        body: { avatarKey: `avatars/${OTHER_ID}/stolen.webp` },
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('ACCOUNT_AVATAR_INVALID_KEY');
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it('200 sets a key owned by the authed user', async () => {
    userUpdate.mockResolvedValue({});
    const key = `avatars/${USER_ID}/chosen.webp`;
    const res = await patchAvatar(
      authedRequest('/api/users/me/avatar', USER_ID, {
        method: 'PATCH',
        body: { avatarKey: key },
      }),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).data.avatarUrl).toBe(key);
    expect(userUpdate).toHaveBeenCalledWith({
      where: { id: USER_ID },
      data: { avatarUrl: key },
    });
  });
});

// =========================================================================
// PATCH /api/users/me/email
// =========================================================================

describe('PATCH /api/users/me/email', () => {
  it('401 when unauthenticated', async () => {
    const res = await patchEmail(
      makeRequest('/api/users/me/email', {
        method: 'PATCH',
        body: { newEmail: 'new@test.de', currentPassword: CORRECT_PW },
      }),
    );
    expect(res.status).toBe(401);
  });

  it('400 invalid email format (short-circuits before DB)', async () => {
    const res = await patchEmail(
      authedRequest('/api/users/me/email', USER_ID, {
        method: 'PATCH',
        body: { newEmail: 'nope', currentPassword: CORRECT_PW },
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('ACCOUNT_EMAIL_INVALID');
    expect(userFindUnique).not.toHaveBeenCalled();
  });

  it('400 when newEmail is not a string', async () => {
    const res = await patchEmail(
      authedRequest('/api/users/me/email', USER_ID, {
        method: 'PATCH',
        body: { newEmail: 123, currentPassword: CORRECT_PW },
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('ACCOUNT_EMAIL_INVALID');
  });

  it('404 when authed user record missing', async () => {
    userFindUnique.mockResolvedValue(null);
    const res = await patchEmail(
      authedRequest('/api/users/me/email', USER_ID, {
        method: 'PATCH',
        body: { newEmail: 'new@test.de', currentPassword: CORRECT_PW },
      }),
    );
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('ACCOUNT_USER_NOT_FOUND');
  });

  it('401 when current password is wrong (real bcrypt compare)', async () => {
    userFindUnique.mockResolvedValue({
      id: USER_ID,
      email: 'old@test.de',
      password: PW_HASH,
    });
    const res = await patchEmail(
      authedRequest('/api/users/me/email', USER_ID, {
        method: 'PATCH',
        body: { newEmail: 'new@test.de', currentPassword: 'WrongPass1' },
      }),
    );
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe('ACCOUNT_CURRENT_PASSWORD_WRONG');
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it('400 when newEmail equals current email', async () => {
    userFindUnique.mockResolvedValue({
      id: USER_ID,
      email: 'same@test.de',
      password: PW_HASH,
    });
    const res = await patchEmail(
      authedRequest('/api/users/me/email', USER_ID, {
        method: 'PATCH',
        body: { newEmail: 'same@test.de', currentPassword: CORRECT_PW },
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('ACCOUNT_EMAIL_UNCHANGED');
  });

  it('409 when target email already registered', async () => {
    userFindUnique
      .mockResolvedValueOnce({ id: USER_ID, email: 'old@test.de', password: PW_HASH })
      .mockResolvedValueOnce({ id: OTHER_ID, email: 'new@test.de' });
    const res = await patchEmail(
      authedRequest('/api/users/me/email', USER_ID, {
        method: 'PATCH',
        body: { newEmail: 'new@test.de', currentPassword: CORRECT_PW },
      }),
    );
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('ACCOUNT_EMAIL_TAKEN');
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it('200 updates email scoped to auth.userId, no password leak in response', async () => {
    userFindUnique
      .mockResolvedValueOnce({ id: USER_ID, email: 'old@test.de', password: PW_HASH })
      .mockResolvedValueOnce(null);
    userUpdate.mockResolvedValue({
      id: USER_ID,
      email: 'new@test.de',
      name: 'Robin',
      avatarUrl: null,
      statusText: null,
      lastSeen: null,
      isOnline: false,
      createdAt: new Date(),
    });
    const res = await patchEmail(
      authedRequest('/api/users/me/email', USER_ID, {
        method: 'PATCH',
        body: { newEmail: 'new@test.de', currentPassword: CORRECT_PW },
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.email).toBe('new@test.de');
    expect(userUpdate.mock.calls[0][0].where).toEqual({ id: USER_ID });
    // Token-Widerruf (Audit #16): tokenVersion-Bump + RefreshToken-Revoke bei E-Mail-Change.
    expect(userUpdate.mock.calls[0][0].data.tokenVersion).toEqual({ increment: 1 });
    expect(userUpdate.mock.calls[0][0].data.email).toBe('new@test.de');
    expect(refreshTokenUpdateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(JSON.stringify(body)).not.toMatch(/password/i);
  });

  it('missing currentPassword compares against empty string → 401', async () => {
    userFindUnique.mockResolvedValue({
      id: USER_ID,
      email: 'old@test.de',
      password: PW_HASH,
    });
    const res = await patchEmail(
      authedRequest('/api/users/me/email', USER_ID, {
        method: 'PATCH',
        body: { newEmail: 'new@test.de' },
      }),
    );
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe('ACCOUNT_CURRENT_PASSWORD_WRONG');
  });

  it('500 when update throws (handleRouteError generic message)', async () => {
    userFindUnique
      .mockResolvedValueOnce({ id: USER_ID, email: 'old@test.de', password: PW_HASH })
      .mockResolvedValueOnce(null);
    userUpdate.mockRejectedValue(new Error('db'));
    const res = await patchEmail(
      authedRequest('/api/users/me/email', USER_ID, {
        method: 'PATCH',
        body: { newEmail: 'new@test.de', currentPassword: CORRECT_PW },
      }),
    );
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('SRV_INTERNAL');
  });
});

// =========================================================================
// PATCH /api/users/me/password
// =========================================================================

describe('PATCH /api/users/me/password', () => {
  it('401 when unauthenticated', async () => {
    const res = await patchPassword(
      makeRequest('/api/users/me/password', {
        method: 'PATCH',
        body: { currentPassword: CORRECT_PW, newPassword: 'Newpass1' },
      }),
    );
    expect(res.status).toBe(401);
  });

  it('404 when authed user record missing', async () => {
    userFindUnique.mockResolvedValue(null);
    const res = await patchPassword(
      authedRequest('/api/users/me/password', USER_ID, {
        method: 'PATCH',
        body: { currentPassword: CORRECT_PW, newPassword: 'Newpass1' },
      }),
    );
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('ACCOUNT_USER_NOT_FOUND');
  });

  it('401 when current password wrong', async () => {
    userFindUnique.mockResolvedValue({ id: USER_ID, password: PW_HASH });
    const res = await patchPassword(
      authedRequest('/api/users/me/password', USER_ID, {
        method: 'PATCH',
        body: { currentPassword: 'WrongPass1', newPassword: 'Newpass1' },
      }),
    );
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe('ACCOUNT_CURRENT_PASSWORD_WRONG');
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it('400 when new password fails policy (too short)', async () => {
    userFindUnique.mockResolvedValue({ id: USER_ID, password: PW_HASH });
    const res = await patchPassword(
      authedRequest('/api/users/me/password', USER_ID, {
        method: 'PATCH',
        body: { currentPassword: CORRECT_PW, newPassword: 'Ab1' },
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(
      'Passwort muss mindestens 8 Zeichen lang sein',
    );
  });

  it('400 when new password missing uppercase', async () => {
    userFindUnique.mockResolvedValue({ id: USER_ID, password: PW_HASH });
    const res = await patchPassword(
      authedRequest('/api/users/me/password', USER_ID, {
        method: 'PATCH',
        body: { currentPassword: CORRECT_PW, newPassword: 'lowercase1' },
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(
      'Passwort braucht mindestens einen Großbuchstaben',
    );
  });

  it('400 when new password equals current password', async () => {
    userFindUnique.mockResolvedValue({ id: USER_ID, password: PW_HASH });
    const res = await patchPassword(
      authedRequest('/api/users/me/password', USER_ID, {
        method: 'PATCH',
        body: { currentPassword: CORRECT_PW, newPassword: CORRECT_PW },
      }),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe(
      'Neues Passwort muss sich vom alten unterscheiden',
    );
    expect(userUpdate).not.toHaveBeenCalled();
  });

  it('200 hashes + stores new password scoped to auth.userId, never echoes it', async () => {
    userFindUnique.mockResolvedValue({ id: USER_ID, password: PW_HASH });
    userUpdate.mockResolvedValue({});
    const res = await patchPassword(
      authedRequest('/api/users/me/password', USER_ID, {
        method: 'PATCH',
        body: { currentPassword: CORRECT_PW, newPassword: 'Newpass1' },
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.success).toBe(true);
    const call = userUpdate.mock.calls[0][0];
    expect(call.where).toEqual({ id: USER_ID });
    // stored value is a bcrypt hash, never the cleartext:
    expect(call.data.password).not.toBe('Newpass1');
    expect(call.data.password).toMatch(/^\$2[aby]\$/);
    // Token-Widerruf (Audit #16): tokenVersion-Bump + RefreshToken-Revoke bei Passwort-Change.
    expect(call.data.tokenVersion).toEqual({ increment: 1 });
    expect(refreshTokenUpdateMany).toHaveBeenCalledWith({
      where: { userId: USER_ID, revokedAt: null },
      data: { revokedAt: expect.any(Date) },
    });
    expect(JSON.stringify(body)).not.toMatch(/Newpass1/);
  });

  it('500 when DB update throws', async () => {
    userFindUnique.mockResolvedValue({ id: USER_ID, password: PW_HASH });
    userUpdate.mockRejectedValue(new Error('db'));
    const res = await patchPassword(
      authedRequest('/api/users/me/password', USER_ID, {
        method: 'PATCH',
        body: { currentPassword: CORRECT_PW, newPassword: 'Newpass1' },
      }),
    );
    expect(res.status).toBe(500);
    expect((await res.json()).code).toBe('SRV_INTERNAL');
  });
});
