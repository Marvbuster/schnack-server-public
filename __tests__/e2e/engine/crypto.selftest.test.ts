import { describe, it, expect } from 'vitest';
import {
  runCryptoSelfTest,
  VECTORS_AVAILABLE,
  deriveSessionKey,
  generateIdentityKeyPair,
  encryptFor,
  decryptFrom,
  encryptMediaKey,
  decryptMediaKey,
  generateMediaKey,
  encryptBlob,
  decryptBlob,
} from './crypto';

/**
 * ALWAYS-ON (no server needed): proves the Layer-2 ECDH reference crypto is correct
 * by reproducing the binding Layer-1 vectors V7 (AES-GCM wire) + V8 (legacy-ECDH SK)
 * from specs/x3dh-vectors.json. If this is green, the reference user is a trustworthy
 * universal counterpart for the scenario suite.
 */
describe('Engine ECDH reference crypto — KAT self-test (V7 + V8)', () => {
  it.skipIf(!VECTORS_AVAILABLE)('reproduces V7 (AES-GCM wire) and V8 (legacy-ECDH SK) bit-exactly', () => {
    const r = runCryptoSelfTest();
    expect(r.ok).toBe(true);
    expect(r.v7).toBe(true);
    expect(r.v8).toBe(true);
  });

  it('ECDH session key is symmetric between two fresh identities', () => {
    const a = generateIdentityKeyPair();
    const b = generateIdentityKeyPair();
    const ka = deriveSessionKey(a.privB64, b.pubB64);
    const kb = deriveSessionKey(b.privB64, a.pubB64);
    expect(ka.equals(kb)).toBe(true);
    expect(ka.length).toBe(32);
  });

  it('text round-trips through encryptFor/decryptFrom (incl. multibyte)', () => {
    const a = generateIdentityKeyPair();
    const b = generateIdentityKeyPair();
    const text = 'Schnack — Größe! 🎉 пример';
    const wire = encryptFor(a.privB64, b.pubB64, text);
    expect(wire).not.toBe(text);
    expect(decryptFrom(b.privB64, a.pubB64, wire)).toBe(text);
  });

  it('media-key envelope + opaque blob round-trip', () => {
    const a = generateIdentityKeyPair();
    const b = generateIdentityKeyPair();
    const mediaKey = generateMediaKey();
    const env = encryptMediaKey(a.privB64, b.pubB64, mediaKey);
    const recovered = decryptMediaKey(b.privB64, a.pubB64, env);
    expect(recovered.equals(mediaKey)).toBe(true);

    const blob = Buffer.from('opaque encrypted image bytes');
    const wire = encryptBlob(mediaKey, blob);
    expect(decryptBlob(recovered, wire).equals(blob)).toBe(true);
  });
});
