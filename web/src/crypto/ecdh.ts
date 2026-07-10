// X25519-ECDH + HKDF-SHA256 — Legacy-ECDH-Pfad (X3DH ist DEAKTIVIERT).
// Muss die Ableitung von iOS/Android/Server byte-genau treffen:
//   ss = X25519(myPriv, theirPub)
//   K  = HKDF-SHA256(ikm=ss, salt=UTF8("schnack-e2e-v1"), info="", L=32)
import { x25519 } from "@noble/curves/ed25519";
import { hkdf } from "@noble/hashes/hkdf";
import { sha256 } from "@noble/hashes/sha256";
import { b64decode } from "./base64";

export const HKDF_SALT = new TextEncoder().encode("schnack-e2e-v1");
export const HKDF_INFO = new Uint8Array(0);
export const HKDF_LENGTH = 32;

/** X25519-Public-Key aus rohem 32-Byte-Private-Key ableiten. */
export function derivePublicKey(priv: Uint8Array): Uint8Array {
  return x25519.getPublicKey(priv);
}

/** Rohes 32-Byte ECDH-Shared-Secret (ohne HKDF). */
export function sharedSecret(myPriv: Uint8Array, theirPub: Uint8Array): Uint8Array {
  return x25519.getSharedSecret(myPriv, theirPub);
}

/**
 * Session-Key (AES-256) aus eigenem Private-Key + Base64-Pubkey der Gegenseite.
 * = HKDF-SHA256(X25519(myPriv, theirPub), salt="schnack-e2e-v1", info="", 32B)
 */
export function getSessionKey(myPriv: Uint8Array, theirPubB64: string): Uint8Array {
  const ss = sharedSecret(myPriv, b64decode(theirPubB64));
  return hkdf(sha256, ss, HKDF_SALT, HKDF_INFO, HKDF_LENGTH);
}
