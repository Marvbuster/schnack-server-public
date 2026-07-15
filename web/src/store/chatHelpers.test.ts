import { describe, expect, it } from "vitest";
import type { ConversationDTO, ReceiptDTO } from "../api/types";
import {
  applyReceipt,
  buildSendRequest,
  callLogDisplay,
  callLogLineText,
  type ChatMessage,
  displayText,
  formatCallDuration,
  hasMediaContent,
  mediaPlaceholderKey,
  mergeMessages,
  parseCallLog,
  sortMru,
  tickState,
} from "./chatHelpers";

function conv(id: string, lastMessageAt: string | null): ConversationDTO {
  return {
    id,
    type: "DIRECT",
    name: null,
    avatarUrl: null,
    lastMessageAt,
    lastMessagePreview: null,
    unreadCount: 0,
    participants: [],
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function msg(id: string, createdAt: string, over: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id,
    conversationId: "c1",
    senderId: "u1",
    type: "TEXT",
    body: { kind: "text", text: id },
    createdAt,
    senderIdentityKey: null,
    encMediaKey: null,
    hasMedia: false,
    media: [],
    receipts: [],
    isMine: false,
    ...over,
  };
}

describe("sortMru", () => {
  it("sortiert absteigend nach lastMessageAt, null zuletzt", () => {
    const out = sortMru([
      conv("a", "2026-01-01T10:00:00.000Z"),
      conv("b", null),
      conv("c", "2026-01-02T10:00:00.000Z"),
    ]);
    expect(out.map((c) => c.id)).toEqual(["c", "a", "b"]);
  });

  it("ist stabil (id-Tiebreak) und mutiert das Original nicht", () => {
    const input = [conv("y", null), conv("x", null)];
    const out = sortMru(input);
    expect(out.map((c) => c.id)).toEqual(["x", "y"]);
    expect(input.map((c) => c.id)).toEqual(["y", "x"]);
  });
});

describe("mergeMessages (no-clobber)", () => {
  it("überschreibt bestehende Nachrichten nicht und sortiert aufsteigend", () => {
    // No-Clobber gilt auch für den sprach-neutralen `body`-Sentinel: der bereits entschlüsselte
    // Klartext (guter body) gewinnt, der eingehende (CLOBBER) wird verworfen.
    const existing = [msg("m2", "2026-01-01T02:00:00.000Z", { body: { kind: "text", text: "ORIGINAL" } })];
    const incoming = [
      msg("m2", "2026-01-01T02:00:00.000Z", { body: { kind: "text", text: "CLOBBER" } }),
      msg("m1", "2026-01-01T01:00:00.000Z"),
      msg("m3", "2026-01-01T03:00:00.000Z"),
    ];
    const out = mergeMessages(existing, incoming);
    expect(out.map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
    expect(out.find((m) => m.id === "m2")?.body).toEqual({ kind: "text", text: "ORIGINAL" });
  });
});

describe("buildSendRequest", () => {
  it("hat exakt die Server-Feldnamen", () => {
    const req = buildSendRequest("temp-1", [
      { userId: "u1", content: "b64", senderIdentityKey: "pub" },
    ]);
    expect(req).toEqual({
      type: "TEXT",
      contentType: "e2e",
      tempId: "temp-1",
      recipients: [{ userId: "u1", content: "b64", senderIdentityKey: "pub" }],
    });
    expect(Object.keys(req).sort()).toEqual(["contentType", "recipients", "tempId", "type"]);
  });
});

describe("tickState", () => {
  const base = { isMine: true } as const;
  it("none für fremde und pending", () => {
    expect(tickState(msg("m", "x", { isMine: false }))).toBe("none");
    expect(tickState(msg("m", "x", { ...base, pending: true }))).toBe("none");
  });
  it("sent → delivered → read", () => {
    expect(tickState(msg("m", "x", base))).toBe("sent");
    expect(
      tickState(msg("m", "x", { ...base, receipts: [{ userId: "o", deliveredAt: "t", readAt: null }] })),
    ).toBe("delivered");
    expect(
      tickState(msg("m", "x", { ...base, receipts: [{ userId: "o", deliveredAt: "t", readAt: "t2" }] })),
    ).toBe("read");
  });
});

describe("applyReceipt", () => {
  it("read setzt readAt und impliziert deliveredAt", () => {
    const rs: ReceiptDTO[] = [];
    const out = applyReceipt(rs, "u2", { readAt: "2026-01-01T00:00:00.000Z" });
    expect(out).toHaveLength(1);
    expect(out[0]!.readAt).toBe("2026-01-01T00:00:00.000Z");
    expect(out[0]!.deliveredAt).toBe("2026-01-01T00:00:00.000Z");
  });
  it("aktualisiert bestehenden Eintrag ohne Klon-Leak", () => {
    const rs: ReceiptDTO[] = [{ userId: "u2", deliveredAt: "d", readAt: null }];
    const out = applyReceipt(rs, "u2", { readAt: "r" });
    expect(out[0]!.readAt).toBe("r");
    expect(rs[0]!.readAt).toBeNull(); // Original unangetastet
  });
});

describe("mediaPlaceholderKey / displayText / hasMediaContent", () => {
  it("mappt Media-Typen auf sprach-neutrale i18n-Keys (kein DE-String im Cache)", () => {
    expect(mediaPlaceholderKey("IMAGE")).toBe("media.image");
    expect(mediaPlaceholderKey("VIDEO")).toBe("media.video");
    expect(mediaPlaceholderKey("FILE")).toBe("media.file");
    expect(mediaPlaceholderKey("AUDIO")).toBe("media.voice");
    expect(mediaPlaceholderKey("TEXT")).toBe("media.message"); // default/unbekannt
  });
  it("displayText: Klartext bleibt literal, Sentinels liefern i18n-Keys (Render-Zeit-Lokalisierung)", () => {
    expect(displayText({ body: { kind: "text", text: "hi" } })).toEqual({ literal: "hi" });
    expect(displayText({ body: { kind: "media", mediaType: "VIDEO" } })).toEqual({ key: "media.video" });
    expect(displayText({ body: { kind: "decrypt_failed" } })).toEqual({
      key: "conversation.decrypt_failed",
    });
  });
  it("erkennt Medien-Nachrichten", () => {
    expect(hasMediaContent({ type: "TEXT", encMediaKey: null, media: [] })).toBe(false);
    expect(hasMediaContent({ type: "IMAGE", encMediaKey: null })).toBe(true);
    expect(hasMediaContent({ type: "TEXT", encMediaKey: "k" })).toBe(true);
  });
});

describe("Call-Log-System-Messages (video-calls.md §15.2/§15.4)", () => {
  const content = (over: Record<string, unknown> = {}): string =>
    JSON.stringify({
      kind: "call",
      callId: "11111111-2222-4333-8444-555555555555",
      media: "audio",
      outcome: "completed",
      durationSec: 134,
      endedBy: "caller",
      ...over,
    });

  it("parseCallLog: parst das §15.2-Wire-Format mit exakten Feldnamen", () => {
    expect(parseCallLog(content())).toEqual({
      callId: "11111111-2222-4333-8444-555555555555",
      media: "audio",
      outcome: "completed",
      durationSec: 134,
      endedBy: "caller",
    });
  });

  it("parseCallLog: Parse-Fehler/anderes kind/kaputte Werte → null (Plain-Fallback §15.4)", () => {
    expect(parseCallLog(null)).toBeNull();
    expect(parseCallLog("")).toBeNull();
    expect(parseCallLog("kein json")).toBeNull();
    expect(parseCallLog('"string"')).toBeNull();
    expect(parseCallLog(JSON.stringify({ kind: "other" }))).toBeNull();
    expect(parseCallLog(content({ media: "fax" }))).toBeNull();
    expect(parseCallLog(content({ outcome: "exploded" }))).toBeNull();
    expect(parseCallLog(content({ callId: 7 }))).toBeNull();
  });

  it("parseCallLog: durationSec/endedBy defensiv normalisiert", () => {
    expect(parseCallLog(content({ durationSec: null, endedBy: null }))).toMatchObject({
      durationSec: null,
      endedBy: null,
    });
    expect(parseCallLog(content({ durationSec: -3, endedBy: "server" }))).toMatchObject({
      durationSec: null,
      endedBy: null,
    });
  });

  it("formatCallDuration: m:ss wie der Call-Ticker (134 → 2:14, Sekunden 2-stellig)", () => {
    expect(formatCallDuration(134)).toBe("2:14");
    expect(formatCallDuration(0)).toBe("0:00");
    expect(formatCallDuration(59)).toBe("0:59");
    expect(formatCallDuration(600)).toBe("10:00");
  });

  it("callLogDisplay: Text-Key-Matrix §15.4 (Richtung × Ausgang) + Medium + Dauer", () => {
    const info = parseCallLog(content())!;
    expect(callLogDisplay(info, true)).toEqual({
      media: "audio",
      callKey: "call.log_outgoing",
      duration: "2:14",
    });
    expect(callLogDisplay(info, false).callKey).toBe("call.log_incoming");
    expect(callLogDisplay({ ...info, media: "video" }, true).media).toBe("video");
    const missed = { ...info, outcome: "missed" as const, durationSec: null };
    expect(callLogDisplay(missed, true).callKey).toBe("call.log_no_answer");
    expect(callLogDisplay(missed, false).callKey).toBe("call.log_missed");
    const declined = { ...missed, outcome: "declined" as const };
    expect(callLogDisplay(declined, true).callKey).toBe("call.log_declined");
    expect(callLogDisplay(declined, false).callKey).toBe("call.log_declined_incoming");
    const failed = { ...missed, outcome: "failed" as const };
    expect(callLogDisplay(failed, true).callKey).toBe("call.log_failed");
    expect(callLogDisplay(failed, false).callKey).toBe("call.log_failed");
    // Dauer NUR bei completed — auch wenn durationSec (fälschlich) gesetzt wäre.
    expect(callLogDisplay({ ...info, outcome: "missed" }, true).duration).toBeNull();
  });

  it("callLogLineText: '[Text][ · m:ss]' ohne Icon (Lucide rendert der Aufrufer)", () => {
    const info = parseCallLog(content())!;
    expect(callLogLineText(callLogDisplay(info, true), "Ausgehender Anruf")).toBe(
      "Ausgehender Anruf · 2:14",
    );
    const missed = { ...info, outcome: "missed" as const, durationSec: null, media: "video" as const };
    expect(callLogLineText(callLogDisplay(missed, false), "Verpasster Anruf")).toBe(
      "Verpasster Anruf",
    );
  });

  it("displayText: call → CallLogLine (Richtung aus isMine), system → literal", () => {
    const info = parseCallLog(content())!;
    expect(displayText({ body: { kind: "call", info }, isMine: true })).toEqual({
      media: "audio",
      callKey: "call.log_outgoing",
      duration: "2:14",
    });
    expect(displayText({ body: { kind: "call", info } })).toMatchObject({
      callKey: "call.log_incoming", // ohne isMine → eingehend (Vorschau-Fallback)
    });
    expect(displayText({ body: { kind: "system", text: "X ist beigetreten" } })).toEqual({
      literal: "X ist beigetreten",
    });
  });
});
