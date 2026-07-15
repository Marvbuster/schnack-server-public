// chatList — Chatliste/Sidebar (Vollextraktion aus ChatListView.tsx). DE = SSOT.
export const chatList = {
  loading: "Lade Chats…",
  empty: "Noch keine Chats.",
  // Listen-Vorschau, wenn keine entschlüsselte Nachricht vorliegt (Liste hat keinen
  // senderIdentityKey, §5.8) — nur Text, kein Cache-Sentinel.
  preview_locked: "🔒 Nachricht",
} as const;

export type ChatListMessages = Record<keyof typeof chatList, string>;
