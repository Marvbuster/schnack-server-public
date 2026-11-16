import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Layer-1 Interop-Vektoren — NEUTRALE DRITTE IMPLEMENTIERUNG.
 *
 * Dieser Test ist der "Node-Recompute-Guard" aus specs/e2e-crypto-suite.md §Layer-1.
 * Er liest die SSOT `specs/x3dh-vectors.json` und rechnet JEDEN Vektor mit
 * `node:crypto` (X25519, hkdfSync HKDF-SHA256, aes-256-gcm, Ed25519, PBKDF2)
 * unabhängig nach. Stimmen iOS (CryptoKit) UND Android (BouncyCastle) auf
 * denselben falschen Wert überein, würde nur diese dritte Implementierung es fangen.
 *
 * WICHTIG: Dieser Test passt sich NICHT an die JSON an — er rechnet von Grund
 * auf nach und assertet Gleichheit. Schlägt er fehl, ist entweder die JSON
 * oder eine Client-Impl falsch (nicht dieser Test "anzupassen").
 *
 * Krypto-Verträge (specs/encryption-strategy.md + x3dh.md):
 *   - Legacy-ECDH (AKTIVER Standard): HKDF(ECDH(IK_A,IK_B), salt='schnack-e2e-v1', info='')
 *   - X3DH (deaktiviert, Regression): HKDF(ikm, salt='schnack-x3dh-v1', info='schnack-e2e-v1')
 *   - AES-GCM-256, Wire = nonce(12) || ciphertext || tag(16), Base64 in JSON
 *   - KeyBackup: PBKDF2-SHA256 100k, 32B Key, Wire = iv(12) || ct || tag(16)
 */

const VECTORS_PATH = path.resolve(__dirname, '../../specs/x3dh-vectors.json');
// specs/ liegt im Workspace (schnack-master), nicht in diesem Repo. Fehlt der Ordner,
// etwa in einem Einzel-Klon des Server-Repos, wird die Suite übersprungen statt rot.
const VECTORS_AVAILABLE = fs.existsSync(VECTORS_PATH);
if (!VECTORS_AVAILABLE) console.warn(`[vectors] ${VECTORS_PATH} fehlt, Interop-Vektoren übersprungen (specs/ ist Workspace-Sibling).`);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const V: any = VECTORS_AVAILABLE ? JSON.parse(fs.readFileSync(VECTORS_PATH, 'utf8')) : { privates_hex: {}, publics_b64: {} };

// ---- Encoding-Helfer ----
const b64 = (buf: Buffer): string => Buffer.from(buf).toString('base64');
const fromB64 = (s: string): Buffer => Buffer.from(s, 'base64');
const fromHex = (s: string): Buffer => Buffer.from(s, 'hex');

// ---- Raw-Key-Wrapper (PKCS8 / SPKI DER-Präfixe für 32B-Rohschlüssel) ----
const X25519_PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const X25519_SPKI = Buffer.from('302a300506032b656e032100', 'hex');
const ED25519_PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');
const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex');

function x25519Priv(raw32: Buffer): crypto.KeyObject {
  return crypto.createPrivateKey({ key: Buffer.concat([X25519_PKCS8, raw32]), format: 'der', type: 'pkcs8' });
}
function x25519Pub(raw32: Buffer): crypto.KeyObject {
  return crypto.createPublicKey({ key: Buffer.concat([X25519_SPKI, raw32]), format: 'der', type: 'spki' });
}
function ed25519Pub(raw32: Buffer): crypto.KeyObject {
  return crypto.createPublicKey({ key: Buffer.concat([ED25519_SPKI, raw32]), format: 'der', type: 'spki' });
}
function ed25519Priv(raw32: Buffer): crypto.KeyObject {
  return crypto.createPrivateKey({ key: Buffer.concat([ED25519_PKCS8, raw32]), format: 'der', type: 'pkcs8' });
}

/** X25519 ECDH → 32B shared secret (raw). */
function dh(privRaw: Buffer, pubRaw: Buffer): Buffer {
  return crypto.diffieHellman({ privateKey: x25519Priv(privRaw), publicKey: x25519Pub(pubRaw) });
}
/** HKDF-SHA256 → len bytes. */
function hkdf(ikm: Buffer, salt: string, info: string, len: number): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', ikm, Buffer.from(salt, 'utf8'), Buffer.from(info, 'utf8'), len));
}
/** Raw 32B X25519-Pubkey aus Priv ableiten (für Konsistenz-Check). */
function pubFromX(privRaw: Buffer): Buffer {
  return crypto.createPublicKey(x25519Priv(privRaw)).export({ format: 'der', type: 'spki' }).subarray(X25519_SPKI.length) as Buffer;
}
/** Raw 32B Ed25519-Pubkey aus Priv ableiten. */
function pubFromEd(privRaw: Buffer): Buffer {
  return crypto.createPublicKey(ed25519Priv(privRaw)).export({ format: 'der', type: 'spki' }).subarray(ED25519_SPKI.length) as Buffer;
}

/** AES-256-GCM seal → nonce || ct || tag. */
function aesGcmSeal(key: Buffer, nonce: Buffer, plaintext: Buffer): Buffer {
  const c = crypto.createCipheriv('aes-256-gcm', key, nonce);
  const ct = Buffer.concat([c.update(plaintext), c.final()]);
  return Buffer.concat([nonce, ct, c.getAuthTag()]);
}
/** AES-256-GCM open eines nonce(12)||ct||tag(16)-Wire. */
function aesGcmOpen(key: Buffer, wire: Buffer): Buffer {
  const nonce = wire.subarray(0, 12);
  const tag = wire.subarray(wire.length - 16);
  const ct = wire.subarray(12, wire.length - 16);
  const d = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]);
}

// ---- Material laden ----
const priv: Record<string, Buffer> = {};
for (const [k, v] of Object.entries(V.privates_hex as Record<string, string>)) priv[k] = fromHex(v);
const pub: Record<string, Buffer> = {};
for (const [k, v] of Object.entries(V.publics_b64 as Record<string, string>)) pub[k] = fromB64(v);

describe.skipIf(!VECTORS_AVAILABLE)('Interop-Vektoren (Node-Recompute-Guard / neutrale dritte Impl)', () => {
  describe('Key-Material-Konsistenz', () => {
    for (const k of ['IK_A', 'EK_A', 'IK_B', 'SPK_B', 'OPK_B']) {
      it(`${k}: abgeleiteter X25519-Pubkey == publics_b64`, () => {
        expect(b64(pubFromX(priv[`${k}_priv`]))).toBe(b64(pub[`${k}_pub`]));
      });
    }
    it('IKSIG_B: abgeleiteter Ed25519-Pubkey == publics_b64', () => {
      expect(b64(pubFromEd(priv.IKSIG_B_priv))).toBe(b64(pub.IKSIG_B_pub));
    });
  });

  describe('V1 — Ed25519 verify(known-good-sig) == true', () => {
    it('verifiziert die Beispiel-Signatur über die RAW SPK_B-Pub-Bytes', () => {
      const kat = V.V1_ed25519_signed_prekey;
      const msg = fromB64(kat.message_b64);
      const sig = fromB64(kat.example_signature_b64);
      const ok = crypto.verify(null, msg, ed25519Pub(pub.IKSIG_B_pub), sig);
      expect(ok).toBe(true);
      expect(ok).toBe(kat.verify_expected);
    });
    it('message_b64 == SPK_B_pub (signiert werden die Pubkey-Rohbytes, nicht b64-Zeichen)', () => {
      expect(V.V1_ed25519_signed_prekey.message_b64).toBe(V.publics_b64.SPK_B_pub);
    });
  });

  describe('V2 — verify-fail bei gekippter Nachricht', () => {
    it('verify(flipped) == false', () => {
      const kat = V.V1_ed25519_signed_prekey;
      const msg = fromB64(kat.message_b64);
      const sig = fromB64(kat.example_signature_b64);
      const flipped = Buffer.from(msg);
      flipped[0] ^= 0x01;
      expect(crypto.verify(null, flipped, ed25519Pub(pub.IKSIG_B_pub), sig)).toBe(false);
    });
  });

  // 4-DH-Kette: DH1=DH(IK_A,SPK_B), DH2=DH(EK_A,IK_B), DH3=DH(EK_A,SPK_B), DH4=DH(EK_A,OPK_B)
  const DH1 = () => dh(priv.IK_A_priv, pub.SPK_B_pub);
  const DH2 = () => dh(priv.EK_A_priv, pub.IK_B_pub);
  const DH3 = () => dh(priv.EK_A_priv, pub.SPK_B_pub);
  const DH4 = () => dh(priv.EK_A_priv, pub.OPK_B_pub);
  const ikm4 = () => Buffer.concat([DH1(), DH2(), DH3(), DH4()]);
  const ikm3 = () => Buffer.concat([DH1(), DH2(), DH3()]);

  describe('V3 — ikm 4-DH', () => {
    it('DH1||DH2||DH3||DH4 == V3_ikm_4dh_hex', () => {
      expect(ikm4().toString('hex')).toBe(V.V3_ikm_4dh_hex);
    });
  });

  describe('V4 — ikm 3-DH (OTP-Erschöpfung)', () => {
    it('DH1||DH2||DH3 == V4_ikm_3dh_hex', () => {
      expect(ikm3().toString('hex')).toBe(V.V4_ikm_3dh_hex);
    });
  });

  describe('V5 — Session-Key (HKDF X3DH)', () => {
    it('SK(4dh) hex+b64 == V5_sk_4dh', () => {
      const sk = hkdf(ikm4(), 'schnack-x3dh-v1', 'schnack-e2e-v1', 32);
      expect(sk.toString('hex')).toBe(V.V5_sk_4dh.hex);
      expect(b64(sk)).toBe(V.V5_sk_4dh.b64);
    });
    it('SK(3dh) hex+b64 == V5_sk_3dh', () => {
      const sk = hkdf(ikm3(), 'schnack-x3dh-v1', 'schnack-e2e-v1', 32);
      expect(sk.toString('hex')).toBe(V.V5_sk_3dh.hex);
      expect(b64(sk)).toBe(V.V5_sk_3dh.b64);
    });
  });

  describe('V6 — Responder-Symmetrie', () => {
    it('Responder-Ableitung == V5_sk_4dh (== V6 responder_sk_b64)', () => {
      // Responder: DH1=DH(SPK_B,IK_A), DH2=DH(IK_B,EK_A), DH3=DH(SPK_B,EK_A), DH4=DH(OPK_B,EK_A)
      const rIkm = Buffer.concat([
        dh(priv.SPK_B_priv, pub.IK_A_pub),
        dh(priv.IK_B_priv, pub.EK_A_pub),
        dh(priv.SPK_B_priv, pub.EK_A_pub),
        dh(priv.OPK_B_priv, pub.EK_A_pub),
      ]);
      const rSk = hkdf(rIkm, 'schnack-x3dh-v1', 'schnack-e2e-v1', 32);
      expect(b64(rSk)).toBe(V.V6_symmetry.responder_sk_b64);
      expect(b64(rSk)).toBe(V.V5_sk_4dh.b64);
    });
  });

  describe('V7 — AES-GCM-256 Wire-KAT (bindend, deterministisch bei fixem Key+Nonce)', () => {
    const kat = V.V7_aesgcm_wire;
    it('hat _id und _binding gesetzt', () => {
      expect(kat._id).toBe('V7');
      expect(kat._binding).toBe(true);
    });
    it('nonce ist exakt 12 Byte', () => {
      expect(fromB64(kat.nonce_b64).length).toBe(12);
    });
    it('key ist exakt 32 Byte', () => {
      expect(fromB64(kat.key_b64).length).toBe(32);
    });
    it('seal(key, nonce, utf8(plaintext)) == wire_b64 (bit-genau)', () => {
      const key = fromB64(kat.key_b64);
      const nonce = fromB64(kat.nonce_b64);
      const pt = Buffer.from(kat.plaintext_utf8, 'utf8');
      const wire = aesGcmSeal(key, nonce, pt);
      expect(b64(wire)).toBe(kat.wire_b64);
    });
    it('open(wire) == plaintext (Roundtrip)', () => {
      const key = fromB64(kat.key_b64);
      const wire = fromB64(kat.wire_b64);
      expect(aesGcmOpen(key, wire).toString('utf8')).toBe(kat.plaintext_utf8);
    });
    it('Wire-Layout: nonce(12) || ct || tag(16)', () => {
      const wire = fromB64(kat.wire_b64);
      expect(wire.subarray(0, 12)).toEqual(fromB64(kat.nonce_b64));
      const expectedLen = 12 + Buffer.from(kat.plaintext_utf8, 'utf8').length + 16;
      expect(wire.length).toBe(expectedLen);
    });
  });

  describe('V8 — Legacy-ECDH Session-Key (AKTIVER Standard)', () => {
    it('HKDF(ECDH(IK_A,IK_B), salt=schnack-e2e-v1, info=\'\') == V8', () => {
      const shared = dh(priv.IK_A_priv, pub.IK_B_pub);
      const sk = hkdf(shared, 'schnack-e2e-v1', '', 32);
      expect(b64(sk)).toBe(V.V8_legacy_ecdh_sk.b64);
    });
    it('ECDH ist symmetrisch (IK_B×IK_A == IK_A×IK_B)', () => {
      const a = dh(priv.IK_A_priv, pub.IK_B_pub);
      const b = dh(priv.IK_B_priv, pub.IK_A_pub);
      expect(a.equals(b)).toBe(true);
    });
  });

  describe('V9 — KeyBackup-KAT (PBKDF2-SHA256 100k + AES-GCM)', () => {
    const kat = V.V9_key_backup;
    const derivedKey = () =>
      crypto.pbkdf2Sync(Buffer.from(kat.password, 'utf8'), fromB64(kat.salt_b64), kat.iterations, 32, 'sha256');

    it('hat _id und _binding gesetzt', () => {
      expect(kat._id).toBe('V9');
      expect(kat._binding).toBe(true);
    });
    it('iterations == 100000, salt 16B, iv 12B', () => {
      expect(kat.iterations).toBe(100000);
      expect(fromB64(kat.salt_b64).length).toBe(16);
      expect(fromB64(kat.iv_b64).length).toBe(12);
    });
    it('PBKDF2 derived_key == derived_key_b64', () => {
      expect(b64(derivedKey())).toBe(kat.derived_key_b64);
    });
    it('legacy (32B Plaintext): seal == legacy_wire_b64', () => {
      const pt = fromHex(kat.legacy_plaintext_hex);
      expect(pt.length).toBe(32);
      const wire = aesGcmSeal(derivedKey(), fromB64(kat.iv_b64), pt);
      expect(b64(wire)).toBe(kat.legacy_wire_b64);
    });
    it('x3dh (64B Plaintext): seal == x3dh_wire_b64', () => {
      const pt = fromHex(kat.x3dh_plaintext_hex);
      expect(pt.length).toBe(64);
      const wire = aesGcmSeal(derivedKey(), fromB64(kat.iv_b64), pt);
      expect(b64(wire)).toBe(kat.x3dh_wire_b64);
    });
    it('Restore-Roundtrip: open(legacy_wire) == 32B IK_priv', () => {
      const pt = aesGcmOpen(derivedKey(), fromB64(kat.legacy_wire_b64));
      expect(pt.toString('hex')).toBe(kat.legacy_plaintext_hex);
      expect(pt.length).toBe(32);
    });
    it('Restore-Roundtrip: open(x3dh_wire) == 64B IK_priv||IK_sig_priv', () => {
      const pt = aesGcmOpen(derivedKey(), fromB64(kat.x3dh_wire_b64));
      expect(pt.toString('hex')).toBe(kat.x3dh_plaintext_hex);
      expect(pt.length).toBe(64);
      // x3dh-Plaintext beginnt mit dem Legacy-Plaintext (IK_priv) → Format-Diskriminierung per Länge
      expect(pt.subarray(0, 32).toString('hex')).toBe(kat.legacy_plaintext_hex);
    });
  });

  describe('V10 — Web-Identity-Transfer-KAT (QR-Login, Ephemeral↔Ephemeral)', () => {
    const kat = V.V10_web_identity_transfer;
    const phonePriv = () => fromHex(kat.phone_eph_priv_hex);
    const webPriv = () => fromHex(kat.web_eph_priv_hex);
    const phonePub = () => fromB64(kat.phone_eph_pub_b64);
    const webPub = () => fromB64(kat.web_eph_pub_b64);

    it('hat _id und _binding gesetzt', () => {
      expect(kat._id).toBe('V10');
      expect(kat._binding).toBe(true);
    });
    it('Ephemeral-Pubkeys sind aus den Privkeys ableitbar', () => {
      expect(b64(pubFromX(phonePriv()))).toBe(kat.phone_eph_pub_b64);
      expect(b64(pubFromX(webPriv()))).toBe(kat.web_eph_pub_b64);
    });
    it('ECDH ist symmetrisch (phone×web == web×phone)', () => {
      expect(dh(phonePriv(), webPub()).equals(dh(webPriv(), phonePub()))).toBe(true);
    });
    it("transfer_key = HKDF(ECDH, salt=schnack-e2e-v1, info='') == transfer_key_b64", () => {
      const k = hkdf(dh(phonePriv(), webPub()), 'schnack-e2e-v1', '', 32);
      expect(b64(k)).toBe(kat.transfer_key_b64);
    });
    it('transfer_key == V8_legacy_ecdh_sk (nutzt exakt dieselbe Primitive)', () => {
      expect(kat.transfer_key_b64).toBe(V.V8_legacy_ecdh_sk.b64);
    });
    it('nonce == V7-Nonce (konsistent gepinnt), 12 Byte', () => {
      expect(kat.nonce_b64).toBe(V.V7_aesgcm_wire.nonce_b64);
      expect(fromB64(kat.nonce_b64).length).toBe(12);
    });
    it('seal(transfer_key, nonce, utf8(plaintext)) == wire_b64 (bit-genau)', () => {
      const key = fromB64(kat.transfer_key_b64);
      const nonce = fromB64(kat.nonce_b64);
      const pt = Buffer.from(kat.plaintext_utf8, 'utf8');
      expect(b64(aesGcmSeal(key, nonce, pt))).toBe(kat.wire_b64);
    });
    it('open(wire) == plaintext (Decrypt-Seite, Roundtrip)', () => {
      const key = fromB64(kat.transfer_key_b64);
      const wire = fromB64(kat.wire_b64);
      expect(aesGcmOpen(key, wire).toString('utf8')).toBe(kat.plaintext_utf8);
    });
    it('Payload-identityPub == derivePub(identityPriv) (Web-Selfcheck greift)', () => {
      const payload = JSON.parse(kat.plaintext_utf8);
      const priv = fromB64(payload.identityPriv);
      expect(b64(pubFromX(priv))).toBe(payload.identityPub);
    });
    it('Wire-Layout: nonce(12) || ct || tag(16)', () => {
      const wire = fromB64(kat.wire_b64);
      expect(wire.subarray(0, 12)).toEqual(fromB64(kat.nonce_b64));
      const expectedLen = 12 + Buffer.from(kat.plaintext_utf8, 'utf8').length + 16;
      expect(wire.length).toBe(expectedLen);
    });
  });

  describe('hkdf_params — gepinnte KDF-Parameter pro Pfad', () => {
    it('legacy salt/info/hash/length', () => {
      expect(V.hkdf_params.legacy).toEqual({ salt: 'schnack-e2e-v1', info: '', hash: 'SHA-256', length: 32 });
    });
    it('x3dh salt/info/hash/length', () => {
      expect(V.hkdf_params.x3dh).toEqual({ salt: 'schnack-x3dh-v1', info: 'schnack-e2e-v1', hash: 'SHA-256', length: 32 });
    });
    it('V8 lässt sich aus hkdf_params.legacy reproduzieren', () => {
      const p = V.hkdf_params.legacy;
      const sk = hkdf(dh(priv.IK_A_priv, pub.IK_B_pub), p.salt, p.info, p.length);
      expect(b64(sk)).toBe(V.V8_legacy_ecdh_sk.b64);
    });
    it('V5 lässt sich aus hkdf_params.x3dh reproduzieren', () => {
      const p = V.hkdf_params.x3dh;
      const sk = hkdf(ikm4(), p.salt, p.info, p.length);
      expect(b64(sk)).toBe(V.V5_sk_4dh.b64);
    });
  });
});
