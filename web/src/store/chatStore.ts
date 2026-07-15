// Chat-Store (Zustand): Konversationen (MRU), entschlüsselte Nachrichten je Chat
// (No-Clobber-Cache), Pagination, optimistisches Senden, Socket-getriebene Mutatoren.
import { create } from "zustand";
import { fetchMessages, listConversations, sendMessage } from "../api/conversations";
import { uploadEncryptedImage, uploadEncryptedVideo } from "../api/mediaUpload";
import type { ConversationDTO, MessageDTO, ReceiptDTO } from "../api/types";
import {
  decryptMessage,
  encryptForRecipients,
  encryptForRecipientsWithMedia,
  generateMediaKey,
} from "../crypto/messages";
import { sealWire } from "../crypto/wire";
import { prepareMedia } from "../media/prepare";
import { emit } from "../socket/socketClient";
import {
  applyReceipt,
  buildLocationSendRequest,
  buildMediaSendRequest,
  buildSendRequest,
  type ChatMessage,
  hasMediaContent,
  type LocationContent,
  locationJSON,
  mergeMessages,
  normalizeMedia,
  parseCallLog,
  parseLocation,
  sortMru,
} from "./chatHelpers";
import { useAuthStore } from "./authStore";

const PAGE = 50;

interface Pagination {
  hasMore: boolean;
  nextCursor: string | null; // älteste Nachricht der zuletzt geladenen Seite
  loading: boolean;
  loaded: boolean;
}

interface ChatState {
  conversations: ConversationDTO[];
  activeId: string | null;
  messages: Record<string, ChatMessage[]>;
  pagination: Record<string, Pagination>;
  // Entschlüsselte Vorschau der letzten Nachricht je Chat (Chatliste) — beim Laden im
  // Hintergrund befüllt, damit nicht überall „🔒" steht, bis man den Chat öffnet.
  previews: Record<string, string>;
  loadingList: boolean;

  loadConversations: () => Promise<void>;
  openConversation: (id: string) => Promise<void>;
  closeConversation: () => void;
  loadMore: (id: string) => Promise<void>;
  sendText: (id: string, text: string) => Promise<void>;
  sendMedia: (id: string, file: File) => Promise<void>;
  // Standort (specs/location-sharing.md §2): E2E wie sendText, contentType "location".
  // Rückgabe = bestätigte Server-Message (Live-Share braucht die messageId) oder null.
  sendLocation: (id: string, loc: LocationContent) => Promise<MessageDTO | null>;
  markConversationRead: (id: string) => void;

  // Socket-getrieben
  onIncoming: (dto: MessageDTO) => Promise<void>;
  onSent: (p: { tempId: string; messageId: string; createdAt: string }) => void;
  onDeliveredAck: (p: {
    messageId: string;
    conversationId: string;
    userId: string;
    deliveredAt: string;
  }) => void;
  onReadAck: (p: { conversationId: string; userId: string; readAt: string }) => void;

  reset: () => void;
}

function currentAuth(): { myId: string; priv: Uint8Array | null } {
  const { user, identityPriv } = useAuthStore.getState();
  return { myId: user?.id ?? "", priv: identityPriv };
}

async function toChat(dto: MessageDTO, myId: string, priv: Uint8Array): Promise<ChatMessage> {
  const media = hasMediaContent(dto);
  // Sprach-neutraler Sentinel im Cache (kein lokalisierter String) — Lokalisierung beim Rendern.
  let body: ChatMessage["body"];
  if (dto.contentType === "system") {
    // Server-generierte System-Message: Klartext, KEIN E2E (specs/video-calls.md §15.1).
    // Call-Log (kind=="call") → Call-Bubble; sonst generisches zentriertes System-Rendering.
    const info = parseCallLog(dto.content);
    body = info ? { kind: "call", info } : { kind: "system", text: dto.content ?? "" };
  } else if (dto.type === "TEXT" && dto.contentType === "location") {
    // Standort (location-sharing.md §2): entschlüsselter Body parst als Location-JSON →
    // Karten-Bubble; sonst defensiv normales Text-Rendering (contained, kein Crash).
    const pt = await decryptMessage(dto, priv);
    const loc = pt === null ? null : parseLocation(pt);
    body = loc
      ? { kind: "location", loc }
      : pt === null
        ? { kind: "decrypt_failed" }
        : { kind: "text", text: pt };
  } else if (dto.type === "TEXT") {
    const pt = await decryptMessage(dto, priv);
    body = pt === null ? { kind: "decrypt_failed" } : { kind: "text", text: pt };
  } else {
    // Media: Caption optional; fehlende/leere/fehlgeschlagene Caption → Media-Typ-Platzhalter.
    const caption = dto.content ? await decryptMessage(dto, priv) : null;
    body = caption ? { kind: "text", text: caption } : { kind: "media", mediaType: dto.type };
  }
  return {
    id: dto.id,
    conversationId: dto.conversationId,
    senderId: dto.senderId,
    type: dto.type,
    body,
    createdAt: dto.createdAt,
    senderIdentityKey: dto.senderIdentityKey,
    encMediaKey: dto.encMediaKey,
    hasMedia: media,
    media: normalizeMedia(dto),
    receipts: dto.receipts ?? [],
    isMine: dto.senderId === myId,
  };
}

export const useChatStore = create<ChatState>((set, get) => {
  /** Ersetzt eine optimistische (tempId-)Zeile durch die bestätigte Message. */
  const reconcile = (
    tempId: string,
    patch: { id: string; createdAt?: string; receipts?: ReceiptDTO[] },
  ): void => {
    set((s) => {
      const messages = { ...s.messages };
      for (const cid of Object.keys(messages)) {
        const arr = messages[cid];
        if (!arr) continue;
        const idx = arr.findIndex((m) => m.tempId === tempId);
        if (idx < 0) continue;
        const old = arr[idx]!;
        const updated: ChatMessage = {
          ...old,
          id: patch.id,
          createdAt: patch.createdAt ?? old.createdAt,
          receipts: patch.receipts ?? old.receipts,
          pending: false,
          failed: false,
        };
        const next = [...arr];
        next[idx] = updated;
        messages[cid] = mergeMessages([], next);
        break;
      }
      return { messages };
    });
  };

  return {
    conversations: [],
    activeId: null,
    messages: {},
    pagination: {},
    previews: {},
    loadingList: false,

    loadConversations: async () => {
      set({ loadingList: true });
      try {
        const convs = await listConversations();
        set({ conversations: sortMru(convs), loadingList: false });
        // Vorschauen im Hintergrund entschlüsseln (nicht blockierend) — die Liste liefert
        // keinen senderIdentityKey (§5.8), also über das Sender-Bundle. Eigene letzte
        // Nachrichten (senderId == me) entschlüsseln via eigenes Bundle.
        const { priv } = currentAuth();
        if (priv) {
          void Promise.all(
            convs.map(async (c) => {
              if (!c.lastMessagePreview || !c.lastMessageSenderId) return;
              // Call-Log (Klartext-JSON, §15): kein Decrypt — die Chatliste rendert die
              // Zeile direkt aus lastMessagePreview (sprach-neutral, lokalisiert beim Rendern).
              if (parseCallLog(c.lastMessagePreview)) return;
              try {
                const text = await decryptMessage(
                  {
                    content: c.lastMessagePreview,
                    senderIdentityKey: null,
                    senderId: c.lastMessageSenderId,
                  },
                  priv,
                );
                // Nur echten Klartext als Vorschau cachen (Vorschau ist Message-Content,
                // sprach-neutral); bei Decrypt-Fehler bleibt „🔒" (Renderzeit-Lokalisierung).
                if (text) {
                  set((s) => ({ previews: { ...s.previews, [c.id]: text } }));
                }
              } catch {
                /* Vorschau bleibt „🔒" — beim Öffnen wird ohnehin entschlüsselt */
              }
            }),
          );
        }
      } catch {
        set({ loadingList: false });
      }
    },

    openConversation: async (id) => {
      const prev = get().activeId;
      if (prev && prev !== id) emit("conversation:leave", prev);
      set({ activeId: id });
      emit("conversation:join", id);
      get().markConversationRead(id);
      if (!get().pagination[id]?.loaded) {
        await get().loadMore(id);
      }
    },

    closeConversation: () => {
      const prev = get().activeId;
      if (prev) emit("conversation:leave", prev);
      set({ activeId: null });
    },

    loadMore: async (id) => {
      const pg = get().pagination[id];
      if (pg?.loading) return;
      if (pg?.loaded && !pg.hasMore) return;
      const before = pg?.nextCursor ?? undefined;
      set((s) => ({
        pagination: {
          ...s.pagination,
          [id]: {
            hasMore: pg?.hasMore ?? false,
            nextCursor: pg?.nextCursor ?? null,
            loading: true,
            loaded: pg?.loaded ?? false,
          },
        },
      }));
      try {
        const { priv, myId } = currentAuth();
        if (!priv) throw new Error("Identity fehlt");
        const page = await fetchMessages(id, before, PAGE);
        const chat = await Promise.all(page.data.map((m) => toChat(m, myId, priv)));
        set((s) => ({
          messages: { ...s.messages, [id]: mergeMessages(s.messages[id] ?? [], chat) },
          pagination: {
            ...s.pagination,
            [id]: {
              hasMore: page.pagination.hasMore,
              nextCursor: page.pagination.nextCursor,
              loading: false,
              loaded: true,
            },
          },
        }));
      } catch {
        set((s) => ({
          pagination: {
            ...s.pagination,
            [id]: {
              hasMore: s.pagination[id]?.hasMore ?? false,
              nextCursor: s.pagination[id]?.nextCursor ?? null,
              loading: false,
              loaded: true,
            },
          },
        }));
      }
    },

    sendText: async (id, text) => {
      const body = text.trim();
      if (!body) return;
      const { priv, myId } = currentAuth();
      if (!priv || !myId) return;
      const conv = get().conversations.find((c) => c.id === id);
      const participantIds = conv ? conv.participants.map((p) => p.id) : [];
      const tempId =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `temp-${Date.now()}-${Math.random()}`;
      const nowIso = new Date().toISOString();

      const optimistic: ChatMessage = {
        id: tempId,
        tempId,
        conversationId: id,
        senderId: myId,
        type: "TEXT",
        body: { kind: "text", text: body },
        createdAt: nowIso,
        senderIdentityKey: null,
        encMediaKey: null,
        hasMedia: false,
        media: [],
        receipts: [],
        isMine: true,
        pending: true,
      };
      set((s) => ({
        messages: { ...s.messages, [id]: mergeMessages(s.messages[id] ?? [], [optimistic]) },
        conversations: sortMru(
          s.conversations.map((c) => (c.id === id ? { ...c, lastMessageAt: nowIso } : c)),
        ),
      }));

      try {
        // Teilnehmer INKLUSIVE SELF — encryptForRecipients dedupt.
        const recipients = await encryptForRecipients(body, [...participantIds, myId], priv);
        const req = buildSendRequest(tempId, recipients);
        const saved = await sendMessage(id, req);
        reconcile(tempId, {
          id: saved.id,
          createdAt: saved.createdAt,
          receipts: saved.receipts ?? [],
        });
      } catch {
        set((s) => ({
          messages: {
            ...s.messages,
            [id]: (s.messages[id] ?? []).map((m) =>
              m.tempId === tempId ? { ...m, pending: false, failed: true } : m,
            ),
          },
        }));
      }
    },

    sendLocation: async (id, loc) => {
      // Muster iOS ChatLocationService.sendLocationMessage: EXAKT der Text-Send-Pfad,
      // nur contentType "location". KEIN Klartext-Fallback — schlägt die Verschlüsselung
      // fehl, wird NICHT gesendet (Koordinaten verlassen den Client nie unverschlüsselt).
      const { priv, myId } = currentAuth();
      if (!priv || !myId) return null;
      const conv = get().conversations.find((c) => c.id === id);
      const participantIds = conv ? conv.participants.map((p) => p.id) : [];
      const tempId =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `temp-${Date.now()}-${Math.random()}`;
      const nowIso = new Date().toISOString();

      const optimistic: ChatMessage = {
        id: tempId,
        tempId,
        conversationId: id,
        senderId: myId,
        type: "TEXT",
        body: { kind: "location", loc },
        createdAt: nowIso,
        senderIdentityKey: null,
        encMediaKey: null,
        hasMedia: false,
        media: [],
        receipts: [],
        isMine: true,
        pending: true,
      };
      set((s) => ({
        messages: { ...s.messages, [id]: mergeMessages(s.messages[id] ?? [], [optimistic]) },
        conversations: sortMru(
          s.conversations.map((c) => (c.id === id ? { ...c, lastMessageAt: nowIso } : c)),
        ),
      }));

      try {
        const recipients = await encryptForRecipients(
          locationJSON(loc),
          [...participantIds, myId],
          priv,
        );
        const req = buildLocationSendRequest(tempId, recipients);
        const saved = await sendMessage(id, req);
        reconcile(tempId, {
          id: saved.id,
          createdAt: saved.createdAt,
          receipts: saved.receipts ?? [],
        });
        return saved;
      } catch {
        set((s) => ({
          messages: {
            ...s.messages,
            [id]: (s.messages[id] ?? []).map((m) =>
              m.tempId === tempId ? { ...m, pending: false, failed: true } : m,
            ),
          },
        }));
        return null;
      }
    },

    sendMedia: async (id, file) => {
      const { priv, myId } = currentAuth();
      if (!priv || !myId) return;
      const conv = get().conversations.find((c) => c.id === id);
      const participantIds = conv ? conv.participants.map((p) => p.id) : [];
      const tempId =
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `temp-${Date.now()}-${Math.random()}`;
      const nowIso = new Date().toISOString();

      let prepared;
      try {
        prepared = await prepareMedia(file);
      } catch {
        return; // nicht unterstützter Typ / Lesefehler — kein Bubble
      }
      const kind = prepared.kind; // "IMAGE" | "VIDEO"

      // Optimistische Bubble mit lokalem Preview (kein Re-Download nach dem Senden).
      const optimistic: ChatMessage = {
        id: tempId,
        tempId,
        conversationId: id,
        senderId: myId,
        type: kind,
        body: { kind: "media", mediaType: kind },
        createdAt: nowIso,
        senderIdentityKey: null,
        encMediaKey: null,
        hasMedia: true,
        media: [
          {
            id: tempId,
            imageId: tempId,
            width: prepared.width,
            height: prepared.height,
            size: null,
            mimeType: prepared.originalMime,
            position: 0,
          },
        ],
        receipts: [],
        isMine: true,
        pending: true,
        localPreviewUrl: prepared.previewUrl,
      };
      set((s) => ({
        messages: { ...s.messages, [id]: mergeMessages(s.messages[id] ?? [], [optimistic]) },
        conversations: sortMru(
          s.conversations.map((c) => (c.id === id ? { ...c, lastMessageAt: nowIso } : c)),
        ),
      }));

      try {
        // 1. mediaKey erzeugen, Original + Thumbnail verschlüsseln (roh nonce||ct||tag).
        const mediaKey = generateMediaKey();
        const [encOriginal, encThumb] = await Promise.all([
          sealWire(prepared.original, mediaKey),
          sealWire(prepared.thumb, mediaKey),
        ]);

        // 2. Verschlüsselt hochladen → imageId.
        const up =
          kind === "IMAGE"
            ? await uploadEncryptedImage(id, encOriginal, encThumb, prepared.width, prepared.height)
            : await uploadEncryptedVideo(
                id,
                encOriginal,
                encThumb,
                prepared.originalMime,
                prepared.width,
                prepared.height,
                prepared.duration ?? 0,
              );

        // 3. Caption (leer) + mediaKey pro Empfänger INKLUSIVE SELF wrappen.
        const recipients = await encryptForRecipientsWithMedia("", [...participantIds, myId], priv, mediaKey);
        const req = buildMediaSendRequest(tempId, kind, recipients, {
          imageId: up.imageId,
          mimeType: prepared.originalMime,
          width: prepared.width,
          height: prepared.height,
          duration: prepared.duration,
        });
        const saved = await sendMessage(id, req);

        // Reconcile: echte id/imageId setzen, lokalen Preview behalten (kein Re-Download).
        set((s) => {
          const arr = s.messages[id];
          if (!arr) return {};
          return {
            messages: {
              ...s.messages,
              [id]: arr.map((m) =>
                m.tempId === tempId
                  ? {
                      ...m,
                      id: saved.id,
                      createdAt: saved.createdAt ?? m.createdAt,
                      receipts: saved.receipts ?? [],
                      senderIdentityKey: saved.senderIdentityKey ?? m.senderIdentityKey,
                      encMediaKey: saved.encMediaKey ?? m.encMediaKey,
                      media: [{ ...m.media[0]!, imageId: up.imageId }],
                      pending: false,
                    }
                  : m,
              ),
            },
          };
        });
      } catch {
        set((s) => ({
          messages: {
            ...s.messages,
            [id]: (s.messages[id] ?? []).map((m) =>
              m.tempId === tempId ? { ...m, pending: false, failed: true } : m,
            ),
          },
        }));
      }
    },

    markConversationRead: (id) => {
      emit("message:read", { conversationId: id });
      set((s) => ({
        conversations: s.conversations.map((c) =>
          c.id === id ? { ...c, unreadCount: 0 } : c,
        ),
      }));
    },

    onIncoming: async (dto) => {
      const { priv, myId } = currentAuth();
      if (!priv) return;
      // System-Messages (z. B. Call-Logs, §15) haben senderId = callerId und KEIN onSent-Echo —
      // sie werden auch dann verarbeitet, wenn der Betrachter selbst der „Sender" (Caller) ist.
      const isSystem = dto.contentType === "system";
      if (dto.senderId === myId && !isSystem) return; // eigenes Echo — kommt via onSent
      const cid = dto.conversationId;
      const known = get().conversations.some((c) => c.id === cid);
      const chat = await toChat(dto, myId, priv);
      const active = get().activeId;
      set((s) => {
        const loaded = s.pagination[cid]?.loaded;
        const messages = loaded
          ? { ...s.messages, [cid]: mergeMessages(s.messages[cid] ?? [], [chat]) }
          : s.messages;
        const conversations = sortMru(
          s.conversations.map((c) =>
            c.id === cid
              ? {
                  ...c,
                  lastMessageAt: dto.createdAt,
                  // System-/Call-Logs badgen NICHT (§15.2: keine Receipts, kein unreadCount).
                  unreadCount:
                    cid === active ? 0 : isSystem ? c.unreadCount : c.unreadCount + 1,
                }
              : c,
          ),
        );
        return { messages, conversations };
      });
      if (!isSystem) {
        // Call-Logs haben keine MessageReceipt-Rows — delivered/read wären ins Leere (§15.2).
        emit("message:delivered", { messageId: dto.id, conversationId: cid });
        if (cid === active) emit("message:read", { conversationId: cid });
      }
      if (!known) void get().loadConversations();
    },

    onSent: (p) => reconcile(p.tempId, { id: p.messageId, createdAt: p.createdAt }),

    onDeliveredAck: (p) => {
      set((s) => {
        const arr = s.messages[p.conversationId];
        if (!arr) return {};
        return {
          messages: {
            ...s.messages,
            [p.conversationId]: arr.map((m) =>
              m.id === p.messageId
                ? { ...m, receipts: applyReceipt(m.receipts, p.userId, { deliveredAt: p.deliveredAt }) }
                : m,
            ),
          },
        };
      });
    },

    onReadAck: (p) => {
      set((s) => {
        const arr = s.messages[p.conversationId];
        if (!arr) return {};
        return {
          messages: {
            ...s.messages,
            [p.conversationId]: arr.map((m) =>
              m.isMine
                ? { ...m, receipts: applyReceipt(m.receipts, p.userId, { readAt: p.readAt }) }
                : m,
            ),
          },
        };
      });
    },

    reset: () =>
      set({ conversations: [], activeId: null, messages: {}, pagination: {}, previews: {}, loadingList: false }),
  };
});
