// Conversations-API (§5.8). Liste (MRU), History (before/limit-Pagination), Senden.
// Feldnamen EXAKT wie Server-Routen (app/api/conversations/*).
import { apiFetch } from "./http";
import type { ConversationDTO, MessageDTO, MessagesPage, SendMessageRequest } from "./types";

/** GET /api/conversations — Liste (Server sortiert bereits MRU). {data}-Envelope. */
export function listConversations(): Promise<ConversationDTO[]> {
  return apiFetch<ConversationDTO[]>("/api/conversations", { method: "GET" });
}

/**
 * GET /api/conversations/:id/messages?before=<ISO>&limit=50
 * Pagination-Envelope ({ data, pagination }) → unwrap:false, damit der Cursor erhalten bleibt.
 */
export function fetchMessages(
  conversationId: string,
  before?: string | null,
  limit = 50,
): Promise<MessagesPage> {
  const params = new URLSearchParams();
  if (before) params.set("before", before);
  params.set("limit", String(limit));
  return apiFetch<MessagesPage>(
    `/api/conversations/${encodeURIComponent(conversationId)}/messages?${params.toString()}`,
    { method: "GET", unwrap: false },
  );
}

/** POST /api/conversations/:id/messages — per-Recipient E2E. Liefert die eigene Row zurück. */
export function sendMessage(
  conversationId: string,
  req: SendMessageRequest,
): Promise<MessageDTO> {
  return apiFetch<MessageDTO>(
    `/api/conversations/${encodeURIComponent(conversationId)}/messages`,
    { method: "POST", body: req },
  );
}
