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
const { prismaMock, sendGroupInvitePushMock } = vi.hoisted(() => {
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
        updateMany: fn(),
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
      // Gruppen-Gründung lädt initiale Mitglieder jetzt ein (Spec §0.4) → GroupInvite-Pfad.
      groupInvite: {
        findMany: fn(),
        upsert: fn(),
      },
    },
    sendGroupInvitePushMock: vi.fn(async () => {}),
  };
});

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }));
vi.mock('@/lib/push', () => ({ sendGroupInvitePush: sendGroupInvitePushMock }));

// route-utils logs to console.error on the 500 path — silence it so test
// output stays clean, but keep the real status-mapping behaviour.
vi.spyOn(console, 'error').mockImplementation(() => {});

import { POST as createDirect, GET as listConversations } from '@/app/api/conversations/route';
import { POST as createGroup } from '@/app/api/conversations/group/route';
import { GET as getConversation } from '@/app/api/conversations/[id]/route';
import { GET as getMedia } from '@/app/api/conversations/[id]/media/route';
import { GET as getMembers } from '@/app/api/conversations/[id]/members/route';
import { GET as getMessages, POST as sendMessage } from '@/app/api/conversations/[id]/messages/route';
import {
  DELETE as removeMember,
  PATCH as changeRole,
} from '@/app/api/conversations/[id]/members/[uid]/route';
import { POST as leaveGroup } from '@/app/api/conversations/[id]/leave/route';
import { POST as hideConversation } from '@/app/api/conversations/[id]/hide/route';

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
  sendGroupInvitePushMock.mockReset();
  sendGroupInvitePushMock.mockResolvedValue(undefined);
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
    // Shape-Konsistenz zur Liste (Spec §6): isMember additiv auch im existing-Branch.
    expect(json.data.isMember).toBe(true);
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
      // Shape-Konsistenz zur Liste (Spec §6): der Ersteller ist Mitglied.
      isMember: true,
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
    // tenant scope: only my participant rows are queried. Left groups stay visible
    // as a read-only archive (Spec §6) — only hidden rows (hiddenAt) are excluded,
    // so the query scopes on hiddenAt:null, NOT leftAt.
    expect(prismaMock.conversationParticipant.findMany.mock.calls[0][0].where).toMatchObject({
      userId: ME,
      hiddenAt: null,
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

  // REVIDIERT (Spec group-join-v2 §0.4): Gründung legt NUR den Gründer (ADMIN) an;
  // initiale Mitglieder bekommen normale GroupInvites (historyShare NONE) inkl.
  // group:invite-Socket + Push. group:created geht NUR an den Gründer.

  /** Prime the conversation.create (creator-only) + createGroupInvites happy path for one invitee. */
  function primeSoloCreateWithInvite(convId = 'g1', groupName = 'Crew') {
    prismaMock.conversation.create.mockResolvedValue({
      id: convId,
      type: 'GROUP',
      name: groupName,
      avatarUrl: null,
      lastMessageAt: null,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      // Nur der Gründer ist Teilnehmer.
      participants: [
        { role: 'ADMIN', user: { id: ME, name: 'Me', avatarUrl: null, isOnline: true } },
      ],
    });
    // createGroupInvites-Pfad (OTHER wird eingeladen).
    prismaMock.user.findMany.mockResolvedValue([{ id: OTHER }]); // known
    prismaMock.conversationParticipant.findMany.mockResolvedValue([]); // none active
    prismaMock.groupInvite.findMany.mockResolvedValue([]); // no existing
    prismaMock.groupInvite.upsert.mockImplementation((args: any) => {
      const uid = args.where.conversationId_invitedUserId.invitedUserId;
      return Promise.resolve({
        id: `inv-${uid}`, conversationId: convId, invitedUserId: uid, invitedBy: ME,
        historyShare: args.create.historyShare, status: 'PENDING',
        createdAt: new Date('2026-01-02T00:00:00Z'), respondedAt: null, historySharedAt: null,
      });
    });
    prismaMock.conversationParticipant.count.mockResolvedValue(1); // memberCount (founder only)
    prismaMock.user.findUnique.mockResolvedValue({ name: 'Me' }); // inviter name
    prismaMock.message.create.mockResolvedValue({});
  }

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

  it('400 when participantIds is present but not an array (malformed must not degrade)', async () => {
    const res = await createGroup(
      authedRequest('/api/conversations/group', ME, { method: 'POST', body: { name: 'G', participantIds: 'nope' } }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'participantIds muss ein Array sein' });
    expect(prismaMock.conversation.create).not.toHaveBeenCalled();
  });

  it('400 when participantIds contains non-string elements — VOR dem Create (keine Orphan-Gruppe)', async () => {
    const res = await createGroup(
      authedRequest('/api/conversations/group', ME, { method: 'POST', body: { name: 'G', participantIds: [123] } }),
    );
    expect(res.status).toBe(400);
    expect(prismaMock.conversation.create).not.toHaveBeenCalled();
  });

  it('empty participantIds → 200 solo group (founder only, no invites, group:created to founder)', async () => {
    prismaMock.conversation.create.mockResolvedValue({
      id: 'solo', type: 'GROUP', name: 'Solo', avatarUrl: null, lastMessageAt: null,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      participants: [{ role: 'ADMIN', user: { id: ME, name: 'Me', avatarUrl: null, isOnline: true } }],
    });
    prismaMock.message.create.mockResolvedValue({});

    const res = await createGroup(
      authedRequest('/api/conversations/group', ME, { method: 'POST', body: { name: 'Solo', participantIds: [] } }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.isMember).toBe(true);
    expect(json.data.participants).toEqual([
      { id: ME, name: 'Me', avatarUrl: null, isOnline: true, role: 'ADMIN' },
    ]);
    // No invitees → helper short-circuits, no invite upsert / push.
    expect(prismaMock.groupInvite.upsert).not.toHaveBeenCalled();
    expect(sendGroupInvitePushMock).not.toHaveBeenCalled();
    // group:created only to the founder.
    const toFounder = io.emittedTo(`user:${ME}`);
    expect(toFounder).toHaveLength(1);
    expect(toFounder[0].event).toBe('group:created');
  });

  it('creates GROUP with founder-only ADMIN, INVITES initial members (group:invite + push), group:created only to founder', async () => {
    primeSoloCreateWithInvite();

    const res = await createGroup(
      authedRequest('/api/conversations/group', ME, { method: 'POST', body: { name: '  Crew  ', participantIds: [OTHER] } }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();

    // Nur der Gründer wird als Teilnehmer angelegt (ADMIN).
    const createArg = prismaMock.conversation.create.mock.calls[0][0];
    expect(createArg.data.createdBy).toBe(ME);
    expect(createArg.data.participants.create).toEqual([{ userId: ME, role: 'ADMIN' }]);
    expect(createArg.data.name).toBe('Crew'); // getrimmt

    // Response: participants = [Gründer], isMember true.
    expect(json.data.isMember).toBe(true);
    expect(json.data.participants).toEqual([
      { id: ME, name: 'Me', avatarUrl: null, isOnline: true, role: 'ADMIN' },
    ]);

    // Initiales Mitglied wird EINGELADEN (historyShare NONE, invitedBy Gründer).
    expect(prismaMock.groupInvite.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { conversationId_invitedUserId: { conversationId: 'g1', invitedUserId: OTHER } },
        create: expect.objectContaining({ conversationId: 'g1', invitedUserId: OTHER, invitedBy: ME, historyShare: 'NONE', status: 'PENDING' }),
      }),
    );

    // group:invite an das eingeladene Mitglied (§4-Payload).
    const inviteEmits = io.emittedTo(`user:${OTHER}`);
    expect(inviteEmits).toHaveLength(1);
    expect(inviteEmits[0].event).toBe('group:invite');
    expect(inviteEmits[0].payload).toEqual({
      id: 'inv-user-other', conversationId: 'g1', groupName: 'Crew', groupAvatarUrl: null,
      memberCount: 1, invitedByName: 'Me', historyShare: 'NONE',
      // In-Process-Emit (kein JSON-Roundtrip) → createdAt bleibt ein Date-Objekt.
      createdAt: new Date('2026-01-02T00:00:00Z'),
    });
    // Push pro Invite.
    expect(sendGroupInvitePushMock).toHaveBeenCalledWith([OTHER], 'Me', 'Crew', 'inv-user-other');

    // group:created geht NUR an den Gründer — das eingeladene Mitglied bekommt KEIN group:created.
    const toFounder = io.emittedTo(`user:${ME}`);
    expect(toFounder).toHaveLength(1);
    expect(toFounder[0].event).toBe('group:created');
    expect((toFounder[0].payload as any).id).toBe('g1');
    expect((toFounder[0].payload as any).isMember).toBe(true);
    expect(inviteEmits.some((e) => e.event === 'group:created')).toBe(false);

    // System-Message mit getrimmtem Namen.
    expect(prismaMock.message.create.mock.calls[0][0].data.content).toBe('Gruppe "Crew" wurde erstellt');
    expect(prismaMock.message.create.mock.calls[0][0].data.contentType).toBe('system');
  });

  it('masks founder presence in BOTH the response and the group:created emit (Spec §B2)', async () => {
    prismaMock.conversation.create.mockResolvedValue({
      id: 'g-mask',
      type: 'GROUP',
      name: 'Crew',
      avatarUrl: null,
      lastMessageAt: null,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      participants: [
        {
          role: 'ADMIN',
          user: {
            id: ME, name: 'Me', avatarUrl: null, isOnline: true,
            settings: { showOnlineStatus: false, showLastSeen: false },
          },
        },
      ],
    });
    prismaMock.message.create.mockResolvedValue({});

    const res = await createGroup(
      authedRequest('/api/conversations/group', ME, { method: 'POST', body: { name: 'Crew', participantIds: [] } }),
    );
    const json = await res.json();

    // Response: founder (showOnlineStatus=false) masked to isOnline:false, role kept, no settings.
    expect(json.data.participants).toEqual([
      { id: ME, name: 'Me', avatarUrl: null, isOnline: false, role: 'ADMIN' },
    ]);

    // group:created (to the founder) carries the SAME masked payload — no settings leak.
    const emitted = io.emittedTo(`user:${ME}`)[0].payload as { participants: Array<Record<string, unknown>> };
    expect(emitted.participants).toEqual([
      { id: ME, name: 'Me', avatarUrl: null, isOnline: false, role: 'ADMIN' },
    ]);
    expect(JSON.stringify(emitted)).not.toMatch(/showOnlineStatus|showLastSeen/);
  });

  it('io-undefined branch: no throw, still succeeds when global.io is absent', async () => {
    io.restore(); // remove the spy → globalThis.io undefined
    primeSoloCreateWithInvite('g2', 'NoIo');

    const res = await createGroup(
      authedRequest('/api/conversations/group', ME, { method: 'POST', body: { name: 'NoIo', participantIds: [OTHER] } }),
    );
    expect(res.status).toBe(200);
    // re-install for the afterEach restore() to have something to undo
    io = installIoSpy();
  });

  it('500 generic message when create throws (error masked)', async () => {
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

  it('200 archive read for an ex-member (leftAt set) — read-only archive stays available (Spec §6)', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ leftAt: new Date() });
    prismaMock.message.findMany.mockResolvedValue([
      { id: 'm1', senderId: ME, mediaUrl: 'enc://1', mediaWidth: 10, mediaHeight: 20, createdAt: new Date('2026-06-01T00:00:00Z') },
    ]);
    const res = await getMedia(authedRequest('/api/conversations/c1/media', ME), params({ id: 'c1' }));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toHaveLength(1);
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
// GET /api/conversations/[id]/messages  (cursor pagination — "before")
// ===========================================================================
describe('GET /api/conversations/[id]/messages (pagination cursor)', () => {
  beforeEach(() => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ leftAt: null });
  });

  // Helper: build a message row shaped like the route's `select`.
  const msgRow = (id: string, createdAt: Date) => ({
    id,
    conversationId: 'c1',
    senderId: ME,
    type: 'TEXT',
    content: null,
    contentType: 'e2e',
    senderKeyId: null,
    mediaUrl: null,
    mediaThumbnail: null,
    mediaMimeType: null,
    mediaSize: null,
    mediaFileName: null,
    mediaWidth: null,
    mediaHeight: null,
    mediaDuration: null,
    replyToId: null,
    isEdited: false,
    isDeleted: false,
    createdAt,
    receipts: [],
    recipients: [{ content: 'ct-' + id, encMediaKey: null, x3dhHeader: null }],
    media: [],
  });

  it('nextCursor is the OLDEST delivered message (limit>1) — no overlap with next page', async () => {
    // orderBy createdAt desc → newest first. limit=3 → take 4; return 4 → hasMore, slice to 3.
    const newest = new Date('2026-06-10T00:00:03Z');
    const mid = new Date('2026-06-10T00:00:02Z');
    const oldest = new Date('2026-06-10T00:00:01Z'); // oldest of the VISIBLE page
    const overflow = new Date('2026-06-10T00:00:00Z'); // the +1 that only signals hasMore
    prismaMock.message.findMany.mockResolvedValue([
      msgRow('m4', newest),
      msgRow('m3', mid),
      msgRow('m2', oldest),
      msgRow('m1', overflow),
    ]);

    const res = await getMessages(
      authedRequest('/api/conversations/c1/messages?limit=3', ME),
      params({ id: 'c1' }),
    );
    expect(res.status).toBe(200);
    const json = await res.json();

    // 3 delivered, oldest→newest (route reverses the desc query).
    expect(json.data.map((m: { id: string }) => m.id)).toEqual(['m2', 'm3', 'm4']);
    expect(json.pagination.hasMore).toBe(true);

    // Cursor MUST be the oldest VISIBLE row (m2), NOT the newest (m4) and NOT the overflow (m1).
    expect(json.pagination.nextCursor).toBe(oldest.toISOString());
    expect(json.pagination.nextCursor).not.toBe(newest.toISOString());

    // A follow-up before=nextCursor uses createdAt:{lt: oldest} → cannot re-return any
    // page-1 message (all of m2..m4 have createdAt >= oldest).
    const page1CreatedAt = [newest, mid, oldest].map((d) => d.getTime());
    const cursorMs = new Date(json.pagination.nextCursor).getTime();
    expect(Math.min(...page1CreatedAt)).toBe(cursorMs); // cursor == oldest visible
    for (const t of page1CreatedAt) expect(t).toBeGreaterThanOrEqual(cursorMs);
    // take = limit + 1
    expect(prismaMock.message.findMany.mock.calls[0][0].take).toBe(4);
  });

  it('follow-up request applies before=cursor as createdAt:{lt} and returns no page-1 rows', async () => {
    const cursor = '2026-06-10T00:00:01.000Z';
    prismaMock.message.findMany.mockResolvedValue([
      msgRow('m0', new Date('2026-06-10T00:00:00Z')),
    ]);
    const res = await getMessages(
      authedRequest(`/api/conversations/c1/messages?limit=3&before=${cursor}`, ME),
      params({ id: 'c1' }),
    );
    expect(res.status).toBe(200);
    const where = prismaMock.message.findMany.mock.calls[0][0].where;
    expect(where.conversationId).toBe('c1');
    expect(where.createdAt).toEqual({ lt: new Date(cursor) });
    // Every returned row is strictly older than the cursor → no overlap with page 1.
    const json = await res.json();
    for (const m of json.data) {
      expect(new Date(m.createdAt).getTime()).toBeLessThan(new Date(cursor).getTime());
    }
  });

  it('hasMore=false and nextCursor=null when count <= limit', async () => {
    prismaMock.message.findMany.mockResolvedValue([
      msgRow('m2', new Date('2026-06-10T00:00:02Z')),
      msgRow('m1', new Date('2026-06-10T00:00:01Z')),
    ]);
    const res = await getMessages(
      authedRequest('/api/conversations/c1/messages?limit=3', ME),
      params({ id: 'c1' }),
    );
    const json = await res.json();
    expect(json.pagination).toEqual({ hasMore: false, nextCursor: null });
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
// POST /api/conversations/[id]/leave  (Lebenszyklus 03.07.: Selbstlöschung statt Auto-Promotion)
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
    prismaMock.conversationParticipant.count.mockResolvedValue(2); // weitere aktive Mitglieder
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

  it('ADMIN mit verbleibenden Mitgliedern, KEIN weiterer Admin: 400 (keine Auto-Beförderung mehr — Lebenszyklus 03.07.)', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p-me', role: 'ADMIN', leftAt: null });
    prismaMock.conversationParticipant.count
      .mockResolvedValueOnce(2)  // aktive andere Mitglieder
      .mockResolvedValueOnce(0); // kein weiterer Admin
    const res = await leaveGroup(reqLeave(), params({ id: 'g1' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Bestimme zuerst einen anderen Admin, bevor du die Gruppe verlässt.' });
    expect(prismaMock.conversationParticipant.update).not.toHaveBeenCalled();
    expect(prismaMock.conversation.delete).not.toHaveBeenCalled();
  });

  it('ADMIN darf gehen, wenn ein weiterer Admin bleibt (200, kein Promotion-Update)', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p-me', role: 'ADMIN', leftAt: null });
    prismaMock.conversationParticipant.count
      .mockResolvedValueOnce(2)  // aktive andere Mitglieder
      .mockResolvedValueOnce(1); // ein weiterer Admin
    prismaMock.conversationParticipant.update.mockResolvedValue({});
    prismaMock.user.findUnique.mockResolvedValue({ name: 'Me' });
    prismaMock.message.create.mockResolvedValue({});
    const res = await leaveGroup(reqLeave(), params({ id: 'g1' }));
    expect(res.status).toBe(200);
    expect(prismaMock.conversationParticipant.update).toHaveBeenCalledTimes(1); // nur eigenes leftAt
    expect(prismaMock.conversationParticipant.findMany).not.toHaveBeenCalled(); // keine Nachfolger-Suche mehr
  });

  it('§7: LETZTES Mitglied verlässt NORMAL — kein Delete, Archiv bleibt (Löschung erst via hide, wenn alle entfernt haben)', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p-me', role: 'ADMIN', leftAt: null });
    prismaMock.conversationParticipant.count.mockResolvedValue(0); // niemand sonst aktiv
    prismaMock.conversationParticipant.update.mockResolvedValue({});
    prismaMock.user.findUnique.mockResolvedValue({ name: 'Me' });
    prismaMock.message.create.mockResolvedValue({});

    const res = await leaveGroup(reqLeave(), params({ id: 'g1' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } }); // KEIN deleted:true mehr
    expect(prismaMock.conversation.delete).not.toHaveBeenCalled();
    // Normaler Leave: leftAt-Update + System-Message laufen
    expect(prismaMock.conversationParticipant.update).toHaveBeenCalledTimes(1);
    expect(prismaMock.message.create).toHaveBeenCalledTimes(1);
  });

  it('io-undefined branch: succeeds without socket', async () => {
    io.restore();
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p-me', role: 'MEMBER', leftAt: null });
    prismaMock.conversationParticipant.count.mockResolvedValue(2);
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
    prismaMock.conversationParticipant.count.mockResolvedValue(2);
    prismaMock.conversationParticipant.update.mockRejectedValue(new Error('boom'));
    const res = await leaveGroup(reqLeave(), params({ id: 'g1' }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Gruppe konnte nicht verlassen werden' });
  });
});

// Direkt-Add-Tests (POST /api/conversations/[id]/members) ENTFERNT — die Route
// existiert nicht mehr (Spec group-join-v2 §0/§2). Berechtigungs-/Validierungs-
// Assertions leben jetzt sinngemäß in __tests__/api-group-invites.test.ts
// (Invite-POST: ≥ MODERATOR, Nicht-Array → 400, aktive Mitglieder ignoriert, …).

// ===========================================================================
// Rang-Guard entfernen / Promote zu MODERATOR / Letzter-Admin / Gruppe löschen
// ===========================================================================
describe('Gruppen-Rollen: Rang-Guard, Moderator, Löschen', () => {
  let io: IoSpy;
  beforeEach(() => { io = installIoSpy(); });
  afterEach(() => io.restore());

  const reqDel = () => authedRequest('/api/conversations/g1/members/u2', ME, { method: 'DELETE' });
  const reqPatch = (role: string) => authedRequest('/api/conversations/g1/members/u2', ME, { method: 'PATCH', body: { role } });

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

  // DELETE-Group-Tests entfernt (Lebenszyklus 03.07.): die Route existiert nicht
  // mehr — Gruppen löschen sich selbst beim Leave des letzten Mitglieds (s. o.).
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
    prismaMock.conversationParticipant.count
      .mockResolvedValueOnce(2)  // aktive andere Mitglieder
      .mockResolvedValueOnce(0); // kein weiterer Admin
    const res = await leaveGroup(authedRequest('/api/conversations/g1/leave', ME, { method: 'POST' }), params({ id: 'g1' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Bestimme zuerst einen anderen Admin, bevor du die Gruppe verlässt.' });
    expect(prismaMock.conversationParticipant.update).not.toHaveBeenCalled();
  });

  it('LEAVE: Gründer darf gehen, wenn ein weiterer Admin existiert (200)', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP', createdBy: ME });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p-me', role: 'ADMIN', leftAt: null });
    prismaMock.conversationParticipant.count
      .mockResolvedValueOnce(2)  // aktive andere Mitglieder
      .mockResolvedValueOnce(1); // ein weiterer Admin
    prismaMock.conversationParticipant.update.mockResolvedValue({});
    prismaMock.conversationParticipant.findMany.mockResolvedValue([]);
    prismaMock.user.findUnique.mockResolvedValue({ name: 'Me' });
    prismaMock.message.create.mockResolvedValue({});
    const res = await leaveGroup(authedRequest('/api/conversations/g1/leave', ME, { method: 'POST' }), params({ id: 'g1' }));
    expect(res.status).toBe(200);
  });
});

// ===========================================================================
// GET /api/conversations — isMember + hiddenAt-Ausschluss (Spec group-join-v2 §6)
// ===========================================================================
describe('GET /api/conversations (isMember + hiddenAt archive)', () => {
  // Row shaped like the route's findMany result; `leftAt` drives isMember.
  const listRow = (id: string, leftAt: Date | null) => ({
    unreadCount: 0,
    isPinned: false,
    isMuted: false,
    leftAt,
    conversation: {
      id,
      type: 'GROUP',
      name: 'G',
      avatarUrl: null,
      lastMessageAt: null,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      participants: [],
      messages: [],
    },
  });

  it('isMember:true for an active membership (leftAt null)', async () => {
    prismaMock.conversationParticipant.findMany.mockResolvedValue([listRow('c-active', null)]);
    const json = await (await listConversations(authedRequest('/api/conversations', ME))).json();
    expect(json.data[0].id).toBe('c-active');
    expect(json.data[0].isMember).toBe(true);
  });

  it('isMember:false for a LEFT group — still listed as read-only archive (leftAt set)', async () => {
    prismaMock.conversationParticipant.findMany.mockResolvedValue([
      listRow('c-left', new Date('2026-05-01T00:00:00Z')),
    ]);
    const json = await (await listConversations(authedRequest('/api/conversations', ME))).json();
    // The left conversation is NOT dropped from the list — it appears with isMember:false.
    expect(json.data).toHaveLength(1);
    expect(json.data[0].id).toBe('c-left');
    expect(json.data[0].isMember).toBe(false);
  });

  it('hidden conversations are excluded at the query level (where hiddenAt:null, never leftAt)', async () => {
    prismaMock.conversationParticipant.findMany.mockResolvedValue([]);
    await listConversations(authedRequest('/api/conversations', ME));
    const where = prismaMock.conversationParticipant.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({ userId: ME, hiddenAt: null });
    // Must NOT filter on leftAt — left groups stay visible as archive.
    expect(where).not.toHaveProperty('leftAt');
  });
});

// ===========================================================================
// POST /api/conversations/[id]/messages — Nur-Lese-Archiv erzwingt 403 (Spec §6)
// ===========================================================================
describe('POST /api/conversations/[id]/messages (membership enforcement)', () => {
  const reqSend = () =>
    authedRequest('/api/conversations/g1/messages', ME, {
      method: 'POST',
      body: { content: 'ct', contentType: 'e2e', tempId: 't1' },
    });

  it('403 with membership error when the caller has LEFT the group (leftAt set)', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: new Date() });
    const res = await sendMessage(reqSend(), params({ id: 'g1' }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Du bist kein Mitglied dieser Gruppe' });
    // Enforced VOR jeder Verarbeitung: no message is ever created.
    expect(prismaMock.message.create).not.toHaveBeenCalled();
  });

  it('403 when there is no participant row at all (never a member)', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue(null);
    const res = await sendMessage(reqSend(), params({ id: 'g1' }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Du bist kein Mitglied dieser Gruppe' });
    expect(prismaMock.message.create).not.toHaveBeenCalled();
  });

  it('401 when unauthenticated', async () => {
    const res = await sendMessage(
      makeRequest('/api/conversations/g1/messages', { method: 'POST', body: { content: 'x' } }),
      params({ id: 'g1' }),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Unauthorized' });
  });
});

// ===========================================================================
// POST /api/conversations/[id]/hide — verlassene Gruppe ausblenden (Spec §6)
// ===========================================================================
describe('POST /api/conversations/[id]/hide', () => {
  let io: IoSpy;
  beforeEach(() => {
    io = installIoSpy();
    // hide lädt jetzt den Conversation-Typ (DIRECT-Erweiterung, chat-messaging-v2 §2.1);
    // dieser Block testet weiterhin den unveränderten GROUP-Pfad.
    prismaMock.conversation.findUnique.mockResolvedValue({ id: 'g1', type: 'GROUP' });
  });
  afterEach(() => io.restore());

  const reqHide = () => authedRequest('/api/conversations/g1/hide', ME, { method: 'POST' });

  it('401 when unauthenticated', async () => {
    const res = await hideConversation(
      makeRequest('/api/conversations/g1/hide', { method: 'POST' }),
      params({ id: 'g1' }),
    );
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'Unauthorized' });
    expect(prismaMock.conversationParticipant.update).not.toHaveBeenCalled();
  });

  it('404 when the caller has no participant row for this conversation', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue(null);
    const res = await hideConversation(reqHide(), params({ id: 'g1' }));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Konversation nicht gefunden' });
    expect(prismaMock.conversationParticipant.update).not.toHaveBeenCalled();
  });

  it('400 when still an active member (leftAt null) — must leave first', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: null });
    const res = await hideConversation(reqHide(), params({ id: 'g1' }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Verlasse die Gruppe zuerst' });
    expect(prismaMock.conversationParticipant.update).not.toHaveBeenCalled();
  });

  it('200 sets hiddenAt on the own participant row after leaving (andere wollen das Archiv noch → kein Delete)', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({
      id: 'p1',
      leftAt: new Date('2026-05-01T00:00:00Z'),
    });
    prismaMock.conversationParticipant.update.mockResolvedValue({});
    prismaMock.conversationParticipant.count.mockResolvedValue(2); // stillWanted > 0
    const res = await hideConversation(reqHide(), params({ id: 'g1' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });
    const arg = prismaMock.conversationParticipant.update.mock.calls[0][0];
    expect(arg.where).toEqual({ id: 'p1' });
    expect(arg.data.hiddenAt).toBeInstanceOf(Date);
    expect(prismaMock.conversation.delete).not.toHaveBeenCalled();
  });

  it('§7: der LETZTE Hider löscht die Gruppe (alle Rows leftAt+hiddenAt) — Cascade + deleted:true + group:deleted', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({
      id: 'p1',
      leftAt: new Date('2026-05-01T00:00:00Z'),
    });
    prismaMock.conversationParticipant.update.mockResolvedValue({});
    prismaMock.conversationParticipant.count.mockResolvedValue(0); // niemand will das Archiv mehr
    prismaMock.conversation.delete.mockResolvedValue({});
    const res = await hideConversation(reqHide(), params({ id: 'g1' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true, deleted: true } });
    expect(prismaMock.conversation.delete.mock.calls[0][0]).toEqual({ where: { id: 'g1' } });
    // stillWanted-Query prueft "verlassen UND versteckt" fuer ALLE Rows
    const countArg = prismaMock.conversationParticipant.count.mock.calls[0][0];
    expect(countArg.where).toEqual({
      conversationId: 'g1',
      OR: [{ leftAt: null }, { hiddenAt: null }],
    });
    expect(io.emittedTo(`user:${ME}`)).toContainEqual({
      room: `user:${ME}`, event: 'group:deleted', payload: { conversationId: 'g1' },
    });
  });

  it('idempotent: hiding an already-hidden left group still returns success', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({
      id: 'p1',
      leftAt: new Date('2026-05-01T00:00:00Z'),
      hiddenAt: new Date('2026-05-02T00:00:00Z'),
    });
    prismaMock.conversationParticipant.count.mockResolvedValue(1); // jemand will das Archiv noch
    prismaMock.conversationParticipant.update.mockResolvedValue({});
    const res = await hideConversation(reqHide(), params({ id: 'g1' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });
  });

  it('500 generic message when update throws (masked)', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: new Date() });
    prismaMock.conversationParticipant.update.mockRejectedValue(new Error('boom'));
    const res = await hideConversation(reqHide(), params({ id: 'g1' }));
    expect(res.status).toBe(500);
    const json = await res.json();
    expect(json).toEqual({ error: 'Konversation konnte nicht ausgeblendet werden' });
    expect(JSON.stringify(json)).not.toContain('boom');
  });
});

// ===========================================================================
// Nur-Lese-Archiv: LESE-Routen erlauben Ex-Mitglieder (Spec group-join-v2 §6)
//   Messages-GET / Members-GET / Detail-GET geben 200, wenn die Participant-Row
//   existiert — auch mit leftAt != null. Nur eine FEHLENDE Row → 403. Der
//   Schreib-Pfad (Messages-POST) bleibt 403 (eigener Test-Block oben).
// ===========================================================================
describe('LESE-Routen: Nur-Lese-Archiv für Ex-Mitglieder (Spec §6)', () => {
  const detailRow = {
    id: 'g1', type: 'GROUP', name: 'G', avatarUrl: null,
    participants: [
      { role: 'ADMIN', user: { id: OTHER, name: 'Other', avatarUrl: null, isOnline: true, settings: null } },
    ],
  };

  // ── Detail-GET ──────────────────────────────────────────────────────────
  it('detail GET: 403 when there is no participant row (never a member)', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue(null);
    const res = await getConversation(authedRequest('/api/conversations/g1', ME), params({ id: 'g1' }));
    expect(res.status).toBe(403);
  });

  it('detail GET: active member → 200 with isMember:true', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: null });
    prismaMock.conversation.findUnique.mockResolvedValue(detailRow);
    const res = await getConversation(authedRequest('/api/conversations/g1', ME), params({ id: 'g1' }));
    expect(res.status).toBe(200);
    expect((await res.json()).data.isMember).toBe(true);
  });

  it('detail GET: ex-member (leftAt set) → 200 with isMember:false (read-only archive)', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: new Date('2026-05-01T00:00:00Z') });
    prismaMock.conversation.findUnique.mockResolvedValue(detailRow);
    const res = await getConversation(authedRequest('/api/conversations/g1', ME), params({ id: 'g1' }));
    expect(res.status).toBe(200);
    expect((await res.json()).data.isMember).toBe(false);
  });

  // ── Members-GET ─────────────────────────────────────────────────────────
  it('members GET: 403 when there is no participant row (never a member)', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue(null);
    const res = await getMembers(authedRequest('/api/conversations/g1/members', ME), params({ id: 'g1' }));
    expect(res.status).toBe(403);
  });

  it('members GET: ex-member (leftAt set) → 200 (read-only archive)', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: new Date('2026-05-01T00:00:00Z') });
    prismaMock.conversationParticipant.findMany.mockResolvedValue([
      { role: 'ADMIN', joinedAt: new Date('2026-01-01T00:00:00Z'), user: { id: OTHER, name: 'Other', email: 'o@t.de', avatarUrl: null, isOnline: true, lastSeen: null, statusText: null, settings: null } },
    ]);
    const res = await getMembers(authedRequest('/api/conversations/g1/members', ME), params({ id: 'g1' }));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toHaveLength(1);
  });

  // ── Messages-GET ────────────────────────────────────────────────────────
  it('messages GET: 403 when there is no participant row (never a member)', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue(null);
    const res = await getMessages(authedRequest('/api/conversations/g1/messages', ME), params({ id: 'g1' }));
    expect(res.status).toBe(403);
  });

  it('messages GET: ex-member (leftAt set) → 200 (read-only archive)', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: new Date('2026-05-01T00:00:00Z') });
    prismaMock.message.findMany.mockResolvedValue([]);
    const res = await getMessages(authedRequest('/api/conversations/g1/messages', ME), params({ id: 'g1' }));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual([]);
  });
});

// ===========================================================================
// FREEZE beim Austritt (Spec group-join-v2 §6)
//   Ex-Mitglieder (leftAt != null) sehen NUR Einträge mit createdAt < leftAt
//   (Messages-/Media-Liste, gemergt mit before-Cursor); Messages-GET lässt für
//   Ex-Mitglieder die `receipts` weg; Members-/Detail-GET liefern nur Teilnehmer
//   mit joinedAt < leftAt-des-Anfragers (Snapshot-Näherung).
// ===========================================================================
describe('FREEZE für Ex-Mitglieder (Spec §6)', () => {
  const LEFT_AT = new Date('2026-05-01T00:00:00Z');

  // ── Messages-GET: where-Freeze + receipts weggelassen ────────────────────
  it('messages GET (ex-member): where.createdAt is pinned to { lt: leftAt } (no before)', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: LEFT_AT });
    prismaMock.message.findMany.mockResolvedValue([]);
    await getMessages(authedRequest('/api/conversations/g1/messages', ME), params({ id: 'g1' }));
    const where = prismaMock.message.findMany.mock.calls[0][0].where;
    expect(where.conversationId).toBe('g1');
    expect(where.createdAt).toEqual({ lt: LEFT_AT });
  });

  it('messages GET (ex-member): receipts are NOT selected — archive shows no live checkmarks', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: LEFT_AT });
    prismaMock.message.findMany.mockResolvedValue([]);
    await getMessages(authedRequest('/api/conversations/g1/messages', ME), params({ id: 'g1' }));
    const select = prismaMock.message.findMany.mock.calls[0][0].select;
    expect(select).not.toHaveProperty('receipts');
    // per-recipient ciphertext + media stay available for the archive.
    expect(select).toHaveProperty('recipients');
    expect(select).toHaveProperty('media');
  });

  it('messages GET (active member): receipts ARE selected + no createdAt freeze', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: null });
    prismaMock.message.findMany.mockResolvedValue([]);
    await getMessages(authedRequest('/api/conversations/g1/messages', ME), params({ id: 'g1' }));
    const call = prismaMock.message.findMany.mock.calls[0][0];
    expect(call.select).toHaveProperty('receipts');
    expect(call.where).not.toHaveProperty('createdAt'); // no before, no freeze
  });

  it('messages GET (ex-member): before-cursor and leftAt merge — the EARLIER bound wins', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: LEFT_AT });
    prismaMock.message.findMany.mockResolvedValue([]);
    // before is LATER than leftAt → the freeze (leftAt) is the binding upper bound.
    const laterBefore = '2026-06-01T00:00:00.000Z';
    await getMessages(
      authedRequest(`/api/conversations/g1/messages?before=${laterBefore}`, ME),
      params({ id: 'g1' }),
    );
    expect(prismaMock.message.findMany.mock.calls[0][0].where.createdAt).toEqual({ lt: LEFT_AT });
  });

  it('messages GET (ex-member): before EARLIER than leftAt → before wins', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: LEFT_AT });
    prismaMock.message.findMany.mockResolvedValue([]);
    const earlyBefore = '2026-04-01T00:00:00.000Z'; // before < leftAt
    await getMessages(
      authedRequest(`/api/conversations/g1/messages?before=${earlyBefore}`, ME),
      params({ id: 'g1' }),
    );
    expect(prismaMock.message.findMany.mock.calls[0][0].where.createdAt).toEqual({
      lt: new Date(earlyBefore),
    });
  });

  // ── Media-Liste: where-Freeze ────────────────────────────────────────────
  it('media list (ex-member): where.createdAt is pinned to { lt: leftAt }', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: LEFT_AT });
    prismaMock.message.findMany.mockResolvedValue([]);
    await getMedia(authedRequest('/api/conversations/g1/media', ME), params({ id: 'g1' }));
    expect(prismaMock.message.findMany.mock.calls[0][0].where.createdAt).toEqual({ lt: LEFT_AT });
  });

  it('media list (active member): no createdAt freeze without a before cursor', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: null });
    prismaMock.message.findMany.mockResolvedValue([]);
    await getMedia(authedRequest('/api/conversations/g1/media', ME), params({ id: 'g1' }));
    expect(prismaMock.message.findMany.mock.calls[0][0].where).not.toHaveProperty('createdAt');
  });

  // ── Members-GET: Snapshot-Näherung ───────────────────────────────────────
  it('members GET (ex-member): where filters participants to joinedAt < leftAt', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: LEFT_AT });
    prismaMock.conversationParticipant.findMany.mockResolvedValue([]);
    await getMembers(authedRequest('/api/conversations/g1/members', ME), params({ id: 'g1' }));
    const where = prismaMock.conversationParticipant.findMany.mock.calls[0][0].where;
    expect(where.leftAt).toBe(null);
    expect(where.joinedAt).toEqual({ lt: LEFT_AT });
  });

  it('members GET (active member): no joinedAt snapshot filter', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: null });
    prismaMock.conversationParticipant.findMany.mockResolvedValue([]);
    await getMembers(authedRequest('/api/conversations/g1/members', ME), params({ id: 'g1' }));
    const where = prismaMock.conversationParticipant.findMany.mock.calls[0][0].where;
    expect(where).not.toHaveProperty('joinedAt');
  });

  // ── Detail-GET: Snapshot-Näherung ────────────────────────────────────────
  it('detail GET (ex-member): participants where filters joinedAt < leftAt', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: LEFT_AT });
    prismaMock.conversation.findUnique.mockResolvedValue({
      id: 'g1', type: 'GROUP', name: 'G', avatarUrl: null, participants: [],
    });
    await getConversation(authedRequest('/api/conversations/g1', ME), params({ id: 'g1' }));
    const where = prismaMock.conversation.findUnique.mock.calls[0][0].include.participants.where;
    expect(where.leftAt).toBe(null);
    expect(where.joinedAt).toEqual({ lt: LEFT_AT });
  });

  it('detail GET (active member): participants where has no joinedAt snapshot filter', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: null });
    prismaMock.conversation.findUnique.mockResolvedValue({
      id: 'g1', type: 'GROUP', name: 'G', avatarUrl: null, participants: [],
    });
    await getConversation(authedRequest('/api/conversations/g1', ME), params({ id: 'g1' }));
    const where = prismaMock.conversation.findUnique.mock.calls[0][0].include.participants.where;
    expect(where).not.toHaveProperty('joinedAt');
  });
});
