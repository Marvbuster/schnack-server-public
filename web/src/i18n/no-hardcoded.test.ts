// Hardcoded-String-Guard (i18n.md §8.2 Web). Failt bei NEUEN hartkodierten deutschen Literalen
// gegenüber der Baseline (`hardcoded-baseline.json`). Die Baseline hält die Bestands-Strings, die
// Stage 2 (W1–W3) extrahiert; der W4-Sweep zieht sie auf leer (`[]`), womit der Guard scharf wird.
//
// Selbst-Verifikation (Kalibrierung): mit I18N_GUARD_STRICT=1 wird die Baseline ignoriert →
// der Guard schlägt gegen den aktuellen (deutschen) Code ROT an und listet alle Fundstellen.
//   I18N_GUARD_STRICT=1 npx vitest run src/i18n/no-hardcoded.test.ts
import { describe, expect, it } from "vitest";
import baseline from "./hardcoded-baseline.json";
import { scanHardcoded, signature } from "./hardcodedScan";

const STRICT = process.env.I18N_GUARD_STRICT === "1";
const allowed = new Set<string>(STRICT ? [] : (baseline as string[]));

describe("i18n Hardcoded-String-Guard", () => {
  it("findet keine NEUEN hartkodierten deutschen Literale (ggü. Baseline)", () => {
    const violations = scanHardcoded().filter((v) => !allowed.has(signature(v)));
    const report = violations.map((v) => `  ${v.rule}  ${v.file}:${v.line}  ${v.text}`).join("\n");
    expect(violations, `Neue hartkodierte Strings — bitte lokalisieren:\n${report}`).toEqual([]);
  });

  it("Baseline ist konsistent (keine verwaisten Einträge)", () => {
    // Jede Baseline-Signatur muss noch einem realen Fund entsprechen — sonst ist die Baseline
    // veraltet (Text wurde geändert/entfernt) und sollte bereinigt werden. Im Strict-Modus n/a.
    if (STRICT) return;
    const current = new Set(scanHardcoded().map(signature));
    const orphans = (baseline as string[]).filter((s) => !current.has(s));
    expect(orphans, `Verwaiste Baseline-Einträge:\n${orphans.join("\n")}`).toEqual([]);
  });
});
