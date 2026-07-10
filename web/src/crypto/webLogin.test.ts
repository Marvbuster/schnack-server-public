import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { generateEphemeral, securityCode } from "./webLogin";
import { derivePublicKey } from "./ecdh";
import { b64encode } from "./base64";

describe("webLogin", () => {
  it("securityCode: Format XXXX-XXXX + gegen unabhängige node:crypto-SHA256 verifiziert", () => {
    const channelId = "9f4c2e10-7b3a-4d55-9c1e-2f8a6b3d4e5f";
    const webPub = "eaYx7t4b+cmPEgMs3q3Q56B5OY/HhriMyEbsia+FpRo=";
    const code = securityCode(channelId, webPub);
    expect(code).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}$/);

    const hex = createHash("sha256")
      .update(`${channelId}.${webPub}`, "utf8")
      .digest("hex")
      .slice(0, 8)
      .toUpperCase();
    expect(code).toBe(`${hex.slice(0, 4)}-${hex.slice(4, 8)}`);
  });

  it("securityCode: deterministisch, input-sensitiv", () => {
    const a = securityCode("id-1", "pubA");
    expect(securityCode("id-1", "pubA")).toBe(a);
    expect(securityCode("id-2", "pubA")).not.toBe(a);
    expect(securityCode("id-1", "pubB")).not.toBe(a);
  });

  it("generateEphemeral: 32B-Priv, konsistenter Pub", () => {
    const eph = generateEphemeral();
    expect(eph.priv.length).toBe(32);
    expect(b64encode(derivePublicKey(eph.priv))).toBe(eph.pubB64);
    // Zwei Aufrufe → unterschiedliche Keys.
    expect(generateEphemeral().pubB64).not.toBe(eph.pubB64);
  });
});
