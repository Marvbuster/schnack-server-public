// contacts (EN) — satisfies erzwingt Key-Parität mit DE.
import type { ContactsMessages } from "../de/contacts";

export const contacts = {
  loading: "Loading contacts…",
  empty: "No contacts.",
  load_error: "Couldn't load contacts.",
} satisfies ContactsMessages;
