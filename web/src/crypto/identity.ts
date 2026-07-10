// At-rest-verschlüsselte Ablage von Identity-Private-Key + RefreshToken im Browser (§5.6).
//
// Modell:
//  - Ein NON-EXTRACTABLE AES-GCM-256 Wrap-Key (CryptoKey) wird in IndexedDB abgelegt.
//    Er ist nicht exportierbar → das bloße Kopieren der IDB-Dateien vom Datenträger
//    genügt NICHT, um an die Klartexte zu kommen.
//  - identityPriv (32B) und refreshToken werden mit diesem Key AES-GCM-verschlüsselt
//    (Wire-Format nonce(12)||ct||tag(16)) als Blobs gespeichert.
//  - Ehrliche Grenze: In-Origin-XSS kann die Laufzeitwerte abgreifen → dagegen hilft nur CSP.
//
// Access-JWT wird NIE hier gespeichert (nur RAM, §5.6).
import { clear as idbClear, createStore, del, get, set } from "idb-keyval";
import { IDB_DB_NAME } from "../config";

const store = createStore(IDB_DB_NAME, "keyval");

const K_WRAP = "wrapKey";
const K_IDENTITY = "identityPrivBlob";
const K_REFRESH = "refreshTokenBlob";

const NONCE_LEN = 12;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const bs = (u: Uint8Array): BufferSource => u as unknown as BufferSource;

async function getWrapKey(): Promise<CryptoKey> {
  const existing = await get<CryptoKey>(K_WRAP, store);
  if (existing) return existing;
  // extractable: false — bewusst nicht exportierbar.
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
  await set(K_WRAP, key, store);
  return key;
}

async function sealBlob(key: CryptoKey, plaintext: Uint8Array): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(NONCE_LEN));
  const ctWithTag = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: bs(iv) }, key, bs(plaintext)),
  );
  const wire = new Uint8Array(NONCE_LEN + ctWithTag.length);
  wire.set(iv, 0);
  wire.set(ctWithTag, NONCE_LEN);
  return wire;
}

async function openBlob(key: CryptoKey, wire: Uint8Array): Promise<Uint8Array> {
  const iv = wire.subarray(0, NONCE_LEN);
  const ctWithTag = wire.subarray(NONCE_LEN);
  return new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: bs(iv) }, key, bs(ctWithTag)),
  );
}

export interface StoredSession {
  identityPriv: Uint8Array;
  refreshToken: string;
}

/** Lädt Identity + RefreshToken, oder null wenn (noch) nichts gespeichert ist. */
export async function load(): Promise<StoredSession | null> {
  const idBlob = await get<Uint8Array>(K_IDENTITY, store);
  const rtBlob = await get<Uint8Array>(K_REFRESH, store);
  if (!idBlob || !rtBlob) return null;
  const key = await getWrapKey();
  try {
    const identityPriv = await openBlob(key, idBlob);
    const refreshToken = decoder.decode(await openBlob(key, rtBlob));
    return { identityPriv, refreshToken };
  } catch {
    return null;
  }
}

/** Speichert Identity + RefreshToken verschlüsselt (Erst-Login). */
export async function store_(identityPriv: Uint8Array, refreshToken: string): Promise<void> {
  const key = await getWrapKey();
  await set(K_IDENTITY, await sealBlob(key, identityPriv), store);
  await set(K_REFRESH, await sealBlob(key, encoder.encode(refreshToken)), store);
}

/** Rotiert nur den RefreshToken (nach /refresh). */
export async function updateRefreshToken(refreshToken: string): Promise<void> {
  const key = await getWrapKey();
  await set(K_REFRESH, await sealBlob(key, encoder.encode(refreshToken)), store);
}

/** Löscht die gesamte lokale Ablage (Logout / Refresh-Fehler). */
export async function clear(): Promise<void> {
  await del(K_IDENTITY, store);
  await del(K_REFRESH, store);
  await del(K_WRAP, store);
  await idbClear(store);
}

export { store_ as store };
