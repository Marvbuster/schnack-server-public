// Verdrahtet die Socket.io-Events (§5.8) mit chat-/presenceStore.
// EINMAL registrieren (Handler-Registry überlebt Reconnects). Rückgabe = Teardown.
import type { MessageDTO } from "../api/types";
import { useChatStore } from "../store/chatStore";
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
  ];

  return () => {
    for (const off of offs) off();
  };
}
