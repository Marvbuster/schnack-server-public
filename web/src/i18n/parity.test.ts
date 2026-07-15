// Paritäts-Doppelboden (i18n.md §8.1 Web): satisfies erzwingt Key-Parität schon compile-time —
// dieser Test fängt zusätzlich {param}-Drift, die tsc NICHT sieht (gleiche Keys, andere Platzhalter).
import { describe, expect, it } from "vitest";
import { messages } from "./locales";
import type { Locale } from "./types";

const LOCALES: Locale[] = ["de", "en", "fr"];

/** Multiset der {name}-Platzhalter eines Strings (sortiert, für stabilen Vergleich). */
function placeholders(s: string): string[] {
  return (s.match(/\{(\w+)\}/g) ?? []).sort();
}

const namespaces = Object.keys(messages.de) as (keyof typeof messages.de)[];

describe("i18n Key-Parität DE/EN/FR", () => {
  it("hat in jeder Locale dieselben Namespaces", () => {
    for (const loc of LOCALES) {
      expect(Object.keys(messages[loc]).sort()).toEqual(namespaces.slice().sort());
    }
  });

  for (const ns of namespaces) {
    const deKeys = Object.keys(messages.de[ns]).sort();

    it(`Namespace "${ns}": identische Keys über alle Locales`, () => {
      for (const loc of LOCALES) {
        expect(Object.keys(messages[loc][ns]).sort()).toEqual(deKeys);
      }
    });

    it(`Namespace "${ns}": identische {param}-Platzhalter über alle Locales`, () => {
      const table = messages.de[ns] as Record<string, string>;
      for (const key of Object.keys(table)) {
        const expected = placeholders(table[key]!);
        for (const loc of LOCALES) {
          const value = (messages[loc][ns] as Record<string, string>)[key]!;
          expect(placeholders(value), `${loc}/${ns}.${key}`).toEqual(expected);
        }
      }
    });

    it(`Namespace "${ns}": keine Leerstrings`, () => {
      for (const loc of LOCALES) {
        for (const [key, value] of Object.entries(messages[loc][ns])) {
          expect(value.trim(), `${loc}/${ns}.${key}`).not.toBe("");
        }
      }
    });
  }
});
