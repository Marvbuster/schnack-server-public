import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConversationDTO, MessageDTO } from "../api/types";

// Netzwerk + Socket + Crypto mocken — der Store-Logik-Test bleibt deterministisch.
const emit = vi.fn();
vi.mock("../socket/socketClient", () => ({
  emit: (...a: unknown[]) => emit(...a),
  on: () => () => {},
  connectSocket: () => ({}),
  disconnectSocket: () => {},
  isConnected: () => false,
}));

const listConversations = vi.fn();
const fetchMessages = vi.fn();
const sendMessage = vi.fn();
vi.mock("../api/conversations", () => ({
  listConversations: () => listConversations(),
  fetchMessages: (...a: unknown[]) => fetchMessages(...a),
  sendMessage: (...a: unknown[]) => sendMessage(...a),
}));

const encryptForRecipients = vi.fn();
const decryptMessage = vi.fn();
vi.mock("../crypto/messages", () => ({
  encryptForRecipients: (...a: unknown[]) => encryptForRecipients(...a),
  decryptMessage: (...a: unknown[]) => decryptMessage(...a),
  DECRYPT_FALLBACK: "[Nachricht konnte nicht entschlüsselt werden]",
}));

import { useChatStore } from "./chatStore";
import { useAuthStore } from "./authStore";

function conv(id: string, over: Partial<ConversationDTO> = {}): ConversationDTO {
  return {
    id,
    type: "DIRECT",
    name: null,
    avatarUrl: null,
    lastMessageAt: null,
    lastMessagePreview: null,
    unreadCount: 0,
    participants: [
      { id: "me", name: "Ich", avatarUrl: null },
      { id: "other", name: "Andere", avatarUrl: null },
    ],
    createdAt: "2026-01-01T00:00:00.000Z",
    ...over,
  };
}

function incoming(id: string, conversationId: string): MessageDTO {
  return {
    id,
    conversationId,
    senderId: "other",
    type: "TEXT",
    content: "cipher",
    contentType: "e2e",
    senderIdentityKey: "pub",
    encMediaKey: null,
    createdAt: "2026-02-01T12:00:00.000Z",
  };
}

beforeEach(() => {
  emit.mockReset();
  listConversations.mockReset();
  fetchMessages.mockReset();
  sendMessage.mockReset();
  encryptForRecipients.mockReset();
  decryptMessage.mockReset();
  useChatStore.getState().reset();
  useAuthStore.setState({ user: { id: "me", email: "me@x.de", name: "Ich", avatarUrl: null }, identityPriv: new Uint8Array(32) });
  decryptMessage.mockResolvedValue("hallo");
});

describe("onIncoming — Unread", () => {
  it("erhöht unread bei fremder Nachricht in inaktivem Chat + emittet delivered", async () => {
    useChatStore.setState({ conversations: [conv("c1")], activeId: null });
    await useChatStore.getState().onIncoming(incoming("m1", "c1"));
    expect(useChatStore.getState().conversations.find((c) => c.id === "c1")?.unreadCount).toBe(1);
    expect(emit).toHaveBeenCalledWith("message:delivered", { messageId: "m1", conversationId: "c1" });
  });

  it("hält unread bei 0 im aktiven Chat und emittet read", async () => {
    useChatStore.setState({ conversations: [conv("c1")], activeId: "c1" });
    await useChatStore.getState().onIncoming(incoming("m2", "c1"));
    expect(useChatStore.getState().conversations.find((c) => c.id === "c1")?.unreadCount).toBe(0);
    expect(emit).toHaveBeenCalledWith("message:read", { conversationId: "c1" });
  });

  it("ignoriert eigenes Echo (senderId === me)", async () => {
    useChatStore.setState({ conversations: [conv("c1")], activeId: null });
    const mine = { ...incoming("m3", "c1"), senderId: "me" };
    await useChatStore.getState().onIncoming(mine);
    expect(useChatStore.getState().conversations.find((c) => c.id === "c1")?.unreadCount).toBe(0);
  });
});

describe("sendText — optimistisch + Payload-Feldnamen", () => {
  it("verschlüsselt inkl. SELF und postet exakten Body, dann Reconcile", async () => {
    useChatStore.setState({ conversations: [conv("c1")], activeId: "c1" });
    encryptForRecipients.mockResolvedValue([
      { userId: "me", content: "cme", senderIdentityKey: "mypub" },
      { userId: "other", content: "coth", senderIdentityKey: "mypub" },
    ]);
    sendMessage.mockResolvedValue({
      id: "real-1",
      conversationId: "c1",
      senderId: "me",
      type: "TEXT",
      content: "cme",
      contentType: "e2e",
      senderIdentityKey: "mypub",
      encMediaKey: null,
      createdAt: "2026-02-01T12:05:00.000Z",
      receipts: [],
    });

    await useChatStore.getState().sendText("c1", "  hallo  ");

    // participantIds ∪ self
    expect(encryptForRecipients).toHaveBeenCalledWith("hallo", ["me", "other", "me"], expect.any(Uint8Array));

    const [convId, body] = sendMessage.mock.calls[0]!;
    expect(convId).toBe("c1");
    expect(body.type).toBe("TEXT");
    expect(body.contentType).toBe("e2e");
    expect(typeof body.tempId).toBe("string");
    expect(body.recipients).toHaveLength(2);
    expect(Object.keys(body.recipients[0]).sort()).toEqual(["content", "senderIdentityKey", "userId"]);

    // Reconcile: optimistische Zeile trägt jetzt die reale ID, nicht mehr pending.
    const msgs = useChatStore.getState().messages["c1"]!;
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.id).toBe("real-1");
    expect(msgs[0]!.pending).toBeFalsy();
    expect(msgs[0]!.isMine).toBe(true);
  });

  it("markiert Nachricht als failed bei Sende-Fehler", async () => {
    useChatStore.setState({ conversations: [conv("c1")], activeId: "c1" });
    encryptForRecipients.mockResolvedValue([{ userId: "me", content: "c", senderIdentityKey: "p" }]);
    sendMessage.mockRejectedValue(new Error("500"));
    await useChatStore.getState().sendText("c1", "ups");
    const msgs = useChatStore.getState().messages["c1"]!;
    expect(msgs[0]!.failed).toBe(true);
    expect(msgs[0]!.pending).toBeFalsy();
  });
});
