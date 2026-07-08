// Schnake (Snake) Spiellogik — Server-seitig, AUTORITATIVE volle Engine (pure).
//
// Deterministische Tick-diskrete Engine für das async Score-Duell (Spec v2):
//   - mulberry32 PRNG (uint32, byte-genau, §4.1)
//   - per-Food-Substream (foodStreamSeed/spawnFood, §4.3)
//   - vollständiger Tick-Simulator inkl. Leben/Respawn/cashOut/LIFE_BONUS (§3)
//   - replayRun(seed, moves, end) → autoritativer Endscore (§4.4)
//
// Wichtig: rein tick-diskret. Wanduhr-Zeit, Tick-Geschwindigkeit, Pausen sind
// Client-Präsentation und beeinflussen das Ergebnis NICHT — genau dadurch kann der
// Server ohne Timer replayen.
//
// KEIN Prisma, KEINE Seiteneffekte (außer generateSeed → crypto).

import { randomBytes } from 'crypto';

// --- Konstanten (§2, überall identisch) ------------------------------------
export const GRID_W = 16;
export const GRID_H = 16;
export const START_LIVES = 3;
export const LIFE_BONUS = 5;
export const FOOD_POINTS = 1;
export const MAX_TICKS = 50000;

// Client-only Geschwindigkeit (nur für Timing-Plausibilität §6.3, keine Engine-Wirkung)
export const TICK_MS_START = 220;
export const TICK_MS_MIN = 80;
export const TICK_MS_STEP = 3;

const GOLDEN = 0x9e3779b9;
const CELL_COUNT = GRID_W * GRID_H; // 256

// Start-Schlange (§3.1): Kopf (8,8), Körper (7,8), Schwanz (6,8) → {136,135,134}
const START_SNAKE: readonly number[] = [136, 135, 134];

// --- Typen -----------------------------------------------------------------
export type Direction = 'U' | 'D' | 'L' | 'R';
export type RunCause = 'cashOut' | 'dead' | 'complete';

export interface MoveEntry {
  t: number;
  d: Direction;
}

export interface RunEnd {
  t: number;
  cause: RunCause;
}

export interface SchnakeBoardData {
  seed: number;
  gridW: number;
  gridH: number;
  scores: { black: number | null; white: number | null };
  details: { black: RunDetails | null; white: RunDetails | null };
}

export interface RunDetails {
  foodScore: number;
  livesLeft: number;
  cause: RunCause;
  ticks: number;
}

export type ReplayResult =
  | ({ ok: true; score: number; minDurationMs: number } & RunDetails)
  | { ok: false };

// --- PRNG: mulberry32 (§4.1) -----------------------------------------------
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t = (t + Math.imul(t ^ (t >>> 7), t | 61)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  };
}

// --- Food-Placement (per-Food-Substream, §4.3) -----------------------------
export function foodStreamSeed(seed: number, k: number): number {
  const kMix = Math.imul(k, GOLDEN);
  return (seed ^ kMix) >>> 0; // k=0 → seedK == seed
}

export function spawnFood(seed: number, k: number, occupied: Set<number>): number {
  const rng = mulberry32(foodStreamSeed(seed, k));
  for (let i = 0; i < 1000; i++) {
    const c = rng() % CELL_COUNT; // 256 teilt 2^32 → exakt bias-frei (§3.1)
    if (!occupied.has(c)) return c;
  }
  // Fallback (praktisch unerreichbar): erste freie Zelle in row-major-Reihenfolge
  for (let c = 0; c < CELL_COUNT; c++) {
    if (!occupied.has(c)) return c;
  }
  return 0; // Board voll — Aufrufer verhindert das (complete)
}

// --- Richtungs-Helfer ------------------------------------------------------
export function opposite(d: Direction): Direction {
  switch (d) {
    case 'U': return 'D';
    case 'D': return 'U';
    case 'L': return 'R';
    case 'R': return 'L';
  }
}

function deltaX(d: Direction): number {
  return d === 'L' ? -1 : d === 'R' ? 1 : 0;
}

function deltaY(d: Direction): number {
  return d === 'U' ? -1 : d === 'D' ? 1 : 0;
}

// --- Client-only tickMs (§3.2) — nur Timing-Plausibilität ------------------
export function tickMs(foodScore: number): number {
  return Math.max(TICK_MS_MIN, TICK_MS_START - TICK_MS_STEP * foodScore);
}

// --- Run-State + Tick-Simulator (§3.4/§3.5) --------------------------------
interface RunState {
  seed: number;
  snake: number[]; // Kopf an Index 0 … Schwanz am Ende
  dir: Direction;
  foodScore: number;
  lives: number;
  food: number;
}

type TickResult = 'ALIVE' | 'DEAD_FINAL' | 'COMPLETE';

export function initialRunState(seed: number): RunState {
  const snake = [...START_SNAKE];
  return {
    seed,
    snake,
    dir: 'R',
    foodScore: 0,
    lives: START_LIVES,
    food: spawnFood(seed, 0, new Set(snake)),
  };
}

function respawn(state: RunState): void {
  state.snake = [...START_SNAKE];
  state.dir = 'R';
  // foodScore & lives bleiben; Food bleibt liegen (§3.5.4)
}

function handleDeath(state: RunState): TickResult {
  state.lives -= 1;
  if (state.lives === 0) return 'DEAD_FINAL'; // 3. Tod — kein Bonus
  respawn(state);
  return 'ALIVE'; // Tick endet, t+1 läuft ab Respawn-Zustand
}

// Ein Tick (exakte Reihenfolge §3.4). Mutiert state. Gibt Terminal-Status zurück.
export function tick(state: RunState): TickResult {
  const head = state.snake[0];
  const hx = head % GRID_W;
  const hy = (head - hx) / GRID_W;
  const nx = hx + deltaX(state.dir);
  const ny = hy + deltaY(state.dir);

  // 3. Wand-Check
  if (nx < 0 || nx >= GRID_W || ny < 0 || ny >= GRID_H) {
    return handleDeath(state);
  }
  const newHead = ny * GRID_W + nx;

  // 4. Food-Check
  const grow = newHead === state.food;

  // 5. Schwanz entfernen (BEVOR Kopf gesetzt), außer bei grow
  const body = state.snake.slice();
  if (!grow) body.pop();

  // 6. Selbst-Kollision gegen verbleibende Schlangenzellen
  if (body.includes(newHead)) {
    return handleDeath(state);
  }

  // 7. Kopf setzen
  body.unshift(newHead);
  state.snake = body;

  // 8. Wachstum & Food-Spawn
  if (grow) {
    state.foodScore += FOOD_POINTS;
    if (state.snake.length === CELL_COUNT) {
      return 'COMPLETE'; // Brett voll
    }
    state.food = spawnFood(state.seed, state.foodScore, new Set(state.snake));
  }
  return 'ALIVE';
}

// --- Autoritatives Server-Replay (§4.4) ------------------------------------
const DIRECTIONS: ReadonlySet<string> = new Set(['U', 'D', 'L', 'R']);
const CAUSES: ReadonlySet<string> = new Set(['cashOut', 'dead', 'complete']);

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}

/**
 * Deterministisches Replay eines Runs. Validiert das Move-Log statisch (§4.4) und
 * simuliert dann Tick für Tick. Rückgabe:
 *   { ok:true, score, foodScore, livesLeft, cause, ticks, minDurationMs } | { ok:false }
 * `score` ist der EINZIGE autoritative Score. `minDurationMs` = untere Zeitschranke
 * (Σ tickMs) für die Timing-Plausibilität in der Route (§6.3 Schritt 5).
 */
export function replayRun(seed: number, moves: unknown, end: unknown): ReplayResult {
  // --- statische Validierung (vor jeder Simulation) ---
  if (!Array.isArray(moves)) return { ok: false };
  if (typeof end !== 'object' || end === null) return { ok: false };
  const endObj = end as Record<string, unknown>;
  const cause = endObj.cause;
  const endT = endObj.t;
  if (typeof cause !== 'string' || !CAUSES.has(cause)) return { ok: false };
  if (!isInt(endT) || endT < 0 || endT > MAX_TICKS) return { ok: false };
  if (moves.length > endT) return { ok: false };

  const typedMoves: MoveEntry[] = [];
  let prev = 0;
  for (const raw of moves) {
    if (typeof raw !== 'object' || raw === null) return { ok: false };
    const m = raw as Record<string, unknown>;
    const t = m.t;
    const d = m.d;
    if (!isInt(t) || !(prev < t && t <= endT)) return { ok: false }; // strikt monoton, max 1/Tick, ≥1
    if (typeof d !== 'string' || !DIRECTIONS.has(d)) return { ok: false };
    prev = t;
    typedMoves.push({ t, d: d as Direction });
  }

  // --- deterministische Simulation ---
  const state = initialRunState(seed);
  let mi = 0;
  let minDurationMs = 0;
  for (let t = 1; t <= endT; t++) {
    if (mi < typedMoves.length && typedMoves[mi].t === t) {
      const d = typedMoves[mi].d;
      mi += 1;
      // Client zeichnet nur legale 90°-Drehungen auf (§3.3)
      if (d === state.dir || d === opposite(state.dir)) return { ok: false };
      state.dir = d;
    }
    minDurationMs += tickMs(state.foodScore);
    const result = tick(state);
    if (result === 'DEAD_FINAL') {
      if (cause !== 'dead' || t !== endT) return { ok: false };
      return {
        ok: true,
        score: state.foodScore,
        foodScore: state.foodScore,
        livesLeft: 0,
        cause: 'dead',
        ticks: t,
        minDurationMs,
      };
    }
    if (result === 'COMPLETE') {
      if (cause !== 'complete' || t !== endT) return { ok: false };
      return {
        ok: true,
        score: state.foodScore + state.lives * LIFE_BONUS,
        foodScore: state.foodScore,
        livesLeft: state.lives,
        cause: 'complete',
        ticks: t,
        minDurationMs,
      };
    }
  }

  // Schleife ohne Terminal-Event beendet → nur cashOut ist konsistent
  if (cause !== 'cashOut') return { ok: false };
  return {
    ok: true,
    score: state.foodScore + state.lives * LIFE_BONUS,
    foodScore: state.foodScore,
    livesLeft: state.lives,
    cause: 'cashOut',
    ticks: endT,
    minDurationMs,
  };
}

// --- Session-Erstellung (§4.2 / §6.1) --------------------------------------
export function generateSeed(): number {
  return randomBytes(4).readUInt32BE(0);
}

export function initialBoardData(): SchnakeBoardData {
  return {
    seed: generateSeed(),
    gridW: GRID_W,
    gridH: GRID_H,
    scores: { black: null, white: null },
    details: { black: null, white: null },
  };
}
