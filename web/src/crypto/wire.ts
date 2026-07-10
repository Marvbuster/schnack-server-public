// AES-GCM-256 Wire-Format — IDENTISCH zu iOS/Android/Server:
//   wire = nonce(12) || ciphertext || tag(16)   (Base64 in JSON, raw bytes für S3)
//
// WebCrypto-FALLSTRICK (bindend):
//   crypto.subtle.encrypt(AES-GCM) liefert `ciphertext || tag` OHNE die Nonce/IV.
//   → sealWire prependet die 12-Byte-Nonce SELBST.
//   → openWire splittet wire[0:12] als IV ab und übergibt den Rest an subtle.decrypt.
// tagLength ist der WebCrypto-Default 128 Bit (= 16 Byte), passend zum Wire-Format.

const NONCE_LEN = 12;
const TAG_LEN = 16;

// WebCrypto erwartet BufferSource (ArrayBuffer-backed); @noble/curves & Co. liefern
// generische Uint8Array<ArrayBufferLike>. Am Krypto-Rand hart casten.
const bs = (u: Uint8Array): BufferSource => u as unknown as BufferSource;

async function importAesKey(key: Uint8Array): Promise<CryptoKey> {
  if (key.length !== 32) {
    throw new Error(`AES-Key muss 32 Byte sein, war ${key.length}`);
  }
  return crypto.subtle.importKey("raw", bs(key), { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

/**
 * Verschlüsselt `plaintext` und liefert das volle Wire-Format nonce(12)||ct||tag(16).
 * Der `nonce`-Parameter existiert NUR für Known-Answer-Tests; produktiv IMMER weglassen
 * (dann wird eine kryptographisch zufällige 12-Byte-Nonce erzeugt).
 */
export async function sealWire(
  plaintext: Uint8Array,
  key: Uint8Array,
  nonce?: Uint8Array,
): Promise<Uint8Array> {
  const iv = nonce ?? crypto.getRandomValues(new Uint8Array(NONCE_LEN));
  if (iv.length !== NONCE_LEN) {
    throw new Error(`Nonce muss ${NONCE_LEN} Byte sein, war ${iv.length}`);
  }
  const cryptoKey = await importAesKey(key);
  const ctWithTag = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: bs(iv), tagLength: TAG_LEN * 8 },
      cryptoKey,
      bs(plaintext),
    ),
  );
  const wire = new Uint8Array(NONCE_LEN + ctWithTag.length);
  wire.set(iv, 0);
  wire.set(ctWithTag, NONCE_LEN);
  return wire;
}

/** Entschlüsselt Wire-Format nonce(12)||ct||tag(16). Wirft bei Auth-Fehler. */
export async function openWire(wire: Uint8Array, key: Uint8Array): Promise<Uint8Array> {
  if (wire.length < NONCE_LEN + TAG_LEN) {
    throw new Error("Wire zu kurz (mindestens nonce(12)+tag(16))");
  }
  const iv = wire.subarray(0, NONCE_LEN);
  const ctWithTag = wire.subarray(NONCE_LEN);
  const cryptoKey = await importAesKey(key);
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: bs(iv), tagLength: TAG_LEN * 8 },
    cryptoKey,
    bs(ctWithTag),
  );
  return new Uint8Array(pt);
}
