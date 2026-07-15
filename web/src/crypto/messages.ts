// Nachrichten-Krypto (§5.3, §5.8). Legacy-ECDH, per-Recipient-Payloads, senderIdentityKey.
import { fetchBundle, invalidateBundle } from "../api/keys";
import type { MessageDTO, RecipientPayload } from "../api/types";
import { b64decode, b64encode } from "./base64";
import { derivePublicKey, getSessionKey } from "./ecdh";
import { openWire, sealWire } from "./wire";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Verschlüsselt Text mit einem bereits abgeleiteten Session-Key → Base64-Wire. */
export async function encryptText(text: string, sessionKey: Uint8Array): Promise<string> {
  const wire = await sealWire(encoder.encode(text), sessionKey);
  return b64encode(wire);
}

/**
 * Verschlüsselt `text` für alle Teilnehmer INKLUSIVE SELF.
 * Pro Empfänger: eigener Session-Key = ECDH(myIdentityPriv, recipientIdentityPub).
 * senderIdentityKey = eigener Identity-Pubkey (Base64) — pro Row mitgegeben.
 */
export async function encryptForRecipients(
  text: string,
  participantIds: string[],
  identityPriv: Uint8Array,
): Promise<RecipientPayload[]> {
  const myPubB64 = b64encode(derivePublicKey(identityPriv));
  // SELF garantiert enthalten, Duplikate entfernen.
  const ids = Array.from(new Set(participantIds));
  const out: RecipientPayload[] = [];
  for (const userId of ids) {
    const bundle = await fetchBundle(userId);
    const sessionKey = getSessionKey(identityPriv, bundle.identityKey);
    const content = await encryptText(text, sessionKey);
    out.push({ userId, content, senderIdentityKey: myPubB64 });
  }
  return out;
}

/**
 * Entschlüsselt eine empfangene Nachricht → Klartext, oder `null` bei Fehler/leerem Content.
 * Pubkey = msg.senderIdentityKey ?? (Bundle des Senders).identityKey.
 * Refetch-on-Fail: bei Decrypt-Fehler Bundle-Cache invalidieren, EINMAL frisch laden,
 * erneut versuchen; dann `null`.
 *
 * Bewusst KEIN lokalisierter Fallback-String hier — der wäre sprach-fest und würde beim Caching
 * die Alt-Sprache einfrieren (Sentinel-Refactor, i18n.md §7.1). Der Aufrufer bildet aus `null`
 * einen sprach-neutralen `decrypt_failed`-Sentinel und lokalisiert erst zur Renderzeit.
 */
export async function decryptMessage(
  msg: Pick<MessageDTO, "content" | "senderIdentityKey" | "senderId">,
  identityPriv: Uint8Array,
): Promise<string | null> {
  if (!msg.content) return null;

  const attempt = async (senderPubB64: string): Promise<string> => {
    const sessionKey = getSessionKey(identityPriv, senderPubB64);
    const pt = await openWire(b64decode(msg.content as string), sessionKey);
    return decoder.decode(pt);
  };

  // 1) Bevorzugt der Row-eigene senderIdentityKey (überlebt Sender-Key-Rotation).
  if (msg.senderIdentityKey) {
    try {
      return await attempt(msg.senderIdentityKey);
    } catch {
      return null; // senderIdentityKey ist autoritativ; kein Refetch sinnvoll
    }
  }

  // 2) Sonst über das Sender-Bundle, mit genau EINEM Refetch-Retry.
  try {
    const bundle = await fetchBundle(msg.senderId);
    return await attempt(bundle.identityKey);
  } catch {
    try {
      invalidateBundle(msg.senderId);
      const fresh = await fetchBundle(msg.senderId);
      return await attempt(fresh.identityKey);
    } catch {
      return null;
    }
  }
}

/** Erzeugt einen frischen 32-Byte Media-Key (AES-256) für eine Medien-Nachricht. */
export function generateMediaKey(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}

/**
 * Verschlüsselt eine Caption (ggf. leer) für alle Teilnehmer INKLUSIVE SELF UND wrappt den
 * `mediaKey` pro Empfänger. Gegenstück zu {@link decryptIncomingMediaKey}:
 * `encMediaKey = sealWire(UTF8(Base64(mediaKey)), sessionKey)` — es wird der **Base64-String**
 * des Keys verschlüsselt, nicht die rohen 32 Byte (Cross-Platform-Contract, s. e2e-media-Spec).
 */
export async function encryptForRecipientsWithMedia(
  caption: string,
  participantIds: string[],
  identityPriv: Uint8Array,
  mediaKey: Uint8Array,
): Promise<RecipientPayload[]> {
  const myPubB64 = b64encode(derivePublicKey(identityPriv));
  const keyAsB64 = encoder.encode(b64encode(mediaKey)); // Base64-STRING als Bytes
  const ids = Array.from(new Set(participantIds));
  const out: RecipientPayload[] = [];
  for (const userId of ids) {
    const bundle = await fetchBundle(userId);
    const sessionKey = getSessionKey(identityPriv, bundle.identityKey);
    const content = await encryptText(caption, sessionKey);
    const encMediaKey = b64encode(await sealWire(keyAsB64, sessionKey));
    out.push({ userId, content, senderIdentityKey: myPubB64, encMediaKey });
  }
  return out;
}

/**
 * Entschlüsselt einen per-Recipient encMediaKey (Base64-Wire) → 32B Media-Key.
 *
 * WICHTIG (Parität zu iOS/Android): der Sender verschlüsselt NICHT die rohen 32 Key-Bytes,
 * sondern deren **Base64-String** (Android `SessionManager.encryptForRecipientsWithMediaKey`:
 * `encrypt(Base64.encodeToString(mediaKey), sessionKey)`). Der Klartext aus `openWire` ist
 * also die UTF-8-Repräsentation eines 44-Zeichen-Base64-Strings → erst als Text lesen,
 * dann base64-dekodieren, sonst landet ein 44-Byte-„Key" im AES-Import (→ Fehler).
 */
export async function decryptMediaKey(
  encMediaKeyB64: string,
  sessionKey: Uint8Array,
): Promise<Uint8Array> {
  const plain = await openWire(b64decode(encMediaKeyB64), sessionKey);
  return b64decode(decoder.decode(plain));
}

/**
 * Leitet den 32B Media-Key aus dem `encMediaKey` einer eingehenden Nachricht ab —
 * gleiche Session-Key-Ableitung wie {@link decryptMessage} (senderIdentityKey bevorzugt,
 * sonst Sender-Bundle mit EINEM Refetch-Retry). null bei Fehler.
 */
export async function decryptIncomingMediaKey(
  msg: Pick<MessageDTO, "encMediaKey" | "senderIdentityKey" | "senderId">,
  identityPriv: Uint8Array,
): Promise<Uint8Array | null> {
  if (!msg.encMediaKey) return null;
  const enc = msg.encMediaKey;
  const attempt = (pubB64: string) => decryptMediaKey(enc, getSessionKey(identityPriv, pubB64));

  if (msg.senderIdentityKey) {
    try {
      return await attempt(msg.senderIdentityKey);
    } catch {
      return null;
    }
  }
  try {
    const bundle = await fetchBundle(msg.senderId);
    return await attempt(bundle.identityKey);
  } catch {
    try {
      invalidateBundle(msg.senderId);
      const fresh = await fetchBundle(msg.senderId);
      return await attempt(fresh.identityKey);
    } catch {
      return null;
    }
  }
}
