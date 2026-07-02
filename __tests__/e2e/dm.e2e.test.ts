/**
 * Layer-2 E2E scenario — DIRECT CHAT (1:1), active legacy-ECDH path.
 *
 * Spec: specs/e2e-crypto-suite.md (Layer 2) + specs/encryption-strategy.md.
 * Drives the REAL running dev server (Next.js + Socket.io + dev Postgres) over REST +
 * Socket.io. Every actor REGISTERS a fresh unique-suffix account and uses the
 * server-issued JWT (never signs tokens locally → sidesteps the JWT_SECRET<32 issue),
 * so no DB wipe is needed and runs never collide.
 *
 * GRACEFUL SKIP: the whole describe is gated behind describeE2E — when GET /api/health
 * is unreachable the block is describe.skip, so the normal unit suite stays green with
 * no server. (The crypto KAT self-test lives in crypto.selftest.test.ts and is
 * server-independent — it always runs.)
 *
 * What this scenario proves (REAL assertions, event polling with timeouts, no sleeps):
 *  - Both users register, publish ECDH keys, open a DIRECT conversation.
 *  - Text flows BOTH directions; every recipient — INCLUDING each sender's OWN copy —
 *    decrypts to the original plaintext (the "benson self-read" case).
 *  - App-restart simulation: a fresh ReferenceUser instance for anna's account (same
 *    identity key + token, empty in-memory caches) re-reads her own earlier message.
 *  - Socket fan-out: the recipient receives `message:new` (senderId = sender); the
 *    sender does NOT receive `message:new` for its own send.
 *  - The server stores NO plaintext — the stored `content` is ciphertext, not the text.
 *  - Delivery + read receipts round-trip over the socket (delivered-ack / read-ack).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  describeE2E,
  ReferenceUser,
  freshRunId,
  bootstrap,
  createDirect,
  sendText,
  fetchMessages,
  markRead,
  assertDecryptsTo,
  assertIsCiphertext,
  type Conversation,
} from './engine';

describeE2E('Direct chat (1:1) — E2E ECDH against the live server', () => {
  const RUN = freshRunId();
  const anna = new ReferenceUser('anna', RUN);
  const ben = new ReferenceUser('ben', RUN);

  const ANNA_TEXT = 'Hallo Ben 👋 — Größe!';
  const BEN_TEXT = 'Moin Anna, alles klar? пример';

  let conv: Conversation;
  /** anna's first message — reused for self-read, restart, and receipt assertions. */
  let annaMsgId = '';

  beforeAll(async () => {
    // register + uploadKeys + connectSocket, all in parallel.
    await bootstrap([anna, ben]);
    conv = await createDirect(anna, ben);
    // Conversation is created AFTER socket connect → explicitly join the room so both
    // sides receive room-scoped events (read-ack). user:<id> rooms are auto-joined.
    anna.joinConversation(conv.id);
    ben.joinConversation(conv.id);
  });

  afterAll(() => {
    anna.disconnect();
    ben.disconnect();
  });

  it('both users register with server-issued JWTs and share a DIRECT conversation', () => {
    expect(anna.id).toBeTruthy();
    expect(ben.id).toBeTruthy();
    expect(anna.id).not.toBe(ben.id);
    expect(anna.token).toBeTruthy();
    expect(ben.token).toBeTruthy();
    expect(conv.id).toBeTruthy();
    // unique-suffix emails per run — no DB wipe, no collisions.
    expect(anna.email).toContain(`-${RUN}@test.de`);
    expect(ben.email).toContain(`-${RUN}@test.de`);
  });

  it('anna→ben: recipient gets message:new, BOTH decrypt, server stores only ciphertext', async () => {
    const since = ben.eventCursor();
    const sent = await sendText(anna, conv, ANNA_TEXT);
    annaMsgId = sent.message.id;
    expect(annaMsgId).toBeTruthy();

    // Socket fan-out: ben (recipient) receives message:new on his user room.
    const evt = await ben.waitForEvent<any>(
      'message:new',
      (p) => p.id === sent.message.id,
      5000,
      since,
    );
    expect(evt.senderId).toBe(anna.id);
    expect(evt.conversationId).toBe(conv.id);

    // The sender does NOT get message:new for its own send (per-recipient skips sender).
    expect(anna.events('message:new').some((e) => e.payload?.id === sent.message.id)).toBe(false);

    // ben decrypts HIS per-recipient copy → original plaintext.
    await assertDecryptsTo(ben, conv, sent.message.id, anna.id, ANNA_TEXT);
    // anna decrypts HER OWN copy (self-read) → original plaintext.
    await assertDecryptsTo(anna, conv, sent.message.id, anna.id, ANNA_TEXT);

    // Server stored ciphertext, never plaintext — verify on both stored copies.
    const benCopy = (await fetchMessages(ben, conv)).find((m) => m.id === sent.message.id);
    const annaCopy = (await fetchMessages(anna, conv)).find((m) => m.id === sent.message.id);
    assertIsCiphertext(benCopy?.content, ANNA_TEXT);
    assertIsCiphertext(annaCopy?.content, ANNA_TEXT);
    // Per-recipient: anna's and ben's ciphertexts differ (distinct wires, same plaintext).
    expect(benCopy?.content).not.toBe(annaCopy?.content);
  });

  it('ben→anna: reverse direction — anna gets message:new and both decrypt', async () => {
    const since = anna.eventCursor();
    const sent = await sendText(ben, conv, BEN_TEXT);

    const evt = await anna.waitForEvent<any>(
      'message:new',
      (p) => p.id === sent.message.id,
      5000,
      since,
    );
    expect(evt.senderId).toBe(ben.id);
    expect(evt.conversationId).toBe(conv.id);

    // anna decrypts her copy; ben self-reads his own outgoing copy.
    await assertDecryptsTo(anna, conv, sent.message.id, ben.id, BEN_TEXT);
    await assertDecryptsTo(ben, conv, sent.message.id, ben.id, BEN_TEXT);
  });

  it('app restart: a fresh ReferenceUser for anna re-reads her own earlier message', async () => {
    // Simulate a cold app start: a brand-new instance with empty in-memory peer-key
    // caches, but the device still has anna's identity key (keychain) + token (keychain).
    const annaRestart = new ReferenceUser('anna', RUN);
    annaRestart.id = anna.id;
    annaRestart.token = anna.token;
    annaRestart.identity = anna.identity;

    // The fresh instance must still decrypt anna's OWN earlier copy from history.
    await assertDecryptsTo(annaRestart, conv, annaMsgId, anna.id, ANNA_TEXT);
  });

  it('delivery receipt: ben confirms delivery → anna (sender) gets message:delivered-ack', async () => {
    const since = anna.eventCursor();
    ben.emit('message:delivered', { messageId: annaMsgId, conversationId: conv.id });

    const ack = await anna.waitForEvent<any>(
      'message:delivered-ack',
      (p) => p.messageId === annaMsgId && p.userId === ben.id,
      5000,
      since,
    );
    expect(ack.conversationId).toBe(conv.id);
    expect(ack.deliveredAt).toBeTruthy();
  });

  it('read receipt: ben marks read → both ben (ack) and anna (room) see message:read-ack', async () => {
    const sinceAnna = anna.eventCursor();
    // markRead emits 'message:read' and awaits ben's own read-ack (he is in the room).
    const ack = await markRead(ben, conv);
    expect(ack.userId).toBe(ben.id);
    expect(ack.conversationId).toBe(conv.id);
    expect(ack.readAt).toBeTruthy();

    // read-ack is room-scoped → the sender (anna) is notified too.
    const annaAck = await anna.waitForEvent<any>(
      'message:read-ack',
      (p) => p.userId === ben.id && p.conversationId === conv.id,
      5000,
      sinceAnna,
    );
    expect(annaAck.readAt).toBeTruthy();
  });
});
