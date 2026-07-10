import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * PURE UNIT TESTS für Chat-Messaging v2 (specs/chat-messaging-v2.md):
 *
 *  F2 — PATCH /api/conversations/[id]/messages/[messageId]   (Edit, 10-Min-Fenster)
 *       + DELETE (soft delete)
 *  F4 — POST/DELETE .../messages/[messageId]/reactions        (eine Reaction pro User)
 *  F1 — POST /api/conversations/[id]/hide                     (DIRECT-Erweiterung)
 *       + Auto-Unhide in Messages-POST / Conversations-POST
 *  §1 — GET-Messages: additive Felder editedAt + reactions
 *
 * Boundary mocking wie in api-conversations-extra.test.ts: nur `@/lib/prisma`
 * und `global.io` (Spy). Die echte Routen-Logik läuft.
 */

const { prismaMock, sendPushMock } = vi.hoisted(() => {
  const fn = () => vi.fn();
  const prismaMock: any = {
    conversation: {
      findFirst: fn(),
      findUnique: fn(),
      create: fn(),
      update: fn(),
      delete: fn(),
    },
    conversationParticipant: {
      findUnique: fn(),
      findMany: fn(),
      update: fn(),
      updateMany: fn(),
      count: fn(),
    },
    user: { findUnique: fn() },
    message: {
      create: fn(),
      findUnique: fn(),
      findMany: fn(),
      update: fn(),
    },
    messageRecipient: {
      createMany: fn(),
      updateMany: fn(),
      deleteMany: fn(),
    },
    messageReceipt: { createMany: fn() },
    messageMedia: { createMany: fn(), findMany: fn(), deleteMany: fn() },
    messageReaction: { upsert: fn(), deleteMany: fn() },
  };
  // Interactive Transaction: Callback bekommt den Mock als tx-Client.
  prismaMock.$transaction = vi.fn(async (arg: unknown) =>
    typeof arg === 'function' ? (arg as (tx: unknown) => unknown)(prismaMock) : Promise.all(arg as Promise<unknown>[]),
  );
  return { prismaMock, sendPushMock: vi.fn(async () => {}) };
});

vi.mock('@/lib/prisma', () => ({ prisma: prismaMock }));
vi.mock('@/lib/push', () => ({
  sendPushToConversation: sendPushMock,
  sendGroupInvitePush: vi.fn(async () => {}),
}));

vi.spyOn(console, 'error').mockImplementation(() => {});

import { PATCH as editMessage, DELETE as deleteMessage } from '@/app/api/conversations/[id]/messages/[messageId]/route';
import { POST as addReaction, DELETE as removeReaction } from '@/app/api/conversations/[id]/messages/[messageId]/reactions/route';
import { GET as getMessages, POST as sendMessage } from '@/app/api/conversations/[id]/messages/route';
import { POST as hideConversation } from '@/app/api/conversations/[id]/hide/route';
import { POST as createDirect } from '@/app/api/conversations/route';
import { isSingleEmoji } from '@/lib/route-utils';

import {
  authedRequest,
  makeRequest,
  params,
  installIoSpy,
  type IoSpy,
} from './helpers/request';

const ME = 'user-me';
const OTHER = 'user-other';
const THIRD = 'user-third';
const CONV = 'conv-1';
const MSG = 'msg-1';

// Ein valider 32-Byte-Base64-Pubkey (Format-Guard).
const VALID_KEY = Buffer.alloc(32, 7).toString('base64');

beforeEach(() => {
  for (const model of Object.values(prismaMock)) {
    if (typeof model === 'function') continue; // $transaction
    for (const fn of Object.values(model as Record<string, ReturnType<typeof vi.fn>>)) {
      fn.mockReset();
    }
  }
  sendPushMock.mockReset();
  sendPushMock.mockResolvedValue(undefined);
});

// Baseline-Message für Edit-Tests: eigene, frische TEXT-Nachricht.
function ownFreshTextMessage(overrides: Record<string, unknown> = {}) {
  return {
    id: MSG,
    conversationId: CONV,
    senderId: ME,
    type: 'TEXT',
    contentType: 'e2e',
    isDeleted: false,
    createdAt: new Date(Date.now() - 60_000), // 1 Minute alt
    ...overrides,
  };
}

const editUrl = `/api/conversations/${CONV}/messages/${MSG}`;
const editParams = () => params({ id: CONV, messageId: MSG });

function editReq(body: unknown, userId = ME) {
  return authedRequest(editUrl, userId, { method: 'PATCH', body });
}

const RECIPIENTS = {
  recipients: [
    { userId: ME, content: 'ct-me' },
    { userId: OTHER, content: 'ct-other' },
  ],
};

// ===========================================================================
// isSingleEmoji (Server-Validierung, Regel Spec §4.1 Punkt 4 via Intl.Segmenter)
// ===========================================================================
describe('isSingleEmoji', () => {
  it.each(['👍', '😂', '👍🏽', '🇩🇪', '❤️', '1️⃣', '#️⃣', '👨‍👩‍👧', '😮', '🙏'])(
    'akzeptiert %s',
    (e) => expect(isSingleEmoji(e)).toBe(true),
  );

  it.each(['1', '#', '*', 'a', 'ok', ':-)', '', ' ', '👍👍', 'ok 👍', '👍!', ' 👍'])(
    'lehnt %j ab',
    (e) => expect(isSingleEmoji(e)).toBe(false),
  );

  it('lehnt Nicht-Strings ab', () => {
    expect(isSingleEmoji(undefined)).toBe(false);
    expect(isSingleEmoji(null)).toBe(false);
    expect(isSingleEmoji(42)).toBe(false);
    expect(isSingleEmoji(['👍'])).toBe(false);
  });

  it('cappt auf 32 UTF-16-Units: überlange ZWJ-Kette (1 Cluster!) fällt durch', () => {
    // 12 × 👨 per ZWJ verkettet = EIN Grapheme-Cluster (GB11), aber 35 Units.
    const zwjBomb = Array(12).fill('👨').join('‍');
    expect(zwjBomb.length).toBeGreaterThan(32);
    expect(isSingleEmoji(zwjBomb)).toBe(false);
    // Legitime lange ZWJ-Familie (11 Units) bleibt erlaubt.
    expect(isSingleEmoji('👨‍👩‍👧‍👦')).toBe(true);
  });
});

// ===========================================================================
// PATCH /api/conversations/[id]/messages/[messageId]  (F2 Edit)
// ===========================================================================
describe('PATCH .../messages/[messageId] (edit)', () => {
  let io: IoSpy;
  beforeEach(() => { io = installIoSpy(); });
  afterEach(() => io.restore());

  it('401 when unauthenticated', async () => {
    const res = await editMessage(
      makeRequest(editUrl, { method: 'PATCH', body: RECIPIENTS }),
      editParams(),
    );
    expect(res.status).toBe(401);
  });

  it('404 when the message does not exist', async () => {
    prismaMock.message.findUnique.mockResolvedValue(null);
    const res = await editMessage(editReq(RECIPIENTS), editParams());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Nachricht nicht gefunden' });
  });

  it('404 (IDOR) when the message belongs to ANOTHER conversation', async () => {
    prismaMock.message.findUnique.mockResolvedValue(
      ownFreshTextMessage({ conversationId: 'conv-fremd' }),
    );
    const res = await editMessage(editReq(RECIPIENTS), editParams());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Nachricht nicht gefunden' });
    expect(prismaMock.messageRecipient.updateMany).not.toHaveBeenCalled();
  });

  it('403 when the caller is not the sender', async () => {
    prismaMock.message.findUnique.mockResolvedValue(ownFreshTextMessage({ senderId: OTHER }));
    const res = await editMessage(editReq(RECIPIENTS), editParams());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Nur der Absender kann Nachrichten bearbeiten' });
  });

  it('403 when the 10-minute window has elapsed (>= 600000 ms, Server-Uhr)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-10T12:10:00Z'));
    prismaMock.message.findUnique.mockResolvedValue(
      ownFreshTextMessage({ createdAt: new Date('2026-07-10T12:00:00Z') }), // exakt 10 Min
    );
    const res = await editMessage(editReq(RECIPIENTS), editParams());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Bearbeitungszeitraum abgelaufen' });
    expect(prismaMock.message.update).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('200 just inside the window (9:59 nach createdAt)', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-10T12:09:59Z'));
    prismaMock.message.findUnique.mockResolvedValue(
      ownFreshTextMessage({ createdAt: new Date('2026-07-10T12:00:00Z') }),
    );
    prismaMock.messageRecipient.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.message.update.mockResolvedValue({});
    const res = await editMessage(editReq(RECIPIENTS), editParams());
    expect(res.status).toBe(200);
    vi.useRealTimers();
  });

  it.each([
    ['isDeleted', { isDeleted: true }],
    ['type != TEXT', { type: 'IMAGE' }],
    ['contentType system', { contentType: 'system' }],
  ])('400 "Nachricht kann nicht bearbeitet werden" bei %s', async (_label, overrides) => {
    prismaMock.message.findUnique.mockResolvedValue(ownFreshTextMessage(overrides));
    const res = await editMessage(editReq(RECIPIENTS), editParams());
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Nachricht kann nicht bearbeitet werden' });
  });

  it.each([[{}], [{ recipients: [] }], [{ recipients: 'nope' }]])(
    '400 when recipients missing/empty/invalid: %j',
    async (body) => {
      prismaMock.message.findUnique.mockResolvedValue(ownFreshTextMessage());
      const res = await editMessage(editReq(body), editParams());
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'recipients Array erforderlich' });
    },
  );

  it('400 when a recipients element lacks userId — sonst träfe updateMany mit recipientId:undefined ALLE Rows', async () => {
    prismaMock.message.findUnique.mockResolvedValue(ownFreshTextMessage());
    const res = await editMessage(
      editReq({ recipients: [{ userId: OTHER, content: 'ct' }, { content: 'ct-ohne-user' }] }),
      editParams(),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'recipients[]: userId und content müssen Strings sein',
    });
    expect(prismaMock.messageRecipient.updateMany).not.toHaveBeenCalled();
  });

  it('400 when a recipients element has a non-string content', async () => {
    prismaMock.message.findUnique.mockResolvedValue(ownFreshTextMessage());
    const res = await editMessage(
      editReq({ recipients: [{ userId: OTHER, content: 42 }] }),
      editParams(),
    );
    expect(res.status).toBe(400);
    expect(prismaMock.messageRecipient.updateMany).not.toHaveBeenCalled();
  });

  it('emittiert message:edited NUR für tatsächlich aktualisierte Rows (count > 0)', async () => {
    prismaMock.message.findUnique.mockResolvedValue(ownFreshTextMessage());
    prismaMock.messageRecipient.updateMany
      .mockResolvedValueOnce({ count: 1 })  // OTHER: Row existiert
      .mockResolvedValueOnce({ count: 0 }); // THIRD: kein Teilnehmer → keine Row
    prismaMock.message.update.mockResolvedValue({});

    const res = await editMessage(
      editReq({
        recipients: [
          { userId: OTHER, content: 'ct-other' },
          { userId: THIRD, content: 'ct-eingeschleust' },
        ],
      }),
      editParams(),
    );
    expect(res.status).toBe(200);
    expect(io.emittedTo(`user:${OTHER}`)).toHaveLength(1);
    // Nicht-Teilnehmer bekommt KEIN Event (kein Event-Schleusen an fremde User).
    expect(io.emittedTo(`user:${THIRD}`)).toHaveLength(0);
  });

  it('400 when senderIdentityKey is not a valid 32-byte base64 pubkey', async () => {
    prismaMock.message.findUnique.mockResolvedValue(ownFreshTextMessage());
    const res = await editMessage(
      editReq({ recipients: [{ userId: OTHER, content: 'ct', senderIdentityKey: 'kaputt' }] }),
      editParams(),
    );
    expect(res.status).toBe(400);
    expect(prismaMock.messageRecipient.updateMany).not.toHaveBeenCalled();
  });

  it('replaces per-recipient ciphertexts, sets isEdited+editedAt, emits message:edited per recipient (exkl. Sender)', async () => {
    prismaMock.message.findUnique.mockResolvedValue(ownFreshTextMessage());
    prismaMock.messageRecipient.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.message.update.mockResolvedValue({});

    const x3dh = { ek: 'abc', opkId: 1 };
    const res = await editMessage(
      editReq({
        recipients: [
          { userId: ME, content: 'ct-me' },
          { userId: OTHER, content: 'ct-other', senderIdentityKey: VALID_KEY, x3dh },
        ],
      }),
      editParams(),
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.id).toBe(MSG);
    expect(json.data.isEdited).toBe(true);
    expect(typeof json.data.editedAt).toBe('string');

    // Self-Row: nur content ersetzt, Key/x3dh NICHT angefasst (nicht im Request).
    expect(prismaMock.messageRecipient.updateMany.mock.calls[0][0]).toEqual({
      where: { messageId: MSG, recipientId: ME },
      data: { content: 'ct-me' },
    });
    // OTHER-Row: content + senderIdentityKey + x3dhHeader (JSON) ersetzt.
    expect(prismaMock.messageRecipient.updateMany.mock.calls[1][0]).toEqual({
      where: { messageId: MSG, recipientId: OTHER },
      data: { content: 'ct-other', senderIdentityKey: VALID_KEY, x3dhHeader: JSON.stringify(x3dh) },
    });
    // Message: isEdited + editedAt.
    const upd = prismaMock.message.update.mock.calls[0][0];
    expect(upd.where).toEqual({ id: MSG });
    expect(upd.data.isEdited).toBe(true);
    expect(upd.data.editedAt).toBeInstanceOf(Date);

    // Socket: NUR an OTHER (Sender exkludiert), mit SEINEM Ciphertext.
    expect(io.emittedTo(`user:${ME}`)).toHaveLength(0);
    const toOther = io.emittedTo(`user:${OTHER}`);
    expect(toOther).toHaveLength(1);
    expect(toOther[0].event).toBe('message:edited');
    expect(toOther[0].payload).toEqual({
      messageId: MSG,
      conversationId: CONV,
      content: 'ct-other',
      senderIdentityKey: VALID_KEY,
      x3dh,
      isEdited: true,
      editedAt: (toOther[0].payload as any).editedAt,
    });
    expect(typeof (toOther[0].payload as any).editedAt).toBe('string');

    // Kein Push, kein unreadCount beim Edit.
    expect(sendPushMock).not.toHaveBeenCalled();
    expect(prismaMock.conversationParticipant.updateMany).not.toHaveBeenCalled();
  });

  it('500 generic when the transaction throws (masked)', async () => {
    prismaMock.message.findUnique.mockResolvedValue(ownFreshTextMessage());
    prismaMock.messageRecipient.updateMany.mockRejectedValue(new Error('boom'));
    const res = await editMessage(editReq(RECIPIENTS), editParams());
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'Nachricht konnte nicht bearbeitet werden' });
  });
});

// ===========================================================================
// DELETE /api/conversations/[id]/messages/[messageId]  (soft delete)
// ===========================================================================
describe('DELETE .../messages/[messageId]', () => {
  let io: IoSpy;
  beforeEach(() => { io = installIoSpy(); });
  afterEach(() => io.restore());

  const delReq = (userId = ME) => authedRequest(editUrl, userId, { method: 'DELETE' });

  it('401 when unauthenticated', async () => {
    const res = await deleteMessage(makeRequest(editUrl, { method: 'DELETE' }), editParams());
    expect(res.status).toBe(401);
  });

  it('404 when missing or in another conversation', async () => {
    prismaMock.message.findUnique.mockResolvedValue(
      ownFreshTextMessage({ conversationId: 'conv-fremd' }),
    );
    const res = await deleteMessage(delReq(), editParams());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Nachricht nicht gefunden' });
  });

  it('403 when the caller is not the sender', async () => {
    prismaMock.message.findUnique.mockResolvedValue(ownFreshTextMessage({ senderId: OTHER }));
    const res = await deleteMessage(delReq(), editParams());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Nur der Absender kann Nachrichten löschen' });
  });

  it('soft-deletes (isDeleted+deletedAt+content null), drops recipient/reaction/media rows, emits message:deleted an ALLE Aktiven INKL. Actor', async () => {
    prismaMock.message.findUnique.mockResolvedValue(ownFreshTextMessage());
    prismaMock.messageRecipient.deleteMany.mockResolvedValue({ count: 2 });
    prismaMock.messageReaction.deleteMany.mockResolvedValue({ count: 1 });
    prismaMock.messageMedia.deleteMany.mockResolvedValue({ count: 1 });
    prismaMock.message.update.mockResolvedValue({});
    prismaMock.conversationParticipant.findMany.mockResolvedValue([
      { userId: ME },
      { userId: OTHER },
    ]);

    const res = await deleteMessage(delReq(), editParams());
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.id).toBe(MSG);
    expect(json.data.isDeleted).toBe(true);

    expect(prismaMock.messageRecipient.deleteMany.mock.calls[0][0]).toEqual({
      where: { messageId: MSG },
    });
    // Reactions weg — sonst Badges an der „gelöscht"-Bubble (Spec §3.5).
    expect(prismaMock.messageReaction.deleteMany.mock.calls[0][0]).toEqual({
      where: { messageId: MSG },
    });
    // Media-Referenzen weg.
    expect(prismaMock.messageMedia.deleteMany.mock.calls[0][0]).toEqual({
      where: { messageId: MSG },
    });
    const upd = prismaMock.message.update.mock.calls[0][0];
    expect(upd.data.isDeleted).toBe(true);
    expect(upd.data.content).toBeNull();
    expect(upd.data.deletedAt).toBeInstanceOf(Date);
    expect(upd.data.mediaUrl).toBeNull();
    expect(upd.data.mediaThumbnail).toBeNull();

    // Emit-Zielgruppe: ALLE aktiven Teilnehmer (kein userId-Exclude im where).
    expect(prismaMock.conversationParticipant.findMany.mock.calls[0][0]).toEqual({
      where: { conversationId: CONV, leftAt: null },
      select: { userId: true },
    });
    const expected = (uid: string) => ({
      room: `user:${uid}`,
      event: 'message:deleted',
      payload: { messageId: MSG, conversationId: CONV },
    });
    expect(io.emittedTo(`user:${OTHER}`)).toContainEqual(expected(OTHER));
    // INKL. Actor: Zweitgeräte des Senders (Spec §3.5, analog reaction-Events).
    expect(io.emittedTo(`user:${ME}`)).toContainEqual(expected(ME));
  });
});

// ===========================================================================
// POST /api/conversations/[id]/messages/[messageId]/reactions  (F4)
// ===========================================================================
describe('POST .../reactions', () => {
  let io: IoSpy;
  beforeEach(() => { io = installIoSpy(); });
  afterEach(() => io.restore());

  const url = `${editUrl}/reactions`;
  const react = (emoji: unknown, userId = ME) =>
    authedRequest(url, userId, { method: 'POST', body: { emoji } });

  function primeHappyPath() {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: null });
    prismaMock.message.findUnique.mockResolvedValue({
      conversationId: CONV, isDeleted: false, contentType: 'e2e',
    });
    prismaMock.messageReaction.upsert.mockResolvedValue({});
    prismaMock.conversationParticipant.findMany.mockResolvedValue([
      { userId: ME }, { userId: OTHER }, { userId: THIRD },
    ]);
  }

  it('401 when unauthenticated', async () => {
    const res = await addReaction(makeRequest(url, { method: 'POST', body: { emoji: '👍' } }), editParams());
    expect(res.status).toBe(401);
  });

  it('403 "Kein Zugriff" when there is no participant row', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue(null);
    const res = await addReaction(react('👍'), editParams());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'Kein Zugriff' });
  });

  it('403 "Kein Zugriff" for an ex-member (leftAt set) — Archiv darf nicht reagieren', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: new Date() });
    const res = await addReaction(react('👍'), editParams());
    expect(res.status).toBe(403);
    expect(prismaMock.messageReaction.upsert).not.toHaveBeenCalled();
  });

  it('404 when message missing or in another conversation (IDOR)', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: null });
    prismaMock.message.findUnique.mockResolvedValue({
      conversationId: 'conv-fremd', isDeleted: false, contentType: 'e2e',
    });
    const res = await addReaction(react('👍'), editParams());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Nachricht nicht gefunden' });
  });

  it.each([
    ['deleted', { isDeleted: true, contentType: 'e2e' }],
    ['system', { isDeleted: false, contentType: 'system' }],
  ])('400 "Auf diese Nachricht kann nicht reagiert werden" (%s)', async (_l, msg) => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: null });
    prismaMock.message.findUnique.mockResolvedValue({ conversationId: CONV, ...msg });
    const res = await addReaction(react('👍'), editParams());
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Auf diese Nachricht kann nicht reagiert werden' });
  });

  it.each(['a', '1', '👍👍', 'ok 👍', '', undefined])(
    '400 emoji-Validierung lehnt %j ab',
    async (emoji) => {
      primeHappyPath();
      const res = await addReaction(react(emoji), editParams());
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'emoji muss ein einzelnes Emoji sein' });
      expect(prismaMock.messageReaction.upsert).not.toHaveBeenCalled();
    },
  );

  it('200 upsert (set/replace, KEIN Toggle) + Event an ALLE aktiven Teilnehmer INKL. Actor', async () => {
    primeHappyPath();
    const res = await addReaction(react('👍'), editParams());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { messageId: MSG, userId: ME, emoji: '👍' } });

    // Upsert auf [messageId, userId]: create ODER update {emoji} — ersetzt, togglet nie.
    expect(prismaMock.messageReaction.upsert.mock.calls[0][0]).toEqual({
      where: { messageId_userId: { messageId: MSG, userId: ME } },
      create: { messageId: MSG, userId: ME, emoji: '👍' },
      update: { emoji: '👍' },
    });

    const payload = { messageId: MSG, conversationId: CONV, userId: ME, emoji: '👍' };
    for (const uid of [ME, OTHER, THIRD]) {
      expect(io.emittedTo(`user:${uid}`)).toContainEqual({
        room: `user:${uid}`, event: 'message:reaction-added', payload,
      });
    }
    // Nur aktive Teilnehmer werden geladen (leftAt null).
    expect(prismaMock.conversationParticipant.findMany.mock.calls[0][0].where).toEqual({
      conversationId: CONV, leftAt: null,
    });
    // Kein Push für Reaktionen.
    expect(sendPushMock).not.toHaveBeenCalled();
  });

  it('ZWJ-/Modifier-Emojis (👍🏽, ❤️, 🇩🇪) passieren die Validierung end-to-end', async () => {
    for (const emoji of ['👍🏽', '❤️', '🇩🇪']) {
      primeHappyPath();
      const res = await addReaction(react(emoji), editParams());
      expect(res.status).toBe(200);
      expect((await res.json()).data.emoji).toBe(emoji);
    }
  });
});

// ===========================================================================
// DELETE .../reactions
// ===========================================================================
describe('DELETE .../reactions', () => {
  let io: IoSpy;
  beforeEach(() => { io = installIoSpy(); });
  afterEach(() => io.restore());

  const url = `${editUrl}/reactions`;
  const delReq = () => authedRequest(url, ME, { method: 'DELETE' });

  it('403/404 guards identisch zu POST', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue(null);
    expect((await removeReaction(delReq(), editParams())).status).toBe(403);

    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: null });
    prismaMock.message.findUnique.mockResolvedValue(null);
    expect((await removeReaction(delReq(), editParams())).status).toBe(404);
  });

  it('entfernt die eigene Reaction (deleteMany [messageId,userId]) + Event an alle Aktiven inkl. Actor', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: null });
    prismaMock.message.findUnique.mockResolvedValue({
      conversationId: CONV, isDeleted: false, contentType: 'e2e',
    });
    prismaMock.messageReaction.deleteMany.mockResolvedValue({ count: 1 });
    prismaMock.conversationParticipant.findMany.mockResolvedValue([{ userId: ME }, { userId: OTHER }]);

    const res = await removeReaction(delReq(), editParams());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });

    expect(prismaMock.messageReaction.deleteMany.mock.calls[0][0]).toEqual({
      where: { messageId: MSG, userId: ME },
    });
    const payload = { messageId: MSG, conversationId: CONV, userId: ME };
    for (const uid of [ME, OTHER]) {
      expect(io.emittedTo(`user:${uid}`)).toContainEqual({
        room: `user:${uid}`, event: 'message:reaction-removed', payload,
      });
    }
  });

  it('idempotent: count=0 → trotzdem 200 success, aber KEIN Event', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: null });
    prismaMock.message.findUnique.mockResolvedValue({
      conversationId: CONV, isDeleted: false, contentType: 'e2e',
    });
    prismaMock.messageReaction.deleteMany.mockResolvedValue({ count: 0 });

    const res = await removeReaction(delReq(), editParams());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });
    expect(io.emitted).toHaveLength(0);
  });
});

// ===========================================================================
// GET .../messages — additive Felder editedAt + reactions (Spec §1)
// ===========================================================================
describe('GET .../messages (editedAt + reactions additiv)', () => {
  it('selektiert editedAt + reactions (createdAt asc) und reicht sie durch', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ leftAt: null });
    const editedAt = new Date('2026-07-10T10:00:00Z');
    prismaMock.message.findMany.mockResolvedValue([
      {
        id: MSG, conversationId: CONV, senderId: ME, type: 'TEXT', content: null,
        contentType: 'e2e', senderKeyId: null, mediaUrl: null, mediaThumbnail: null,
        mediaMimeType: null, mediaSize: null, mediaFileName: null, mediaWidth: null,
        mediaHeight: null, mediaDuration: null, replyToId: null,
        isEdited: true, editedAt, isDeleted: false, createdAt: new Date('2026-07-10T09:59:00Z'),
        reactions: [{ userId: OTHER, emoji: '❤️' }, { userId: ME, emoji: '👍' }],
        receipts: [],
        recipients: [{ content: 'ct', encMediaKey: null, x3dhHeader: null, senderIdentityKey: null }],
        media: [],
      },
    ]);

    const res = await getMessages(
      authedRequest(`/api/conversations/${CONV}/messages`, ME),
      params({ id: CONV }),
    );
    expect(res.status).toBe(200);
    const msg = (await res.json()).data[0];
    expect(msg.editedAt).toBe(editedAt.toISOString());
    expect(msg.isEdited).toBe(true);
    expect(msg.reactions).toEqual([
      { userId: OTHER, emoji: '❤️' },
      { userId: ME, emoji: '👍' },
    ]);

    // Select enthält die neuen Felder; reactions roh sortiert createdAt asc.
    const select = prismaMock.message.findMany.mock.calls[0][0].select;
    expect(select.editedAt).toBe(true);
    expect(select.reactions).toEqual({
      select: { userId: true, emoji: true },
      orderBy: { createdAt: 'asc' },
    });
  });
});

// ===========================================================================
// POST /api/conversations/[id]/hide — DIRECT-Erweiterung (F1, Spec §2.1)
// ===========================================================================
describe('POST .../hide (DIRECT)', () => {
  let io: IoSpy;
  beforeEach(() => { io = installIoSpy(); });
  afterEach(() => io.restore());

  const reqHide = () => authedRequest(`/api/conversations/${CONV}/hide`, ME, { method: 'POST' });

  it('DIRECT: hide ist OHNE leave erlaubt (leftAt null) — setzt nur hiddenAt', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: null });
    prismaMock.conversation.findUnique.mockResolvedValue({ type: 'DIRECT' });
    prismaMock.conversationParticipant.update.mockResolvedValue({});
    prismaMock.conversationParticipant.count.mockResolvedValue(1); // der andere ist nicht hidden

    const res = await hideConversation(reqHide(), params({ id: CONV }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true } });

    const upd = prismaMock.conversationParticipant.update.mock.calls[0][0];
    expect(upd.where).toEqual({ id: 'p1' });
    expect(upd.data.hiddenAt).toBeInstanceOf(Date);
    expect(upd.data).not.toHaveProperty('leftAt'); // leftAt bleibt null

    // DIRECT-Kaskaden-Check zählt NUR hiddenAt (leftAt irrelevant).
    expect(prismaMock.conversationParticipant.count.mock.calls[0][0].where).toEqual({
      conversationId: CONV, hiddenAt: null,
    });
    expect(prismaMock.conversation.delete).not.toHaveBeenCalled();
  });

  it('DIRECT-Kaskade: alle Rows hidden → conversation.delete + group:deleted an den Actor + deleted:true', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: null });
    prismaMock.conversation.findUnique.mockResolvedValue({ type: 'DIRECT' });
    prismaMock.conversationParticipant.update.mockResolvedValue({});
    prismaMock.conversationParticipant.count.mockResolvedValue(0); // beide hidden
    prismaMock.conversation.delete.mockResolvedValue({});

    const res = await hideConversation(reqHide(), params({ id: CONV }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true, deleted: true } });
    expect(prismaMock.conversation.delete.mock.calls[0][0]).toEqual({ where: { id: CONV } });
    expect(io.emittedTo(`user:${ME}`)).toContainEqual({
      room: `user:${ME}`, event: 'group:deleted', payload: { conversationId: CONV },
    });
  });

  it('Doppel-Race: zweiter delete wirft P2025 → trotzdem 200 deleted:true, KEIN doppeltes group:deleted', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: null });
    prismaMock.conversation.findUnique.mockResolvedValue({ type: 'DIRECT' });
    prismaMock.conversationParticipant.update.mockResolvedValue({});
    prismaMock.conversationParticipant.count.mockResolvedValue(0);
    // Der Gewinner des Races hat die Conversation bereits gelöscht → Prisma P2025.
    prismaMock.conversation.delete.mockRejectedValue(
      Object.assign(new Error('Record to delete does not exist.'), { code: 'P2025' }),
    );

    const res = await hideConversation(reqHide(), params({ id: CONV }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { success: true, deleted: true } });
    // Event hat schon der Gewinner emittiert — der Verlierer schweigt.
    expect(io.emittedTo(`user:${ME}`)).toHaveLength(0);
  });

  it('andere delete-Fehler bleiben 500 (P2025-Catch maskiert nichts anderes)', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: null });
    prismaMock.conversation.findUnique.mockResolvedValue({ type: 'DIRECT' });
    prismaMock.conversationParticipant.update.mockResolvedValue({});
    prismaMock.conversationParticipant.count.mockResolvedValue(0);
    prismaMock.conversation.delete.mockRejectedValue(new Error('db down'));

    const res = await hideConversation(reqHide(), params({ id: CONV }));
    expect(res.status).toBe(500);
  });

  it('GROUP-Pfad unverändert: aktives Mitglied → 400 "Verlasse die Gruppe zuerst"', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: null });
    prismaMock.conversation.findUnique.mockResolvedValue({ type: 'GROUP' });
    const res = await hideConversation(reqHide(), params({ id: CONV }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Verlasse die Gruppe zuerst' });
    expect(prismaMock.conversationParticipant.update).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// Auto-Unhide (Spec §2.2)
// ===========================================================================
describe('Auto-Unhide', () => {
  let io: IoSpy;
  beforeEach(() => { io = installIoSpy(); });
  afterEach(() => io.restore());

  it('Messages-POST: setzt hiddenAt=null für alle Rows mit leftAt=null (GROUP-safe)', async () => {
    prismaMock.conversationParticipant.findUnique.mockResolvedValue({ id: 'p1', leftAt: null });
    prismaMock.message.create.mockResolvedValue({
      id: MSG, conversationId: CONV, senderId: ME, type: 'TEXT',
      createdAt: new Date(), isEdited: false, isDeleted: false,
    });
    prismaMock.messageRecipient.createMany.mockResolvedValue({});
    prismaMock.conversation.update.mockResolvedValue({});
    prismaMock.conversationParticipant.updateMany.mockResolvedValue({ count: 1 });
    prismaMock.conversationParticipant.findMany.mockResolvedValue([{ userId: OTHER }]);
    prismaMock.messageReceipt.createMany.mockResolvedValue({});
    prismaMock.messageMedia.findMany.mockResolvedValue([]);
    prismaMock.user.findUnique.mockResolvedValue({ name: 'Me' });
    prismaMock.message.findUnique.mockResolvedValue({ id: MSG, receipts: [], media: [] });

    const res = await sendMessage(
      authedRequest(`/api/conversations/${CONV}/messages`, ME, {
        method: 'POST',
        body: { recipients: [{ userId: ME, content: 'ct-me' }, { userId: OTHER, content: 'ct-o' }] },
      }),
      params({ id: CONV }),
    );
    expect(res.status).toBe(200);

    // Auto-Unhide-updateMany: ALLE aktiven Rows (leftAt null), auch der Sender.
    const unhideCall = prismaMock.conversationParticipant.updateMany.mock.calls.find(
      (c: any[]) => c[0]?.data?.hiddenAt === null,
    );
    expect(unhideCall).toBeDefined();
    expect(unhideCall![0].where).toEqual({
      conversationId: CONV, leftAt: null, hiddenAt: { not: null },
    });
  });

  it('Conversations-POST (existing DIRECT): unhided NUR die Row des Anfragenden', async () => {
    prismaMock.conversation.findFirst.mockResolvedValue({
      id: CONV, type: 'DIRECT',
      participants: [
        { user: { id: ME, name: 'Me', avatarUrl: null, isOnline: true } },
        { user: { id: OTHER, name: 'Other', avatarUrl: null, isOnline: false } },
      ],
    });
    prismaMock.conversationParticipant.updateMany.mockResolvedValue({ count: 1 });

    const res = await createDirect(
      authedRequest('/api/conversations', ME, { method: 'POST', body: { participantId: OTHER } }),
    );
    expect(res.status).toBe(200);
    expect(prismaMock.conversationParticipant.updateMany.mock.calls[0][0]).toEqual({
      where: { conversationId: CONV, userId: ME, hiddenAt: { not: null } },
      data: { hiddenAt: null },
    });
    expect(prismaMock.conversation.create).not.toHaveBeenCalled();
  });
});
