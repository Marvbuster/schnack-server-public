import { beforeAll, afterAll, it, expect } from 'vitest';
import {
  ReferenceUser,
  freshRunId,
  describeE2E,
  bootstrap,
  createGroup,
  inviteToGroup,
  acceptInvite,
  listMembers,
  changeRole,
  removeMember,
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
 *  2. admin INVITES a 3rd + 4th member (consent flow, Spec group-join-v2 §2): each
 *     invited user gets group:invite, must ACCEPT to join, then group:member-added fires;
 *     the invite itself creates NO membership until accepted.
 *  3. a MEMBER sends text → EVERY member (incl. the sender's own copy) decrypts the
 *     SAME plaintext from its own per-recipient ciphertext; the per-recipient
 *     ciphertexts are all INDEPENDENT (distinct); the server stores no plaintext.
 *  4. admin promotes a member to MODERATOR (group:admin-changed).
 *  5. the moderator kicks a MEMBER → group:member-removed fires AND the kicked user
 *     no longer receives a subsequent message:new.
 *  6. demoting the last remaining ADMIN returns HTTP 400.
 *  7. Lebenszyklus §7: alle verlassen (Archiv bleibt) → erst der letzte HIDE löscht.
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

  it('admin invites 2 more members by userId; each must ACCEPT to join (consent required)', async () => {
    const danCursor = dan.eventCursor();
    const evanCursor = evan.eventCursor();

    // Invite dan + evan (Spec §2: userIds-only, no direct add, no friend request).
    const res = await inviteToGroup(anna, group, [dan, evan]);
    expect(res.invited).toBe(2);

    // Each invited user receives group:invite live on its personal room (payload = invite object).
    const danInvite = await dan.waitForEvent<{ id: string; conversationId: string }>(
      'group:invite', (p) => p.conversationId === group.id, 5000, danCursor,
    );
    const evanInvite = await evan.waitForEvent<{ id: string; conversationId: string }>(
      'group:invite', (p) => p.conversationId === group.id, 5000, evanCursor,
    );

    // K.O.-Invariante: die Einladung erzeugt KEINE Mitgliedschaft.
    const beforeAccept = await listMembers(anna, group);
    expect(beforeAccept.map((m) => m.id)).not.toContain(dan.id);
    expect(beforeAccept.map((m) => m.id)).not.toContain(evan.id);

    // Accept → Mitgliedschaft entsteht, group:member-added feuert auf dem eigenen Room.
    const danJoin = dan.eventCursor();
    await acceptInvite(dan, danInvite.id);
    await dan.waitForEvent(
      'group:member-added',
      (p) => p.conversationId === group.id && p.userId === dan.id,
      5000, danJoin,
    );
    const evanJoin = evan.eventCursor();
    await acceptInvite(evan, evanInvite.id);
    await evan.waitForEvent(
      'group:member-added',
      (p) => p.conversationId === group.id && p.userId === evan.id,
      5000, evanJoin,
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

  it('Lebenszyklus §7: alle verlassen (Archiv bleibt) — erst der letzte Hide löscht', async () => {
    const current = await listMembers(anna, group);
    const stillIn = everyone.filter((u) => current.some((m) => m.id === u.id));
    const nonAdmins = stillIn.filter((u) => u.id !== anna.id);

    // Admin (anna, einzige Admin) darf NICHT gehen, solange andere drin sind.
    if (nonAdmins.length > 0) {
      const blocked = await api<{ status: number; error?: string }>(
        `/api/conversations/${group.id}/leave`,
        { method: 'POST', token: anna.token, allowError: true },
      );
      expect(blocked.status).toBe(400);
    }

    // Alle Nicht-Admins verlassen die Gruppe normal.
    for (const u of nonAdmins) {
      const res = await api<{ success: boolean; deleted?: boolean }>(
        `/api/conversations/${group.id}/leave`,
        { method: 'POST', token: u.token },
      );
      expect(res.success).toBe(true);
      expect(res.deleted).toBeUndefined();
    }

    // §7: anna ist das letzte Mitglied → Leave erlaubt (Ausnahme), aber KEIN Delete —
    // das Archiv aller Ausgetretenen bleibt serverseitig lesbar.
    const last = await api<{ success: boolean; deleted?: boolean }>(
      `/api/conversations/${group.id}/leave`,
      { method: 'POST', token: anna.token },
    );
    expect(last).toEqual({ success: true });

    // Archiv lebt: Ex-Mitglied kann die Mitglieder weiterhin lesen (Lese-Route offen).
    const archived = await listMembers(anna, group);
    expect(Array.isArray(archived)).toBe(true);

    // §7-Löschung: erst wenn ALLE Row-Besitzer „aus dem Verlauf entfernen" (hide) —
    // auch FRÜHER entfernte/ausgetretene Mitglieder halten Archiv-Rows! Alle außer
    // anna hiden zuerst (allowError: wer nie Mitglied war, bekommt 404).
    for (const u of everyone.filter((x) => x.id !== anna.id)) {
      // allowError-Shape des Helpers: { status, data?: {...}, error? } — data bleibt genestet.
      const res = await api<{ status: number; data?: { success: boolean; deleted?: boolean } }>(
        `/api/conversations/${group.id}/hide`,
        { method: 'POST', token: u.token, allowError: true },
      );
      // Row-Besitzer: 200 ohne deleted (anna behaelt noch); Nie-Mitglieder: 404.
      if (res.status === 200) {
        expect(res.data?.success).toBe(true);
        expect(res.data?.deleted).toBeUndefined();
      } else {
        expect(res.status).toBe(404);
      }
    }

    // Der LETZTE Hider (anna) löst die endgültige Cascade-Löschung aus.
    const finalHide = await api<{ success: boolean; deleted?: boolean }>(
      `/api/conversations/${group.id}/hide`,
      { method: 'POST', token: anna.token },
    );
    expect(finalHide).toEqual({ success: true, deleted: true });

    // Jetzt ist die Gruppe wirklich weg.
    await expect(listMembers(anna, group)).rejects.toBeInstanceOf(ApiError);
  });
});
