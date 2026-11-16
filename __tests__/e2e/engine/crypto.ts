/**
 * Layer-2 Engine — ECDH Reference Crypto (the universal counterpart).
 *
 * This is the KAT-verified Node reference crypto from specs/e2e-crypto-suite.md
 * §Layer-2.2. The ACTIVE scheme is LEGACY-ECDH (X3DH is deactivated — see
 * specs/encryption-strategy.md):
 *
 *   key  = HKDF-SHA256( X25519-ECDH(myIdentityPriv, peerIdentityPub),
 *                       salt = 'schnack-e2e-v1', info = '' )   → 32 bytes
 *   wire = nonce(12) || ciphertext || tag(16)                  (AES-256-GCM)
 *   JSON transport = Base64(wire)
 *
 * The reference is PROVABLY correct: runCryptoSelfTest() reproduces vector V8
 * (legacy-ECDH session key) and V7 (AES-GCM wire) from specs/x3dh-vectors.json
 * bit-exactly. This is the same recompute logic as __tests__/interop-vectors.test.ts,
 * extracted here so the scenario engine and the Layer-1 guard share one source.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// engine -> e2e -> __tests__ -> schnack-server -> <repo root> -> specs
export const VECTORS_PATH = path.resolve(HERE, '../../../../specs/x3dh-vectors.json');
// specs/ liegt im Workspace (schnack-master), nicht in diesem Repo. Fehlt der Ordner,
// etwa in einem Einzel-Klon des Server-Repos, werden die Vektor-Tests übersprungen.
export const VECTORS_AVAILABLE = fs.existsSync(VECTORS_PATH);
if (!VECTORS_AVAILABLE) console.warn(`[vectors] ${VECTORS_PATH} fehlt, KAT-Self-Tests übersprungen (specs/ ist Workspace-Sibling).`);

// ---- Crypto contract constants (legacy-ECDH = active path) ----
export const HKDF_SALT = 'schnack-e2e-v1';
export const HKDF_INFO = '';
export const KEY_LEN = 32; // AES-256
export const NONCE_LEN = 12;
export const TAG_LEN = 16;

// ---- Encoding helpers ----
export const b64 = (buf: Buffer | Uint8Array): string => Buffer.from(buf).toString('base64');
export const fromB64 = (s: string): Buffer => Buffer.from(s, 'base64');
export const fromHex = (s: string): Buffer => Buffer.from(s, 'hex');

// ---- Raw-key DER wrappers (PKCS8 / SPKI prefixes for 32-byte raw keys) ----
const X25519_PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex'); // 16 bytes
const X25519_SPKI = Buffer.from('302a300506032b656e032100', 'hex'); // 12 bytes

function x25519PrivFromRaw(raw32: Buffer): crypto.KeyObject {
  return crypto.createPrivateKey({ key: Buffer.concat([X25519_PKCS8, raw32]), format: 'der', type: 'pkcs8' });
}
function x25519PubFromRaw(raw32: Buffer): crypto.KeyObject {
  return crypto.createPublicKey({ key: Buffer.concat([X25519_SPKI, raw32]), format: 'der', type: 'spki' });
}
function rawPrivOf(key: crypto.KeyObject): Buffer {
  return key.export({ format: 'der', type: 'pkcs8' }).subarray(X25519_PKCS8.length) as Buffer;
}
function rawPubOf(key: crypto.KeyObject): Buffer {
  return key.export({ format: 'der', type: 'spki' }).subarray(X25519_SPKI.length) as Buffer;
}

export interface KeyPair {
  privB64: string;
  pubB64: string;
}

/** Fresh X25519 identity key pair — raw 32-byte keys, Base64-encoded. */
export function generateIdentityKeyPair(): KeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  return { privB64: b64(rawPrivOf(privateKey)), pubB64: b64(rawPubOf(publicKey)) };
}

/** Derive the raw 32-byte X25519 public key for a given raw private key (Base64). */
export function publicFromPrivate(privB64: string): string {
  const pub = crypto.createPublicKey(x25519PrivFromRaw(fromB64(privB64)));
  return b64(rawPubOf(pub));
}

/** X25519 ECDH → 32-byte shared secret (raw). */
function dh(privRaw: Buffer, pubRaw: Buffer): Buffer {
  return crypto.diffieHellman({ privateKey: x25519PrivFromRaw(privRaw), publicKey: x25519PubFromRaw(pubRaw) });
}

/** HKDF-SHA256 → `len` bytes. */
function hkdf(ikm: Buffer, salt: string, info: string, len: number): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', ikm, Buffer.from(salt, 'utf8'), Buffer.from(info, 'utf8'), len));
}

/**
 * Derive the symmetric session key for a peer (the ACTIVE legacy-ECDH path).
 * key = HKDF-SHA256(ECDH(myPriv, peerPub), salt='schnack-e2e-v1', info=''). Symmetric:
 * deriveSessionKey(myPriv, peerPub) === deriveSessionKey(peerPriv, myPub).
 */
export function deriveSessionKey(myPrivB64: string, peerPubB64: string): Buffer {
  const shared = dh(fromB64(myPrivB64), fromB64(peerPubB64));
  return hkdf(shared, HKDF_SALT, HKDF_INFO, KEY_LEN);
}

// ---- AES-256-GCM wire (nonce(12) || ct || tag(16)) ----
export function sealWire(key: Buffer, plaintext: Buffer, nonce?: Buffer): Buffer {
  const iv = nonce ?? crypto.randomBytes(NONCE_LEN);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(plaintext), c.final()]);
  return Buffer.concat([iv, ct, c.getAuthTag()]);
}
export function openWire(key: Buffer, wire: Buffer): Buffer {
  const iv = wire.subarray(0, NONCE_LEN);
  const tag = wire.subarray(wire.length - TAG_LEN);
  const ct = wire.subarray(NONCE_LEN, wire.length - TAG_LEN);
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]);
}

// ---- High-level message crypto (peer-keyed) ----

/** Encrypt UTF-8 text for a peer identity pubkey → Base64 wire. */
export function encryptFor(myPrivB64: string, peerPubB64: string, text: string): string {
  const key = deriveSessionKey(myPrivB64, peerPubB64);
  return b64(sealWire(key, Buffer.from(text, 'utf8')));
}

/** Decrypt a Base64 wire from a sender identity pubkey → UTF-8 text. */
export function decryptFrom(myPrivB64: string, senderPubB64: string, wireB64: string): string {
  const key = deriveSessionKey(myPrivB64, senderPubB64);
  return openWire(key, fromB64(wireB64)).toString('utf8');
}

// ---- Media-key envelope (per-recipient encrypted media key) ----

/** Fresh random 32-byte media key (the AES-256 key the blob itself is encrypted with). */
export function generateMediaKey(): Buffer {
  return crypto.randomBytes(KEY_LEN);
}

/** Wrap a raw media key for a peer (session-key AES-GCM envelope) → Base64. */
export function encryptMediaKey(myPrivB64: string, peerPubB64: string, rawKey: Buffer): string {
  const key = deriveSessionKey(myPrivB64, peerPubB64);
  return b64(sealWire(key, rawKey));
}

/** Unwrap a media-key envelope from a sender → raw 32-byte media key. */
export function decryptMediaKey(myPrivB64: string, senderPubB64: string, encB64: string): Buffer {
  const key = deriveSessionKey(myPrivB64, senderPubB64);
  return openWire(key, fromB64(encB64));
}

/** Encrypt an opaque media blob under a raw media key → wire bytes (raw, not Base64). */
export function encryptBlob(mediaKey: Buffer, bytes: Buffer): Buffer {
  return sealWire(mediaKey, bytes);
}
/** Decrypt an opaque media blob wire under a raw media key → original bytes. */
export function decryptBlob(mediaKey: Buffer, wire: Buffer): Buffer {
  return openWire(mediaKey, wire);
}

// ---- Self-test against the pinned Layer-1 vectors (V7 + V8) ----

export interface SelfTestResult {
  ok: boolean;
  v7: boolean;
  v8: boolean;
  details: string;
}

/**
 * Prove the reference crypto reproduces the binding cross-platform vectors:
 *   V8 — legacy-ECDH session key  HKDF(ECDH(IK_A,IK_B), salt='schnack-e2e-v1', info='')
 *   V7 — AES-GCM wire (fixed key+nonce → deterministic full ciphertext)
 * Throws if either mismatches (so the engine refuses to drive scenarios with broken crypto).
 */
export function runCryptoSelfTest(): SelfTestResult {
  const V = JSON.parse(fs.readFileSync(VECTORS_PATH, 'utf8'));

  // V8 — legacy-ECDH SK (the ACTIVE path). Derive from the pinned raw privates/publics.
  const IK_A_priv = fromHex(V.privates_hex.IK_A_priv);
  const IK_B_pub = fromB64(V.publics_b64.IK_B_pub);
  const v8Key = hkdf(dh(IK_A_priv, IK_B_pub), V.hkdf_params.legacy.salt, V.hkdf_params.legacy.info, KEY_LEN);
  const v8 = b64(v8Key) === V.V8_legacy_ecdh_sk.b64;

  // Cross-check via the public deriveSessionKey() API (raw priv/pub → b64) to prove
  // the engine's own entrypoint (not just the internal dh()) is correct.
  const v8ViaApi =
    b64(deriveSessionKey(b64(IK_A_priv), V.publics_b64.IK_B_pub)) === V.V8_legacy_ecdh_sk.b64;

  // V7 — AES-GCM wire KAT (fixed key + fixed nonce → bit-exact ciphertext).
  const kat = V.V7_aesgcm_wire;
  const wire = sealWire(fromB64(kat.key_b64), Buffer.from(kat.plaintext_utf8, 'utf8'), fromB64(kat.nonce_b64));
  const v7Seal = b64(wire) === kat.wire_b64;
  const v7Open = openWire(fromB64(kat.key_b64), fromB64(kat.wire_b64)).toString('utf8') === kat.plaintext_utf8;
  const v7 = v7Seal && v7Open;

  const ok = v7 && v8 && v8ViaApi;
  const details =
    `V7(seal=${v7Seal},open=${v7Open}) V8(direct=${v8},api=${v8ViaApi}) ` +
    `salt='${HKDF_SALT}' wire=nonce(${NONCE_LEN})||ct||tag(${TAG_LEN})`;

  if (!ok) {
    throw new Error(
      `ECDH reference crypto self-test FAILED — refusing to drive scenarios. ${details}`,
    );
  }
  return { ok, v7, v8: v8 && v8ViaApi, details };
}
