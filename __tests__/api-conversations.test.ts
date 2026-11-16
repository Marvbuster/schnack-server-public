import { describe, it, expect, beforeAll } from 'vitest';
// Live-Suite gegen den Dev-Server (:3003). Ohne Server übersprungen, wie die e2e-Suites.
import { describeE2E } from './e2e/engine/server';
import { createUserViaInvite } from './helpers/invite';

// Integration tests — require running server: docker-compose up -d && npm run dev (PORT 3003)
// Self-contained: creates its own fresh users via the invite flow (register is invite-only,
// 403) instead of depending on drift-prone seed data.

const BASE_URL = 'http://localhost:3003';

// Unique suffix so the suite is deterministic and re-runnable (no collision with prior runs).
const RUN = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
const PASSWORD = 'Test1234';

let robinToken = '';
let annaToken = '';
let maxToken = '';
let benToken = '';
let robinId = '';
let annaId = '';
let maxId = '';
let benId = '';
let conversationId = '';

async function api(path: string, token: string, options?: RequestInit) {
  const res = await fetch(`${BASE_URL}${path}`, {
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...options?.headers,
    },
    ...options,
  });
  return { status: res.status, data: await res.json() };
}

async function register(label: string) {
  const email = `conv-${label}-${RUN}@test.de`;
  const created = await createUserViaInvite(BASE_URL, {
    email,
    password: PASSWORD,
    name: `Conv ${label}`,
  });
  return { token: created.token, id: created.user.id };
}

describeE2E('Conversations + Messages API', () => {
  beforeAll(async () => {
    // Parallel anlegen: 4 Accounts über den Invite-Flow (Prisma-Insert + redeem + login).
    const [robin, anna, max, ben] = await Promise.all([
      register('robin'),
      register('anna'),
      register('max'),
      register('ben'),
    ]);
    robinToken = robin.token;
    robinId = robin.id;
    annaToken = anna.token;
    annaId = anna.id;
    maxToken = max.token;
    maxId = max.id;
    benToken = ben.token;
    benId = ben.id;
  });

  // ─── POST /api/conversations (1:1) ──────────────────────────────────────────

  it('POST /api/conversations — creates 1:1 conversation', async () => {
    const { status, data } = await api('/api/conversations', robinToken, {
      method: 'POST',
      body: JSON.stringify({ participantId: annaId }),
    });

    expect(status).toBe(200);
    expect(data.data.type).toBe('DIRECT');
    expect(data.data.participants).toHaveLength(2);
    // Both real users must be present (not just a count).
    const ids = data.data.participants.map((p: { id: string }) => p.id).sort();
    expect(ids).toEqual([robinId, annaId].sort());
    conversationId = data.data.id;
    expect(conversationId).toBeTruthy();
  });

  it('POST /api/conversations — deduplicates existing (idempotent)', async () => {
    const { status, data } = await api('/api/conversations', robinToken, {
      method: 'POST',
      body: JSON.stringify({ participantId: annaId }),
    });
    expect(status).toBe(200);
    // Same logical conversation, regardless of which side initiates.
    expect(data.data.id).toBe(conversationId);

    // Reverse direction must also dedupe to the same conversation.
    const reverse = await api('/api/conversations', annaToken, {
      method: 'POST',
      body: JSON.stringify({ participantId: robinId }),
    });
    expect(reverse.status).toBe(200);
    expect(reverse.data.data.id).toBe(conversationId);
  });

  it('POST /api/conversations — rejects self-chat (400)', async () => {
    const { status, data } = await api('/api/conversations', robinToken, {
      method: 'POST',
      body: JSON.stringify({ participantId: robinId }),
    });
    expect(status).toBe(400);
    expect(data.error).toBeTruthy();
  });

  it('POST /api/conversations — rejects missing participantId (400)', async () => {
    const { status } = await api('/api/conversations', robinToken, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    expect(status).toBe(400);
  });

  it('POST /api/conversations — rejects without token (401)', async () => {
    const res = await fetch(`${BASE_URL}/api/conversations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ participantId: annaId }),
    });
    expect(res.status).toBe(401);
  });

  // ─── GET /api/conversations ─────────────────────────────────────────────────

  it('GET /api/conversations — lists user conversations', async () => {
    const { status, data } = await api('/api/conversations', robinToken);
    expect(status).toBe(200);
    expect(Array.isArray(data.data)).toBe(true);
    // The conversation we just created must appear in robin's list.
    expect(data.data.some((c: { id: string }) => c.id === conversationId)).toBe(true);
  });

  it('GET /api/conversations — rejects without token (401)', async () => {
    const res = await fetch(`${BASE_URL}/api/conversations`);
    expect(res.status).toBe(401);
  });

  // ─── POST /messages ─────────────────────────────────────────────────────────

  it('POST /messages — sends encrypted message', async () => {
    const { status, data } = await api(
      `/api/conversations/${conversationId}/messages`,
      robinToken,
      {
        method: 'POST',
        body: JSON.stringify({
          content: 'base64-ciphertext-hello',
          contentType: 'e2e',
          tempId: 'temp-test-1',
        }),
      },
    );

    expect(status).toBe(200);
    expect(data.data.content).toBe('base64-ciphertext-hello');
    expect(data.data.contentType).toBe('e2e');
    expect(data.data.senderId).toBe(robinId);
  });

  it('POST /messages — increments recipient unread count', async () => {
    // Send a fresh message, then verify anna sees an unread bump on this conversation.
    await api(`/api/conversations/${conversationId}/messages`, robinToken, {
      method: 'POST',
      body: JSON.stringify({ content: 'unread-probe', contentType: 'e2e', tempId: 'temp-unread' }),
    });
    const { data } = await api('/api/conversations', annaToken);
    const conv = data.data.find((c: { id: string }) => c.id === conversationId);
    expect(conv).toBeTruthy();
    expect(conv.unreadCount).toBeGreaterThanOrEqual(1);
  });

  it('POST /messages — rejects non-participant (403)', async () => {
    const { status } = await api(
      `/api/conversations/${conversationId}/messages`,
      maxToken,
      {
        method: 'POST',
        body: JSON.stringify({ content: 'intruder', contentType: 'e2e' }),
      },
    );
    expect(status).toBe(403);
  });

  it('POST /messages — rejects without token (401)', async () => {
    const res = await fetch(`${BASE_URL}/api/conversations/${conversationId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: 'x', contentType: 'e2e' }),
    });
    expect(res.status).toBe(401);
  });

  // ─── GET /messages ──────────────────────────────────────────────────────────

  it('GET /messages — returns paginated messages', async () => {
    const { status, data } = await api(
      `/api/conversations/${conversationId}/messages`,
      annaToken,
    );

    expect(status).toBe(200);
    expect(Array.isArray(data.data)).toBe(true);
    expect(data.data.length).toBeGreaterThanOrEqual(1);
    expect(data.pagination).toBeDefined();
    expect(typeof data.pagination.hasMore).toBe('boolean');
    // Messages are returned oldest→newest (route reverses the desc query).
    if (data.data.length >= 2) {
      const first = new Date(data.data[0].createdAt).getTime();
      const last = new Date(data.data[data.data.length - 1].createdAt).getTime();
      expect(first).toBeLessThanOrEqual(last);
    }
  });

  it('GET /messages — respects limit query param', async () => {
    const { status, data } = await api(
      `/api/conversations/${conversationId}/messages?limit=1`,
      robinToken,
    );
    expect(status).toBe(200);
    expect(data.data.length).toBeLessThanOrEqual(1);
  });

  it('GET /messages — rejects non-participant (403)', async () => {
    const { status } = await api(
      `/api/conversations/${conversationId}/messages`,
      maxToken,
    );
    expect(status).toBe(403);
  });

  it('GET /messages — rejects without token (401)', async () => {
    const res = await fetch(`${BASE_URL}/api/conversations/${conversationId}/messages`);
    expect(res.status).toBe(401);
  });

  // ─── GET /api/conversations/:id (detail) ────────────────────────────────────

  it('GET /api/conversations/:id — returns detail for participant', async () => {
    const { status, data } = await api(`/api/conversations/${conversationId}`, robinToken);
    expect(status).toBe(200);
    expect(data.data.id).toBe(conversationId);
    expect(data.data.type).toBe('DIRECT');
  });

  it('GET /api/conversations/:id — rejects non-participant (403)', async () => {
    const { status } = await api(`/api/conversations/${conversationId}`, maxToken);
    expect(status).toBe(403);
  });

  // ─── POST /api/conversations/group ──────────────────────────────────────────

  let groupId = '';

  // REVIDIERT (Spec group-join-v2 §0.4): Gründung legt NUR den Gründer (ADMIN) an; die
  // übergebenen participantIds bekommen normale GroupInvites (historyShare NONE). Für den
  // Rest der Suite nehmen anna + max ihre Einladung direkt an → volle Mitgliedschaft.
  it('POST /api/conversations/group — founder-only ADMIN; initial members are invited (accept → join)', async () => {
    const { status, data } = await api('/api/conversations/group', robinToken, {
      method: 'POST',
      body: JSON.stringify({ name: 'Test Group', participantIds: [annaId, maxId] }),
    });
    expect(status).toBe(200);
    expect(data.data.type).toBe('GROUP');
    expect(data.data.name).toBe('Test Group');
    // Nur der Gründer ist Teilnehmer; anna/max sind (noch) nur eingeladen.
    expect(data.data.participants).toHaveLength(1);
    expect(data.data.participants[0].id).toBe(robinId);
    expect(data.data.participants[0].role).toBe('ADMIN');
    expect(data.data.isMember).toBe(true);
    groupId = data.data.id;

    // anna + max nehmen ihre Gründungs-Einladung an → Mitgliedschaft (ersetzt den Direkt-Add).
    for (const token of [annaToken, maxToken]) {
      const list = await api('/api/invites', token);
      const inv = list.data.data.find((i: { conversationId: string }) => i.conversationId === groupId);
      expect(inv, 'invite from group creation present').toBeTruthy();
      const accept = await api(`/api/invites/${inv.id}/accept`, token, { method: 'POST' });
      expect(accept.status).toBe(200);
    }
  });

  it('POST /api/conversations/group — rejects empty name (400)', async () => {
    const { status } = await api('/api/conversations/group', robinToken, {
      method: 'POST',
      body: JSON.stringify({ name: '   ', participantIds: [annaId] }),
    });
    expect(status).toBe(400);
  });

  it('POST /api/conversations/group — empty participantIds → 200 solo group (founder only)', async () => {
    const { status, data } = await api('/api/conversations/group', robinToken, {
      method: 'POST',
      body: JSON.stringify({ name: 'Lonely', participantIds: [] }),
    });
    expect(status).toBe(200);
    expect(data.data.participants).toHaveLength(1);
    expect(data.data.participants[0].id).toBe(robinId);
    expect(data.data.isMember).toBe(true);
  });

  it('POST /api/conversations/group — unknown participant is silently ignored (founder-only group)', async () => {
    const { status, data } = await api('/api/conversations/group', robinToken, {
      method: 'POST',
      body: JSON.stringify({ name: 'Ghosts', participantIds: ['00000000-0000-0000-0000-000000000000'] }),
    });
    // Kein 404 mehr: unbekannte IDs werden — wie im Invite-Pfad — still gefiltert.
    expect(status).toBe(200);
    expect(data.data.participants).toHaveLength(1);
    expect(data.data.participants[0].id).toBe(robinId);
  });

  // ─── PATCH /api/conversations/:id (group admin) ─────────────────────────────

  it('PATCH /api/conversations/:id — admin can rename group', async () => {
    const { status, data } = await api(`/api/conversations/${groupId}`, robinToken, {
      method: 'PATCH',
      body: JSON.stringify({ name: 'Renamed Group' }),
    });
    expect(status).toBe(200);
    expect(data.data.name).toBe('Renamed Group');
  });

  it('PATCH /api/conversations/:id — non-admin member cannot edit (403)', async () => {
    const { status } = await api(`/api/conversations/${groupId}`, annaToken, {
      method: 'PATCH',
      body: JSON.stringify({ name: 'Hijacked' }),
    });
    expect(status).toBe(403);
  });

  it('PATCH /api/conversations/:id — 404 for non-group (DIRECT) conversation', async () => {
    const { status } = await api(`/api/conversations/${conversationId}`, robinToken, {
      method: 'PATCH',
      body: JSON.stringify({ name: 'nope' }),
    });
    expect(status).toBe(404);
  });

  // ─── Gruppen-Einladung (Zustimmungs-Flow, Spec group-join-v2 — ersetzt Direkt-Add) ─

  it('POST /:id/invites — admin invites a member (KEINE Mitgliedschaft durch die Einladung)', async () => {
    const { status, data } = await api(`/api/conversations/${groupId}/invites`, robinToken, {
      method: 'POST',
      body: JSON.stringify({ userIds: [benId], historyShare: 'NONE' }),
    });
    expect(status).toBe(200);
    expect(data.data.invited).toBe(1);

    // Invariante: die Einladung legt KEINEN Participant an — ben ist noch kein Mitglied.
    const members = await api(`/api/conversations/${groupId}/members`, robinToken);
    expect(members.data.data.map((m: { id: string }) => m.id)).not.toContain(benId);
  });

  it('POST /:id/invites — bereits aktives Mitglied wird ignoriert (invited: 0)', async () => {
    // anna ist seit der Gruppenerstellung Mitglied.
    const { status, data } = await api(`/api/conversations/${groupId}/invites`, robinToken, {
      method: 'POST',
      body: JSON.stringify({ userIds: [annaId] }),
    });
    expect(status).toBe(200);
    expect(data.data.invited).toBe(0);
  });

  it('POST /:id/invites — non-admin/moderator cannot invite (403)', async () => {
    const { status } = await api(`/api/conversations/${groupId}/invites`, annaToken, {
      method: 'POST',
      body: JSON.stringify({ userIds: [maxId] }),
    });
    expect(status).toBe(403);
  });

  it('POST /:id/invites — malformed userIds (400)', async () => {
    const { status } = await api(`/api/conversations/${groupId}/invites`, robinToken, {
      method: 'POST',
      body: JSON.stringify({ userIds: 'nope' }),
    });
    expect(status).toBe(400);
  });

  it('GET /api/invites + accept — ben tritt via Zustimmung bei', async () => {
    const list = await api('/api/invites', benToken);
    expect(list.status).toBe(200);
    const invite = list.data.data.find((i: { conversationId: string }) => i.conversationId === groupId);
    expect(invite).toBeTruthy();
    expect(invite.groupName).toBeTruthy();
    expect(invite.invitedByName).toBeTruthy();

    const accept = await api(`/api/invites/${invite.id}/accept`, benToken, { method: 'POST' });
    expect(accept.status).toBe(200);
    expect(accept.data.data.conversationId).toBe(groupId);
  });

  it('GET /:id/members — listet Mitglieder inkl. des beigetretenen ben', async () => {
    const { status, data } = await api(`/api/conversations/${groupId}/members`, annaToken);
    expect(status).toBe(200);
    expect(Array.isArray(data.data)).toBe(true);
    // Nach ben's Beitritt hat die Gruppe 4 Mitglieder; alle tragen eine Rolle.
    expect(data.data.length).toBeGreaterThanOrEqual(4);
    expect(data.data.map((m: { id: string }) => m.id)).toContain(benId);
    expect(data.data.every((m: { role: string }) => typeof m.role === 'string')).toBe(true);
  });

  it('GET /:id/members — rejects non-member (403)', async () => {
    // Register a stranger who is not in the group.
    const stranger = await register('stranger');
    const { status } = await api(`/api/conversations/${groupId}/members`, stranger.token);
    expect(status).toBe(403);
  });

  // ─── POST /api/conversations/:id/leave ──────────────────────────────────────

  it('POST /:id/leave — member can leave group', async () => {
    const { status, data } = await api(`/api/conversations/${groupId}/leave`, maxToken, {
      method: 'POST',
    });
    expect(status).toBe(200);
    expect(data.data.success).toBe(true);
  });

  it('POST /:id/leave — leaving twice rejected (400, no longer member)', async () => {
    const { status } = await api(`/api/conversations/${groupId}/leave`, maxToken, {
      method: 'POST',
    });
    expect(status).toBe(400);
  });

  it('POST /:id/leave — 404 leaving a DIRECT (non-group) conversation', async () => {
    const { status } = await api(`/api/conversations/${conversationId}/leave`, robinToken, {
      method: 'POST',
    });
    expect(status).toBe(404);
  });

  // ─── Verlassene Gruppe: isMember-Archiv, Send-Sperre, hide (Spec group-join-v2 §6) ─
  // max hat die Gruppe oben verlassen (leftAt gesetzt) — bleibt aber Nur-Lese-Archiv.

  it('GET /api/conversations — verlassene Gruppe erscheint als Archiv mit isMember:false', async () => {
    const { status, data } = await api('/api/conversations', maxToken);
    expect(status).toBe(200);
    const conv = data.data.find((c: { id: string }) => c.id === groupId);
    expect(conv).toBeTruthy();
    expect(conv.isMember).toBe(false);
  });

  it('GET /api/conversations — aktives Mitglied sieht dieselbe Gruppe mit isMember:true', async () => {
    const { data } = await api('/api/conversations', robinToken);
    const conv = data.data.find((c: { id: string }) => c.id === groupId);
    expect(conv).toBeTruthy();
    expect(conv.isMember).toBe(true);
  });

  it('POST /messages — verlassenes Mitglied darf nicht mehr senden (403)', async () => {
    const { status, data } = await api(`/api/conversations/${groupId}/messages`, maxToken, {
      method: 'POST',
      body: JSON.stringify({ content: 'gehoere-nicht-mehr-dazu', contentType: 'e2e' }),
    });
    expect(status).toBe(403);
    expect(data.error).toBe('Du bist kein Mitglied dieser Gruppe');
  });

  it('POST /:id/hide — aktives Mitglied kann nicht ausblenden (400, Verlasse zuerst)', async () => {
    const { status, data } = await api(`/api/conversations/${groupId}/hide`, robinToken, {
      method: 'POST',
    });
    expect(status).toBe(400);
    expect(data.error).toBe('Verlasse die Gruppe zuerst');
  });

  it('POST /:id/hide — 404 ohne eigene Participant-Row (Fremder)', async () => {
    const stranger = await register('hide-stranger');
    const { status } = await api(`/api/conversations/${groupId}/hide`, stranger.token, {
      method: 'POST',
    });
    expect(status).toBe(404);
  });

  it('POST /:id/hide — 401 ohne Token', async () => {
    const res = await fetch(`${BASE_URL}/api/conversations/${groupId}/hide`, { method: 'POST' });
    expect(res.status).toBe(401);
  });

  it('POST /:id/hide — verlassenes Mitglied blendet aus (200, idempotent) → GET schließt sie aus', async () => {
    const first = await api(`/api/conversations/${groupId}/hide`, maxToken, { method: 'POST' });
    expect(first.status).toBe(200);
    expect(first.data.data.success).toBe(true);

    // Idempotent: nochmaliges Ausblenden bleibt 200 success.
    const second = await api(`/api/conversations/${groupId}/hide`, maxToken, { method: 'POST' });
    expect(second.status).toBe(200);
    expect(second.data.data.success).toBe(true);

    // Nach dem Ausblenden ist die Gruppe komplett aus max' Liste verschwunden.
    const list = await api('/api/conversations', maxToken);
    expect(list.data.data.some((c: { id: string }) => c.id === groupId)).toBe(false);
  });
});
