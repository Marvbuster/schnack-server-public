// QR-Login-Krypto (§2.4, §3). Ephemeral-Erzeugung, Sicherheitscode, Identity-Decrypt.
import { x25519 } from "@noble/curves/ed25519";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { b64decode, b64encode } from "./base64";
import { derivePublicKey, getSessionKey } from "./ecdh";
import { openWire } from "./wire";

export interface EphemeralKeypair {
  priv: Uint8Array; // NIE persistieren — nur Flow-Scope
  pubB64: string;
}

/** Frisches X25519-Ephemeral-Keypair für einen QR-Login-Channel. */
export function generateEphemeral(): EphemeralKeypair {
  const priv = x25519.utils.randomPrivateKey();
  const pub = x25519.getPublicKey(priv);
  return { priv, pubB64: b64encode(pub) };
}

/**
 * Sicherheitscode (§2.4): UPPERCASE(HEX(SHA-256(channelId + "." + webPub_b64))[0..7])
 * formatiert als "XXXX-XXXX". Browser und Handy berechnen ihn unabhängig identisch.
 */
export function securityCode(channelId: string, webPubB64: string): string {
  const digest = sha256(new TextEncoder().encode(`${channelId}.${webPubB64}`));
  const hex = bytesToHex(digest).slice(0, 8).toUpperCase();
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}`;
}

export interface IdentityPayload {
  userId: string;
  identityPriv: Uint8Array; // rohe 32B des Curve25519-Identity-Private-Keys
  identityPub: string; // Base64 des zugehörigen Pubkeys
}

/**
 * Entschlüsselt das vom Handy übertragene Identity-Payload und prüft die Integrität
 * (derivePub(identityPriv) === identityPub). Wirft bei Decrypt- oder Mismatch-Fehler.
 */
export async function decryptIdentityPayload(
  wireB64: string,
  webEphPriv: Uint8Array,
  phoneEphPubB64: string,
): Promise<IdentityPayload> {
  const key = getSessionKey(webEphPriv, phoneEphPubB64);
  const ptBytes = await openWire(b64decode(wireB64), key);
  const json = JSON.parse(new TextDecoder().decode(ptBytes)) as unknown;

  if (typeof json !== "object" || json === null) {
    throw new Error("Identity-Payload: kein JSON-Objekt");
  }
  const obj = json as Record<string, unknown>;
  const { userId, identityPriv, identityPub } = obj;
  if (
    typeof userId !== "string" ||
    typeof identityPriv !== "string" ||
    typeof identityPub !== "string"
  ) {
    throw new Error("Identity-Payload: Pflichtfelder fehlen/ungültig");
  }

  const privBytes = b64decode(identityPriv);
  if (privBytes.length !== 32) {
    throw new Error("Identity-Payload: identityPriv ist nicht 32 Byte");
  }

  // Integritäts-Selfcheck: der aus dem Private abgeleitete Pub MUSS identityPub ergeben.
  const derivedPub = b64encode(derivePublicKey(privBytes));
  if (derivedPub !== identityPub) {
    throw new Error("Identity-Payload: Pubkey-Selfcheck fehlgeschlagen");
  }

  return { userId, identityPriv: privBytes, identityPub };
}
