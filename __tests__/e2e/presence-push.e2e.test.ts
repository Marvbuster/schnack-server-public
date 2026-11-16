/**
 * Layer-2 E2E scenario — Presence, push & socket reconnect.
 *
 * Drives the REAL running dev server (Next.js + Socket.io + dev Postgres). Every
 * actor registers a FRESH unique-suffix account and uses the server-issued JWT, so
 * no DB wipe is needed. The whole suite is gated behind the GET /api/health ping
 * (describeE2E): with the server down it SKIPS cleanly and the unit run stays green.
 *
 * Three things are asserted against the real socket + REST surface:
 *  1. PRESENCE  — user:online / user:offline broadcasts as sockets connect/disconnect.
 *  2. PUSH      — an offline recipient (socket gone, push token registered) accepts a
 *                 send without error; the message is queued (not delivered over the
 *                 dead socket) and is readable from history after reconnect.
 *  3. RECONNECT — a peer disconnects, reconnects with a NEW socket, and immediately
 *                 receives message:new AND a conversation-room-scoped read-ack WITHOUT
 *                 re-emitting conversation:join — guarding the server auto-join-rooms fix.
 *
 * No fixed sleeps: every wait is an awaited socket event (onAny buffer + 25ms poll)
 * with a timeout, or an awaited REST round-trip. To stay under the server's auth
 * rate limit (POST /api/auth/register, 10/min/IP) only FOUR accounts are registered;
 * the sender/peer pair is shared between the push and reconnect scenarios.
 *
 * See specs/e2e-crypto-suite.md (Layer 2) + specs/encryption-strategy.md (active = ECDH).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  describeE2E,
  SERVER_UP,
  ReferenceUser,
  freshRunId,
  createDirect,
  sendText,
  fetchMessages,
  markRead,
  assertIsCiphertext,
  runCryptoSelfTest,
  VECTORS_AVAILABLE,
  api,
  type Conversation,
} from './engine';

const RUN = freshRunId();
const EVT_TIMEOUT = 8000;
// Per-test cap must exceed any single waitForEvent (and chained REST/socket work),
// otherwise vitest's 5s default kills the test before the event timeout resolves.
const TEST_TIMEOUT = 20000;

/**
 * ALWAYS-ON (server-independent): the reference crypto must reproduce the binding
 * Layer-1 vectors (V7 wire + V8 legacy-ECDH SK) before we trust it to drive scenarios.
 */
describe('Presence/push suite — reference crypto guard (V7 + V8)', () => {
  it.skipIf(!VECTORS_AVAILABLE)('runCryptoSelfTest reproduces V7 + V8 bit-exactly', () => {
    const r = runCryptoSelfTest();
    expect(r.ok).toBe(true);
    expect(r.v7).toBe(true);
    expect(r.v8).toBe(true);
  });
});

describeE2E('presence, push & reconnect (live server)', () => {
  // Presence-only pair (observer stays connected, peer toggles).
  const observer = new ReferenceUser('pres-obs', RUN);
  const presPeer = new ReferenceUser('pres-peer', RUN);
  // Shared messaging pair, reused by both the push and the reconnect scenarios.
  const sender = new ReferenceUser('msg-send', RUN);
  const peer = new ReferenceUser('msg-peer', RUN);
  let conv: Conversation;

  beforeAll(async () => {
    // 4 registrations total (stays under the 10/min auth limiter).
    await Promise.all([observer.register(), presPeer.register(), sender.register(), peer.register()]);
    await Promise.all([sender.uploadKeys(), peer.uploadKeys()]);
    // Create the conversation BEFORE connecting sockets, so the server's connect-time
    // joinActiveConversationRooms() picks it up for every socket (otherwise a socket
    // joined before the room exists never lands in conversation:<id>).
    conv = await createDirect(sender, peer);
    // observer + the messaging pair start online; presPeer connects during its test.
    await Promise.all([observer.connectSocket(), sender.connectSocket(), peer.connectSocket()]);
  }, TEST_TIMEOUT);

  afterAll(() => {
    observer.disconnect();
    presPeer.disconnect();
    sender.disconnect();
    peer.disconnect();
  });

  // -------------------------------------------------------------------------
  // 1) PRESENCE — user:online / user:offline broadcasts
  // -------------------------------------------------------------------------
  describe('presence — user:online / user:offline on connect & disconnect', () => {
    it('broadcasts user:online when a peer connects', async () => {
      const since = observer.eventCursor();
      await presPeer.connectSocket(); // server: socket.broadcast.emit('user:online', { userId, lastSeen })

      const evt = await observer.waitForEvent<{ userId: string; lastSeen: string }>(
        'user:online',
        (p) => p.userId === presPeer.id,
        EVT_TIMEOUT,
        since,
      );
      expect(evt.userId).toBe(presPeer.id);
      expect(typeof evt.lastSeen).toBe('string');
      expect(Number.isNaN(Date.parse(evt.lastSeen))).toBe(false);
    }, TEST_TIMEOUT);

    it('broadcasts user:offline when the peer disconnects', async () => {
      const since = observer.eventCursor();
      presPeer.disconnect(); // disconnect handler: set isOnline=false, then emit user:offline

      const evt = await observer.waitForEvent<{ userId: string; lastSeen: string }>(
        'user:offline',
        (p) => p.userId === presPeer.id,
        EVT_TIMEOUT,
        since,
      );
      expect(evt.userId).toBe(presPeer.id);
      expect(typeof evt.lastSeen).toBe('string');
    }, TEST_TIMEOUT);
  });

  // -------------------------------------------------------------------------
  // 2) PUSH — offline recipient accepts a send (push path) without error
  // -------------------------------------------------------------------------
  describe('push — offline recipient triggers the server push path without error', () => {
    it('registers a push token for the recipient', async () => {
      const res = await api<{ success: boolean }>('/api/push/register', {
        method: 'POST',
        token: peer.token,
        body: { token: `e2e-apns-${RUN}-deadbeef`, platform: 'ios' },
      });
      expect(res.success).toBe(true);
    });

    it('accepts a send to an offline (socket-gone, push-registered) recipient and queues it', async () => {
      // Drive the recipient offline. The server disconnect handler awaits the
      // isOnline=false DB update BEFORE broadcasting user:offline, so once the
      // sender observes user:offline the DB row is already offline — exactly the
      // precondition sendPushToConversation() checks (offline && pushToken).
      const since = sender.eventCursor();
      peer.disconnect();
      await sender.waitForEvent('user:offline', (p) => p.userId === peer.id, EVT_TIMEOUT, since);

      const text = `offline-push-${RUN}`;
      const sent = await sendText(sender, conv, text); // POST → push path fires for offline recipient
      expect(sent.message.id).toBeTruthy();

      // The dead socket received nothing for this message (no over-socket delivery).
      const delivered = peer.events('message:new').some((e) => e.payload?.id === sent.message.id);
      expect(delivered).toBe(false);

      // The recipient's own ciphertext copy is queued in history (E2E: no plaintext on server).
      await peer.connectSocket(); // fresh socket; pull from REST history
      const msgs = await fetchMessages(peer, conv, { limit: 50 });
      const mine = msgs.find((m) => m.id === sent.message.id);
      expect(mine, 'queued message visible to recipient after reconnect').toBeTruthy();
      assertIsCiphertext(mine!.content, text);

      // And it decrypts back to the sender's plaintext (refetch-on-fail self-heal).
      const plain = await peer.decryptMessageWithRefetch(sender.id, mine!.content as string);
      expect(plain).toBe(text);
    }, TEST_TIMEOUT);
  });

  // -------------------------------------------------------------------------
  // 3) RECONNECT — new socket auto-joins rooms (no conversation:join needed)
  // -------------------------------------------------------------------------
  describe('reconnect — fresh socket auto-joins rooms, gets message:new + read-ack', () => {
    it('a reconnected NEW socket receives message:new WITHOUT re-emitting conversation:join', async () => {
      // Drop and re-establish the peer's socket. We intentionally never call
      // peer.joinConversation(): the server must auto-join the conversation rooms
      // for the freshly-connected socket (joinActiveConversationRooms).
      peer.disconnect();
      await peer.connectSocket(); // brand-new socket id, no conversation:join emitted

      const since = peer.eventCursor();
      const text = `reconnect-${RUN}`;
      const sent = await sendText(sender, conv, text);

      // message:new is emitted to user:<peerId> (always-joined) — proves the new socket
      // is wired up and receiving live per-recipient deliveries after reconnect.
      const evt = await peer.waitForEvent<{ id: string; senderId: string; content: string }>(
        'message:new',
        (p) => p.id === sent.message.id && p.senderId === sender.id,
        EVT_TIMEOUT,
        since,
      );
      expect(evt.id).toBe(sent.message.id);
      // The live payload carries the peer's own ciphertext (server never sends plaintext).
      assertIsCiphertext(evt.content, text);
      const plain = await peer.decryptMessageWithRefetch(sender.id, evt.content);
      expect(plain).toBe(text);
    }, TEST_TIMEOUT);

    it('the same reconnected socket receives a conversation-room read-ack (auto-join proof)', async () => {
      // message:read-ack is emitted to the conversation:<id> ROOM (not user:<id>).
      // The reconnected peer only receives it if the server auto-joined it into that
      // room on connect — this is the actual guard for the auto-join-rooms fix.
      const since = peer.eventCursor();
      await markRead(sender, conv); // sender emits message:read → server broadcasts read-ack to room

      const ack = await peer.waitForEvent<{ conversationId: string; userId: string; readAt: string }>(
        'message:read-ack',
        (p) => p.conversationId === conv.id && p.userId === sender.id,
        EVT_TIMEOUT,
        since,
      );
      expect(ack.conversationId).toBe(conv.id);
      expect(ack.userId).toBe(sender.id);
      expect(typeof ack.readAt).toBe('string');
    }, TEST_TIMEOUT);
  });
});

// Sanity: surface the gate state in the run output (no assertion side-effect).
describe('presence/push e2e — gate', () => {
  it(`server ${SERVER_UP ? 'UP — scenarios ran' : 'DOWN — scenarios skipped'}`, () => {
    expect(typeof SERVER_UP).toBe('boolean');
  });
});
