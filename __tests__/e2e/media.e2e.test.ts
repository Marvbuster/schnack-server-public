/**
 * Layer-2 E2E scenario — media-key-sharing in a group of 3.
 *
 * Scenario (specs/e2e-crypto-suite.md §Szenario-Katalog → "media-key-sharing"):
 *   A sender shares an "image" into a 3-member group. It generates ONE random media
 *   key, encrypts an opaque blob under it, and wraps that media key PER RECIPIENT
 *   (an AES-GCM envelope keyed by the ECDH session key with each member). Every
 *   recipient must unwrap ITS OWN encMediaKey to the IDENTICAL raw media key and
 *   decrypt the blob back to the original bytes. The server never sees the media key
 *   nor the plaintext.
 *
 * What we assert (no vacuous expects):
 *   1. Group bootstrap really has 3 active members; the per-recipient fan-out targets all 3.
 *   2. Every recipient (and the sender's own copy) recovers the SAME raw media key.
 *   3. The per-recipient envelopes are DISTINCT wires (bound to each ECDH session) —
 *      not one shared blob handed to everyone.
 *   4. A recipient CANNOT unwrap another recipient's envelope (cross-recipient decrypt
 *      throws on the GCM tag) — proves the envelope is cryptographically per-recipient.
 *   5. The server stored ciphertext only: stored encMediaKey != raw key, caption != plaintext.
 *   6. The blob decrypts to the original bytes (via the S3 round-trip if /api/upload +
 *      /api/media are wired, else via the in-memory opaque blob — both real assertions).
 *   7. Recipients get a live socket `message:new` whose encMediaKey unwraps to the same key.
 *
 * The whole describe is gated behind the health-ping skip (describeE2E): if the dev
 * server at SCHNACK_E2E_URL (default http://localhost:3003) is down, it SKIPS cleanly
 * so the unit suite stays green. Events are awaited with timeouts — never fixed sleeps.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  ReferenceUser,
  freshRunId,
  describeE2E,
  bootstrap,
  createGroup,
  listMembers,
  shareImage,
  fetchMessages,
  assertMediaSharedCorrectly,
  assertDecryptsTo,
  assertIsCiphertext,
  api,
  decryptBlob,
  fromB64,
  type Conversation,
  type SharedImage,
} from './engine';

describeE2E('media-key-sharing — image share in a group of 3', () => {
  const RUN = freshRunId();
  // 3-member group: alice (admin/sender) + ben + cara.
  const alice = new ReferenceUser('alice', RUN);
  const ben = new ReferenceUser('ben', RUN);
  const cara = new ReferenceUser('cara', RUN);

  let group: Conversation;
  let shared: SharedImage;
  let benCursor = 0;
  let caraCursor = 0;
  const CAPTION = 'Strand-Selfie 🏖️ — größer als 28 Bytes';

  beforeAll(async () => {
    await bootstrap([alice, ben, cara]);
    group = await createGroup(alice, [ben, cara], `E2E Media ${RUN}`);

    // Capture per-socket cursors BEFORE the share so we match only the new image's
    // message:new (the onAny buffer keeps events that arrive before we await them).
    benCursor = ben.eventCursor();
    caraCursor = cara.eventCursor();

    shared = await shareImage(alice, group, { caption: CAPTION, blobSize: 4096 });
  }, 30000);

  afterAll(() => {
    alice.disconnect();
    ben.disconnect();
    cara.disconnect();
  });

  it('forms a 3-member group and fans the image out to all 3 (incl. the sender)', async () => {
    const members = await listMembers(alice, group);
    expect(members).toHaveLength(3);
    const memberIds = members.map((m) => m.id).sort();
    expect(memberIds).toEqual([alice.id, ben.id, cara.id].sort());

    // shareImage builds a per-recipient envelope for EVERY current member, sender included.
    expect(shared.recipientIds.sort()).toEqual([alice.id, ben.id, cara.id].sort());
    expect(shared.message.type).toBe('IMAGE');
    expect(shared.message.id).toBeTruthy();
  });

  it('every recipient unwraps ITS encMediaKey to the same raw media key and decrypts the blob', async () => {
    // Engine assertion: each of ben+cara recovers shared.mediaKey and decrypts the blob.
    await assertMediaSharedCorrectly(shared, alice, group, [ben, cara]);

    // And the sender's OWN stored copy unwraps to the identical key (so the sender re-reads it).
    const aliceMsgs = await fetchMessages(alice, group, { limit: 50 });
    const aliceCopy = aliceMsgs.find((m) => m.id === shared.message.id);
    expect(aliceCopy?.encMediaKey, "sender keeps its own encMediaKey copy").toBeTruthy();
    const aliceKey = await alice.decryptMediaKeyFrom(alice.id, aliceCopy!.encMediaKey as string);
    expect(aliceKey.equals(shared.mediaKey)).toBe(true);
  });

  it('the per-recipient envelopes are DISTINCT wires bound to each ECDH session', async () => {
    const benMsg = (await fetchMessages(ben, group, { limit: 50 })).find((m) => m.id === shared.message.id);
    const caraMsg = (await fetchMessages(cara, group, { limit: 50 })).find((m) => m.id === shared.message.id);
    const aliceMsg = (await fetchMessages(alice, group, { limit: 50 })).find((m) => m.id === shared.message.id);

    const benEnv = benMsg!.encMediaKey as string;
    const caraEnv = caraMsg!.encMediaKey as string;
    const aliceEnv = aliceMsg!.encMediaKey as string;

    expect(benEnv).toBeTruthy();
    expect(caraEnv).toBeTruthy();
    expect(aliceEnv).toBeTruthy();

    // Same plaintext key, but three different session keys → three different wires.
    expect(benEnv).not.toBe(caraEnv);
    expect(benEnv).not.toBe(aliceEnv);
    expect(caraEnv).not.toBe(aliceEnv);

    // Each envelope is a real AES-GCM wire of a 32-byte key: 12(nonce)+32(ct)+16(tag) = 60 bytes.
    for (const env of [benEnv, caraEnv, aliceEnv]) {
      expect(fromB64(env).length).toBe(60);
    }
  });

  it('a recipient CANNOT unwrap another recipient envelope (envelope is per-recipient)', async () => {
    const caraMsg = (await fetchMessages(cara, group, { limit: 50 })).find((m) => m.id === shared.message.id);
    const caraEnv = caraMsg!.encMediaKey as string;

    // ben tries to open CARA's envelope (treating it as from alice) → GCM tag mismatch → throws.
    await expect(ben.decryptMediaKeyFrom(alice.id, caraEnv)).rejects.toThrow();

    // Sanity: ben CAN open his OWN envelope (so the rejection above is about binding, not setup).
    const benMsg = (await fetchMessages(ben, group, { limit: 50 })).find((m) => m.id === shared.message.id);
    const benKey = await ben.decryptMediaKeyFrom(alice.id, benMsg!.encMediaKey as string);
    expect(benKey.equals(shared.mediaKey)).toBe(true);
  });

  it('server stored ciphertext only — no raw media key, no caption plaintext', async () => {
    const benMsg = (await fetchMessages(ben, group, { limit: 50 })).find((m) => m.id === shared.message.id);

    // Caption content is a wire, not the plaintext.
    assertIsCiphertext(benMsg!.content, CAPTION);
    await assertDecryptsTo(ben, group, shared.message.id, alice.id, CAPTION);

    // encMediaKey must not be the raw key in the clear (raw key b64 is 44 chars / 32 bytes).
    const rawKeyB64 = shared.mediaKey.toString('base64');
    expect(benMsg!.encMediaKey).not.toBe(rawKeyB64);
    expect(fromB64(benMsg!.encMediaKey as string).length).toBeGreaterThan(32);
  });

  it('the encrypted blob decrypts to the original bytes (S3 round-trip if wired, else opaque-local)', async () => {
    // ben unwraps HIS OWN envelope to the media key (the sender's copy on shared.message
    // is keyed to the sender, so we always read ben's per-recipient encMediaKey).
    const benEnv = (await fetchMessages(ben, group, { limit: 50 })).find(
      (m) => m.id === shared.message.id,
    )!.encMediaKey as string;
    const benKey = await ben.decryptMediaKeyFrom(alice.id, benEnv);

    if (shared.uploadedImageId) {
      // /api/upload + /api/media are wired (S3 present): fetch the signed URL, download the
      // ENCRYPTED blob, and decrypt it with ben's recovered media key.
      const { url } = await api<{ url: string; expiresIn: number }>(
        `/api/media/${shared.uploadedImageId}`,
        { token: ben.token },
      );
      expect(url).toBeTruthy();
      const res = await fetch(url);
      expect(res.ok).toBe(true);
      const downloaded = Buffer.from(await res.arrayBuffer());

      const plain = decryptBlob(benKey, downloaded);
      expect(plain.equals(shared.blobPlaintext)).toBe(true);
    } else {
      // No S3 in this env → opaque-local blob. The per-recipient media-KEY crypto is still
      // fully exercised: ben's recovered key decrypts the in-memory wire.
      expect(decryptBlob(benKey, shared.blobWire).equals(shared.blobPlaintext)).toBe(true);
      // The stored blob wire must itself be ciphertext (overhead present, != plaintext).
      expect(shared.blobWire.length).toBe(shared.blobPlaintext.length + 28);
      expect(shared.blobWire.equals(shared.blobPlaintext)).toBe(false);
    }
  });

  it('both recipients get a live socket message:new whose encMediaKey unwraps to the same key', async () => {
    const benEvt = await ben.waitForEvent<any>(
      'message:new',
      (p) => p.id === shared.message.id && p.senderId === alice.id,
      8000,
      benCursor,
    );
    const caraEvt = await cara.waitForEvent<any>(
      'message:new',
      (p) => p.id === shared.message.id && p.senderId === alice.id,
      8000,
      caraCursor,
    );

    expect(benEvt.type).toBe('IMAGE');
    expect(caraEvt.type).toBe('IMAGE');
    expect(benEvt.encMediaKey).toBeTruthy();
    expect(caraEvt.encMediaKey).toBeTruthy();

    // The socket-delivered envelope is per-recipient and unwraps to the shared media key.
    expect(benEvt.encMediaKey).not.toBe(caraEvt.encMediaKey);
    const benSockKey = await ben.decryptMediaKeyFrom(alice.id, benEvt.encMediaKey);
    const caraSockKey = await cara.decryptMediaKeyFrom(alice.id, caraEvt.encMediaKey);
    expect(benSockKey.equals(shared.mediaKey)).toBe(true);
    expect(caraSockKey.equals(shared.mediaKey)).toBe(true);
  });
});
