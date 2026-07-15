// conversation (EN) — satisfies erzwingt Key-Parität mit DE.
import type { ConversationMessages } from "../de/conversation";

export const conversation = {
  empty: "Select a chat.",
  not_found: "Chat not found.",
  header_online: "online",
  "members.one": "{count} member",
  "members.other": "{count} members",
  "typing.one": "{name} is typing…",
  "typing.other": "Several people are typing…",
  typing_someone: "Someone",
  load_older: "Load older messages",
  not_sent: "Not sent",
  decrypt_failed: "🔒 Message can't be decrypted",
} satisfies ConversationMessages;
