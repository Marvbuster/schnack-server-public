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

/**
 * Create a group owned by `admin` with `members`. POST /api/conversations/group.
 *
 * REVIDIERT (Spec group-join-v2 §0.4): Die Gründung legt NUR den Gründer an; die
 * übergebenen `members` bekommen normale GroupInvites (historyShare NONE). Damit die
 * Szenarien wie bisher mit einer voll besetzten Gruppe weiterarbeiten (sendText/fan-out),
 * lässt dieser Helfer jedes eingeladene Mitglied direkt annehmen (acceptInvite), bevor er
 * zurückkehrt. Nachträgliche Beitritte in den Tests laufen weiterhin explizit über invite→accept.
 */
export async function createGroup(
  admin: ReferenceUser,
  members: ReferenceUser[],
  name = 'E2E Group',
): Promise<Conversation> {
  const conv = await api<Conversation>('/api/conversations/group', {
    method: 'POST',
    token: admin.token,
    body: { name, participantIds: members.map((m) => m.id) },
  });
  // Konsens ausnahmslos: initiale Mitglieder müssen ihre Einladung annehmen, um aktiv zu werden.
  for (const m of members) {
    const invites = await myInvites(m);
    const inv = invites.find((i: any) => i.conversationId === conv.id);
    if (inv) await acceptInvite(m, inv.id);
  }
  return conv;
}

// ---- Membership ----

/** Current active members (server-authoritative). GET /api/conversations/[id]/members. */
export async function listMembers(actor: ReferenceUser, conv: Conversation): Promise<MemberDTO[]> {
  return api<MemberDTO[]>(`/api/conversations/${conv.id}/members`, { token: actor.token });
}

// Direkt-Add entfernt (Spec group-join-v2 §0/§2/§0.4): Mitglieder werden AUSNAHMSLOS mit
// Zustimmung aufgenommen — Einladen → Annehmen. Auch die Gründung lädt nur ein; der
// createGroup-Helfer oben nimmt die initialen Einladungen zur Bequemlichkeit gleich an.

export type HistoryShareOpt = 'NONE' | 'LAST_100' | 'ALL';

/** Invite users to a group. POST /api/conversations/[id]/invites. */
export async function inviteToGroup(
  actor: ReferenceUser,
  conv: Conversation,
  users: ReferenceUser[],
  historyShare: HistoryShareOpt = 'NONE',
): Promise<{ invited: number }> {
  return api(`/api/conversations/${conv.id}/invites`, {
    method: 'POST',
    token: actor.token,
    body: { userIds: users.map((u) => u.id), historyShare },
  });
}

/** The caller's open (PENDING) invitations. GET /api/invites. */
export async function myInvites(user: ReferenceUser): Promise<any[]> {
  return api(`/api/invites`, { token: user.token });
}

/** Pending group invites + the caller's pending history-shares. GET /api/conversations/[id]/invites. */
export async function listInvites(
  actor: ReferenceUser,
  conv: Conversation,
): Promise<{ invites: any[]; pendingShares: any[] }> {
  return api(`/api/conversations/${conv.id}/invites`, { token: actor.token });
}

/** Accept an invitation → membership. POST /api/invites/[id]/accept. */
export async function acceptInvite(
  user: ReferenceUser,
  inviteId: string,
): Promise<{ conversationId: string }> {
  return api(`/api/invites/${inviteId}/accept`, { method: 'POST', token: user.token });
}

/** Decline an invitation. POST /api/invites/[id]/decline. */
export async function declineInvite(
  user: ReferenceUser,
  inviteId: string,
): Promise<{ success: boolean }> {
  return api(`/api/invites/${inviteId}/decline`, { method: 'POST', token: user.token });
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

// deleteGroup entfernt (Lebenszyklus 03.07.): die DELETE-Route existiert nicht mehr —
// Gruppen löschen sich selbst, wenn das letzte Mitglied sie verlässt (leave-Route).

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
    form.set('file', new Blob([new Uint8Array(blobWire)]), 'blob.enc');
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
