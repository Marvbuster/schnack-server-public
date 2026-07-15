// shell — Messenger-Shell/Chrome inkl. Sprachumschalter-Labels. DE = SSOT.
export const shell = {
  tab_chats: "Chats",
  tab_contacts: "Kontakte",
  logout: "Abmelden",
  me_fallback: "Angemeldet",
  loading_profile: "Lade Profil …",
  content_empty: "Wähle einen Chat.",
  language_system: "System",
  language_switcher_a11y: "Sprache wählen",
} as const;

export type ShellMessages = Record<keyof typeof shell, string>;
