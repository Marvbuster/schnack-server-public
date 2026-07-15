// conversation — Conversation-View (Header, Typing, Bubbles, History-Load). DE = SSOT.
export const conversation = {
  empty: "Wähle einen Chat.",
  not_found: "Chat nicht gefunden.",
  header_online: "online",
  // Gruppen-Header: Mitgliederzahl (CLDR-Plural über plural()).
  "members.one": "{count} Mitglied",
  "members.other": "{count} Mitglieder",
  // Tipp-Indikator (CLDR-Plural: ein Name vs. mehrere Tippende).
  "typing.one": "{name} schreibt…",
  "typing.other": "Mehrere schreiben…",
  typing_someone: "Jemand",
  load_older: "Ältere Nachrichten laden",
  not_sent: "Nicht gesendet",
  // Decrypt-Fallback („Schloss"): sprach-neutraler Sentinel im Cache, hier erst zur Renderzeit
  // lokalisiert (Glossar §4). Glyph-Präfix 🔒 beibehalten.
  decrypt_failed: "🔒 Nachricht kann nicht entschlüsselt werden",
} as const;

export type ConversationMessages = Record<keyof typeof conversation, string>;
