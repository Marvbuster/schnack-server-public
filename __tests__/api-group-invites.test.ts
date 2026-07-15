import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * PURE UNIT TESTS for Gruppen v2 — Einladung mit Zustimmung + History-Sharing
 * (Spec specs/group-join-v2.md). Nach dem Muster von api-broadcasts.test.ts:
 * prismaMock (in-memory spies) + $transaction-Passthrough + installIoSpy; Auth läuft
 * ECHT über den JWT-Verifier (authUserId → Bearer). '@/lib/push' ist gemockt.
 *
 *   POST/GET /api/conversations/[id]/invites          (einladen / pending + shares)
 *   GET      /api/invites                             (meine PENDING)
 *   POST     /api/invites/[id]/accept | /decline
 *   POST     /api/conversations/[id]/history-share    (Re-Encrypt-Annahme, server-blind)
 */

const { prismaMock, sendGroupInvitePushMock } = vi.hoisted(() => ({
  prismaMock: {
    conversation: { findUnique: vi.fn(), findMany: vi.fn() },
    conversationParticipant: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      groupBy: vi.fn(),
    },
    user: { findUnique: vi.fn(), findMany: vi.fn() },
    message: { create: vi.fn(), findMany: vi.fn() },
    messageRecipient: { createMany: vi.fn() },
    groupInvite: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      upsert: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
  },
  sendGroupInvitePushMock: vi.fn(async () => {}),
}));

// Callback-Transaktion: führt den Callback mit demselben Mock als `tx` aus (Accept
// legt Participant + Status-Wechsel atomar an).
(prismaMock as Record<string, unknown>).$transaction = vi.fn(
  async (fn: (tx: typeof prismaMock) => Promise<unknown>) => fn(prismaMock),
);

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }));
vi.mock('@/lib/push', () => ({ sendGroupInvitePush: sendGroupInvitePushMock }));

import { POST as invitePost, GET as groupInvitesGet } from '@/app/api/conversations/[id]/invites/route';
import { GET as myInvitesGet } from '@/app/api/invites/route';
import { POST as acceptPost } from '@/app/api/invites/[id]/accept/route';
import { POST as declinePost } from '@/app/api/invites/[id]/decline/route';
import { POST as historySharePost } from '@/app/api/conversations/[id]/history-share/route';
import { makeRequest, authedRequest, params, installIoSpy, type IoSpy } from './helpers/request';

const CONV = 'g1';
const ME = 'user-me'; // Einlader / Admin-Moderator
const U2 = 'u2'; // Eingeladener
const U3 = 'u3';
const NOW = new Date('2026-07-03T12:00:00.000Z');
const JOINED = new Date('2026-07-03T11:00:00.000Z');

let io: IoSpy;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  for (const model of Object.values(prismaMock)) {
    if (typeof model === 'function') continue; // $transaction (Pass-through)
    for (const fn of Object.values(model)) (fn as ReturnType<typeof vi.fn>).mockReset();
  }
  sendGroupInvitePushMock.mockReset();
  sendGroupInvitePushMock.mockResolvedValue(undefined);
  io = installIoSpy();
});

afterEach(() => {
  io.restore();
  vi.useRealTimers();
});

// Hilfe: conversationParticipant.findUnique je nach userId beantworten (checkGroupRole
// + Target-Lookup nutzen dieselbe Methode).
function participantsByUser(map: Record<string, { role?: string; leftAt?: Date | null; id?: string; joinedAt?: Date } | null>) {
  prismaMock.conversationParticipant.findUnique.mockImplementation((args: any) => {
    const uid = args.where.conversationId_userId.userId;
    return Promise.resolve(map[uid] ?? null);
  });
}

// ===========================================================================
// POST /api/conversations/[id]/invites  (einladen — ersetzt Member-Add)
// ===========================================================================
describe('POST /api/conversations/[id]/invites', () => {
  const reqInvite = (body: unknown, authed = true) =>
    authed
      ? authedRequest(`/api/conversations/${CONV}/invites`, ME, { method: 'POST', body })
      : makeRequest(`/api/conversations/${CONV}/invites`, { method: 'POST', body });

  it('401 without a Bearer token', async () => {
    const res = await invitePost(reqInvite({ userIds: [U2] }, false), params({ id: CONV }));
    expect(res.status).toBe(401);
    expect(prismaMock.groupInvite.upsert).not.toHaveBeenCalled();
  });

  it('400 when userIds is not an array (malformed request must NOT invite)', async () => {
    const res = await invitePost(reqInvite({ userIds: U2 }), params({ id: CONV }));
    expect(res.status).toBe(400);
    expect(prismaMock.groupInvite.upsert).not.toHaveBeenCalled();
    expect(prismaMock.conversation.findUnique).not.toHaveBeenCalled();
  });

  it('400 when userIds contains non-string elements (kein 500, kein Upsert)', async () => {
    const res = await invitePost(reqInvite({ userIds: [123] }), params({ id: CONV }));
    expect(res.status).toBe(400);
    expect(prismaMock.groupInvite.upsert).not.toHaveBeenCalled();
  });

  it('400 when userIds is empty', async () => {
    const res = await invitePost(reqInvite({ userIds: [] }), params({ id: CONV }));
    expect(res.status).toBe(400);
    expect(prismaMock.groupInvite.upsert).not.toHaveBeenCalled();
  });

  it('404 when the conversation is missing / not a GROUP', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue(null);
    const res = await invitePost(reqInvite({ userIds: [U2] }), params({ id: CONV }));
    expect(res.status).toBe(404);
  });

  it('403 when requester is a plain MEMBER', async () => {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: CONV, type: 'GROUP' });
    participantsByUser({ [ME]: { role: 'MEMBER', leftAt: null } });
    const res = await invitePost(reqInvite({ userIds: [U2] }), params({ id: CONV }));
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('GROUP_FORBIDDEN');
    expect(prismaMock.groupInvite.upsert).not.toHaveBeenCalled();
  });

  function primeInviteHappyPath() {
    prismaMock.conversation.findUnique.mockResolvedValue({ id: CONV, type: 'GROUP', name: 'Crew', avatarUrl: null });
    participantsByUser({ [ME]: { role: 'MODERATOR', leftAt: null } });
    prismaMock.conversationParticipant.count.mockResolvedValue(3);
    prismaMock.user.findUnique.mockResolvedValue({ name: 'Anna' });
    prismaMock.groupInvite.upsert.mockImplementation((args: any) => {
      const uid = args.where.conversationId_invitedUserId.invitedUserId;
      return Promise.resolve({
        id: `inv-${uid}`, conversationId: CONV, invitedUserId: uid, invitedBy: ME,
        historyShare: args.create.historyShare, status: 'PENDING', createdAt: NOW,
        respondedAt: null, historySharedAt: null,
      });
    });
  }

  it('MODERATOR invites a user → PENDING invite, group:invite (§4 shape), push, NO participant', async () => {
    primeInviteHappyPath();
    prismaMock.user.findMany.mockResolvedValue([{ id: U2 }]); // known
    prismaMock.conversationParticipant.findMany.mockResolvedValue([]); // none active
    prismaMock.groupInvite.findMany.mockResolvedValue([]); // no existing

    const res = await invitePost(reqInvite({ userIds: [U2] }), params({ id: CONV }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { invited: 1 } });

    // Invariante: KEINE Mitgliedschaft beim Einladen.
    expect(prismaMock.conversationParticipant.create).not.toHaveBeenCalled();

    expect(prismaMock.groupInvite.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { conversationId_invitedUserId: { conversationId: CONV, invitedUserId: U2 } },
        create: expect.objectContaining({ conversationId: CONV, invitedUserId: U2, invitedBy: ME, historyShare: 'NONE', status: 'PENDING' }),
      }),
    );

    // Socket group:invite = Invite-Objekt (§4), byte-genau.
    expect(io.emittedTo(`user:${U2}`)).toEqual([
      {
        room: `user:${U2}`,
        event: 'group:invite',
        payload: {
          id: 'inv-u2', conversationId: CONV, groupName: 'Crew', groupAvatarUrl: null,
          memberCount: 3, invitedByName: 'Anna', historyShare: 'NONE', createdAt: NOW,
        },
      },
    ]);

    // Push (Titel/Body vom Modul; hier: userIds, inviterName, groupName, inviteId).
    expect(sendGroupInvitePushMock).toHaveBeenCalledWith([U2], 'Anna', 'Crew', 'inv-u2');
  });

  it('historyShare is forwarded (LAST_100) and defaults to NONE for a garbage value', async () => {
    primeInviteHappyPath();
    prismaMock.user.findMany.mockResolvedValue([{ id: U2 }]);
    prismaMock.conversationParticipant.findMany.mockResolvedValue([]);
    prismaMock.groupInvite.findMany.mockResolvedValue([]);

    await invitePost(reqInvite({ userIds: [U2], historyShare: 'LAST_100' }), params({ id: CONV }));
    expect(prismaMock.groupInvite.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ historyShare: 'LAST_100' }) }),
    );

    prismaMock.groupInvite.upsert.mockClear();
    await invitePost(reqInvite({ userIds: [U2], historyShare: 'WHATEVER' }), params({ id: CONV }));
    expect(prismaMock.groupInvite.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ create: expect.objectContaining({ historyShare: 'NONE' }) }),
    );
  });

  it('active members + unknown IDs are silently ignored; existing PENDING is not doubled', async () => {
    primeInviteHappyPath();
    // requested U2 (active), U3 (fresh candidate), ghost (unknown)
    prismaMock.user.findMany.mockResolvedValue([{ id: U2 }, { id: U3 }]); // ghost unknown
    prismaMock.conversationParticipant.findMany.mockResolvedValue([{ userId: U2 }]); // U2 active
    prismaMock.groupInvite.findMany.mockResolvedValue([]);

    const res = await invitePost(reqInvite({ userIds: [U2, U3, 'ghost'] }), params({ id: CONV }));
    expect(await res.json()).toEqual({ data: { invited: 1 } });
    // Only U3 is invited.
    expect(prismaMock.groupInvite.upsert).toHaveBeenCalledTimes(1);
    expect(prismaMock.groupInvite.upsert.mock.calls[0][0].where.conversationId_invitedUserId.invitedUserId).toBe(U3);
  });

  it('existing PENDING invite → skipped (not re-emitted, not counted)', async () => {
    primeInviteHappyPath();
    prismaMock.user.findMany.mockResolvedValue([{ id: U2 }]);
    prismaMock.conversationParticipant.findMany.mockResolvedValue([]);
    prismaMock.groupInvite.findMany.mockResolvedValue([{ invitedUserId: U2, status: 'PENDING' }]);

    const res = await invitePost(reqInvite({ userIds: [U2] }), params({ id: CONV }));
    expect(await res.json()).toEqual({ data: { invited: 0 } });
    expect(prismaMock.groupInvite.upsert).not.toHaveBeenCalled();
    expect(io.emittedTo(`user:${U2}`)).toHaveLength(0);
  });

  it('DECLINED row → Re-Invite resets to PENDING with respondedAt=null', async () => {
    primeInviteHappyPath();
    prismaMock.user.findMany.mockResolvedValue([{ id: U2 }]);
    prismaMock.conversationParticipant.findMany.mockResolvedValue([]);
    prismaMock.groupInvite.findMany.mockResolvedValue([{ invitedUserId: U2, status: 'DECLINED' }]);

    const res = await invitePost(reqInvite({ userIds: [U2] }), params({ id: CONV }));
    expect(await res.json()).toEqual({ data: { invited: 1 } });
    expect(prismaMock.groupInvite.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ status: 'PENDING', respondedAt: null, historySharedAt: null }),
      }),
    );
  });

  it('null-guards global.io (no throw when io is absent)', async () => {
    io.restore();
    (globalThis as any).io = undefined;
    primeInviteHappyPath();
    prismaMock.user.findMany.mockResolvedValue([{ id: U2 }]);
    prismaMock.conversationParticipant.findMany.mockResolvedValue([]);
    prismaMock.groupInvite.findMany.mockResolvedValue([]);
    const res = await invitePost(reqInvite({ userIds: [U2] }), params({ id: CONV }));
    expect(res.status).toBe(200);
  });
});

// ===========================================================================
// GET /api/conversations/[id]/invites  (pending + pendingShares)
// ===========================================================================
describe('GET /api/conversations/[id]/invites', () => {
  const reqGet = (authed = true) =>
    authed
      ? authedRequest(`/api/conversations/${CONV}/invites`, ME)
      : makeRequest(`/api/conversations/${CONV}/invites`);

  it('403 when the caller is not an active member', async () => {
    participantsByUser({ [ME]: null });
    const res = await groupInvitesGet(reqGet(), params({ id: CONV }));
    expect(res.status).toBe(403);
  });

  it('returns invites[] (§4) + pendingShares[] for the caller', async () => {
    participantsByUser({ [ME]: { role: 'ADMIN', leftAt: null } });
    prismaMock.groupInvite.findMany
      .mockResolvedValueOnce([
        { id: 'inv-u2', invitedUserId: U2, invitedBy: ME, historyShare: 'ALL', createdAt: NOW },
      ]) // pending
      .mockResolvedValueOnce([
        { id: 'inv-u3', invitedUserId: U3, historyShare: 'LAST_100', historySharedAt: null },
      ]); // acceptedByMe (pendingShares)
    prismaMock.user.findMany.mockResolvedValue([{ id: U2, name: 'Bob' }, { id: ME, name: 'Anna' }]);
    prismaMock.conversationParticipant.findMany.mockResolvedValue([{ userId: U3, joinedAt: JOINED }]);

    const res = await groupInvitesGet(reqGet(), params({ id: CONV }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      data: {
        invites: [
          { id: 'inv-u2', invitedUserId: U2, invitedUserName: 'Bob', invitedByName: 'Anna', historyShare: 'ALL', createdAt: NOW.toISOString() },
        ],
        pendingShares: [
          { inviteId: 'inv-u3', forUserId: U3, historyShare: 'LAST_100', joinedAt: JOINED.toISOString() },
        ],
      },
    });
  });
});

// ===========================================================================
// GET /api/invites  (meine PENDING — Invite-Objekt §4)
// ===========================================================================
describe('GET /api/invites', () => {
  it('401 without a Bearer token', async () => {
    const res = await myInvitesGet(makeRequest('/api/invites'));
    expect(res.status).toBe(401);
  });

  it('empty → data:[] (no extra queries)', async () => {
    prismaMock.groupInvite.findMany.mockResolvedValue([]);
    const res = await myInvitesGet(authedRequest('/api/invites', U2));
    expect(await res.json()).toEqual({ data: [] });
    expect(prismaMock.conversation.findMany).not.toHaveBeenCalled();
  });

  it('maps to the exact Invite-Objekt shape (§4), newest first', async () => {
    prismaMock.groupInvite.findMany.mockResolvedValue([
      { id: 'inv-u2', conversationId: CONV, invitedBy: ME, historyShare: 'NONE', createdAt: NOW },
    ]);
    prismaMock.conversation.findMany.mockResolvedValue([{ id: CONV, name: 'Crew', avatarUrl: 'https://x/y.png' }]);
    prismaMock.conversationParticipant.groupBy.mockResolvedValue([{ conversationId: CONV, _count: { _all: 4 } }]);
    prismaMock.user.findMany.mockResolvedValue([{ id: ME, name: 'Anna' }]);

    const res = await myInvitesGet(authedRequest('/api/invites', U2));
    expect(await res.json()).toEqual({
      data: [
        {
          id: 'inv-u2', conversationId: CONV, groupName: 'Crew', groupAvatarUrl: 'https://x/y.png',
          memberCount: 4, invitedByName: 'Anna', historyShare: 'NONE', createdAt: NOW.toISOString(),
        },
      ],
    });
    expect(prismaMock.groupInvite.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { invitedUserId: U2, status: 'PENDING' }, orderBy: { createdAt: 'desc' } }),
    );
  });
});

// ===========================================================================
// POST /api/invites/[id]/accept
// ===========================================================================
describe('POST /api/invites/[id]/accept', () => {
  const reqAccept = (id = 'inv-1', authed = true) =>
    authed ? authedRequest(`/api/invites/${id}/accept`, U2, { method: 'POST' }) : makeRequest(`/api/invites/${id}/accept`, { method: 'POST' });

  it('401 without a Bearer token', async () => {
    const res = await acceptPost(reqAccept('inv-1', false), params({ id: 'inv-1' }));
    expect(res.status).toBe(401);
  });

  it('404 when the invite is missing or belongs to someone else', async () => {
    prismaMock.groupInvite.findUnique.mockResolvedValue({ id: 'inv-1', invitedUserId: 'someone-else', status: 'PENDING' });
    const res = await acceptPost(reqAccept(), params({ id: 'inv-1' }));
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('INVITE_NOT_FOUND');
    expect(prismaMock.conversationParticipant.create).not.toHaveBeenCalled();
  });

  it('409 when the invite is not PENDING', async () => {
    prismaMock.groupInvite.findUnique.mockResolvedValue({ id: 'inv-1', invitedUserId: U2, status: 'ACCEPTED' });
    const res = await acceptPost(reqAccept(), params({ id: 'inv-1' }));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('INVITE_NOT_OPEN');
    expect(prismaMock.conversationParticipant.create).not.toHaveBeenCalled();
  });

  it('creates the Participant (ONLY here) + ACCEPTED in a transaction, emits updated + member-added', async () => {
    prismaMock.groupInvite.findUnique.mockResolvedValue({ id: 'inv-1', invitedUserId: U2, invitedBy: ME, conversationId: CONV, status: 'PENDING', historyShare: 'NONE' });
    prismaMock.groupInvite.updateMany.mockResolvedValue({ count: 1 }); // wins the race
    prismaMock.conversationParticipant.findUnique.mockResolvedValue(null); // no prior participant
    prismaMock.conversationParticipant.create.mockResolvedValue({});
    prismaMock.user.findUnique.mockResolvedValue({ name: 'Bob' });
    prismaMock.message.create.mockResolvedValue({});

    const res = await acceptPost(reqAccept(), params({ id: 'inv-1' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { conversationId: CONV } });

    expect((prismaMock as any).$transaction).toHaveBeenCalled();
    expect(prismaMock.conversationParticipant.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ conversationId: CONV, userId: U2, role: 'MEMBER' }) }),
    );
    // Der PENDING→ACCEPTED-Wechsel läuft als atomarer updateMany-Gate in der Transaktion.
    expect(prismaMock.groupInvite.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'inv-1', invitedUserId: U2, status: 'PENDING' }, data: { status: 'ACCEPTED', respondedAt: NOW } }),
    );
    expect(prismaMock.message.create.mock.calls[0][0].data).toMatchObject({ content: 'Bob ist beigetreten', contentType: 'system' });

    expect(io.emittedTo(`conversation:${CONV}`)).toContainEqual({ room: `conversation:${CONV}`, event: 'group:updated', payload: { conversationId: CONV } });
    expect(io.emittedTo(`user:${U2}`)).toContainEqual({ room: `user:${U2}`, event: 'group:member-added', payload: { conversationId: CONV, userId: U2, addedBy: ME } });
    // historyShare NONE → NO history-request.
    expect(io.emittedTo(`user:${ME}`)).toHaveLength(0);
  });

  it('re-join reactivates a soft-left Participant (leftAt=null) instead of creating one', async () => {
    prismaMock.groupInvite.findUnique.mockResolvedValue({ id: 'inv-1', invitedUserId: U2, invitedBy: ME, conversationId: CONV, status: 'PENDING', historyShare: 'NONE' });
    prismaMock.groupInvite.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'pt', leftAt: new Date('2026-07-01T00:00:00.000Z') });
    prismaMock.conversationParticipant.update.mockResolvedValue({});
    prismaMock.user.findUnique.mockResolvedValue({ name: 'Bob' });
    prismaMock.message.create.mockResolvedValue({});

    const res = await acceptPost(reqAccept(), params({ id: 'inv-1' }));
    expect(res.status).toBe(200);
    expect(prismaMock.conversationParticipant.create).not.toHaveBeenCalled();
    expect(prismaMock.conversationParticipant.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'pt' }, data: expect.objectContaining({ leftAt: null, role: 'MEMBER', joinedAt: NOW }) }),
    );
  });

  it('re-join resets hiddenAt: null so a Re-Invite after „aus Verlauf entfernen" is visible again (Spec §6)', async () => {
    prismaMock.groupInvite.findUnique.mockResolvedValue({ id: 'inv-1', invitedUserId: U2, invitedBy: ME, conversationId: CONV, status: 'PENDING', historyShare: 'NONE' });
    prismaMock.groupInvite.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({
      id: 'pt',
      leftAt: new Date('2026-07-01T00:00:00.000Z'),
      hiddenAt: new Date('2026-07-01T00:00:00.000Z'),
    });
    prismaMock.conversationParticipant.update.mockResolvedValue({});
    prismaMock.user.findUnique.mockResolvedValue({ name: 'Bob' });
    prismaMock.message.create.mockResolvedValue({});

    const res = await acceptPost(reqAccept(), params({ id: 'inv-1' }));
    expect(res.status).toBe(200);
    // hiddenAt MUST be cleared on the reactivated row (Conversations-GET filtert hiddenAt).
    expect(prismaMock.conversationParticipant.update.mock.calls[0][0].data.hiddenAt).toBeNull();
  });

  it('historyShare != NONE → emits group:history-request to the inviter', async () => {
    prismaMock.groupInvite.findUnique.mockResolvedValue({ id: 'inv-1', invitedUserId: U2, invitedBy: ME, conversationId: CONV, status: 'PENDING', historyShare: 'ALL' });
    prismaMock.groupInvite.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.conversationParticipant.findUnique.mockResolvedValue(null);
    prismaMock.conversationParticipant.create.mockResolvedValue({});
    prismaMock.user.findUnique.mockResolvedValue({ name: 'Bob' });
    prismaMock.message.create.mockResolvedValue({});

    await acceptPost(reqAccept(), params({ id: 'inv-1' }));
    expect(io.emittedTo(`user:${ME}`)).toContainEqual({
      room: `user:${ME}`, event: 'group:history-request',
      payload: { inviteId: 'inv-1', conversationId: CONV, forUserId: U2, historyShare: 'ALL' },
    });
  });

  it('accept race: updateMany count 0 → 409, NO participant, NO duplicate system-message, no 500', async () => {
    // Beide parallelen Accepts lesen oben PENDING; dieser verliert den atomaren Gate.
    prismaMock.groupInvite.findUnique.mockResolvedValue({ id: 'inv-1', invitedUserId: U2, invitedBy: ME, conversationId: CONV, status: 'PENDING', historyShare: 'NONE' });
    prismaMock.groupInvite.updateMany.mockResolvedValue({ count: 0 }); // lost the race
    prismaMock.conversationParticipant.findUnique.mockResolvedValue(null);

    const res = await acceptPost(reqAccept(), params({ id: 'inv-1' }));
    expect(res.status).toBe(409);
    expect(prismaMock.conversationParticipant.create).not.toHaveBeenCalled();
    expect(prismaMock.conversationParticipant.update).not.toHaveBeenCalled();
    expect(prismaMock.message.create).not.toHaveBeenCalled();
    expect(io.emittedTo(`conversation:${CONV}`)).toHaveLength(0);
    expect(io.emittedTo(`user:${U2}`)).toHaveLength(0);
  });
});

// ===========================================================================
// POST /api/invites/[id]/decline
// ===========================================================================
describe('POST /api/invites/[id]/decline', () => {
  const reqDecline = (id = 'inv-1') => authedRequest(`/api/invites/${id}/decline`, U2, { method: 'POST' });

  it('404 when the invite belongs to someone else', async () => {
    prismaMock.groupInvite.findUnique.mockResolvedValue({ id: 'inv-1', invitedUserId: 'other', status: 'PENDING' });
    const res = await declinePost(reqDecline(), params({ id: 'inv-1' }));
    expect(res.status).toBe(404);
  });

  it('PENDING → DECLINED + respondedAt', async () => {
    prismaMock.groupInvite.findUnique.mockResolvedValue({ id: 'inv-1', invitedUserId: U2, status: 'PENDING' });
    prismaMock.groupInvite.update.mockResolvedValue({});
    const res = await declinePost(reqDecline(), params({ id: 'inv-1' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });
    expect(prismaMock.groupInvite.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'inv-1' }, data: { status: 'DECLINED', respondedAt: NOW } }),
    );
  });

  it('idempotent: already DECLINED → success without update', async () => {
    prismaMock.groupInvite.findUnique.mockResolvedValue({ id: 'inv-1', invitedUserId: U2, status: 'DECLINED' });
    const res = await declinePost(reqDecline(), params({ id: 'inv-1' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });
    expect(prismaMock.groupInvite.update).not.toHaveBeenCalled();
  });

  it('409 when already ACCEPTED (nicht mehr offen)', async () => {
    prismaMock.groupInvite.findUnique.mockResolvedValue({ id: 'inv-1', invitedUserId: U2, status: 'ACCEPTED' });
    const res = await declinePost(reqDecline(), params({ id: 'inv-1' }));
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('INVITE_NOT_OPEN');
    expect(prismaMock.groupInvite.update).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// POST /api/conversations/[id]/history-share  (server-blinde Re-Encrypt-Annahme)
// ===========================================================================
describe('POST /api/conversations/[id]/history-share — Härtung', () => {
  const reqShare = (body: unknown, authed = true) =>
    authed
      ? authedRequest(`/api/conversations/${CONV}/history-share`, ME, { method: 'POST', body })
      : makeRequest(`/api/conversations/${CONV}/history-share`, { method: 'POST', body });

  const validBody = (over: Record<string, unknown> = {}) => ({
    inviteId: 'inv-1', forUserId: U2, items: [{ messageId: 'm-old', content: 'ciphertext' }], ...over,
  });

  // Baseline: caller ist Mitglied UND invitedBy; Invite ACCEPTED+ALL; Target Mitglied.
  function primeShareHappyPath() {
    participantsByUser({
      [ME]: { role: 'MEMBER', leftAt: null },
      [U2]: { id: 'pt2', leftAt: null, joinedAt: JOINED },
    });
    prismaMock.groupInvite.findUnique.mockResolvedValue({
      id: 'inv-1', conversationId: CONV, invitedBy: ME, invitedUserId: U2, status: 'ACCEPTED', historyShare: 'ALL',
    });
  }

  it('400 when items is not an array / empty-without-done / > 200', async () => {
    primeShareHappyPath();
    // Kein done → leerer Batch ist NICHT erlaubt.
    for (const items of [undefined, [], new Array(201).fill({ messageId: 'x', content: 'c' })]) {
      const res = await historySharePost(reqShare(validBody({ items })), params({ id: CONV }));
      expect(res.status).toBe(400);
    }
    expect(prismaMock.messageRecipient.createMany).not.toHaveBeenCalled();
  });

  it('empty batch WITH done:true → 200 + added:0 + historySharedAt (finalisation)', async () => {
    primeShareHappyPath();
    prismaMock.groupInvite.update.mockResolvedValue({});
    const res = await historySharePost(reqShare(validBody({ items: [], done: true })), params({ id: CONV }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { added: 0 } });
    expect(prismaMock.messageRecipient.createMany).not.toHaveBeenCalled();
    expect(prismaMock.message.findMany).not.toHaveBeenCalled();
    expect(prismaMock.groupInvite.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'inv-1' }, data: { historySharedAt: NOW } }),
    );
  });

  it('empty batch WITHOUT done → 400 (no finalisation)', async () => {
    primeShareHappyPath();
    const res = await historySharePost(reqShare(validBody({ items: [] })), params({ id: CONV }));
    expect(res.status).toBe(400);
    expect(prismaMock.messageRecipient.createMany).not.toHaveBeenCalled();
    expect(prismaMock.groupInvite.update).not.toHaveBeenCalled();
  });

  it('malformed items → 400 (no TypeError/500)', async () => {
    primeShareHappyPath();
    const malformed: unknown[][] = [
      [null],
      ['not-an-object'],
      [{ content: 'c' }],           // missing messageId
      [{ messageId: 'm' }],         // missing content
      [{ messageId: 5, content: 'c' }], // non-string messageId
      [{ messageId: 'm', content: 7 }], // non-string content
    ];
    for (const items of malformed) {
      const res = await historySharePost(reqShare(validBody({ items })), params({ id: CONV }));
      expect(res.status).toBe(400);
    }
    expect(prismaMock.messageRecipient.createMany).not.toHaveBeenCalled();
  });

  it('403 for a foreign caller (member but not the inviter)', async () => {
    participantsByUser({ [ME]: { role: 'MEMBER', leftAt: null } });
    prismaMock.groupInvite.findUnique.mockResolvedValue({
      id: 'inv-1', conversationId: CONV, invitedBy: 'someone-else', invitedUserId: U2, status: 'ACCEPTED', historyShare: 'ALL',
    });
    const res = await historySharePost(reqShare(validBody()), params({ id: CONV }));
    expect(res.status).toBe(403);
    expect(prismaMock.messageRecipient.createMany).not.toHaveBeenCalled();
  });

  it('404 when the invite belongs to another conversation', async () => {
    participantsByUser({ [ME]: { role: 'MEMBER', leftAt: null } });
    prismaMock.groupInvite.findUnique.mockResolvedValue({
      id: 'inv-1', conversationId: 'other-conv', invitedBy: ME, invitedUserId: U2, status: 'ACCEPTED', historyShare: 'ALL',
    });
    const res = await historySharePost(reqShare(validBody()), params({ id: CONV }));
    expect(res.status).toBe(404);
  });

  it('400 on wrong forUserId (invite target mismatch)', async () => {
    participantsByUser({ [ME]: { role: 'MEMBER', leftAt: null } });
    prismaMock.groupInvite.findUnique.mockResolvedValue({
      id: 'inv-1', conversationId: CONV, invitedBy: ME, invitedUserId: 'someone', status: 'ACCEPTED', historyShare: 'ALL',
    });
    const res = await historySharePost(reqShare(validBody({ forUserId: U2 })), params({ id: CONV }));
    expect(res.status).toBe(400);
  });

  it('400 when the invite is not ACCEPTED or historyShare is NONE', async () => {
    participantsByUser({ [ME]: { role: 'MEMBER', leftAt: null } });
    prismaMock.groupInvite.findUnique.mockResolvedValue({
      id: 'inv-1', conversationId: CONV, invitedBy: ME, invitedUserId: U2, status: 'ACCEPTED', historyShare: 'NONE',
    });
    const res = await historySharePost(reqShare(validBody()), params({ id: CONV }));
    expect(res.status).toBe(400);
  });

  it('400 when forUserId is not an active member', async () => {
    participantsByUser({ [ME]: { role: 'MEMBER', leftAt: null }, [U2]: null });
    prismaMock.groupInvite.findUnique.mockResolvedValue({
      id: 'inv-1', conversationId: CONV, invitedBy: ME, invitedUserId: U2, status: 'ACCEPTED', historyShare: 'ALL',
    });
    const res = await historySharePost(reqShare(validBody()), params({ id: CONV }));
    expect(res.status).toBe(400);
  });

  it('only inserts own-conversation messages with createdAt < joinedAt; skipDuplicates; drops the rest', async () => {
    primeShareHappyPath();
    // DB filter returns only m-old (m-future has createdAt >= joinedAt, m-foreign is another conv).
    prismaMock.message.findMany.mockResolvedValue([{ id: 'm-old' }]);
    prismaMock.messageRecipient.createMany.mockResolvedValue({ count: 1 });

    const res = await historySharePost(
      reqShare(validBody({ items: [
        { messageId: 'm-old', content: 'c1', encMediaKey: 'k1' },
        { messageId: 'm-future', content: 'c2' },
        { messageId: 'm-foreign', content: 'c3' },
      ] })),
      params({ id: CONV }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { added: 1 } });

    // Zukunfts-/Fremd-Bypass ausgeschlossen: WHERE erzwingt conversationId + createdAt < joinedAt.
    expect(prismaMock.message.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ conversationId: CONV, createdAt: { lt: JOINED } }) }),
    );
    // Nur die erlaubte Nachricht wird als MessageRecipient angelegt, Kopien nicht überschrieben.
    expect(prismaMock.messageRecipient.createMany).toHaveBeenCalledWith({
      data: [{ messageId: 'm-old', recipientId: U2, content: 'c1', encMediaKey: 'k1', senderIdentityKey: null }],
      skipDuplicates: true,
    });
  });

  it('done:true sets historySharedAt on the invite (final batch)', async () => {
    primeShareHappyPath();
    prismaMock.message.findMany.mockResolvedValue([{ id: 'm-old' }]);
    prismaMock.messageRecipient.createMany.mockResolvedValue({ count: 1 });
    prismaMock.groupInvite.update.mockResolvedValue({});

    await historySharePost(reqShare(validBody({ done: true })), params({ id: CONV }));
    expect(prismaMock.groupInvite.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'inv-1' }, data: { historySharedAt: NOW } }),
    );
  });

  it('no done flag → historySharedAt untouched', async () => {
    primeShareHappyPath();
    prismaMock.message.findMany.mockResolvedValue([{ id: 'm-old' }]);
    prismaMock.messageRecipient.createMany.mockResolvedValue({ count: 1 });
    await historySharePost(reqShare(validBody()), params({ id: CONV }));
    expect(prismaMock.groupInvite.update).not.toHaveBeenCalled();
  });
});
