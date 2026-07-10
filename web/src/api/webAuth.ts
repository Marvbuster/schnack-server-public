// QR-Login-Channel-API (§4.2). Channel erzeugen + pollen (X-Channel-Secret).
import { apiFetch } from "./http";
import type {
  CreateChannelRequest,
  CreateChannelResponse,
  PollResponse,
} from "./types";

/** POST /api/auth/web/channel — unauth, rate-limited. */
export function createChannel(req: CreateChannelRequest): Promise<CreateChannelResponse> {
  return apiFetch<CreateChannelResponse>("/api/auth/web/channel", {
    method: "POST",
    body: req,
    auth: false,
  });
}

/**
 * GET /api/auth/web/channel/:id — unauth mit X-Channel-Secret-Header.
 * Der HTTP-Status wird als Code in ApiError durchgereicht (410 CHANNEL_EXPIRED/GONE, 404).
 */
export function pollChannel(channelId: string, channelSecret: string): Promise<PollResponse> {
  return apiFetch<PollResponse>(`/api/auth/web/channel/${encodeURIComponent(channelId)}`, {
    method: "GET",
    auth: false,
    headers: { "X-Channel-Secret": channelSecret },
  });
}
