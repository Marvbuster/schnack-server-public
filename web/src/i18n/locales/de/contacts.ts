// contacts — Kontakte-Ansicht (Vollextraktion aus ContactsView.tsx). DE = SSOT.
export const contacts = {
  loading: "Lade Kontakte…",
  empty: "Keine Kontakte.",
  load_error: "Kontakte konnten nicht geladen werden.",
} as const;

export type ContactsMessages = Record<keyof typeof contacts, string>;
