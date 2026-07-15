// common — appweite Wiederholer (Startmenge, i18n-keys.md §5). DE = Schema-SSOT (`as const`).
// Nach P1 read-only für Fan-out-Agents: Bedarf → todo-keys-Notiz, Dedupe im Sweep.
export const common = {
  cancel: "Abbrechen",
  ok: "OK",
  save: "Speichern",
  delete: "Löschen",
  remove: "Entfernen",
  back: "Zurück",
  done: "Fertig",
  continue: "Weiter",
  close: "Schließen",
  edit: "Bearbeiten",
  send: "Senden",
  retry: "Erneut versuchen",
  copy: "Kopieren",
  share: "Teilen",
  search: "Suchen",
  error: "Fehler",
  loading: "Lädt …",
  yes: "Ja",
  no: "Nein",
  on: "An",
  off: "Aus",
} as const;

/** Schlüssel-Vertrag für en/fr (gleiche Keys, string-Werte) — Compile-time-Parität. */
export type CommonMessages = Record<keyof typeof common, string>;
