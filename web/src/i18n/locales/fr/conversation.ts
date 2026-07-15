// conversation (FR) — satisfies erzwingt Key-Parität mit DE. Register „tu".
import type { ConversationMessages } from "../de/conversation";

export const conversation = {
  empty: "Choisis une discussion.",
  not_found: "Discussion introuvable.",
  header_online: "en ligne",
  "members.one": "{count} membre",
  "members.other": "{count} membres",
  "typing.one": "{name} écrit…",
  "typing.other": "Plusieurs personnes écrivent…",
  typing_someone: "Quelqu'un",
  load_older: "Charger les anciens messages",
  not_sent: "Non envoyé",
  decrypt_failed: "🔒 Impossible de déchiffrer le message",
} satisfies ConversationMessages;
