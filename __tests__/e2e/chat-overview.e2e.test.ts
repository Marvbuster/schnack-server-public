/**
 * Layer-2 E2E scenario — Chat overview / conversation-list correctness.
 *
 * Spec: specs/e2e-crypto-suite.md (Layer 2). Drives the REAL running dev server
 * (Next.js + Socket.io + dev Postgres) via the engine. Fresh unique-suffix users
 * per run (no DB wipe), server-issued JWTs only. The whole scenario describe is
 * gated behind describeE2E — when the server is down it SKIPS cleanly and the
 * normal unit suite stays green.
 *
 * What this guards (MUST never drift): GET /api/conversations returns, for each
 * conversation, the preview/lastMessage of the LATEST message and the CORRECT
 * unreadCount (increments per inbound message, resets to 0 on a read receipt),
 * ordered by most-recent activity. message:new updates the list data; read
 * receipts clear the count; and — crucially — after a socket DISCONNECT+RECONNECT
 * a further message still updates the overview (the session never breaks).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  ReferenceUser,
  freshRunId,
  describeE2E,
  bootstrap,
  createDirect,
  sendText,
  listConversations,
  markRead,
  assertIsCiphertext,
  runCryptoSelfTest,
  VECTORS_AVAILABLE,
  type Conversation,
} from './engine';

/** Pick one conversation row out of the overview list by id. */
function row(list: any[], id: string) {
  const r = list.find((c) => c.id === id);
  expect(r, `conversation ${id} present in overview`).toBeTruthy();
  return r!;
}

// Server-independent anchor: the reference crypto reproduces V7 (AES-GCM wire) +
// V8 (legacy-ECDH SK) from specs/x3dh-vectors.json. Runs even when the server is down.
describe('reference crypto self-test (server-independent)', () => {
  it.skipIf(!VECTORS_AVAILABLE)('reproduces V7 + V8 vectors', () => {
    const r = runCryptoSelfTest();
    expect(r.ok).toBe(true);
    expect(r.v7).toBe(true);
    expect(r.v8).toBe(true);
  });
});

describeE2E('chat overview / conversation-list correctness', () => {
  const RUN = freshRunId();
  const anna = new ReferenceUser('anna', RUN);
  const ben = new ReferenceUser('ben', RUN);
  const carla = new ReferenceUser('carla', RUN);

  let convAB: Conversation; // anna <-> ben
  let convAC: Conversation; // anna <-> carla

  beforeAll(async () => {
    await bootstrap([anna, ben, carla]);
    convAB = await createDirect(anna, ben);
    convAC = await createDirect(anna, carla);
    // anna connected (bootstrap) before these convs existed, so her socket auto-joined
    // no rooms. Join now so she receives room-scoped events like message:read-ack.
    anna.joinConversation(convAB.id);
    anna.joinConversation(convAC.id);
  }, 30_000);

  it('preview + unreadCount reflect inbound messages, list ordered by recency', async () => {
    // ben → anna in AB
    let since = anna.eventCursor();
    const m1 = await sendText(ben, convAB, 'hi anna, this is ben');
    const ev1 = await anna.waitForEvent<any>(
      'message:new',
      (p) => p.conversationId === convAB.id && p.senderId === ben.id,
      5000,
      since,
    );
    // The socket payload carries anna's OWN ciphertext copy (server stores no plaintext).
    assertIsCiphertext(ev1.content, 'hi anna, this is ben');
    expect(await anna.decryptMessageFrom(ben.id, ev1.content)).toBe('hi anna, this is ben');

    // carla → anna in AC (now the most-recent activity)
    since = anna.eventCursor();
    const m2 = await sendText(carla, convAC, 'hey from carla');
    await anna.waitForEvent<any>(
      'message:new',
      (p) => p.conversationId === convAC.id && p.senderId === carla.id,
      5000,
      since,
    );

    const list = await listConversations(anna);
    expect(list).toHaveLength(2); // fresh user → exactly these two convs
    expect(list[0].id).toBe(convAC.id); // ordered by most-recent activity

    const ab = row(list, convAB.id);
    const ac = row(list, convAC.id);

    // unread increments by one per inbound message
    expect(ab.unreadCount).toBe(1);
    expect(ac.unreadCount).toBe(1);

    // preview reflects the LATEST message, sender id is correct, and the server
    // stored only ciphertext — anna decrypts her own preview copy back to plaintext.
    expect(ab.lastMessageSenderId).toBe(ben.id);
    expect(ac.lastMessageSenderId).toBe(carla.id);
    assertIsCiphertext(ab.lastMessagePreview, 'hi anna, this is ben');
    assertIsCiphertext(ac.lastMessagePreview, 'hey from carla');
    expect(await anna.decryptMessageFrom(ben.id, ab.lastMessagePreview)).toBe('hi anna, this is ben');
    expect(await anna.decryptMessageFrom(carla.id, ac.lastMessagePreview)).toBe('hey from carla');

    // sanity: ids of the two stored messages differ
    expect(m1.message.id).not.toBe(m2.message.id);
  }, 30_000);

  it('a newer message re-orders the list and bumps the preview + unread', async () => {
    const since = anna.eventCursor();
    await sendText(ben, convAB, 'second message wins the preview');
    await anna.waitForEvent<any>(
      'message:new',
      (p) => p.conversationId === convAB.id && p.senderId === ben.id,
      5000,
      since,
    );

    const list = await listConversations(anna);
    expect(list[0].id).toBe(convAB.id); // AB now most-recent → first

    const ab = row(list, convAB.id);
    expect(ab.unreadCount).toBe(2); // two unread from ben in AB
    expect(await anna.decryptMessageFrom(ben.id, ab.lastMessagePreview)).toBe(
      'second message wins the preview',
    );
  }, 30_000);

  it('a read receipt resets unreadCount to 0 (and leaves other convs untouched)', async () => {
    await markRead(anna, convAB);

    const list = await listConversations(anna);
    const ab = row(list, convAB.id);
    const ac = row(list, convAC.id);

    expect(ab.unreadCount).toBe(0); // cleared by the read receipt
    expect(ac.unreadCount).toBe(1); // unrelated conversation unaffected
    // preview is NOT changed by reading — still the latest message
    expect(await anna.decryptMessageFrom(ben.id, ab.lastMessagePreview)).toBe(
      'second message wins the preview',
    );
  }, 30_000);

  it('after a socket DISCONNECT+RECONNECT a further message still updates the overview', async () => {
    // Tear down anna's socket and stand up a brand-new one (new socket id).
    anna.disconnect();
    await anna.connectSocket();

    const since = anna.eventCursor();
    await sendText(ben, convAB, 'after reconnect this must still land');
    // The reconnected socket auto-rejoins active rooms server-side → still gets message:new.
    const ev = await anna.waitForEvent<any>(
      'message:new',
      (p) => p.conversationId === convAB.id && p.senderId === ben.id,
      8000,
      since,
    );
    expect(await anna.decryptMessageFrom(ben.id, ev.content)).toBe(
      'after reconnect this must still land',
    );

    const list = await listConversations(anna);
    expect(list[0].id).toBe(convAB.id);
    const ab = row(list, convAB.id);
    expect(ab.unreadCount).toBe(1); // incremented from 0 (post-read) by the new inbound
    expect(await anna.decryptMessageFrom(ben.id, ab.lastMessagePreview)).toBe(
      'after reconnect this must still land',
    );
  }, 30_000);
});
