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

/** Im Store gehaltene, bereits entschlüsselte Nachricht. */
export interface ChatMessage {
  id: string; // reale Message-ID (oder tempId, solange optimistisch)
  tempId?: string;
  conversationId: string;
  senderId: string;
  type: string; // "TEXT" | "IMAGE" | ...
  text: string; // entschlüsselter Klartext bzw. Fallback/Platzhalter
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

/** Menschenlesbarer Platzhalter für Nicht-Text-Nachrichten. */
export function mediaPlaceholder(type: string): string {
  switch (type) {
    case "IMAGE":
      return "🖼 Bild";
    case "VIDEO":
      return "🎬 Video";
    case "FILE":
      return "📎 Datei";
    case "AUDIO":
      return "🎤 Sprachnachricht";
    default:
      return "🔒 Nachricht";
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
