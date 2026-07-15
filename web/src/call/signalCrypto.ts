// E2E-Verschlüsselung des Call-Signalings (video-calls.md §6) — identischer Krypto-Pfad
// wie MessageRecipient.content: Legacy-ECDH-Session-Key + AES-GCM-Wire
// nonce(12)||ct||tag(16), Base64 im Socket-Feld `payload`. Frische Nonce pro Payload
// (jedes Offer, jede Answer, JEDER ICE-Kandidat einzeln) — macht sealWire ohnehin.
import { fetchBundle, invalidateBundle } from "../api/keys";
import { b64decode, b64encode } from "../crypto/base64";
import { derivePublicKey, getSessionKey } from "../crypto/ecdh";
import { openWire, sealWire } from "../crypto/wire";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Plaintext-Schemata (§6.2) — exakt diese Felder, UTF-8-JSON vor Verschlüsselung. */
export interface SdpPlain {
  sdp: string;
}
export interface IcePlain {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
}

/** Eigener Identity-Pubkey (Base64) — Feld `senderIdentityKey` in offer/answer. */
export function myIdentityPubB64(identityPriv: Uint8Array): string {
  return b64encode(derivePublicKey(identityPriv));
}

/** Session-Key zum Peer über dessen Key-Bundle (Encrypt-Pfad des Callers, §6.1). */
export async function sessionKeyForPeer(
  peerId: string,
  identityPriv: Uint8Array,
): Promise<Uint8Array> {
  const bundle = await fetchBundle(peerId);
  return getSessionKey(identityPriv, bundle.identityKey);
}

/** Verschlüsselt ein Signaling-Objekt → Base64-Payload (§6.2 Encrypt). */
export async function sealSignal(obj: SdpPlain | IcePlain, sessionKey: Uint8Array): Promise<string> {
  const wire = await sealWire(encoder.encode(JSON.stringify(obj)), sessionKey);
  return b64encode(wire);
}

/** Entschlüsselt eine Base64-Payload mit bekanntem Session-Key. Wirft bei Fehler. */
export async function openSignal<T>(payloadB64: string, sessionKey: Uint8Array): Promise<T> {
  const pt = await openWire(b64decode(payloadB64), sessionKey);
  return JSON.parse(decoder.decode(pt)) as T;
}

/**
 * Decrypt mit §6.4-Refetch-on-Fail: erst `senderIdentityKey` aus dem Event, bei Fehler
 * EINMAL das Bundle des Senders frisch laden und erneut versuchen. Liefert Klartext +
 * den funktionierenden Session-Key (wird für alle weiteren Payloads des Calls gecacht)
 * oder `null` → Event ignorieren (kein Klingeln für nicht entschlüsselbare Calls).
 */
export async function openSignalFrom<T>(
  payloadB64: string,
  senderIdentityKey: string | null,
  senderId: string,
  identityPriv: Uint8Array,
): Promise<{ plain: T; sessionKey: Uint8Array } | null> {
  const attempt = async (pubB64: string) => {
    const sessionKey = getSessionKey(identityPriv, pubB64);
    return { plain: await openSignal<T>(payloadB64, sessionKey), sessionKey };
  };

  if (senderIdentityKey) {
    try {
      return await attempt(senderIdentityKey);
    } catch {
      /* → Bundle-Refetch unten */
    }
  }
  try {
    invalidateBundle(senderId);
    const fresh = await fetchBundle(senderId);
    return await attempt(fresh.identityKey);
  } catch {
    return null;
  }
}
