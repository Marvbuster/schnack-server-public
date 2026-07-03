import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * PURE UNIT TESTS for the conversation route handlers.
 *
 * Boundary mocking only:
 *  - `@/lib/prisma`   → the entire Prisma client (no DB).
 *  - `global.io`      → spied via the shared `installIoSpy()` helper.
 *
 * The real route logic (auth, validation, ADMIN-promotion, per-recipient merge,
 * socket-emit payloads, error mapping) runs and is what we assert on.
 *
 * These tests deliberately do NOT touch the integration suite in
 * `api-conversations.test.ts` (which fetches a live server).
 */

// ---------------------------------------------------------------------------
// Prisma mock — hoisted so it exists before the route modules import it.
// ---------------------------------------------------------------------------
const { prismaMock } = vi.hoisted(() => {
  const fn = () => vi.fn();
  return {
    prismaMock: {
      conversation: {
        findFirst: fn(),
        findUnique: fn(),
        create: fn(),
        delete: fn(),
      },
      conversationParticipant: {
        findUnique: fn(),
        findMany: fn(),
        update: fn(),
        count: fn(),
        create: fn(),
      },
      user: {
        findMany: fn(),
        findUnique: fn(),
      },
      message: {
        create: fn(),
        findMany: fn(),
      },
    },
  };
});

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }));

// route-utils logs to console.error on the 500 path — silence it so test
// output stays clean, but keep the real status-mapping behaviour.
vi.spyOn(console, 'error').mockImplementation(() => {});

import { POST as createDirect, GET as listConversations } from '@/app/api/conversations/route';
import { POST as createGroup } from '@/app/api/conversations/group/route';
import { GET as getMedia } from '@/app/api/conversations/[id]/media/route';
import { POST as addMembers } from '@/app/api/conversations/[id]/members/route';
import {
  DELETE as removeMember,
  PATCH as changeRole,
} from '@/app/api/conversations/[id]/members/[uid]/route';
import { DELETE as deleteGroup } from '@/app/api/conversations/[id]/route';
import { POST as leaveGroup } from '@/app/api/conversations/[id]/leave/route';

import {
  authedRequest,
  makeRequest,
  MALFORMED_BODY,
  params,
  installIoSpy,
  type IoSpy,
} from './helpers/request';

const ME = 'user-me';
const OTHER = 'user-other';

beforeEach(() => {
  // Reset every mock fn between tests.
  for (const model of Object.values(prismaMock)) {
    for (const fn of Object.values(model as Record<string, ReturnType<typeof vi.fn>>)) {
      fn.mockReset();
    }
  }
});

// ===========================================================================
// POST /api/conversations  (create 1:1 / DIRECT)
// ===========================================================================
describe('POST /api/conversations (direct)', () => {
  it('401 when unauthenticated (no Bearer token)', async () => {
    const res = await createDirect(makeRequest('/api/conversations', { method: 'POST', body: { participantId: OTHER } }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Unauthorized' });
  });

  it('400 when participantId is missing', async () => {
    const res = await createDirect(authedRequest('/api/conversations', ME, { method: 'POST', body: {} }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'participantId erforderlich' });
  });

  it('400 when trying to start a conversation with yourself', async () => {
    const res = await createDirect(
      authedRequest('/api/conversations', ME, { method: 'POST', body: { participantId: ME } }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Kann keine Konversation mit sich selbst erstellen' });
  });

  it('returns the existing conversation (mapping pp.user) without creating', async () => {
    prismaMock.conversation.findFirst.mockResolvedValue({
      id: 'conv-1',
      type: 'DIRECT',
      participants: [
        { user: { id: ME, name: 'Me', avatarUrl: null, isOnline: true } },
        { user: { id: OTHER, name: 'Other', avatarUrl: null, isOnline: false } },
      ],
    });

    const res = await createDirect(
      authedRequest('/api/conversations', ME, { method: 'POST', body: { participantId: OTHER } }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(prismaMock.conversation.create).not.toHaveBeenCalled();
    // participants flattened to user objects
    expect(json.data.participants).toEqual([
      { id: ME, name: 'Me', avatarUrl: null, isOnline: true },
      { id: OTHER, name: 'Other', avatarUrl: null, isOnline: false },
    ]);
    expect(json.data.id).toBe('conv-1');
  });

  it('creates a new DIRECT conversation and maps the GET shape', async () => {
    prismaMock.conversation.findFirst.mockResolvedValue(null);
    prismaMock.conversation.create.mockResolvedValue({
      id: 'conv-new',
      type: 'DIRECT',
      name: null,
      avatarUrl: null,
      lastMessageAt: null,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      participants: [
        { user: { id: ME, name: 'Me', avatarUrl: null, isOnline: true, lastSeen: null } },
        { user: { id: OTHER, name: 'Other', avatarUrl: null, isOnline: false, lastSeen: null } },
      ],
    });

    const res = await createDirect(
      authedRequest('/api/conversations', ME, { method: 'POST', body: { participantId: OTHER } }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data).toMatchObject({
      id: 'conv-new',
      type: 'DIRECT',
      lastMessagePreview: null,
      unreadCount: 0,
      isPinned: false,
      isMuted: false,
    });
    expect(json.data.participants).toHaveLength(2);

    // creation is correctly tenant-scoped: createdBy + participants come from
    // the auth token, never trusting a client-supplied owner.
    const createArg = prismaMock.conversation.create.mock.calls[0][0];
    expect(createArg.data.createdBy).toBe(ME);
    expect(createArg.data.participants.create).toEqual([
      { userId: ME, role: 'MEMBER' },
      { userId: OTHER, role: 'MEMBER' },
    ]);
  });

  it('500 with generic message when create throws (non-Unauthorized errors masked)', async () => {
    prismaMock.conversation.findFirst.mockResolvedValue(null);
    prismaMock.conversation.create.mockRejectedValue(new Error('db boom'));

    const res = await createDirect(
      authedRequest('/api/conversations', ME, { method: 'POST', body: { participantId: OTHER } }),
    );
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json).toEqual({ error: 'Fehler beim Erstellen der Konversation' });
    // internal error string must not leak
    expect(JSON.stringify(json)).not.toContain('db boom');
  });

  it('malformed JSON body → 500 (json() throws → handleRouteError, not masked as 401)', async () => {
    // Auth succeeds (checked before the try), then request.json() throws a
    // SyntaxError → handleRouteError → 500.
    const res = await createDirect(
      authedRequest('/api/conversations', ME, { method: 'POST', body: MALFORMED_BODY }),
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Fehler beim Erstellen der Konversation' });
  });
});

// ===========================================================================
// GET /api/conversations  (list)
// ===========================================================================
describe('GET /api/conversations (list)', () => {
  it('401 when unauthenticated', async () => {
    const res = await listConversations(makeRequest('/api/conversations'));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Unauthorized' });
  });

  it('prefers the per-recipient encrypted copy for the preview (E2E merge)', async () => {
    prismaMock.conversationParticipant.findMany.mockResolvedValue([
      {
        unreadCount: 3,
        isPinned: true,
        isMuted: false,
        conversation: {
          id: 'c1',
          type: 'DIRECT',
          name: null,
          avatarUrl: null,
          lastMessageAt: new Date('2026-02-02T00:00:00Z'),
          createdAt: new Date('2026-01-01T00:00:00Z'),
          participants: [{ user: { id: ME, name: 'Me' } }],
          messages: [
            {
              content: 'FALLBACK-PLAINTEXT-SHOULD-NOT-WIN',
              senderId: OTHER,
              contentType: 'text',
              recipients: [{ content: 'ENC-FOR-ME' }],
            },
          ],
        },
      },
    ]);

    const res = await listConversations(authedRequest('/api/conversations', ME));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data[0].lastMessagePreview).toBe('ENC-FOR-ME');
    expect(json.data[0].lastMessageSenderId).toBe(OTHER);
    expect(json.data[0].unreadCount).toBe(3);
    // tenant scope: only my participant rows are queried
    expect(prismaMock.conversationParticipant.findMany.mock.calls[0][0].where).toMatchObject({
      userId: ME,
      leftAt: null,
    });
  });

  it('falls back to message.content when there is no per-recipient copy', async () => {
    prismaMock.conversationParticipant.findMany.mockResolvedValue([
      {
        unreadCount: 0,
        isPinned: false,
        isMuted: false,
        conversation: {
          id: 'c2',
          type: 'GROUP',
          name: 'G',
          avatarUrl: null,
          lastMessageAt: null,
          createdAt: new Date('2026-01-01T00:00:00Z'),
          participants: [],
          messages: [{ content: 'system-msg', senderId: ME, contentType: 'system', recipients: [] }],
        },
      },
    ]);

    const res = await listConversations(authedRequest('/api/conversations', ME));
    const json = await res.json();
    expect(json.data[0].lastMessagePreview).toBe('system-msg');
  });

  it('null preview when conversation has no messages', async () => {
    prismaMock.conversationParticipant.findMany.mockResolvedValue([
      {
        unreadCount: 0,
        isPinned: false,
        isMuted: false,
        conversation: {
          id: 'c3',
          type: 'DIRECT',
          name: null,
          avatarUrl: null,
          lastMessageAt: null,
          createdAt: new Date('2026-01-01T00:00:00Z'),
          participants: [],
          messages: [],
        },
      },
    ]);

    const res = await listConversations(authedRequest('/api/conversations', ME));
    const json = await res.json();
    expect(json.data[0].lastMessagePreview).toBeNull();
    expect(json.data[0].lastMessageSenderId).toBeNull();
  });

  it('500 when the DB query throws (handleRouteError, not masked as 401)', async () => {
    // Auth succeeded; only the DB query failed → 500, not a masked 401.
    prismaMock.conversationParticipant.findMany.mockRejectedValue(new Error('db down'));
    const res = await listConversations(authedRequest('/api/conversations', ME));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Konversationen konnten nicht geladen werden' });
  });

  // ── Presence masking (Spec §B2) ─────────────────────────────────────────
  function listRowWithParticipant(settings: unknown) {
    return [
      {
        unreadCount: 0,
        isPinned: false,
        isMuted: false,
        conversation: {
          id: 'c-mask',
          type: 'DIRECT',
          name: null,
          avatarUrl: null,
          lastMessageAt: null,
          createdAt: new Date('2026-01-01T00:00:00Z'),
          participants: [
            {
              user: {
                id: OTHER,
                name: 'Other',
                avatarUrl: null,
                isOnline: true,
                lastSeen: new Date('2026-01-01T00:00:00Z'),
                settings,
              },
            },
          ],
          messages: [],
        },
      },
    ];
  }

  it('masking OFF: showOnlineStatus=false → isOnline:false; showLastSeen=false → lastSeen:null', async () => {
    prismaMock.conversationParticipant.findMany.mockResolvedValue(
      listRowWithParticipant({ showOnlineStatus: false, showLastSeen: false }),
    );
    const json = await (await listConversations(authedRequest('/api/conversations', ME))).json();
    const p = json.data[0].participants[0];
    expect(p.isOnline).toBe(false);
    expect(p.lastSeen).toBeNull();
    expect(p).not.toHaveProperty('settings');
  });

  it('masking ON/DEFAULT: settings true OR absent → presence passes through, settings stripped', async () => {
    for (const settings of [{ showOnlineStatus: true, showLastSeen: true }, null]) {
      prismaMock.conversationParticipant.findMany.mockResolvedValue(
        listRowWithParticipant(settings),
      );
      const json = await (await listConversations(authedRequest('/api/conversations', ME))).json();
      const p = json.data[0].participants[0];
      expect(p.isOnline).toBe(true);
      expect(p.lastSeen).toBe('2026-01-01T00:00:00.000Z');
      expect(p).not.toHaveProperty('settings');
    }
  });
});

// ===========================================================================
// POST /api/conversations/group
// ===========================================================================
describe('POST /api/conversations/group', () => {
  let io: IoSpy;
  beforeEach(() => {
    io = installIoSpy();
  });
  afterEach(() => io.restore());

  it('401 when unauthenticated', async () => {
    const res = await createGroup(
      makeRequest('/api/conversations/group', { method: 'POST', body: { name: 'G', participantIds: [OTHER] } }),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Unauthorized' });
  });

  it('400 when name is blank (whitespace only)', async () => {
    const res = await createGroup(
      authedRequest('/api/conversations/group', ME, { method: 'POST', body: { name: '   ', participantIds: [OTHER] } }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Gruppenname erforderlich' });
  });

  it('400 when participantIds is not a non-empty array', async () => {
    const res = await createGroup(
      authedRequest('/api/conversations/group', ME, { method: 'POST', body: { name: 'G', participantIds: [] } }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Mindestens ein weiterer Teilnehmer erforderlich' });
  });

  it('404 when one or more users do not exist', async () => {
    // creator + OTHER = 2 expected, but DB only returns 1 row
    prismaMock.user.findMany.mockResolvedValue([{ id: ME }]);
    const res = await createGroup(
      authedRequest('/api/conversations/group', ME, { method: 'POST', body: { name: 'G', participantIds: [OTHER] } }),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Ein oder mehrere Nutzer nicht gefunden' });
  });

  it('creates GROUP, sets creator ADMIN, emits group:created per participant, writes system msg', async () => {
    prismaMock.user.findMany.mockResolvedValue([{ id: ME }, { id: OTHER }]);
    prismaMock.conversation.create.mockResolvedValue({
      id: 'g1',
      type: 'GROUP',
      name: 'Crew',
      avatarUrl: null,
      lastMessageAt: null,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      participants: [
        { role: 'ADMIN', user: { id: ME, name: 'Me', avatarUrl: null, isOnline: true } },
        { role: 'MEMBER', user: { id: OTHER, name: 'Other', avatarUrl: null, isOnline: false } },
      ],
    });
    prismaMock.message.create.mockResolvedValue({});

    const res = await createGroup(
      authedRequest('/api/conversations/group', ME, { method: 'POST', body: { name: '  Crew  ', participantIds: [OTHER] } }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();

    // creator gets ADMIN role in the create payload
    const createArg = prismaMock.conversation.create.mock.calls[0][0];
    expect(createArg.data.createdBy).toBe(ME);
    expect(createArg.data.participants.create).toEqual([
      { userId: ME, role: 'ADMIN' },
      { userId: OTHER, role: 'MEMBER' },
    ]);
    // name trimmed
    expect(createArg.data.name).toBe('Crew');

    // mapped participants include role
    expect(json.data.participants).toContainEqual({
      id: OTHER, name: 'Other', avatarUrl: null, isOnline: false, role: 'MEMBER',
    });

    // socket: only the *other* participant(s) get group:created (loop over participantIds)
    const emittedToOther = io.emittedTo(`user:${OTHER}`);
    expect(emittedToOther).toHaveLength(1);
    expect(emittedToOther[0].event).toBe('group:created');
    expect((emittedToOther[0].payload as any).id).toBe('g1');
    // creator (ME) is NOT in participantIds, so no self-emit
    expect(io.emittedTo(`user:${ME}`)).toHaveLength(0);

    // system message written with trimmed name
    expect(prismaMock.message.create.mock.calls[0][0].data.content).toBe('Gruppe "Crew" wurde erstellt');
    expect(prismaMock.message.create.mock.calls[0][0].data.contentType).toBe('system');
  });

  it('masks participant presence in BOTH the response and the group:created emit (Spec §B2)', async () => {
    prismaMock.user.findMany.mockResolvedValue([{ id: ME }, { id: OTHER }]);
    prismaMock.conversation.create.mockResolvedValue({
      id: 'g-mask',
      type: 'GROUP',
      name: 'Crew',
      avatarUrl: null,
      lastMessageAt: null,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      participants: [
        { role: 'ADMIN', user: { id: ME, name: 'Me', avatarUrl: null, isOnline: true, settings: null } },
        {
          role: 'MEMBER',
          user: {
            id: OTHER,
            name: 'Other',
            avatarUrl: null,
            isOnline: true,
            settings: { showOnlineStatus: false, showLastSeen: false },
          },
        },
      ],
    });
    prismaMock.message.create.mockResolvedValue({});

    const res = await createGroup(
      authedRequest('/api/conversations/group', ME, { method: 'POST', body: { name: 'Crew', participantIds: [OTHER] } }),
    );
    const json = await res.json();

    // Response: OTHER (showOnlineStatus=false) is masked to isOnline:false, role kept.
    const other = json.data.participants.find((p: { id: string }) => p.id === OTHER);
    expect(other).toEqual({ id: OTHER, name: 'Other', avatarUrl: null, isOnline: false, role: 'MEMBER' });
    expect(other).not.toHaveProperty('settings');
    // ME (no settings) stays visible.
    const me = json.data.participants.find((p: { id: string }) => p.id === ME);
    expect(me.isOnline).toBe(true);
    expect(me).not.toHaveProperty('settings');

    // Socket emit carries the SAME masked payload (no settings leak).
    const emitted = io.emittedTo(`user:${OTHER}`)[0].payload as {
      participants: Array<Record<string, unknown>>;
    };
    const emittedOther = emitted.participants.find((p) => p.id === OTHER);
    expect(emittedOther).toEqual({ id: OTHER, name: 'Other', avatarUrl: null, isOnline: false, role: 'MEMBER' });
    expect(JSON.stringify(emitted)).not.toMatch(/showOnlineStatus|showLastSeen/);
  });

  it('io-undefined branch: no throw, still succeeds when global.io is absent', async () => {
    io.restore(); // remove the spy → globalThis.io undefined
    prismaMock.user.findMany.mockResolvedValue([{ id: ME }, { id: OTHER }]);
    prismaMock.conversation.create.mockResolvedValue({
      id: 'g2', type: 'GROUP', name: 'NoIo', avatarUrl: null, lastMessageAt: null,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      participants: [{ role: 'ADMIN', user: { id: ME, name: 'Me' } }],
    });
    prismaMock.message.create.mockResolvedValue({});

    const res = await createGroup(
      authedRequest('/api/conversations/group', ME, { method: 'POST', body: { name: 'NoIo', participantIds: [OTHER] } }),
    );
    expect(res.status).toBe(200);
    // re-install for the afterEach restore() to have something to undo
    io = installIoSpy();
  });

  it('500 generic message when create throws (error masked)', async () => {
    prismaMock.user.findMany.mockResolvedValue([{ id: ME }, { id: OTHER }]);
    prismaMock.conversation.create.mockRejectedValue(new Error('insert failed'));
    const res = await createGroup(
      authedRequest('/api/conversations/group', ME, { method: 'POST', body: { name: 'G', participantIds: [OTHER] } }),
    );
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json).toEqual({ error: 'Gruppe konnte nicht erstellt werden' });
    expect(JSON.stringify(json)).not.toContain('insert failed');
  });
});

// ===========================================================================
// GET /api/conversations/[id]/media
// ===========================================================================
describe('GET /api/conversations/[id]/media', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-24T12:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('401 when unauthenticated', async () => {
    const res = await getMedia(makeRequest('/api/conversations/c1/media'), params({ id: 'c1' }));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Unauthorized' });
  });

  it('403 when the caller is not a participant', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue(null);
    const res = await getMedia(authedRequest('/api/conversations/c1/media', ME), params({ id: 'c1' }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Kein Zugriff' });
  });

  it('403 when the participant has left (leftAt set)', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ leftAt: new Date() });
    const res = await getMedia(authedRequest('/api/conversations/c1/media', ME), params({ id: 'c1' }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Kein Zugriff' });
  });

  it('returns media page, hasMore=false when count <= limit', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ leftAt: null });
    prismaMock.message.findMany.mockResolvedValue([
      { id: 'm1', senderId: ME, mediaUrl: 'enc://1', mediaWidth: 10, mediaHeight: 20, createdAt: new Date('2026-06-01T00:00:00Z') },
    ]);
    const res = await getMedia(
      authedRequest('/api/conversations/c1/media?limit=30', ME),
      params({ id: 'c1' }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data).toHaveLength(1);
    expect(json.pagination).toEqual({ hasMore: false, nextCursor: null });
    // only media types queried, scoped to this conversation
    const where = prismaMock.message.findMany.mock.calls[0][0].where;
    expect(where.conversationId).toBe('c1');
    expect(where.type).toEqual({ in: ['IMAGE', 'VIDEO'] });
  });

  it('hasMore=true and slices to limit, nextCursor = last visible createdAt', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ leftAt: null });
    // limit=1 → take 2; return 2 → hasMore true, slice to 1
    const visible = new Date('2026-06-02T00:00:00Z');
    prismaMock.message.findMany.mockResolvedValue([
      { id: 'm1', senderId: ME, mediaUrl: 'enc://1', mediaWidth: 1, mediaHeight: 1, createdAt: visible },
      { id: 'm2', senderId: ME, mediaUrl: 'enc://2', mediaWidth: 1, mediaHeight: 1, createdAt: new Date('2026-06-01T00:00:00Z') },
    ]);
    const res = await getMedia(
      authedRequest('/api/conversations/c1/media?limit=1', ME),
      params({ id: 'c1' }),
    );
    const json = await res.json();
    expect(json.data).toHaveLength(1);
    expect(json.pagination.hasMore).toBe(true);
    expect(json.pagination.nextCursor).toBe(visible.toISOString());
    // take = limit + 1
    expect(prismaMock.message.findMany.mock.calls[0][0].take).toBe(2);
  });

  it('limit is capped at 50 even if client requests more', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ leftAt: null });
    prismaMock.message.findMany.mockResolvedValue([]);
    await getMedia(
      authedRequest('/api/conversations/c1/media?limit=9999', ME),
      params({ id: 'c1' }),
    );
    expect(prismaMock.message.findMany.mock.calls[0][0].take).toBe(51); // 50 + 1
  });

  it('applies the `before` cursor as createdAt:{lt}', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ leftAt: null });
    prismaMock.message.findMany.mockResolvedValue([]);
    await getMedia(
      authedRequest('/api/conversations/c1/media?before=2026-06-10T00:00:00.000Z', ME),
      params({ id: 'c1' }),
    );
    const where = prismaMock.message.findMany.mock.calls[0][0].where;
    expect(where.createdAt).toEqual({ lt: new Date('2026-06-10T00:00:00.000Z') });
  });

  it('500 generic message when query throws (masked)', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ leftAt: null });
    prismaMock.message.findMany.mockRejectedValue(new Error('media boom'));
    const res = await getMedia(authedRequest('/api/conversations/c1/media', ME), params({ id: 'c1' }));
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json).toEqual({ error: 'Medien konnten nicht geladen werden' });
    expect(JSON.stringify(json)).not.toContain('media boom');
  });
});

// ===========================================================================
// DELETE /api/conversations/[id]/members/[uid]
// ===========================================================================
describe('DELETE /api/conversations/[id]/members/[uid]', () => {
  let io: IoSpy;
  beforeEach(() => {
    io = installIoSpy();
  });
  afterEach(() => io.restore());

  const reqDel = () =>
    authedRequest('/api/conversations/g1/members/u2', ME, { method: 'DELETE' });

  it('401 when unauthenticated', async () => {
    const res = await removeMember(
      makeRequest('/api/conversations/g1/members/u2', { method: 'DELETE' }),
      params({ id: 'g1', uid: 'u2' }),
    );
    expect(res.status).toBe(401);
  });

  it('404 when conversation missing or not a GROUP', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'DIRECT' });
    const res = await removeMember(reqDel(), params({ id: 'g1', uid: 'u2' }));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Gruppe nicht gefunden' });
  });

  it('403 when requester is below MODERATOR (plain MEMBER)', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ role: 'MEMBER', leftAt: null });
    const res = await removeMember(reqDel(), params({ id: 'g1', uid: 'u2' }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Keine Berechtigung für diese Aktion' });
  });

  it('400 when an admin targets themselves (use /leave)', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ role: 'ADMIN', leftAt: null });
    const res = await removeMember(
      authedRequest('/api/conversations/g1/members/' + ME, ME, { method: 'DELETE' }),
      params({ id: 'g1', uid: ME }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Verwende /leave um die Gruppe zu verlassen' });
  });

  it('404 when target is not a member', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
    // 1st findUnique = requester (admin), 2nd = target (missing)
    prismaMock.conversationParticipant.findUnique
      .mockResolvedValueOnce({ role: 'ADMIN', leftAt: null })
      .mockResolvedValueOnce(null);
    const res = await removeMember(reqDel(), params({ id: 'g1', uid: 'u2' }));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Nutzer ist kein Mitglied' });
  });

  it('removes member: sets leftAt, system msg, emits member-removed + group:updated', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
    prismaMock.conversationParticipant.findUnique
      .mockResolvedValueOnce({ role: 'ADMIN', leftAt: null }) // requester
      .mockResolvedValueOnce({ id: 'part-u2', leftAt: null }); // target
    prismaMock.conversationParticipant.update.mockResolvedValue({});
    prismaMock.user.findUnique.mockResolvedValue({ name: 'Bob' });
    prismaMock.message.create.mockResolvedValue({});

    const res = await removeMember(reqDel(), params({ id: 'g1', uid: 'u2' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });

    // soft-delete via leftAt on the target's participant row id
    expect(prismaMock.conversationParticipant.update.mock.calls[0][0]).toMatchObject({
      where: { id: 'part-u2' },
    });
    expect(prismaMock.conversationParticipant.update.mock.calls[0][0].data.leftAt).toBeInstanceOf(Date);

    expect(prismaMock.message.create.mock.calls[0][0].data.content).toBe('Bob wurde entfernt');

    expect(io.emittedTo('user:u2')).toContainEqual({
      room: 'user:u2',
      event: 'group:member-removed',
      payload: { conversationId: 'g1', userId: 'u2' },
    });
    expect(io.emittedTo('conversation:g1')).toContainEqual({
      room: 'conversation:g1',
      event: 'group:updated',
      payload: { conversationId: 'g1' },
    });
  });

  it('io-undefined branch: succeeds without socket', async () => {
    io.restore();
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
    prismaMock.conversationParticipant.findUnique
      .mockResolvedValueOnce({ role: 'ADMIN', leftAt: null })
      .mockResolvedValueOnce({ id: 'part-u2', leftAt: null });
    prismaMock.conversationParticipant.update.mockResolvedValue({});
    prismaMock.user.findUnique.mockResolvedValue({ name: 'Bob' });
    prismaMock.message.create.mockResolvedValue({});

    const res = await removeMember(reqDel(), params({ id: 'g1', uid: 'u2' }));
    expect(res.status).toBe(200);
    io = installIoSpy();
  });

  it('500 generic when update throws (masked)', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
    prismaMock.conversationParticipant.findUnique
      .mockResolvedValueOnce({ role: 'ADMIN', leftAt: null })
      .mockResolvedValueOnce({ id: 'part-u2', leftAt: null });
    prismaMock.conversationParticipant.update.mockRejectedValue(new Error('boom'));
    const res = await removeMember(reqDel(), params({ id: 'g1', uid: 'u2' }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Mitglied konnte nicht entfernt werden' });
  });
});

// ===========================================================================
// PATCH /api/conversations/[id]/members/[uid]  (role change / ADMIN promotion)
// ===========================================================================
describe('PATCH /api/conversations/[id]/members/[uid] (role)', () => {
  let io: IoSpy;
  beforeEach(() => {
    io = installIoSpy();
  });
  afterEach(() => io.restore());

  const reqPatch = (role: unknown) =>
    authedRequest('/api/conversations/g1/members/u2', ME, { method: 'PATCH', body: { role } });

  it('401 when unauthenticated', async () => {
    const res = await changeRole(
      makeRequest('/api/conversations/g1/members/u2', { method: 'PATCH', body: { role: 'ADMIN' } }),
      params({ id: 'g1', uid: 'u2' }),
    );
    expect(res.status).toBe(401);
  });

  it('400 when role is not in the whitelist', async () => {
    const res = await changeRole(reqPatch('SUPERUSER'), params({ id: 'g1', uid: 'u2' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Rolle muss ADMIN, MODERATOR oder MEMBER sein' });
  });

  it('403 when requester is not ADMIN (Moderator darf KEINE Rollen ändern)', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ role: 'MODERATOR', leftAt: null });
    const res = await changeRole(reqPatch('ADMIN'), params({ id: 'g1', uid: 'u2' }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Keine Berechtigung für diese Aktion' });
  });

  it('404 when target is not a member', async () => {
    prismaMock.conversationParticipant.findUnique
      .mockResolvedValueOnce({ role: 'ADMIN', leftAt: null })
      .mockResolvedValueOnce(null);
    const res = await changeRole(reqPatch('ADMIN'), params({ id: 'g1', uid: 'u2' }));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Nutzer ist kein Mitglied' });
  });

  it('400 when demoting the LAST admin (Nicht-Gründer) — Letzter-Admin-Schutz', async () => {
    prismaMock.conversationParticipant.findUnique
      .mockResolvedValueOnce({ role: 'ADMIN', leftAt: null }) // requester
      .mockResolvedValueOnce({ id: 'part-u2', role: 'ADMIN', leftAt: null }); // target = einziger Admin
    // Ziel ist NICHT der Gründer → der Gründer-Guard (403) greift nicht,
    // der Letzter-Admin-Guard (400) muss feuern.
    prismaMock.conversation.findUnique.mockResolvedValue({ createdBy: 'jemand-anderes' });
    prismaMock.conversationParticipant.count.mockResolvedValue(1);

    const res = await changeRole(reqPatch('MEMBER'), params({ id: 'g1', uid: 'u2' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Mindestens ein Admin erforderlich' });
    expect(prismaMock.conversationParticipant.update).not.toHaveBeenCalled();
  });

  it('promotes member to ADMIN: updates role, system msg, emits admin-changed', async () => {
    prismaMock.conversationParticipant.findUnique
      .mockResolvedValueOnce({ role: 'ADMIN', leftAt: null }) // requester
      .mockResolvedValueOnce({ id: 'part-u2', leftAt: null }); // target
    prismaMock.conversationParticipant.update.mockResolvedValue({});
    prismaMock.user.findUnique.mockResolvedValue({ name: 'Bob' });
    prismaMock.message.create.mockResolvedValue({});

    const res = await changeRole(reqPatch('ADMIN'), params({ id: 'g1', uid: 'u2' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });

    expect(prismaMock.conversationParticipant.update.mock.calls[0][0]).toEqual({
      where: { id: 'part-u2' },
      data: { role: 'ADMIN' },
    });
    expect(prismaMock.message.create.mock.calls[0][0].data.content).toBe('Bob ist jetzt Admin');
    expect(io.emittedTo('conversation:g1')).toContainEqual({
      room: 'conversation:g1',
      event: 'group:admin-changed',
      payload: { conversationId: 'g1', userId: 'u2', role: 'ADMIN' },
    });
  });

  it('demotes ADMIN to MEMBER: system message says "Mitglied"', async () => {
    prismaMock.conversationParticipant.findUnique
      .mockResolvedValueOnce({ role: 'ADMIN', leftAt: null })
      .mockResolvedValueOnce({ id: 'part-u2', leftAt: null });
    prismaMock.conversationParticipant.update.mockResolvedValue({});
    prismaMock.user.findUnique.mockResolvedValue({ name: 'Bob' });
    prismaMock.message.create.mockResolvedValue({});

    const res = await changeRole(reqPatch('MEMBER'), params({ id: 'g1', uid: 'u2' }));
    expect(res.status).toBe(200);
    expect(prismaMock.message.create.mock.calls[0][0].data.content).toBe('Bob ist jetzt Mitglied');
  });

  it('500 generic when update throws (masked)', async () => {
    prismaMock.conversationParticipant.findUnique
      .mockResolvedValueOnce({ role: 'ADMIN', leftAt: null })
      .mockResolvedValueOnce({ id: 'part-u2', leftAt: null });
    prismaMock.conversationParticipant.update.mockRejectedValue(new Error('boom'));
    const res = await changeRole(reqPatch('ADMIN'), params({ id: 'g1', uid: 'u2' }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Rolle konnte nicht geändert werden' });
  });
});

// ===========================================================================
// POST /api/conversations/[id]/leave  (ADMIN-promotion of next member)
// ===========================================================================
describe('POST /api/conversations/[id]/leave', () => {
  let io: IoSpy;
  beforeEach(() => {
    io = installIoSpy();
  });
  afterEach(() => io.restore());

  const reqLeave = () => authedRequest('/api/conversations/g1/leave', ME, { method: 'POST' });

  it('401 when unauthenticated', async () => {
    const res = await leaveGroup(
      makeRequest('/api/conversations/g1/leave', { method: 'POST' }),
      params({ id: 'g1' }),
    );
    expect(res.status).toBe(401);
  });

  it('404 when conversation missing or not a GROUP', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'DIRECT' });
    const res = await leaveGroup(reqLeave(), params({ id: 'g1' }));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Gruppe nicht gefunden' });
  });

  it('400 when caller is not a member (or already left)', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue(null);
    const res = await leaveGroup(reqLeave(), params({ id: 'g1' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Du bist kein Mitglied dieser Gruppe' });
  });

  it('MEMBER leaves: no admin promotion, emits member-left', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p-me', role: 'MEMBER', leftAt: null });
    prismaMock.conversationParticipant.update.mockResolvedValue({});
    prismaMock.user.findUnique.mockResolvedValue({ name: 'Me' });
    prismaMock.message.create.mockResolvedValue({});

    const res = await leaveGroup(reqLeave(), params({ id: 'g1' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });

    // no promotion query when a MEMBER leaves
    expect(prismaMock.conversationParticipant.findMany).not.toHaveBeenCalled();
    // exactly one update (the self leftAt)
    expect(prismaMock.conversationParticipant.update).toHaveBeenCalledTimes(1);

    expect(prismaMock.message.create.mock.calls[0][0].data.content).toBe('Me hat die Gruppe verlassen');
    expect(io.emittedTo('conversation:g1')).toContainEqual({
      room: 'conversation:g1',
      event: 'group:member-left',
      payload: { conversationId: 'g1', userId: ME },
    });
  });

  it('ADMIN leaves with remaining members: promotes the earliest-joined to ADMIN', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p-me', role: 'ADMIN', leftAt: null });
    prismaMock.conversationParticipant.update.mockResolvedValue({});
    prismaMock.conversationParticipant.count.mockResolvedValue(0); // kein weiterer Admin → Nachfolger befördern
    prismaMock.conversationParticipant.findMany
      .mockResolvedValueOnce([])                   // keine Moderatoren
      .mockResolvedValueOnce([{ id: 'p-next' }]);  // ältestes Mitglied (Fallback)
    prismaMock.user.findUnique.mockResolvedValue({ name: 'Me' });
    prismaMock.message.create.mockResolvedValue({});

    const res = await leaveGroup(reqLeave(), params({ id: 'g1' }));
    expect(res.status).toBe(200);

    // promotion query is scoped to active members, ordered by joinedAt asc, take 1
    const findManyArg = prismaMock.conversationParticipant.findMany.mock.calls[0][0];
    expect(findManyArg).toMatchObject({
      where: { conversationId: 'g1', leftAt: null },
      orderBy: { joinedAt: 'asc' },
      take: 1,
    });

    // two updates: self leftAt, then promote next
    expect(prismaMock.conversationParticipant.update).toHaveBeenCalledTimes(2);
    expect(prismaMock.conversationParticipant.update.mock.calls[1][0]).toEqual({
      where: { id: 'p-next' },
      data: { role: 'ADMIN' },
    });
  });

  it('ADMIN leaves, no remaining members: no promotion update', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p-me', role: 'ADMIN', leftAt: null });
    prismaMock.conversationParticipant.update.mockResolvedValue({});
    prismaMock.conversationParticipant.count.mockResolvedValue(0); // kein weiterer Admin
    prismaMock.conversationParticipant.findMany.mockResolvedValue([]); // keine Moderatoren/Mitglieder
    prismaMock.user.findUnique.mockResolvedValue({ name: 'Me' });
    prismaMock.message.create.mockResolvedValue({});

    const res = await leaveGroup(reqLeave(), params({ id: 'g1' }));
    expect(res.status).toBe(200);
    // only the self leftAt update; no promotion
    expect(prismaMock.conversationParticipant.update).toHaveBeenCalledTimes(1);
  });

  it('io-undefined branch: succeeds without socket', async () => {
    io.restore();
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p-me', role: 'MEMBER', leftAt: null });
    prismaMock.conversationParticipant.update.mockResolvedValue({});
    prismaMock.user.findUnique.mockResolvedValue({ name: 'Me' });
    prismaMock.message.create.mockResolvedValue({});

    const res = await leaveGroup(reqLeave(), params({ id: 'g1' }));
    expect(res.status).toBe(200);
    io = installIoSpy();
  });

  it('500 generic when update throws (masked)', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p-me', role: 'MEMBER', leftAt: null });
    prismaMock.conversationParticipant.update.mockRejectedValue(new Error('boom'));
    const res = await leaveGroup(reqLeave(), params({ id: 'g1' }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Gruppe konnte nicht verlassen werden' });
  });
});

// ===========================================================================
// POST /api/conversations/[id]/members  (add — ≥ MODERATOR, userIds + emails)
// ===========================================================================
describe('POST /api/conversations/[id]/members (add)', () => {
  let io: IoSpy;
  beforeEach(() => { io = installIoSpy(); });
  afterEach(() => io.restore());

  const reqAdd = (body: unknown) =>
    authedRequest('/api/conversations/g1/members', ME, { method: 'POST', body });

  it('400 when neither userIds nor emails given', async () => {
    const res = await addMembers(reqAdd({}), params({ id: 'g1' }));
    expect(res.status).toBe(400);
  });

  it('403 when requester is a plain MEMBER', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ role: 'MEMBER', leftAt: null });
    const res = await addMembers(reqAdd({ userIds: ['u2'] }), params({ id: 'g1' }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Keine Berechtigung für diese Aktion' });
  });

  it('MODERATOR adds a member by userId → role MEMBER, emits member-added', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
    prismaMock.conversationParticipant.findUnique
      .mockResolvedValueOnce({ role: 'MODERATOR', leftAt: null }) // requester
      .mockResolvedValueOnce(null);                               // target u2 not yet member
    prismaMock.conversationParticipant.create.mockResolvedValue({});
    prismaMock.user.findMany.mockResolvedValue([{ name: 'Bob' }]);
    prismaMock.message.create.mockResolvedValue({});

    const res = await addMembers(reqAdd({ userIds: ['u2'] }), params({ id: 'g1' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { added: 1, addedUserIds: ['u2'], alreadyMembers: [], notFound: [] } });
    expect(prismaMock.conversationParticipant.create.mock.calls[0][0].data).toMatchObject({ conversationId: 'g1', userId: 'u2', role: 'MEMBER' });
    expect(io.emittedTo('user:u2')).toContainEqual({
      room: 'user:u2', event: 'group:member-added',
      payload: { conversationId: 'g1', userId: 'u2', addedBy: ME },
    });
  });

  it('add by email: resolves existing user, unknown email → notFound', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
    prismaMock.conversationParticipant.findUnique
      .mockResolvedValueOnce({ role: 'ADMIN', leftAt: null }) // requester
      .mockResolvedValueOnce(null);                           // existing u3
    prismaMock.user.findUnique
      .mockResolvedValueOnce({ id: 'u3' })  // known@x.de
      .mockResolvedValueOnce(null);         // nope@x.de
    prismaMock.conversationParticipant.create.mockResolvedValue({});
    prismaMock.user.findMany.mockResolvedValue([{ name: 'Eve' }]);
    prismaMock.message.create.mockResolvedValue({});

    const res = await addMembers(reqAdd({ emails: ['known@x.de', 'nope@x.de'] }), params({ id: 'g1' }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.addedUserIds).toEqual(['u3']);
    expect(body.data.notFound).toEqual(['nope@x.de']);
  });
});

// ===========================================================================
// Rang-Guard entfernen / Promote zu MODERATOR / Letzter-Admin / Gruppe löschen
// ===========================================================================
describe('Gruppen-Rollen: Rang-Guard, Moderator, Löschen', () => {
  let io: IoSpy;
  beforeEach(() => { io = installIoSpy(); });
  afterEach(() => io.restore());

  const reqDel = () => authedRequest('/api/conversations/g1/members/u2', ME, { method: 'DELETE' });
  const reqPatch = (role: string) => authedRequest('/api/conversations/g1/members/u2', ME, { method: 'PATCH', body: { role } });
  const reqDelGroup = () => authedRequest('/api/conversations/g1', ME, { method: 'DELETE' });

  it('DELETE: MODERATOR darf einen MEMBER entfernen', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
    prismaMock.conversationParticipant.findUnique
      .mockResolvedValueOnce({ role: 'MODERATOR', leftAt: null })
      .mockResolvedValueOnce({ id: 'pt', role: 'MEMBER', leftAt: null });
    prismaMock.conversationParticipant.update.mockResolvedValue({});
    prismaMock.user.findUnique.mockResolvedValue({ name: 'Bob' });
    prismaMock.message.create.mockResolvedValue({});
    const res = await removeMember(reqDel(), params({ id: 'g1', uid: 'u2' }));
    expect(res.status).toBe(200);
  });

  it('DELETE: MODERATOR darf KEINEN MODERATOR entfernen (Rang-Guard)', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
    prismaMock.conversationParticipant.findUnique
      .mockResolvedValueOnce({ role: 'MODERATOR', leftAt: null })
      .mockResolvedValueOnce({ id: 'pt', role: 'MODERATOR', leftAt: null });
    const res = await removeMember(reqDel(), params({ id: 'g1', uid: 'u2' }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Keine Berechtigung für dieses Mitglied' });
  });

  it('PATCH: ADMIN befördert MEMBER zu MODERATOR (System-Msg + Event)', async () => {
    prismaMock.conversationParticipant.findUnique
      .mockResolvedValueOnce({ role: 'ADMIN', leftAt: null })
      .mockResolvedValueOnce({ id: 'pt', role: 'MEMBER', leftAt: null });
    prismaMock.conversationParticipant.update.mockResolvedValue({});
    prismaMock.user.findUnique.mockResolvedValue({ name: 'Bob' });
    prismaMock.message.create.mockResolvedValue({});
    const res = await changeRole(reqPatch('MODERATOR'), params({ id: 'g1', uid: 'u2' }));
    expect(res.status).toBe(200);
    expect(prismaMock.message.create.mock.calls[0][0].data.content).toBe('Bob ist jetzt Moderator');
    expect(io.emittedTo('conversation:g1')).toContainEqual({
      room: 'conversation:g1', event: 'group:admin-changed',
      payload: { conversationId: 'g1', userId: 'u2', role: 'MODERATOR' },
    });
  });

  it('PATCH: letzter ADMIN kann nicht degradiert werden', async () => {
    prismaMock.conversationParticipant.findUnique
      .mockResolvedValueOnce({ role: 'ADMIN', leftAt: null })
      .mockResolvedValueOnce({ id: 'pt', role: 'ADMIN', leftAt: null });
    prismaMock.conversationParticipant.count.mockResolvedValue(1);
    const res = await changeRole(reqPatch('MEMBER'), params({ id: 'g1', uid: 'u2' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Mindestens ein Admin erforderlich' });
  });

  it('DELETE group: ADMIN löscht (Cascade) + group:deleted an alle Ex-Mitglieder', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ role: 'ADMIN', leftAt: null });
    prismaMock.conversationParticipant.findMany.mockResolvedValue([{ userId: 'u2' }, { userId: ME }]);
    prismaMock.conversation.delete.mockResolvedValue({});
    const res = await deleteGroup(reqDelGroup(), params({ id: 'g1' }));
    expect(res.status).toBe(200);
    expect(prismaMock.conversation.delete.mock.calls[0][0]).toEqual({ where: { id: 'g1' } });
    expect(io.emittedTo('conversation:g1')).toContainEqual({ room: 'conversation:g1', event: 'group:deleted', payload: { conversationId: 'g1' } });
    expect(io.emittedTo('user:u2')).toContainEqual({ room: 'user:u2', event: 'group:deleted', payload: { conversationId: 'g1' } });
  });

  it('DELETE group: MODERATOR darf NICHT löschen', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ role: 'MODERATOR', leftAt: null });
    const res = await deleteGroup(reqDelGroup(), params({ id: 'g1' }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Keine Berechtigung für diese Aktion' });
  });
});

// ===========================================================================
// Gründer-Schutz: createdBy bleibt immer Admin; Leave nur mit weiterem Admin
// ===========================================================================
describe('Gründer-Schutz (Conversation.createdBy)', () => {
  let io: IoSpy;
  beforeEach(() => { io = installIoSpy(); });
  afterEach(() => io.restore());

  it('PATCH: der Gründer kann NICHT degradiert werden (auch nicht von einem Admin)', async () => {
    prismaMock.conversationParticipant.findUnique
      .mockResolvedValueOnce({ role: 'ADMIN', leftAt: null })             // requester
      .mockResolvedValueOnce({ id: 'pt', role: 'ADMIN', leftAt: null });  // target = Gründer
    prismaMock.conversation.findUnique.mockResolvedValue({ createdBy: 'u2' }); // u2 = Gründer = Ziel
    const res = await changeRole(
      authedRequest('/api/conversations/g1/members/u2', ME, { method: 'PATCH', body: { role: 'MEMBER' } }),
      params({ id: 'g1', uid: 'u2' }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Der Gründer bleibt Admin' });
  });

  it('LEAVE: Gründer als EINZIGER Admin → blockiert (400, nicht als verlassen markiert)', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP', createdBy: ME });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p-me', role: 'ADMIN', leftAt: null });
    prismaMock.conversationParticipant.count.mockResolvedValue(0); // kein weiterer Admin
    const res = await leaveGroup(authedRequest('/api/conversations/g1/leave', ME, { method: 'POST' }), params({ id: 'g1' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Bestimme zuerst einen anderen Admin, bevor du die Gruppe verlässt.' });
    expect(prismaMock.conversationParticipant.update).not.toHaveBeenCalled();
  });

  it('LEAVE: Gründer darf gehen, wenn ein weiterer Admin existiert (200)', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP', createdBy: ME });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p-me', role: 'ADMIN', leftAt: null });
    prismaMock.conversationParticipant.count.mockResolvedValue(1); // ein weiterer Admin
    prismaMock.conversationParticipant.update.mockResolvedValue({});
    prismaMock.conversationParticipant.findMany.mockResolvedValue([]);
    prismaMock.user.findUnique.mockResolvedValue({ name: 'Me' });
    prismaMock.message.create.mockResolvedValue({});
    const res = await leaveGroup(authedRequest('/api/conversations/g1/leave', ME, { method: 'POST' }), params({ id: 'g1' }));
    expect(res.status).toBe(200);
  });
});
