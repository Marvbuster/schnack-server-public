// Standard-Base64 (RFC 4648, MIT Padding, KEIN URL-safe).
// Kontrakt-relevant: die Wire-Formate der Apps nutzen ausschließlich Standard-Base64.

const B64_STD = /^[A-Za-z0-9+/]*={0,2}$/;

export function b64encode(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000; // chunked, um Call-Stack-Limits bei großen Arrays zu vermeiden
  for (let i = 0; i < bytes.length; i += chunk) {
    const sub = bytes.subarray(i, i + chunk);
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

export function b64decode(s: string): Uint8Array {
  if (typeof s !== "string" || s.length === 0) {
    throw new Error("b64decode: leerer/ungültiger Input");
  }
  // Standard-Base64 erzwingen: kein URL-safe, korrekte Padding-Länge.
  if (s.length % 4 !== 0 || !B64_STD.test(s)) {
    throw new Error("b64decode: ungültiges Base64 (Standard, mit Padding erwartet)");
  }
  const binary = atob(s);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}
