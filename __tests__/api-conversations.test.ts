import { describe, it, expect, beforeAll } from 'vitest';

// Integration tests — require running server: docker-compose up -d && npm run dev (PORT 3003)
// Self-contained: registers its own fresh users instead of depending on drift-prone seed data.

const BASE_URL = 'http://localhost:3003';

// Unique suffix so the suite is deterministic and re-runnable (no collision with prior runs).
const RUN = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
const PASSWORD = 'Test1234';

let robinToken = '';
let annaToken = '';
let maxToken = '';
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
  const res = await fetch(`${BASE_URL}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD, name: `Conv ${label}` }),
  });
  const json = await res.json();
  if (res.status !== 200 || !json?.data?.token) {
    throw new Error(`register(${label}) failed: ${res.status} ${JSON.stringify(json)}`);
  }
  return { token: json.data.token as string, id: json.data.user.id as string };
}

describe('Conversations + Messages API', () => {
  beforeAll(async () => {
    const robin = await register('robin');
    robinToken = robin.token;
    robinId = robin.id;

    const anna = await register('anna');
    annaToken = anna.token;
    annaId = anna.id;

    const max = await register('max');
    maxToken = max.token;
    maxId = max.id;

    const ben = await register('ben');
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

  it('POST /api/conversations/group — creates group, creator is ADMIN', async () => {
    const { status, data } = await api('/api/conversations/group', robinToken, {
      method: 'POST',
      body: JSON.stringify({ name: 'Test Group', participantIds: [annaId, maxId] }),
    });
    expect(status).toBe(200);
    expect(data.data.type).toBe('GROUP');
    expect(data.data.name).toBe('Test Group');
    expect(data.data.participants).toHaveLength(3);
    const creator = data.data.participants.find((p: { id: string }) => p.id === robinId);
    expect(creator.role).toBe('ADMIN');
    groupId = data.data.id;
  });

  it('POST /api/conversations/group — rejects empty name (400)', async () => {
    const { status } = await api('/api/conversations/group', robinToken, {
      method: 'POST',
      body: JSON.stringify({ name: '   ', participantIds: [annaId] }),
    });
    expect(status).toBe(400);
  });

  it('POST /api/conversations/group — rejects no participants (400)', async () => {
    const { status } = await api('/api/conversations/group', robinToken, {
      method: 'POST',
      body: JSON.stringify({ name: 'Lonely', participantIds: [] }),
    });
    expect(status).toBe(400);
  });

  it('POST /api/conversations/group — rejects unknown participant (404)', async () => {
    const { status } = await api('/api/conversations/group', robinToken, {
      method: 'POST',
      body: JSON.stringify({ name: 'Ghosts', participantIds: ['00000000-0000-0000-0000-000000000000'] }),
    });
    expect(status).toBe(404);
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

  // ─── POST /api/conversations/:id/members ────────────────────────────────────

  it('POST /:id/members — admin adds member', async () => {
    const { status, data } = await api(`/api/conversations/${groupId}/members`, robinToken, {
      method: 'POST',
      body: JSON.stringify({ userIds: [benId] }),
    });
    expect(status).toBe(200);
    expect(data.data.added).toBe(1);
  });

  it('POST /:id/members — adding existing member is a no-op (added: 0)', async () => {
    const { status, data } = await api(`/api/conversations/${groupId}/members`, robinToken, {
      method: 'POST',
      body: JSON.stringify({ userIds: [benId] }),
    });
    expect(status).toBe(200);
    expect(data.data.added).toBe(0);
  });

  it('POST /:id/members — non-admin cannot add (403)', async () => {
    const { status } = await api(`/api/conversations/${groupId}/members`, annaToken, {
      method: 'POST',
      body: JSON.stringify({ userIds: [maxId] }),
    });
    expect(status).toBe(403);
  });

  it('POST /:id/members — empty userIds (400)', async () => {
    const { status } = await api(`/api/conversations/${groupId}/members`, robinToken, {
      method: 'POST',
      body: JSON.stringify({ userIds: [] }),
    });
    expect(status).toBe(400);
  });

  it('GET /:id/members — lists members for participant', async () => {
    const { status, data } = await api(`/api/conversations/${groupId}/members`, annaToken);
    expect(status).toBe(200);
    expect(Array.isArray(data.data)).toBe(true);
    // After adding ben the group has 4 members; all carry a role.
    expect(data.data.length).toBeGreaterThanOrEqual(4);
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
});
