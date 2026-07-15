// Verdrahtet die Socket.io-Events (§5.8) mit chat-/presence-/liveLocationStore.
// EINMAL registrieren (Handler-Registry überlebt Reconnects). Rückgabe = Teardown.
import type { MessageDTO } from "../api/types";
import { decryptMessage } from "../crypto/messages";
import { useAuthStore } from "../store/authStore";
import { parseLocationTick } from "../store/chatHelpers";
import { useChatStore } from "../store/chatStore";
import { useLiveLocationStore } from "../store/liveLocationStore";
import { usePresenceStore } from "../store/presenceStore";
import { on } from "./socketClient";

export function registerSocketEvents(): () => void {
  const chat = () => useChatStore.getState();
  const presence = () => usePresenceStore.getState();

  const offs = [
    on("message:new", (p) => {
      void chat().onIncoming(p as MessageDTO);
    }),
    on("message:sent", (p) => {
      const { tempId, messageId, createdAt } = p as {
        tempId: string;
        messageId: string;
        createdAt: string;
      };
      if (tempId && messageId) chat().onSent({ tempId, messageId, createdAt });
    }),
    on("message:delivered-ack", (p) => {
      const d = p as {
        messageId: string;
        conversationId: string;
        userId: string;
        deliveredAt: string;
      };
      chat().onDeliveredAck(d);
    }),
    on("message:read-ack", (p) => {
      const d = p as { conversationId: string; userId: string; readAt: string };
      chat().onReadAck(d);
    }),
    on("typing:update", (p) => {
      const d = p as { conversationId: string; userId: string; isTyping: boolean };
      presence().setTyping(d.conversationId, d.userId, d.isTyping);
    }),
    on("user:online", (p) => {
      const d = p as { userId: string };
      presence().setOnline(d.userId, true);
    }),
    on("user:offline", (p) => {
      const d = p as { userId: string };
      presence().setOnline(d.userId, false);
    }),
    // Live-Standort-Tick (location-sharing.md §3.3): payload = per-Recipient-E2E-Blob —
    // gleiche Session-Key-Ableitung wie jede Nachricht (Sender-Bundle, Refetch-on-Fail).
    // Decrypt-/Parse-Fehler → Tick ignorieren; stopped friert höchstens Bestehendes ein.
    on("location:live", (p) => {
      const d = p as {
        conversationId?: string;
        messageId?: string;
        fromUserId?: string;
        payload?: string;
        stopped?: boolean;
      };
      if (typeof d?.messageId !== "string" || typeof d.fromUserId !== "string") return;
      const { messageId, fromUserId, payload } = d;
      const stopped = d.stopped === true;
      void (async () => {
        const priv = useAuthStore.getState().identityPriv;
        let tick = null;
        if (priv && typeof payload === "string" && payload) {
          const pt = await decryptMessage(
            { content: payload, senderIdentityKey: null, senderId: fromUserId },
            priv,
          ).catch(() => null);
          tick = parseLocationTick(pt);
        }
        useLiveLocationStore.getState().applyTick(messageId, fromUserId, tick, stopped);
      })();
    }),
  ];

  return () => {
    for (const off of offs) off();
  };
}
