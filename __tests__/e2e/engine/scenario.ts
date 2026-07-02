/**
 * Layer-2 Engine — high-level scenario helpers.
 *
 * These compose ReferenceUser actors + the real REST/Socket API into the verbs the
 * scenario catalogue (specs/e2e-crypto-suite.md §Szenario-Katalog) needs:
 * createDirect / createGroup / sendText / shareImage / member mgmt / listConversations /
 * markRead, plus assertion helpers. Per-recipient encryption ALWAYS includes the
 * sender's own copy (so the sender can re-read its history), exactly like the clients.
 */
import { expect } from 'vitest';
import { api } from './server';
import { ReferenceUser } from './user';
import { generateMediaKey, encryptBlob, decryptBlob } from './crypto';
import crypto from 'node:crypto';

export interface Conversation {
  id: string;
  type?: string;
  name?: string | null;
  participants?: Array<{ id: string; name?: string; role?: string }>;
  [k: string]: any;
}

export interface MemberDTO {
  id: string;
  name: string;
  email: string;
  role: 'ADMIN' | 'MODERATOR' | 'MEMBER';
  joinedAt: string;
}

export interface MessageDTO {
  id: string;
  conversationId: string;
  senderId: string;
  type: string;
  content: string | null; // requester's own ciphertext (Base64 wire)
  contentType: string;
  encMediaKey?: string | null;
  x3dh?: unknown;
  createdAt: string;
  [k: string]: any;
}

// ---- Conversation creation ----

/** Create (or reuse) a 1:1 conversation a→b. POST /api/conversations. */
export async function createDirect(a: ReferenceUser, b: ReferenceUser): Promise<Conversation> {
  return api<Conversation>('/api/conversations', {
    method: 'POST',
    token: a.token,
    body: { participantId: b.id },
  });
}

/** Create a group owned by `admin` with `members`. POST /api/conversations/group. */
export async function createGroup(
  admin: ReferenceUser,
  members: ReferenceUser[],
  name = 'E2E Group',
): Promise<Conversation> {
  return api<Conversation>('/api/conversations/group', {
    method: 'POST',
    token: admin.token,
    body: { name, participantIds: members.map((m) => m.id) },
  });
}

// ---- Membership ----

/** Current active members (server-authoritative). GET /api/conversations/[id]/members. */
export async function listMembers(actor: ReferenceUser, conv: Conversation): Promise<MemberDTO[]> {
  return api<MemberDTO[]>(`/api/conversations/${conv.id}/members`, { token: actor.token });
}

/** Add members by user id. POST /api/conversations/[id]/members. */
export async function addMembers(
  actor: ReferenceUser,
  conv: Conversation,
  users: ReferenceUser[],
): Promise<{ added: number; addedUserIds: string[]; alreadyMembers: string[]; notFound: string[] }> {
  return api(`/api/conversations/${conv.id}/members`, {
    method: 'POST',
    token: actor.token,
    body: { userIds: users.map((u) => u.id) },
  });
}

/** Remove a member. DELETE /api/conversations/[id]/members/[uid]. */
export async function removeMember(
  actor: ReferenceUser,
  conv: Conversation,
  target: ReferenceUser,
): Promise<{ success: boolean }> {
  return api(`/api/conversations/${conv.id}/members/${target.id}`, {
    method: 'DELETE',
    token: actor.token,
  });
}

/** Change a member's role. PATCH /api/conversations/[id]/members/[uid]. */
export async function changeRole(
  actor: ReferenceUser,
  conv: Conversation,
  target: ReferenceUser,
  role: 'ADMIN' | 'MODERATOR' | 'MEMBER',
): Promise<{ success: boolean }> {
  return api(`/api/conversations/${conv.id}/members/${target.id}`, {
    method: 'PATCH',
    token: actor.token,
    body: { role },
  });
}

/** Delete a group (admin only). DELETE /api/conversations/[id]. */
export async function deleteGroup(actor: ReferenceUser, conv: Conversation): Promise<{ success: boolean }> {
  return api(`/api/conversations/${conv.id}`, { method: 'DELETE', token: actor.token });
}

/** The conversation overview for a user. GET /api/conversations. */
export async function listConversations(user: ReferenceUser): Promise<any[]> {
  return api<any[]>('/api/conversations', { token: user.token });
}

// ---- Messaging ----

/**
 * Send an E2E text message. Builds ONE per-recipient ciphertext for EVERY current
 * participant (including the sender's own copy), POSTs to the messages endpoint.
 * Returns the server message + the recipient ids + the plaintext for assertions.
 */
export async function sendText(
  sender: ReferenceUser,
  conv: Conversation,
  text: string,
): Promise<{ message: MessageDTO; recipientIds: string[]; text: string; tempId: string }> {
  const members = await listMembers(sender, conv);
  const recipientIds = members.map((m) => m.id);
  const recipients = await Promise.all(
    recipientIds.map(async (uid) => ({ userId: uid, content: await sender.encryptMessageFor(uid, text) })),
  );
  const tempId = crypto.randomUUID();
  const message = await api<MessageDTO>(`/api/conversations/${conv.id}/messages`, {
    method: 'POST',
    token: sender.token,
    body: { type: 'TEXT', contentType: 'e2e', recipients, tempId },
  });
  return { message, recipientIds, text, tempId };
}

export interface SharedImage {
  message: MessageDTO;
  recipientIds: string[];
  mediaKey: Buffer;
  blobPlaintext: Buffer;
  blobWire: Buffer;
  /** imageId from /api/upload/image, or null if no S3/upload available (opaque-local). */
  uploadedImageId: string | null;
  caption: string;
}

/**
 * Share an "image": fresh media key, encrypt an opaque blob under it, wrap the media
 * key per-recipient (envelope), and send. If /api/upload/image is unavailable (no S3),
 * the blob stays local and opaque — the per-recipient media-KEY crypto is still
 * exercised end-to-end (the point of the media-key-sharing scenario).
 */
export async function shareImage(
  sender: ReferenceUser,
  conv: Conversation,
  opts: { caption?: string; blobSize?: number } = {},
): Promise<SharedImage> {
  const caption = opts.caption ?? 'E2E image';
  const members = await listMembers(sender, conv);
  const recipientIds = members.map((m) => m.id);

  const mediaKey = generateMediaKey();
  const blobPlaintext = crypto.randomBytes(opts.blobSize ?? 2048);
  const blobWire = encryptBlob(mediaKey, blobPlaintext);

  // Best-effort upload of the ENCRYPTED blob (server stores opaque bytes).
  let uploadedImageId: string | null = null;
  try {
    const form = new FormData();
    form.set('conversationId', conv.id);
    form.set('file', new Blob([blobWire]), 'blob.enc');
    const res = await api<any>('/api/upload/image', { method: 'POST', token: sender.token, body: form });
    uploadedImageId = res?.imageId ?? res?.id ?? null;
  } catch {
    uploadedImageId = null; // no S3 in this env → opaque-local blob, crypto still tested
  }

  const recipients = await Promise.all(
    recipientIds.map(async (uid) => ({
      userId: uid,
      content: await sender.encryptMessageFor(uid, caption),
      encMediaKey: await sender.encryptMediaKeyFor(uid, mediaKey),
    })),
  );

  const message = await api<MessageDTO>(`/api/conversations/${conv.id}/messages`, {
    method: 'POST',
    token: sender.token,
    body: {
      type: 'IMAGE',
      contentType: 'e2e',
      recipients,
      mediaUrl: uploadedImageId ?? undefined,
      tempId: crypto.randomUUID(),
    },
  });

  return { message, recipientIds, mediaKey, blobPlaintext, blobWire, uploadedImageId, caption };
}

/** Fetch a user's own ciphertext view of a conversation's messages (oldest→newest). */
export async function fetchMessages(
  user: ReferenceUser,
  conv: Conversation,
  opts: { limit?: number; before?: string } = {},
): Promise<MessageDTO[]> {
  const qs = new URLSearchParams();
  if (opts.limit) qs.set('limit', String(opts.limit));
  if (opts.before) qs.set('before', opts.before);
  const suffix = qs.toString() ? `?${qs}` : '';
  return api<MessageDTO[]>(`/api/conversations/${conv.id}/messages${suffix}`, { token: user.token });
}

/** Mark a conversation read over the socket; resolves with the message:read-ack. */
export async function markRead(
  user: ReferenceUser,
  conv: Conversation,
  timeoutMs = 5000,
): Promise<{ conversationId: string; userId: string; readAt: string }> {
  const since = user.eventCursor();
  user.emit('message:read', { conversationId: conv.id });
  return user.waitForEvent(
    'message:read-ack',
    (p) => p.conversationId === conv.id && p.userId === user.id,
    timeoutMs,
    since,
  );
}

// ---- Assertion helpers ----

/**
 * Assert a recipient decrypts a message (by its own server-stored ciphertext) to the
 * expected plaintext. Fetches the recipient's own copy via the messages endpoint.
 */
export async function assertDecryptsTo(
  recipient: ReferenceUser,
  conv: Conversation,
  messageId: string,
  senderId: string,
  expected: string,
): Promise<void> {
  const msgs = await fetchMessages(recipient, conv, { limit: 100 });
  const msg = msgs.find((m) => m.id === messageId);
  expect(msg, `message ${messageId} visible to ${recipient.role}`).toBeTruthy();
  expect(msg!.content, 'recipient has a ciphertext copy').toBeTruthy();
  const plain = await recipient.decryptMessageWithRefetch(senderId, msg!.content as string);
  expect(plain).toBe(expected);
}

/** Assert the server stored NO plaintext: the ciphertext copy must NOT equal the text. */
export function assertIsCiphertext(wireB64: string | null | undefined, plaintext: string): void {
  expect(wireB64, 'ciphertext present').toBeTruthy();
  expect(wireB64).not.toBe(plaintext);
  // A wire is nonce(12)+tag(16)=28 bytes of overhead minimum → always longer than 28 bytes b64.
  expect(Buffer.from(wireB64 as string, 'base64').length).toBeGreaterThanOrEqual(28);
}

/**
 * Assert every recipient unwraps the same media key and decrypts the blob to the
 * original bytes (the per-recipient media-key envelope correctness check).
 */
export async function assertMediaSharedCorrectly(
  shared: SharedImage,
  sender: ReferenceUser,
  conv: Conversation,
  recipients: ReferenceUser[],
): Promise<void> {
  for (const r of recipients) {
    const msgs = await fetchMessages(r, conv, { limit: 100 });
    const msg = msgs.find((m) => m.id === shared.message.id);
    expect(msg, `image visible to ${r.role}`).toBeTruthy();
    expect(msg!.encMediaKey, `${r.role} has an encMediaKey`).toBeTruthy();
    const rawKey = await r.decryptMediaKeyFrom(sender.id, msg!.encMediaKey as string);
    expect(rawKey.equals(shared.mediaKey), `${r.role} recovers the raw media key`).toBe(true);
    const blob = decryptBlob(rawKey, shared.blobWire);
    expect(blob.equals(shared.blobPlaintext), `${r.role} decrypts the blob to original`).toBe(true);
  }
}

// ---- Bootstrapping ----

/** Register + uploadKeys + connect socket for a batch of actors (in parallel). */
export async function bootstrap(users: ReferenceUser[]): Promise<void> {
  await Promise.all(users.map((u) => u.register()));
  await Promise.all(users.map((u) => u.uploadKeys()));
  await Promise.all(users.map((u) => u.connectSocket()));
}
