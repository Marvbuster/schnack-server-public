// Hardcoded-String-Scanner (i18n.md §8.2 Web). Findet user-facing deutsche Literale in
// .ts/.tsx: JSX-Textknoten, sichtbare String-Props (title/aria-label/placeholder/alt) und
// Umlaut-Literale — außerhalb von src/i18n/ und den Protokoll-/Wire-Allowlist-Pfaden.
//
// Bewusst KEIN ESLint (nicht im Projekt): pures fs-Scannen, in Vitest lauffähig.
// Kommentare + Identifier bleiben dauerhaft deutsch (Projektregel) und werden daher NIE
// gewertet — nur String-/JSX-Inhalte zählen. Heuristik, bewusst konservativ (Kalibrier-Baseline).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const SRC_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Verzeichnisse/Dateien, deren Literale KEINE Übersetzung brauchen (i18n.md §7.1). */
const ALLOW_PATH = [
  "i18n/", // die i18n-Runtime + Locale-Kataloge selbst
  "api/types.ts", // DTO-Feldnamen (Wire-Contract)
  "config.ts", // Protokoll-/Env-Konstanten
  "crypto/", // Wire-/Krypto-Literale
  "socket/", // Socket-Event-Namen (Protokoll)
  "media/prepare.ts", // nie gerenderte Non-UI-Fehlertexte (throw/reject bei unsupported Medientyp)
  "vite-env.d.ts",
];

/** Brand-/Symbol-/Technik-Tokens, die als sichtbarer Text erlaubt sind (nie übersetzt). */
const ALLOW_TOKENS = [
  "Schnack Web",
  "Schnack",
  "Browser Schnack",
  "Schnake",
  "Chrome",
  "Edge",
  "Opera",
  "Firefox",
  "Safari",
  "macOS",
  "Windows",
  "Android",
  "iOS",
  "Linux",
  "Browser",
];
const SYMBOLS = /[✓➤⤓✕·×•—–…\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu;

const VISUAL_PROP = /\b(?:title|aria-label|placeholder|alt)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
// `>` weder aus `=>` (Arrow) noch aus `/>` (Self-Close); Generics wie `Promise<void>` haben
// hinter dem `>` keinen `<`-Terminator und matchen daher ohnehin nicht.
const JSX_TEXT = /(?<![=/])>([^<>{}]+)</g;
const UMLAUT = /[äöüÄÖÜß]/;
const HAS_LETTER = /[A-Za-zÀ-ÿ]/;
const CODE_TOKENS = /[=;()]|&&|\|\||=>/;

export interface Violation {
  file: string; // relativ zu src/
  line: number;
  rule: "jsx-text" | "visual-prop" | "umlaut";
  text: string;
}

/** Stabile, zeilenunabhängige Signatur (für Baseline-Vergleich). */
export function signature(v: Violation): string {
  return `${v.file}::${v.rule}::${v.text.replace(/\s+/g, " ").trim()}`;
}

function isAllowedPath(rel: string): boolean {
  return ALLOW_PATH.some((p) => rel.includes(p));
}

/** True, wenn der Text NUR aus Brand-Tokens/Symbolen/Whitespace/Zahlen besteht. */
function isAllowedText(text: string): boolean {
  let rest = text;
  for (const tok of ALLOW_TOKENS) rest = rest.split(tok).join(" ");
  rest = rest.replace(SYMBOLS, " ").replace(/[\s0-9.,:!?"'„""«»/&%_-]/g, "");
  return rest.length === 0 || !HAS_LETTER.test(rest);
}

/** Block- und Zeilenkommentare entfernen, Zeilennummern erhalten (Zeilen-Array 1-indiziert). */
function stripComments(source: string): string[] {
  // Block-Kommentare durch gleich viele Zeilenumbrüche ersetzen (Zeilenzähler bleibt korrekt).
  const noBlocks = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  // Zeilenkommentare nur, wenn `//` an Zeilenstart oder nach Whitespace steht
  // (schützt `https://` und Regex-Literale wie /Edg\//).
  return noBlocks.split("\n").map((ln) => ln.replace(/(^|\s)\/\/.*$/, "$1"));
}

function scanFile(abs: string, rel: string, out: Violation[]): void {
  const lines = stripComments(readFileSync(abs, "utf8"));
  lines.forEach((line, i) => {
    const lineNo = i + 1;

    // Rule: sichtbare String-Props.
    for (const m of line.matchAll(VISUAL_PROP)) {
      const text = (m[1] ?? m[2] ?? "").trim();
      if (text && HAS_LETTER.test(text) && !isAllowedText(text)) {
        out.push({ file: rel, line: lineNo, rule: "visual-prop", text });
      }
    }

    // Rule: JSX-Textknoten (reiner Text zwischen Tags, ohne Interpolation).
    for (const m of line.matchAll(JSX_TEXT)) {
      const text = (m[1] ?? "").trim();
      if (
        text.length >= 2 &&
        HAS_LETTER.test(text) &&
        !CODE_TOKENS.test(text) &&
        !isAllowedText(text)
      ) {
        out.push({ file: rel, line: lineNo, rule: "jsx-text", text });
      }
    }

    // Rule: Umlaut-Literale (starkes DE-Signal, das die anderen Regeln evtl. verpassen).
    if (UMLAUT.test(line)) {
      // Nur werten, wenn der Umlaut in einem String-/JSX-Kontext steht (grobe Prüfung:
      // Zeile enthält ein Quote oder ein `>`), nicht schon von obigen Regeln erfasst.
      const already = out.some((v) => v.line === lineNo && v.file === rel);
      if (!already && /["'>]/.test(line)) {
        out.push({ file: rel, line: lineNo, rule: "umlaut", text: line.trim() });
      }
    }
  });
}

function walk(dir: string, out: Violation[]): void {
  for (const entry of readdirSync(dir)) {
    const abs = join(dir, entry);
    const rel = relative(SRC_ROOT, abs);
    if (statSync(abs).isDirectory()) {
      if (entry === "node_modules") continue;
      walk(abs, out);
      continue;
    }
    if (!/\.tsx?$/.test(entry)) continue;
    if (/\.test\.tsx?$/.test(entry)) continue;
    if (entry === "hardcodedScan.ts") continue;
    if (isAllowedPath(rel)) continue;
    scanFile(abs, rel, out);
  }
}

/** Scannt den gesamten src/-Baum und liefert alle aktuellen Verstöße. */
export function scanHardcoded(): Violation[] {
  const out: Violation[] = [];
  walk(SRC_ROOT, out);
  return out.sort((a, b) => signature(a).localeCompare(signature(b)));
}
