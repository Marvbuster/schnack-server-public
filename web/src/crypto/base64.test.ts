import { describe, expect, it } from "vitest";
import { b64decode, b64encode } from "./base64";

describe("base64 (Standard, mit Padding)", () => {
  it("encode bekannte Bytes", () => {
    expect(b64encode(new Uint8Array([0, 1, 2, 3, 255]))).toBe("AAECA/8=");
  });

  it("decode bekannte Zeichen", () => {
    expect(Array.from(b64decode("AAECA/8="))).toEqual([0, 1, 2, 3, 255]);
  });

  it("Roundtrip zufälliger Längen", () => {
    for (const len of [0 + 1, 15, 16, 31, 32, 64, 100]) {
      const bytes = crypto.getRandomValues(new Uint8Array(len));
      expect(Array.from(b64decode(b64encode(bytes)))).toEqual(Array.from(bytes));
    }
  });

  it("lehnt URL-safe-Alphabet ab", () => {
    expect(() => b64decode("ab-_")).toThrow();
  });

  it("lehnt falsche Padding-Länge ab", () => {
    expect(() => b64decode("AAA")).toThrow();
    expect(() => b64decode("A")).toThrow();
  });
});
