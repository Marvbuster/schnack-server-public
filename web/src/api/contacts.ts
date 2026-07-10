// Kontakte-API (§5.8, nur Anzeige im MVP). Feldnamen wie lib/contacts.ts.
import { apiFetch } from "./http";
import type { ContactEntryDTO } from "./types";

/** GET /api/contacts — akzeptierte Kontakte (Server sortiert nach Name). */
export function listContacts(): Promise<ContactEntryDTO[]> {
  return apiFetch<ContactEntryDTO[]>("/api/contacts", { method: "GET" });
}
