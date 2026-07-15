// chatList (EN) — satisfies erzwingt Key-Parität mit DE.
import type { ChatListMessages } from "../de/chatList";

export const chatList = {
  loading: "Loading chats…",
  empty: "No chats yet.",
  preview_locked: "🔒 Message",
} satisfies ChatListMessages;
