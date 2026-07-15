// Reine, testbare Chat-Logik (MRU-Sortierung, No-Clobber-Merge, Send-Payload, Ticks).
// Bewusst frei von React/Zustand/Netzwerk — deterministisch und unit-testbar.
import type {
  ConversationDTO,
  MediaItemDTO,
  MessageDTO,
  ReceiptDTO,
  RecipientPayload,
  SendMessageRequest,
} from "../api/types";
import type { MessageKey } from "../i18n/types";

/**
 * Sprach-NEUTRALER Anzeige-Marker (Sentinel) einer Nachricht. Der No-Clobber-Decrypt-Cache
 * hält NUR diesen Marker — NIE einen fertig lokalisierten String —, damit ein Sprachwechsel
 * sofort durchschlägt und keine Alt-Sprache einfriert. Lokalisiert wird erst beim Rendern.
 * - `text`: echter, entschlüsselter Klartext bzw. Media-Caption (nicht übersetzen).
 * - `media`: Media ohne lesbare Caption → Typ-Platzhalter (`t(mediaPlaceholderKey(mediaType))`).
 * - `decrypt_failed`: Entschlüsselung fehlgeschlagen → „Schloss"-Text (`t(DECRYPT_FAILED_KEY)`).
 * - `system`: server-generierte System-Message (contentType "system", Klartext, kein E2E).
 * - `call`: Call-Log-System-Message (specs/video-calls.md §15) → zentrierte Call-Bubble.
 * - `location`: Standort-Nachricht (specs/location-sharing.md §2) → Karten-Bubble.
 */
export type MessageBody =
  | { kind: "text"; text: string }
  | { kind: "media"; mediaType: string }
  | { kind: "decrypt_failed" }
  | { kind: "system"; text: string }
  | { kind: "call"; info: CallLogInfo }
  | { kind: "location"; loc: LocationContent };

// ---- Call-Log-System-Messages (specs/video-calls.md §15.2/§15.4) ----

/** Geparster `content`-JSON eines Call-Logs — Feldnamen exakt wie das Wire-Format (§15.2). */
export interface CallLogInfo {
  callId: string;
  media: "audio" | "video";
  outcome: "completed" | "declined" | "missed" | "failed";
  durationSec: number | null;
  endedBy: "caller" | "callee" | null;
}

const CALL_MEDIA = ["audio", "video"] as const;
const CALL_OUTCOMES = ["completed", "declined", "missed", "failed"] as const;

/**
 * Erkennung nach §15.4: `content` parst als JSON mit `kind == "call"` → Call-Log.
 * Parse-Fehler, anderes `kind` oder unbekannte Werte → null (Plain-System-Fallback).
 */
export function parseCallLog(content: string | null | undefined): CallLogInfo | null {
  if (!content) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  if (o.kind !== "call" || typeof o.callId !== "string") return null;
  const media = CALL_MEDIA.find((m) => m === o.media);
  const outcome = CALL_OUTCOMES.find((x) => x === o.outcome);
  if (!media || !outcome) return null;
  return {
    callId: o.callId,
    media,
    outcome,
    durationSec:
      typeof o.durationSec === "number" && Number.isFinite(o.durationSec) && o.durationSec >= 0
        ? Math.round(o.durationSec)
        : null,
    endedBy: o.endedBy === "caller" || o.endedBy === "callee" ? o.endedBy : null,
  };
}

/** Dauer-Format `m:ss` — identisch zum Call-Ticker (§13.3/§15.4): 134 → "2:14". */
export function formatCallDuration(totalSec: number): string {
  const total = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** Sprach-neutrale Render-Teile einer Call-Log-Zeile (Medium + Key + optionale Dauer). */
export interface CallLogLine {
  media: "audio" | "video"; // Icon-Wahl macht der Renderer (Lucide Phone/Video, kein Emoji)
  callKey: MessageKey;
  duration: string | null; // "m:ss" nur bei completed
}

/** Text-Key-Matrix §15.4 — Richtung aus `senderId == eigene userId` (== isMine). */
export function callLogDisplay(info: CallLogInfo, outgoing: boolean): CallLogLine {
  const keys: Record<CallLogInfo["outcome"], [MessageKey, MessageKey]> = {
    completed: ["call.log_outgoing", "call.log_incoming"],
    missed: ["call.log_no_answer", "call.log_missed"],
    declined: ["call.log_declined", "call.log_declined_incoming"],
    failed: ["call.log_failed", "call.log_failed"],
  };
  return {
    media: info.media,
    callKey: keys[info.outcome][outgoing ? 0 : 1],
    duration:
      info.outcome === "completed" && info.durationSec !== null
        ? formatCallDuration(info.durationSec)
        : null,
  };
}

/** Fertiger Zeilen-TEXT (ohne Icon) aus Teilen + lokalisiertem Label: "Ausgehender Anruf · 2:14".
 *  Das Icon (Lucide Phone/Video nach `line.media`) rendert der Aufrufer separat davor. */
export function callLogLineText(line: CallLogLine, label: string): string {
  return `${label}${line.duration ? ` · ${line.duration}` : ""}`;
}

// ---- Standort-Nachrichten (specs/location-sharing.md §2/§3.4) ----

/** Entschlüsselter Body einer Standort-Nachricht — Feldnamen EXAKT wie die Spec (§2). */
export interface LocationContent {
  lat: number;
  lng: number;
  accuracy: number | null; // Meter (wie vom OS geliefert)
  live: boolean; // false = statischer Snapshot, true = Live-Share-Start
  expiresAt: number | null; // epochMillis, Pflicht bei live:true
  label: string | null; // optionaler Orts-/POI-Name
}

/**
 * Erkennung nach §2: entschlüsselter Body parst als JSON mit `kind == "location"` →
 * Standort-Bubble. Parse-Fehler/anderes kind/kaputte Koordinaten → null (Text-Fallback).
 */
export function parseLocation(content: string | null | undefined): LocationContent | null {
  if (!content) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  if (o.kind !== "location") return null;
  if (typeof o.lat !== "number" || !Number.isFinite(o.lat)) return null;
  if (typeof o.lng !== "number" || !Number.isFinite(o.lng)) return null;
  return {
    lat: o.lat,
    lng: o.lng,
    accuracy: typeof o.accuracy === "number" && Number.isFinite(o.accuracy) ? o.accuracy : null,
    live: o.live === true,
    expiresAt:
      typeof o.expiresAt === "number" && Number.isFinite(o.expiresAt) ? o.expiresAt : null,
    label: typeof o.label === "string" && o.label.length > 0 ? o.label : null,
  };
}

/** Exaktes Wire-JSON einer Standort-Nachricht (§2) — wird E2E verschlüsselt versendet. */
export function locationJSON(loc: LocationContent): string {
  return JSON.stringify({
    kind: "location",
    lat: loc.lat,
    lng: loc.lng,
    accuracy: loc.accuracy,
    live: loc.live,
    expiresAt: loc.expiresAt,
    label: loc.label,
  });
}

/** Plaintext eines Live-Ticks (§3.4) — vor Verschlüsselung bzw. nach Decrypt. */
export interface LocationTick {
  lat: number;
  lng: number;
  accuracy: number | null;
  ts: number; // epochMillis (Sender-Uhr) — Out-of-Order-Schutz beim Empfänger
}

/** Tick-JSON parsen (§3.4). Parse-/Typ-Fehler → null (Tick ignorieren, defensiv). */
export function parseLocationTick(json: string | null | undefined): LocationTick | null {
  if (!json) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.lat !== "number" || !Number.isFinite(o.lat)) return null;
  if (typeof o.lng !== "number" || !Number.isFinite(o.lng)) return null;
  if (typeof o.ts !== "number" || !Number.isFinite(o.ts)) return null;
  return {
    lat: o.lat,
    lng: o.lng,
    accuracy: typeof o.accuracy === "number" && Number.isFinite(o.accuracy) ? o.accuracy : null,
    ts: o.ts,
  };
}

/** Exaktes Tick-Wire-JSON (§3.4) — wird pro Recipient mit frischer Nonce verschlüsselt. */
export function locationTickJSON(tick: LocationTick): string {
  return JSON.stringify({ lat: tick.lat, lng: tick.lng, accuracy: tick.accuracy, ts: tick.ts });
}

/** Im Store gehaltene, bereits entschlüsselte Nachricht. */
export interface ChatMessage {
  id: string; // reale Message-ID (oder tempId, solange optimistisch)
  tempId?: string;
  conversationId: string;
  senderId: string;
  type: string; // "TEXT" | "IMAGE" | ...
  body: MessageBody; // sprach-neutraler Anzeige-Marker (Klartext ODER Sentinel) — s. MessageBody
  createdAt: string; // ISO8601
  senderIdentityKey: string | null;
  encMediaKey: string | null;
  hasMedia: boolean;
  media: MediaItemDTO[];
  receipts: ReceiptDTO[];
  isMine: boolean;
  pending?: boolean; // optimistisch, noch nicht vom Server bestätigt
  failed?: boolean; // Senden fehlgeschlagen
  localPreviewUrl?: string; // eigenes Medium: lokaler Object-URL fürs Sofort-Rendern (kein Re-Download)
}

const time = (iso: string | null | undefined): number =>
  iso ? new Date(iso).getTime() : 0;

/** Konversationen absteigend nach lastMessageAt (null zuletzt), stabil nach id. */
export function sortMru(convs: ConversationDTO[]): ConversationDTO[] {
  return [...convs].sort((a, b) => {
    const d = time(b.lastMessageAt) - time(a.lastMessageAt);
    return d !== 0 ? d : a.id.localeCompare(b.id);
  });
}

/**
 * Merge einer neuen (entschlüsselten) Nachrichtenseite in den Bestand.
 * NO-CLOBBER: existierende Nachrichten (per id) werden NICHT überschrieben
 * (bereits entschlüsselt — kein Re-Decrypt, wie der Mobile-Fix). Aufsteigend
 * nach createdAt sortiert. tempId-Duplikate werden über `dedupeKey` entfernt.
 */
export function mergeMessages(
  existing: ChatMessage[],
  incoming: ChatMessage[],
): ChatMessage[] {
  const byKey = new Map<string, ChatMessage>();
  for (const m of existing) byKey.set(m.id, m);
  for (const m of incoming) {
    if (!byKey.has(m.id)) byKey.set(m.id, m);
  }
  return Array.from(byKey.values()).sort((a, b) => {
    const d = time(a.createdAt) - time(b.createdAt);
    return d !== 0 ? d : a.id.localeCompare(b.id);
  });
}

/** Baut den exakten Send-Request (Feldnamen case-sensitive gegen die Server-Route). */
export function buildSendRequest(
  tempId: string,
  recipients: RecipientPayload[],
): SendMessageRequest {
  return { type: "TEXT", contentType: "e2e", tempId, recipients };
}

/** Send-Request einer Standort-Nachricht (§2): type TEXT, contentType "location" —
 *  Send-/History-/Receipt-Pfad identisch zu jeder Textnachricht, NULL Server-Änderung. */
export function buildLocationSendRequest(
  tempId: string,
  recipients: RecipientPayload[],
): SendMessageRequest {
  return { type: "TEXT", contentType: "location", tempId, recipients };
}

/** Send-Request für ein Einzelmedium (Bild/Video) — mediaUrl = imageId aus dem Upload. */
export function buildMediaSendRequest(
  tempId: string,
  type: "IMAGE" | "VIDEO",
  recipients: RecipientPayload[],
  media: { imageId: string; mimeType: string; width: number; height: number; duration?: number },
): SendMessageRequest {
  return {
    type,
    contentType: "e2e",
    tempId,
    recipients,
    mediaUrl: media.imageId,
    mediaMimeType: media.mimeType,
    mediaWidth: media.width,
    mediaHeight: media.height,
    ...(type === "VIDEO" ? { mediaDuration: media.duration ?? 0 } : {}),
  };
}

export type Tick = "none" | "sent" | "delivered" | "read";

/** Häkchen-Zustand einer eigenen Nachricht aus ihren Receipts. */
export function tickState(msg: ChatMessage): Tick {
  if (!msg.isMine) return "none";
  if (msg.pending) return "none";
  const rs = msg.receipts ?? [];
  if (rs.length > 0 && rs.some((r) => r.readAt)) return "read";
  if (rs.length > 0 && rs.some((r) => r.deliveredAt)) return "delivered";
  return "sent";
}

/** Wendet ein delivered/read-Ack auf die Receipts einer Nachricht an. */
export function applyReceipt(
  receipts: ReceiptDTO[],
  userId: string,
  patch: { deliveredAt?: string; readAt?: string },
): ReceiptDTO[] {
  const next = receipts.map((r) => ({ ...r }));
  const existing = next.find((r) => r.userId === userId);
  if (existing) {
    if (patch.deliveredAt) existing.deliveredAt = patch.deliveredAt;
    if (patch.readAt) {
      existing.readAt = patch.readAt;
      existing.deliveredAt = existing.deliveredAt ?? patch.readAt;
    }
    return next;
  }
  next.push({
    userId,
    deliveredAt: patch.deliveredAt ?? patch.readAt ?? null,
    readAt: patch.readAt ?? null,
  });
  return next;
}

/** i18n-Key für den Nachrichten-Platzhalter je Media-Typ (Lokalisierung erst zur Renderzeit). */
export function mediaPlaceholderKey(type: string): MessageKey {
  switch (type) {
    case "IMAGE":
      return "media.image";
    case "VIDEO":
      return "media.video";
    case "FILE":
      return "media.file";
    case "AUDIO":
      return "media.voice";
    default:
      return "media.message";
  }
}

/** i18n-Key für den Decrypt-Fallback („Schloss"). */
export const DECRYPT_FAILED_KEY: MessageKey = "conversation.decrypt_failed";

/**
 * Sprach-neutrale Auflösung eines {@link MessageBody} zum Anzeige-Text:
 * - `literal`: echter Klartext — NICHT durch t() schicken.
 * - `key`: i18n-Key — vom Aufrufer via t() lokalisieren (erst zur Renderzeit).
 * - {@link CallLogLine}: Call-Log — via `callLogLineText(line, t(line.callKey))` rendern.
 * So bleibt der Cache sprach-neutral; der Sprachwechsel schlägt sofort durch.
 */
export type DisplayText = { literal: string } | { key: MessageKey } | CallLogLine;

/** Eingabe für {@link displayText}: body Pflicht, isMine optional (nur für Call-Logs relevant). */
interface DisplayableMessage {
  body: MessageBody;
  isMine?: boolean;
}

export function displayText(msg: DisplayableMessage): DisplayText {
  switch (msg.body.kind) {
    case "text":
      return { literal: msg.body.text };
    case "media":
      return { key: mediaPlaceholderKey(msg.body.mediaType) };
    case "decrypt_failed":
      return { key: DECRYPT_FAILED_KEY };
    case "system":
      return { literal: msg.body.text };
    case "call":
      return callLogDisplay(msg.body.info, msg.isMine === true);
    case "location":
      // Listen-Preview NIE mit Koordinaten (§4) — generischer Platzhaltertext.
      return { key: msg.body.loc.live ? "location.preview_live" : "location.preview" };
  }
}

/** True, wenn die Nachricht Medien trägt (Anzeige als Platzhalter im MVP). */
export function hasMediaContent(msg: Pick<MessageDTO, "type" | "encMediaKey" | "media">): boolean {
  return msg.type !== "TEXT" || !!msg.encMediaKey || (msg.media?.length ?? 0) > 0;
}

/**
 * Normalisiert Medien auf eine einheitliche Liste. Der Server liefert ENTWEDER `media[]`
 * (Multi-Image, MessageMedia-Rows) ODER Legacy-Einzelfelder (`mediaUrl` direkt auf der Row —
 * der Normalfall aus den Apps). Beides → `MediaItemDTO[]`, damit die Anzeige einheitlich ist.
 */
export function normalizeMedia(dto: MessageDTO): MediaItemDTO[] {
  if (dto.media && dto.media.length > 0) return dto.media;
  if (dto.mediaUrl) {
    return [
      {
        id: dto.mediaUrl,
        imageId: dto.mediaUrl,
        width: dto.mediaWidth ?? null,
        height: dto.mediaHeight ?? null,
        size: null,
        mimeType: dto.mediaMimeType ?? null,
        position: 0,
      },
    ];
  }
  return [];
}
