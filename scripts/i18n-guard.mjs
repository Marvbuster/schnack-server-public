#!/usr/bin/env node
// i18n-Guard (Server) — specs/i18n.md §8.2 „Server".
//
// Findet das CODE-LOSE Response-Muster in API-Pfaden: `error:`-Felder OHNE
// begleitenden Contract-`code:` — egal ob der Wert ein String-Literal
// (`{ error: 'x' }`) ODER eine Variable (`{ error: msg }`) ist. Fehler-Responses
// müssen ausschließlich über `apiError(req, CODE, …)` bzw. `handleRouteError(req,
// …)` erzeugt werden (specs/api-error-codes.md §1: `code` ist Pflichtfeld). Ein
// hand-gebautes `NextResponse.json({ error: … })` ohne `code` ist ein Verstoß.
//
// Ausnahme (compliant): steht `code:` auf derselben Zeile (Hybrid-Response,
// z. B. `{ error: passwordError, code: 'ACCOUNT_PASSWORD_INVALID' }`), ist die
// Zeile in Ordnung — der deprecated `error`-Fallback DARF neben dem Code stehen.
//
// Stage 2 ist abgeschlossen: Der Guard ist grün (Baseline 0) und kann als
// CI-Gate scharf laufen. Ausführen: `npm run i18n:guard` (Exit 1 bei Treffern).

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

// Verzeichnisse, die gescannt werden (Server-Response-Pfade).
const SCAN_DIRS = ['app/api', 'lib'];

// Datei-Extensions.
const EXTS = new Set(['.ts', '.js', '.mjs', '.cjs', '.tsx']);

// Allowlist: Pfad-Fragmente, die NICHT gescannt werden.
// - lib/i18n/**: DAS ist die Übersetzungs-Runtime selbst (DE/EN/FR-Texte gehören
//   hierher — sie sind die kanonische Quelle, kein hartkodierter Response-Text).
const PATH_ALLOWLIST = [
  'lib/i18n/',
  '/__tests__/',
  'node_modules/',
];

// Verletzungs-Muster: `error:` gefolgt von einem String-Literal ODER einem
// Identifier/Variablen-Namen (specs/i18n.md §8.2). Fängt `{ error: 'x' }`,
// `{ error: "x" }`, `error: \`x\`` UND das code-lose Variablen-Muster
// `{ error: msg }` / `{ error: err.message }`. Ein Wert, der mit `(` beginnt
// (Objekt-Methoden-Definition wie `error: (msg) => …` in lib/logger.ts), ist
// KEINE Response und wird bewusst nicht erfasst.
const VIOLATION = /(^|[^A-Za-z0-9_.])error:\s*(['"`]|[A-Za-z_$])/;

// Compliant-Ausnahme: enthält die Zeile einen `code:`, ist es eine reguläre
// Hybrid-Response (`{ error: <fallback>, code: 'X' }`) — kein Verstoß.
const HAS_CODE = /(^|[^A-Za-z0-9_.])code:\s*/;

// Log-Aufrufe sind KEINE user-facing Responses (specs/i18n.md §8.2 „Allowlist …
// Logger"). Sie treffen die VIOLATION-Regex zufällig, wenn ein Log-String auf
// „… error:" endet (z. B. `console.error('[APNs] Connection error:', err)`) oder
// ein `logger.*`-Aufruf ein `{ error: err.message }`-Meta-Objekt trägt. Solche
// Zeilen werden übersprungen — ein echter Fehler-Response ist nie ein
// console.*-/logger.*-Aufruf.
const LOG_CALL = /\b(console\.(error|warn|log|info|debug)|logger\.[a-zA-Z]+)\s*\(/;

function isAllowlisted(relPath) {
  const norm = '/' + relPath.replace(/\\/g, '/');
  return PATH_ALLOWLIST.some((frag) => norm.includes('/' + frag) || norm.includes(frag));
}

function walk(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      walk(full, out);
    } else if (EXTS.has(name.slice(name.lastIndexOf('.')))) {
      out.push(full);
    }
  }
}

/** @returns {{file:string, line:number, text:string}[]} */
export function scanHardcodedErrors() {
  const files = [];
  for (const d of SCAN_DIRS) walk(join(ROOT, d), files);

  const violations = [];
  for (const file of files) {
    const rel = relative(ROOT, file);
    if (isAllowlisted(rel)) continue;
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (VIOLATION.test(line) && !LOG_CALL.test(line) && !HAS_CODE.test(line)) {
        violations.push({ file: rel, line: i + 1, text: line.trim() });
      }
    });
  }
  return violations;
}

// CLI
if (import.meta.url === `file://${process.argv[1]}`) {
  const violations = scanHardcodedErrors();
  if (violations.length === 0) {
    console.log('✓ i18n-guard: keine code-losen error:-Responses in app/api + lib');
    process.exit(0);
  }
  console.error(
    `✗ i18n-guard: ${violations.length} code-lose error:-Response(s) gefunden ` +
      `(Fehler-Responses MÜSSEN über apiError(req, CODE) / handleRouteError(req, …) ` +
      `laufen, mit Contract-code):\n`,
  );
  for (const v of violations) {
    console.error(`  ${v.file}:${v.line}  ${v.text}`);
  }
  console.error(
    `\nDetails: specs/api-error-codes.md §1, specs/i18n.md §8.2.`,
  );
  process.exit(1);
}
