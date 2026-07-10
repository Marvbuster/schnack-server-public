// Kleine deutsche Zeit-/Namens-Formatierer für die UI.
import type { ConversationDTO, ParticipantDTO } from "../api/types";

const HHMM = new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" });
const DAY = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", year: "2-digit" });
const WEEKDAY = new Intl.DateTimeFormat("de-DE", { weekday: "short" });

/** Uhrzeit HH:MM. */
export function formatTime(iso: string | null | undefined): string {
  if (!iso) return "";
  return HHMM.format(new Date(iso));
}

/** Kompakte Listen-Zeit: heute → HH:MM, diese Woche → Wochentag, sonst Datum. */
export function formatListTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  if (sameDay) return HHMM.format(d);
  const diffDays = (now.getTime() - d.getTime()) / 86_400_000;
  if (diffDays < 7) return WEEKDAY.format(d);
  return DAY.format(d);
}

/** Der/die andere Teilnehmer:in einer 1:1-Konversation. */
export function otherParticipant(
  conv: ConversationDTO,
  myId: string,
): ParticipantDTO | undefined {
  return conv.participants.find((p) => p.id !== myId) ?? conv.participants[0];
}

/** Anzeigename: Gruppe → conv.name, sonst Gegenüber. */
export function conversationTitle(conv: ConversationDTO, myId: string): string {
  if (conv.type === "GROUP") return conv.name ?? "Gruppe";
  return otherParticipant(conv, myId)?.name ?? "Unbekannt";
}

/** Avatar-URL + Name für die Titel-/Listendarstellung. */
export function conversationAvatar(
  conv: ConversationDTO,
  myId: string,
): { url: string | null; name: string } {
  if (conv.type === "GROUP") return { url: conv.avatarUrl, name: conv.name ?? "Gruppe" };
  const o = otherParticipant(conv, myId);
  return { url: o?.avatarUrl ?? null, name: o?.name ?? "?" };
}
