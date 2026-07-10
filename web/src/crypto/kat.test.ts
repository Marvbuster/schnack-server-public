// Known-Answer-Tests (§5.4). Bindet die Web-Crypto BYTE-GENAU an iOS/Android/Server.
// Liest die SSOT-Vektoren direkt aus ../../specs/x3dh-vectors.json (KEINE Kopie ins Web-Repo).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { hexToBytes } from "@noble/hashes/utils";
import { b64decode, b64encode } from "./base64";
import { getSessionKey, HKDF_INFO, HKDF_LENGTH, HKDF_SALT } from "./ecdh";
import { openWire, sealWire } from "./wire";
import { decryptIdentityPayload } from "./webLogin";

// specs/ ist Workspace-Sibling des Server-Repos. Web liegt unter schnack-server/web,
// die SSOT-Vektoren unter <workspace>/specs → von web/ aus zwei Ebenen hoch.
// Vitest cwd = web/. (Kein Kopieren — SSOT bleibt in specs/.)
const VECTORS_PATH = resolve(process.cwd(), "../../specs/x3dh-vectors.json");

function loadVectors(): Record<string, any> {
  let raw: string;
  try {
    raw = readFileSync(VECTORS_PATH, "utf8");
  } catch {
    throw new Error(
      `KAV-Vektoren nicht gefunden unter ${VECTORS_PATH}. ` +
        `Die Datei specs/x3dh-vectors.json muss als Workspace-Sibling existieren (nicht kopieren).`,
    );
  }
  return JSON.parse(raw);
}

const V = loadVectors();
const utf8 = (s: string) => new TextEncoder().encode(s);

describe("KAT — Wire-Format & Krypto gegen SSOT-Vektoren", () => {
  it("K1: V7 AES-GCM Wire — seal (injizierte Nonce) → wire_b64, open → plaintext (Mehrbyte-UTF-8)", async () => {
    const v = V.V7_aesgcm_wire;
    const key = b64decode(v.key_b64);
    const nonce = b64decode(v.nonce_b64);
    const wire = await sealWire(utf8(v.plaintext_utf8), key, nonce);
    expect(b64encode(wire)).toBe(v.wire_b64);

    const pt = await openWire(b64decode(v.wire_b64), key);
    expect(new TextDecoder().decode(pt)).toBe(v.plaintext_utf8);
  });

  it("K2: V8 Legacy-ECDH Session-Key + Symmetrie", () => {
    const IK_A_priv = hexToBytes(V.privates_hex.IK_A_priv);
    const IK_B_priv = hexToBytes(V.privates_hex.IK_B_priv);
    const IK_A_pub = V.publics_b64.IK_A_pub;
    const IK_B_pub = V.publics_b64.IK_B_pub;

    const skAB = getSessionKey(IK_A_priv, IK_B_pub);
    expect(b64encode(skAB)).toBe(V.V8_legacy_ecdh_sk.b64);

    const skBA = getSessionKey(IK_B_priv, IK_A_pub);
    expect(b64encode(skBA)).toBe(b64encode(skAB));
  });

  it("K3: HKDF-Parameter-Pin (legacy: salt/info/hash/length)", () => {
    const p = V.hkdf_params.legacy;
    expect(new TextDecoder().decode(HKDF_SALT)).toBe(p.salt);
    expect(p.salt).toBe("schnack-e2e-v1");
    expect(HKDF_INFO.length).toBe(0);
    expect(p.info).toBe("");
    expect(HKDF_LENGTH).toBe(p.length);
    expect(p.hash).toBe("SHA-256");
  });

  it("K4: V10 Web-Identity-Transfer — Encrypt-Seite → wire_b64, Decrypt-Seite → Felder", async () => {
    const v = V.V10_web_identity_transfer;
    const phonePriv = hexToBytes(v.phone_eph_priv_hex);
    const webPriv = hexToBytes(v.web_eph_priv_hex);

    // Transfer-Key-Kontrolle.
    const key = getSessionKey(phonePriv, v.web_eph_pub_b64);
    expect(b64encode(key)).toBe(v.transfer_key_b64);

    // Encrypt-Seite (Nonce injiziert) → exakt wire_b64.
    const nonce = b64decode(v.nonce_b64);
    const wire = await sealWire(utf8(v.plaintext_utf8), key, nonce);
    expect(b64encode(wire)).toBe(v.wire_b64);

    // Decrypt-Seite über die öffentliche API.
    const payload = await decryptIdentityPayload(
      v.wire_b64,
      webPriv,
      v.phone_eph_pub_b64,
    );
    const expected = JSON.parse(v.plaintext_utf8);
    expect(payload.userId).toBe(expected.userId);
    expect(payload.identityPub).toBe(expected.identityPub);
    expect(b64encode(payload.identityPriv)).toBe(expected.identityPriv);
  });

  it("K4b: manipuliertes identityPub → Selfcheck wirft", async () => {
    const v = V.V10_web_identity_transfer;
    const webPriv = hexToBytes(v.web_eph_priv_hex);
    const phonePriv = hexToBytes(v.phone_eph_priv_hex);
    const key = getSessionKey(phonePriv, v.web_eph_pub_b64);

    const tampered = JSON.stringify({
      v: 1,
      userId: "00000000-0000-4000-8000-000000000001",
      identityPriv: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=",
      identityPub: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", // falsch
    });
    const wire = await sealWire(utf8(tampered), key, b64decode(v.nonce_b64));
    await expect(
      decryptIdentityPayload(b64encode(wire), webPriv, v.phone_eph_pub_b64),
    ).rejects.toThrow();
  });

  it("K5: Base64 — Padding-Pflicht, kein URL-safe, Roundtrip", () => {
    const bytes = crypto.getRandomValues(new Uint8Array(37));
    expect(b64encode(b64decode(b64encode(bytes)))).toBe(b64encode(bytes));
    // URL-safe-Alphabet muss abgelehnt werden.
    expect(() => b64decode("aa-_")).toThrow();
    // fehlendes Padding (Länge nicht % 4) muss abgelehnt werden.
    expect(() => b64decode("AAA")).toThrow();
  });

  it("K6: Wire-Negativ — gekipptes Tag-/CT-Byte → openWire wirft", async () => {
    const v = V.V7_aesgcm_wire;
    const key = b64decode(v.key_b64);
    const wire = b64decode(v.wire_b64);
    const tampered = wire.slice();
    const last = tampered.length - 1;
    tampered[last] = (tampered[last] ?? 0) ^ 0x01; // letztes Tag-Byte kippen
    await expect(openWire(tampered, key)).rejects.toThrow();
  });
});
