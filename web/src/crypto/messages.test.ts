import { beforeEach, describe, expect, it, vi } from "vitest";
import { hexToBytes } from "@noble/hashes/utils";

// keys-API mocken: fetchBundle liefert deterministische Bundles, kein Netzwerk.
const fetchBundle = vi.fn();
const invalidateBundle = vi.fn();
vi.mock("../api/keys", () => ({
  fetchBundle: (id: string) => fetchBundle(id),
  invalidateBundle: (id: string) => invalidateBundle(id),
}));

import {
  decryptIncomingMediaKey,
  decryptMessage,
  encryptForRecipients,
  encryptForRecipientsWithMedia,
  generateMediaKey,
  DECRYPT_FALLBACK,
} from "./messages";
import { derivePublicKey, getSessionKey } from "./ecdh";
import { b64encode } from "./base64";
import { openWire } from "./wire";
import type { MessageDTO } from "../api/types";

// Zwei feste Identities.
const mefPriv = hexToBytes(
  "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f",
);
const otherPriv = hexToBytes(
  "404142434445464748494a4b4c4d4e4f505152535455565758595a5b5c5d5e5f",
);
const mePubB64 = b64encode(derivePublicKey(mefPriv));
const otherPubB64 = b64encode(derivePublicKey(otherPriv));

beforeEach(() => {
  fetchBundle.mockReset();
  invalidateBundle.mockReset();
});

describe("encryptForRecipients", () => {
  it("enthält SELF, korrekte Feldnamen, senderIdentityKey = eigener Pub", async () => {
    fetchBundle.mockImplementation(async (id: string) => ({
      userId: id,
      identityKey: id === "me" ? mePubB64 : otherPubB64,
      identitySigningKey: "",
      signedPreKey: "",
      signedPreKeyId: 1,
      signedPreKeySig: "",
    }));

    const recipients = await encryptForRecipients("Hallo Welt", ["me", "other"], mefPriv);
    expect(recipients).toHaveLength(2);
    const self = recipients.find((r) => r.userId === "me");
    expect(self).toBeDefined();
    for (const r of recipients) {
      expect(Object.keys(r).sort()).toEqual(["content", "senderIdentityKey", "userId"]);
      expect(r.senderIdentityKey).toBe(mePubB64);
      expect(typeof r.content).toBe("string");
    }
  });

  it("dedupliziert doppelte Teilnehmer-IDs", async () => {
    fetchBundle.mockResolvedValue({
      userId: "x",
      identityKey: otherPubB64,
      identitySigningKey: "",
      signedPreKey: "",
      signedPreKeyId: 1,
      signedPreKeySig: "",
    });
    const recipients = await encryptForRecipients("hi", ["a", "a", "b"], mefPriv);
    expect(recipients.map((r) => r.userId)).toEqual(["a", "b"]);
  });
});

describe("decryptMessage", () => {
  function buildMessage(contentB64: string, senderIdentityKey: string | null): MessageDTO {
    return {
      id: "m1",
      conversationId: "c1",
      senderId: "other",
      type: "TEXT",
      content: contentB64,
      contentType: "e2e",
      senderIdentityKey,
      encMediaKey: null,
      createdAt: new Date().toISOString(),
    };
  }

  it("nutzt msg.senderIdentityKey wenn vorhanden", async () => {
    // other verschlüsselt an mich: sessionKey = ECDH(otherPriv, mePub)
    const sessionKey = getSessionKey(otherPriv, mePubB64);
    const { sealWire } = await import("./wire");
    const wire = await sealWire(new TextEncoder().encode("geheim"), sessionKey);
    const msg = buildMessage(b64encode(wire), otherPubB64);
    const text = await decryptMessage(msg, mefPriv);
    expect(text).toBe("geheim");
    expect(fetchBundle).not.toHaveBeenCalled();
  });

  it("fällt auf Bundle zurück wenn senderIdentityKey null", async () => {
    fetchBundle.mockResolvedValue({
      userId: "other",
      identityKey: otherPubB64,
      identitySigningKey: "",
      signedPreKey: "",
      signedPreKeyId: 1,
      signedPreKeySig: "",
    });
    const sessionKey = getSessionKey(otherPriv, mePubB64);
    const { sealWire } = await import("./wire");
    const wire = await sealWire(new TextEncoder().encode("ohnekey"), sessionKey);
    const msg = buildMessage(b64encode(wire), null);
    expect(await decryptMessage(msg, mefPriv)).toBe("ohnekey");
    expect(fetchBundle).toHaveBeenCalledWith("other");
  });

  it("Fallback-String bei kaputtem Ciphertext (senderIdentityKey autoritativ)", async () => {
    const msg = buildMessage(b64encode(new Uint8Array(40)), otherPubB64);
    expect(await decryptMessage(msg, mefPriv)).toBe(DECRYPT_FALLBACK);
  });

  it("Refetch-on-Fail: EIN Retry via invalidateBundle", async () => {
    // Erstes Bundle falsch, zweites korrekt.
    const wrongPub = b64encode(derivePublicKey(hexToBytes("11".repeat(32))));
    fetchBundle
      .mockResolvedValueOnce({ userId: "other", identityKey: wrongPub, identitySigningKey: "", signedPreKey: "", signedPreKeyId: 1, signedPreKeySig: "" })
      .mockResolvedValueOnce({ userId: "other", identityKey: otherPubB64, identitySigningKey: "", signedPreKey: "", signedPreKeyId: 1, signedPreKeySig: "" });
    const sessionKey = getSessionKey(otherPriv, mePubB64);
    const { sealWire } = await import("./wire");
    const wire = await sealWire(new TextEncoder().encode("retry"), sessionKey);
    const msg = buildMessage(b64encode(wire), null);
    expect(await decryptMessage(msg, mefPriv)).toBe("retry");
    expect(invalidateBundle).toHaveBeenCalledWith("other");
    expect(fetchBundle).toHaveBeenCalledTimes(2);
  });

  it("openWire-Roundtrip via decryptMediaKey-Sanity", async () => {
    const key = getSessionKey(mefPriv, otherPubB64);
    const { sealWire } = await import("./wire");
    const raw = crypto.getRandomValues(new Uint8Array(32));
    const wire = await sealWire(raw, key);
    const opened = await openWire(wire, key);
    expect(b64encode(opened)).toBe(b64encode(raw));
  });
});

describe("encryptForRecipientsWithMedia", () => {
  it("generateMediaKey liefert 32 Byte", () => {
    expect(generateMediaKey()).toHaveLength(32);
  });

  it("wrappt den mediaKey als Base64-String; Round-Trip ergibt exakt die 32 Byte", async () => {
    // Empfänger 'other' hat otherPub; Sender bin ich (mefPriv).
    fetchBundle.mockImplementation(async (id: string) => ({
      userId: id,
      identityKey: otherPubB64,
      identitySigningKey: "",
      signedPreKey: "",
      signedPreKeyId: 1,
      signedPreKeySig: "",
    }));

    const mediaKey = generateMediaKey();
    const recipients = await encryptForRecipientsWithMedia("", ["other"], mefPriv, mediaKey);
    expect(recipients).toHaveLength(1);
    const r = recipients[0]!;
    expect(typeof r.encMediaKey).toBe("string");
    expect(r.senderIdentityKey).toBe(mePubB64);

    // 'other' leitet denselben sessionKey = ECDH(otherPriv, mePub) ab; senderIdentityKey autoritativ.
    const back = await decryptIncomingMediaKey(
      { encMediaKey: r.encMediaKey!, senderIdentityKey: mePubB64, senderId: "me" },
      otherPriv,
    );
    expect(back).not.toBeNull();
    expect(back!).toHaveLength(32);
    expect(b64encode(back!)).toBe(b64encode(mediaKey));
  });
});
