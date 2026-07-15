// chatList (FR) — satisfies erzwingt Key-Parität mit DE. „Chat"→„Discussion" (chat=Katze, §3). Register tu.
import type { ChatListMessages } from "../de/chatList";

export const chatList = {
  loading: "Chargement des discussions…",
  empty: "Pas encore de discussions.",
  preview_locked: "🔒 Message",
} satisfies ChatListMessages;
