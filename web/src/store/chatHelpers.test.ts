import { describe, expect, it } from "vitest";
import type { ConversationDTO, ReceiptDTO } from "../api/types";
import {
  applyReceipt,
  buildSendRequest,
  type ChatMessage,
  hasMediaContent,
  mediaPlaceholder,
  mergeMessages,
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
    text: id,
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
    const existing = [msg("m2", "2026-01-01T02:00:00.000Z", { text: "ORIGINAL" })];
    const incoming = [
      msg("m2", "2026-01-01T02:00:00.000Z", { text: "CLOBBER" }),
      msg("m1", "2026-01-01T01:00:00.000Z"),
      msg("m3", "2026-01-01T03:00:00.000Z"),
    ];
    const out = mergeMessages(existing, incoming);
    expect(out.map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
    expect(out.find((m) => m.id === "m2")?.text).toBe("ORIGINAL");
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

describe("mediaPlaceholder / hasMediaContent", () => {
  it("liefert Platzhalter je Typ", () => {
    expect(mediaPlaceholder("IMAGE")).toContain("Bild");
    expect(mediaPlaceholder("TEXT")).toBeTruthy();
  });
  it("erkennt Medien-Nachrichten", () => {
    expect(hasMediaContent({ type: "TEXT", encMediaKey: null, media: [] })).toBe(false);
    expect(hasMediaContent({ type: "IMAGE", encMediaKey: null })).toBe(true);
    expect(hasMediaContent({ type: "TEXT", encMediaKey: "k" })).toBe(true);
  });
});
