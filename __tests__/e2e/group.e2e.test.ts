import { beforeAll, afterAll, it, expect } from 'vitest';
import {
  ReferenceUser,
  freshRunId,
  describeE2E,
  bootstrap,
  createGroup,
  addMembers,
  listMembers,
  changeRole,
  removeMember,
  deleteGroup,
  sendText,
  fetchMessages,
  assertDecryptsTo,
  assertIsCiphertext,
  runCryptoSelfTest,
  api,
  ApiError,
  type Conversation,
} from './engine';

/**
 * Scenario "group-fanout-per-recipient" + group lifecycle (specs/e2e-crypto-suite.md §Szenario-Katalog).
 *
 * Drives the REAL dev server (Next.js + Socket.io + dev Postgres) with the KAT-verified
 * legacy-ECDH reference user. Gated behind the health-ping skip (describeE2E) so the
 * normal unit run stays green when no server is up.
 *
 * Asserts, end to end:
 *  1. admin creates a GROUP with 2 members (creator = ADMIN, others = MEMBER).
 *  2. admin adds a 3rd member BY userId AND a 4th BY email (no friend request);
 *     each added user receives group:member-added.
 *  3. a MEMBER sends text → EVERY member (incl. the sender's own copy) decrypts the
 *     SAME plaintext from its own per-recipient ciphertext; the per-recipient
 *     ciphertexts are all INDEPENDENT (distinct); the server stores no plaintext.
 *  4. admin promotes a member to MODERATOR (group:admin-changed).
 *  5. the moderator kicks a MEMBER → group:member-removed fires AND the kicked user
 *     no longer receives a subsequent message:new.
 *  6. demoting the last remaining ADMIN returns HTTP 400.
 *  7. admin deletes the group → group:deleted reaches all current members.
 */
describeE2E('Group: per-recipient fan-out + role/membership lifecycle', () => {
  const RUN = freshRunId();
  const anna = new ReferenceUser('anna-admin', RUN);
  const ben = new ReferenceUser('ben', RUN);
  const cara = new ReferenceUser('cara', RUN);
  const dan = new ReferenceUser('dan', RUN);
  const evan = new ReferenceUser('evan', RUN);
  const everyone = [anna, ben, cara, dan, evan];

  let group: Conversation;

  beforeAll(async () => {
    // Server-independent guard: the reference crypto must reproduce V7 + V8 bit-exactly
    // before we trust it as the universal counterpart (throws on mismatch).
    runCryptoSelfTest();
    await bootstrap(everyone);
  }, 30000);

  afterAll(() => {
    everyone.forEach((u) => u.disconnect());
  });

  it('admin creates a GROUP with 2 members (creator=ADMIN, others=MEMBER)', async () => {
    group = await createGroup(anna, [ben, cara], `E2E Group ${RUN}`);
    expect(group.id).toBeTruthy();

    const members = await listMembers(anna, group);
    expect(members.map((m) => m.id).sort()).toEqual([anna.id, ben.id, cara.id].sort());
    expect(members.filter((m) => m.role === 'ADMIN').map((m) => m.id)).toEqual([anna.id]);
    expect(members.filter((m) => m.role === 'MEMBER').map((m) => m.id).sort()).toEqual(
      [ben.id, cara.id].sort(),
    );
  });

  it('admin adds a 3rd member by userId AND a 4th by email (no friend request)', async () => {
    const danCursor = dan.eventCursor();
    const evanCursor = evan.eventCursor();

    // 3rd member by userId (engine helper sends { userIds }).
    const byId = await addMembers(anna, group, [dan]);
    expect(byId.addedUserIds).toContain(dan.id);

    // 4th member by email — the engine helper is userId-only, so hit the route directly.
    // Group add resolves the email to an existing user WITHOUT a friend request.
    const byEmail = await api<{ added: number; addedUserIds: string[]; notFound: string[] }>(
      `/api/conversations/${group.id}/members`,
      { method: 'POST', token: anna.token, body: { emails: [evan.email] } },
    );
    expect(byEmail.addedUserIds).toContain(evan.id);
    expect(byEmail.notFound).toEqual([]);

    // Each newly added user is notified on its personal room.
    await dan.waitForEvent(
      'group:member-added',
      (p) => p.conversationId === group.id && p.userId === dan.id,
      5000,
      danCursor,
    );
    await evan.waitForEvent(
      'group:member-added',
      (p) => p.conversationId === group.id && p.userId === evan.id,
      5000,
      evanCursor,
    );

    const members = await listMembers(anna, group);
    expect(members.map((m) => m.id).sort()).toEqual(everyone.map((u) => u.id).sort());

    // Join the conversation room so conversation-scoped events (admin-changed, deleted)
    // reach members who connected before the group existed.
    everyone.forEach((u) => u.joinConversation(group.id));
  });

  it('a member sends text; ALL members incl. sender decrypt the same plaintext from their own copy', async () => {
    const text = `Hallo Gruppe — Größe! 🎉 ${RUN}`;

    // ben (a plain MEMBER) is the sender; sendText builds a per-recipient ciphertext for
    // EVERY current member including ben's own copy.
    const sent = await sendText(ben, group, text);
    expect(sent.recipientIds.sort()).toEqual(everyone.map((u) => u.id).sort());

    // Every recipient except the sender gets message:new on its personal room.
    const recipients = everyone.filter((u) => u.id !== ben.id);
    await Promise.all(
      recipients.map((u) =>
        u.waitForEvent(
          'message:new',
          (p) => p.id === sent.message.id && p.senderId === ben.id,
          5000,
        ),
      ),
    );

    // Every member (including the sender re-reading) decrypts ITS OWN copy → same plaintext.
    for (const u of everyone) {
      await assertDecryptsTo(u, group, sent.message.id, ben.id, text);
    }

    // Server stores NO plaintext, and each member's per-recipient ciphertext is independent.
    const perRecipientCiphertexts: string[] = [];
    for (const u of everyone) {
      const msgs = await fetchMessages(u, group, { limit: 50 });
      const mine = msgs.find((m) => m.id === sent.message.id);
      expect(mine, `${u.role} sees the message`).toBeTruthy();
      assertIsCiphertext(mine!.content, text);
      perRecipientCiphertexts.push(mine!.content as string);
    }
    // Distinct per recipient (different session keys + random nonces) → no shared copy.
    expect(new Set(perRecipientCiphertexts).size).toBe(everyone.length);
  });

  it('admin promotes a member to MODERATOR', async () => {
    const benCursor = ben.eventCursor();
    await changeRole(anna, group, ben, 'MODERATOR');

    await ben.waitForEvent(
      'group:admin-changed',
      (p) => p.conversationId === group.id && p.userId === ben.id && p.role === 'MODERATOR',
      5000,
      benCursor,
    );

    const members = await listMembers(anna, group);
    expect(members.find((m) => m.id === ben.id)!.role).toBe('MODERATOR');
  });

  it('the moderator kicks a MEMBER; group:member-removed fires and the kicked user stops receiving message:new', async () => {
    const caraCursor = cara.eventCursor();

    // ben (now MODERATOR) removes cara (a MEMBER).
    await removeMember(ben, group, cara);
    await cara.waitForEvent(
      'group:member-removed',
      (p) => p.conversationId === group.id && p.userId === cara.id,
      5000,
      caraCursor,
    );

    const afterKick = await listMembers(anna, group);
    expect(afterKick.map((m) => m.id)).not.toContain(cara.id);

    // A subsequent message must NOT be delivered to the kicked user.
    const sinceSend = cara.eventCursor();
    const sent = await sendText(anna, group, `nach kick ${RUN}`);
    expect(sent.recipientIds).not.toContain(cara.id);

    // A still-present member receives it (proves the send actually fanned out)…
    await dan.waitForEvent(
      'message:new',
      (p) => p.id === sent.message.id && p.senderId === anna.id,
      5000,
      sinceSend,
    );
    // …while the kicked user gets NO message:new for it (bounded wait → expected timeout).
    await expect(
      cara.waitForEvent('message:new', (p) => p.id === sent.message.id, 1500, sinceSend),
    ).rejects.toThrow(/timeout/);
  });

  it('demoting the founder (who is also the last admin) returns 403 — Gründer-Schutz', async () => {
    // anna hat die Gruppe erstellt (createdBy) UND ist die einzige Admin.
    // Seit dem Gründer-Schutz greift die Gründer-Regel (403 „Der Gründer bleibt
    // Admin") VOR dem Letzter-Admin-Guard (400) — der 400-Pfad mit einem
    // Nicht-Gründer-Admin ist unit-gepinnt (api-conversations-extra.test.ts).
    const res = await api<{ status: number; error?: string }>(
      `/api/conversations/${group.id}/members/${anna.id}`,
      { method: 'PATCH', token: anna.token, body: { role: 'MEMBER' }, allowError: true },
    );
    expect(res.status).toBe(403);
    expect(res.error).toMatch(/Gründer bleibt Admin/);

    // anna is still ADMIN.
    const members = await listMembers(anna, group);
    expect(members.find((m) => m.id === anna.id)!.role).toBe('ADMIN');
  });

  it('admin deletes the group; group:deleted reaches all current members', async () => {
    const current = await listMembers(anna, group);
    const stillIn = everyone.filter((u) => current.some((m) => m.id === u.id));
    const cursors = new Map(stillIn.map((u) => [u.id, u.eventCursor()] as const));

    await deleteGroup(anna, group);

    await Promise.all(
      stillIn.map((u) =>
        u.waitForEvent(
          'group:deleted',
          (p) => p.conversationId === group.id,
          5000,
          cursors.get(u.id),
        ),
      ),
    );

    // The group is gone: members can no longer be listed.
    await expect(listMembers(anna, group)).rejects.toBeInstanceOf(ApiError);
  });
});
