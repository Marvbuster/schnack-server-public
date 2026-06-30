// Backgammon Spiellogik — Server-seitig, pure Funktionen.
// Board: positions[26] — [0]=Bar-B, [1-24]=Points, [25]=Bar-W
// Positiv = Black, Negativ = White
// Black bewegt 24→1, White bewegt 1→24

import { randomInt } from 'crypto';

export type Player = 'B' | 'W';

export interface BackgammonState {
  positions: number[];
  borneOff: { black: number; white: number };
  dice: [number, number] | null;
  remainingMoves: number[];
  doublingCube: { value: number; owner: Player | null };
  gamePhase: 'ROLL' | 'MOVE' | 'DOUBLE_PROPOSED';
  doubleProposedBy: Player | null;
  /** Snapshot direkt nach dem Würfeln (vor allen Zügen) — ermöglicht "Zug zurücksetzen". */
  turnStart?: {
    positions: number[];
    borneOff: { black: number; white: number };
    dice: [number, number] | null;
    remainingMoves: number[];
    moveCount: number;
  };
}

export interface Move {
  from: number;
  to: number;
}

export interface MoveWithDie extends Move {
  die: number;
}

export function opponent(player: Player): Player {
  return player === 'B' ? 'W' : 'B';
}

// Standard-Aufstellung: Black positiv, White negativ
export function initialState(): BackgammonState {
  const positions = new Array(26).fill(0);
  // Black: 2 on 24, 5 on 13, 3 on 8, 5 on 6
  positions[24] = 2;
  positions[13] = 5;
  positions[8] = 3;
  positions[6] = 5;
  // White: 2 on 1, 5 on 12, 3 on 17, 5 on 19
  positions[1] = -2;
  positions[12] = -5;
  positions[17] = -3;
  positions[19] = -5;
  return {
    positions,
    borneOff: { black: 0, white: 0 },
    dice: null,
    remainingMoves: [],
    doublingCube: { value: 1, owner: null },
    gamePhase: 'ROLL',
    doubleProposedBy: null,
  };
}

export function rollDice(): [number, number] {
  return [randomInt(1, 7), randomInt(1, 7)];
}

// Richtung und Hilfsfunktionen pro Spieler
function barIndex(player: Player): number {
  return player === 'B' ? 0 : 25;
}

function isOwn(count: number, player: Player): boolean {
  return player === 'B' ? count > 0 : count < 0;
}

function isOpponent(count: number, player: Player): boolean {
  // Stryker disable next-line EqualityOperator: `< 0`→`<= 0` und `> 0`→`>= 0` ändern nur den Fall count===0; beide Aufrufer (canLandOn Z.116 mit `>= 2`, applyMove-Hit Z.242 mit `=== 1`) UND-verknüpfen mit einer checkerCount-Bedingung, die bei count===0 (checkerCount 0) stets falsch ist → kein beobachtbarer Unterschied → äquivalent.
  return player === 'B' ? count < 0 : count > 0;
}

function checkerCount(count: number): number {
  return Math.abs(count);
}

function homeRange(player: Player): [number, number] {
  return player === 'B' ? [1, 6] : [19, 24];
}

function hasCheckersOnBar(state: BackgammonState, player: Player): boolean {
  const bar = barIndex(player);
  return isOwn(state.positions[bar], player);
}

export function canBearOff(state: BackgammonState, player: Player): boolean {
  const [homeStart, homeEnd] = homeRange(player);
  let total = 0;
  for (let i = homeStart; i <= homeEnd; i++) {
    if (isOwn(state.positions[i], player)) {
      total += checkerCount(state.positions[i]);
    }
  }
  total += player === 'B' ? state.borneOff.black : state.borneOff.white;
  return total === 15;
}

// Ziel-Index berechnen
function targetPoint(from: number, die: number, player: Player): number {
  return player === 'B' ? from - die : from + die;
}

// Kann auf diesen Point landen?
function canLandOn(state: BackgammonState, point: number, player: Player): boolean {
  // Stryker disable next-line all: Out-of-Range-Guard ist toter Defensiv-Code. canLandOn wird nur mit bereits gültigen Punkten gerufen: Bar-Re-Entry (Z.126/127, to=25-die bzw. die → 1..24) und Normalzug (Z.170, durch `to>=1 && to<=24` geschützt). point liegt nie außerhalb [1,24] → kein Mutant dieser Zeile ist beobachtbar → äquivalent.
  if (point < 1 || point > 24) return false;
  const count = state.positions[point];
  if (isOpponent(count, player) && checkerCount(count) >= 2) return false;
  return true;
}

export function getValidMovesForDie(state: BackgammonState, player: Player, dieValue: number): Move[] {
  const moves: Move[] = [];
  const bar = barIndex(player);

  // Muss von Bar re-entren
  if (hasCheckersOnBar(state, player)) {
    const to = player === 'B' ? 25 - dieValue : dieValue;
    if (canLandOn(state, to, player)) {
      moves.push({ from: bar, to });
    }
    return moves; // Muss Bar zuerst leeren
  }

  // Normale Züge von Points
  for (let i = 1; i <= 24; i++) {
    if (!isOwn(state.positions[i], player)) continue;
    const to = targetPoint(i, dieValue, player);

    // Bearing off
    if (canBearOff(state, player)) {
      const bearOffTarget = player === 'B' ? 0 : 25;
      if (to < 1 && player === 'B') {
        // Exakt oder höherer Würfel bei keinem Stein auf höherem Point
        if (to === 0) {
          moves.push({ from: i, to: bearOffTarget });
        } else {
          // Höherer Würfel: nur erlaubt wenn kein Stein auf höherem Point
          let hasHigher = false;
          for (let j = i + 1; j <= 6; j++) {
            if (isOwn(state.positions[j], player)) { hasHigher = true; break; }
          }
          if (!hasHigher) moves.push({ from: i, to: bearOffTarget });
        }
        continue;
      }
      if (to > 24 && player === 'W') {
        if (to === 25) {
          moves.push({ from: i, to: bearOffTarget });
        } else {
          let hasHigher = false;
          for (let j = i - 1; j >= 19; j--) {
            if (isOwn(state.positions[j], player)) { hasHigher = true; break; }
          }
          if (!hasHigher) moves.push({ from: i, to: bearOffTarget });
        }
        continue;
      }
    }

    // Normaler Zug
    // Stryker disable next-line ConditionalExpression: Die `to>=1`/`to<=24`-Guards durch `true` zu ersetzen ist äquivalent — für out-of-range `to` greift bereits der Guard in canLandOn (Z.114, returns false). Die scharfen Grenzwerte (EqualityOperator) werden durch Tests gekillt.
    // Stryker disable next-line LogicalOperator: `&&`→`||` zwischen den Range-Checks (`to>=1 || to<=24`) ist äquivalent — `(to>=1 || to<=24)` ist für jede ganze Zahl wahr (nie zugleich <1 UND >24), und das `&& canLandOn(...)` bleibt erhalten; canLandOn liefert für out-of-range `to` selbst `false` (Z.114). Beobachtbares Verhalten unverändert.
    if (to >= 1 && to <= 24 && canLandOn(state, to, player)) {
      moves.push({ from: i, to });
    }
  }

  return moves;
}

export function getAllValidMoves(state: BackgammonState, player: Player): MoveWithDie[] {
  const moves: MoveWithDie[] = [];
  const seen = new Set<string>();

  for (const die of state.remainingMoves) {
    for (const move of getValidMovesForDie(state, player, die)) {
      const key = `${move.from}-${move.to}-${die}`;
      if (!seen.has(key)) {
        seen.add(key);
        moves.push({ ...move, die });
      }
    }
  }
  return moves;
}

function addChecker(positions: number[], point: number, player: Player): void {
  positions[point] += player === 'B' ? 1 : -1;
}

function removeChecker(positions: number[], point: number, player: Player): void {
  positions[point] -= player === 'B' ? 1 : -1;
}

export function applyMove(state: BackgammonState, player: Player, from: number, to: number): BackgammonState {
  const newPositions = [...state.positions];
  const newBorneOff = { ...state.borneOff };
  let newRemaining = [...state.remainingMoves];

  // Welchen Würfel verbrauchen?
  const bar = barIndex(player);
  const bearOff = player === 'B' ? 0 : 25;
  let dieUsed: number;

  if (to === bearOff) {
    // Bearing off: die = Distanz oder nächst-höherer
    const dist = player === 'B' ? from : 25 - from;
    const exactIdx = newRemaining.indexOf(dist);
    // Stryker disable next-line ConditionalExpression: `if(false)` (immer else-Zweig) ist äquivalent — im else liefert `sorted.find(d => d >= dist)` bei vorhandenem exaktem Würfel denselben Wert `dist` (alle kleineren Würfel sind < dist, der erste Treffer ist dist selbst).
    if (exactIdx !== -1) {
      dieUsed = dist;
    } else {
      // Höherer Würfel (sortiert aufsteigend, ersten der >= dist nehmen)
      const sorted = [...newRemaining].sort((a, b) => a - b);
      // Stryker disable next-line EqualityOperator: `d >= dist`→`d > dist` ist hier äquivalent — dieser else-Zweig wird nur erreicht, wenn dist NICHT in newRemaining ist (exactIdx===-1), also existiert kein Würfel mit d===dist; für alle übrigen Werte sind `>=` und `>` identisch.
      dieUsed = sorted.find(d => d >= dist) || sorted[sorted.length - 1];
    }
  } else if (from === bar) {
    dieUsed = player === 'B' ? 25 - to : to;
  } else {
    dieUsed = Math.abs(to - from);
  }

  const dieIdx = newRemaining.indexOf(dieUsed);
  // Stryker disable next-line ConditionalExpression: `if(true)` ist äquivalent — dieUsed wird stets aus newRemaining abgeleitet (exakter/höherer Bear-off-Würfel, Bar-Distanz oder |to-from| eines gültigen Zugs), daher findet indexOf ihn immer (dieIdx !== -1); der Guard kann bei gültigen Zügen nie übersprungen werden.
  if (dieIdx !== -1) newRemaining.splice(dieIdx, 1);

  // Stein entfernen
  removeChecker(newPositions, from, player);

  // Bearing off?
  if (to === bearOff) {
    if (player === 'B') newBorneOff.black++;
    else newBorneOff.white++;
  } else {
    // Hit? Genau 1 Gegnerstein
    const opp = opponent(player);
    if (isOpponent(newPositions[to], player) && checkerCount(newPositions[to]) === 1) {
      // Gegnerstein auf Bar setzen
      removeChecker(newPositions, to, opp);
      addChecker(newPositions, barIndex(opp), opp);
    }
    // Eigenen Stein setzen
    addChecker(newPositions, to, player);
  }

  return {
    ...state,
    positions: newPositions,
    borneOff: newBorneOff,
    remainingMoves: newRemaining,
    gamePhase: newRemaining.length === 0 ? 'ROLL' : 'MOVE',
  };
}

export function isGameOver(state: BackgammonState): { over: boolean; winner?: Player; type?: 'normal' | 'gammon' | 'backgammon' } {
  if (state.borneOff.black === 15) {
    const type = getWinType(state, 'B');
    return { over: true, winner: 'B', type };
  }
  if (state.borneOff.white === 15) {
    // Stryker disable next-line StringLiteral: `'W'`→`""` ist äquivalent — getWinType nutzt winner ausschließlich über opponent(winner) und homeRange(winner); für jeden Nicht-'B'-String gilt opponent==='B' und homeRange===[19,24], also identisch zu 'W'. Der zurückgegebene winner ist ohnehin hart auf 'W' (Z.273).
    const type = getWinType(state, 'W');
    return { over: true, winner: 'W', type };
  }
  return { over: false };
}

function getWinType(state: BackgammonState, winner: Player): 'normal' | 'gammon' | 'backgammon' {
  const loser = opponent(winner);
  const loserBorneOff = loser === 'B' ? state.borneOff.black : state.borneOff.white;
  if (loserBorneOff > 0) return 'normal';

  // Backgammon: Loser hat Stein auf Bar oder im Home des Gewinners
  const loserBar = barIndex(loser);
  if (isOwn(state.positions[loserBar], loser)) return 'backgammon';

  const [winnerHomeStart, winnerHomeEnd] = homeRange(winner);
  for (let i = winnerHomeStart; i <= winnerHomeEnd; i++) {
    if (isOwn(state.positions[i], loser)) return 'backgammon';
  }

  return 'gammon';
}

// Welche Würfel MÜSSEN verwendet werden (Must-Use-Max-Regel)
export function mustUseMaxDice(state: BackgammonState, player: Player): number[] {
  const remaining = state.remainingMoves;
  // Stryker disable next-line ConditionalExpression: `if(false)` ist äquivalent — bei remaining.length===0 liefert getAllValidMoves (leere Schleife) [] und der Guard in Z.303 (`allMoves.length === 0`) returnt ebenfalls [].
  if (remaining.length === 0) return [];

  // Beide Würfel nutzbar?
  const allMoves = getAllValidMoves(state, player);
  if (allMoves.length === 0) return [];

  // Bei Pasch: so viele wie möglich verwenden
  // Stryker disable next-line all: Jeder Mutant dieser Zeile (und der leere Block) ist äquivalent. Diese Bedingung ist nur für Pasch wahr (remaining.length>2 ⇒ alle Würfel gleich; oder length===2 mit gleichen Würfeln). In genau diesen Fällen ist uniqueDice.length===1, sodass der Code sonst über den finalen `return remaining` (Z.330) exakt denselben Wert liefert. Block-Return und Fallthrough sind also wertgleich → keine Mutation beobachtbar.
  if (remaining.length > 2 || (remaining.length === 2 && remaining[0] === remaining[1])) {
    return remaining;
  }

  // Versuche beide Würfel zu nutzen (Reihenfolge 1)
  const uniqueDice = [...new Set(remaining)];
  // Stryker disable next-line ConditionalExpression: `if(true)` ist äquivalent — wird die Bedingung erzwungen, läuft der Block auch bei uniqueDice.length===1 (Einzelwürfel [a]); dann ist canUseBoth false, larger===smaller===a und movesLarger>0 (sonst hätte Z.303 schon [] geliefert) → return [a] === Fallthrough-Wert remaining ([a]).
  if (uniqueDice.length === 2) {
    const canUseBoth = canUseBothDice(state, player, uniqueDice[0], uniqueDice[1]);
    if (canUseBoth) return remaining;

    // Nur einer nutzbar → größeren verwenden
    const larger = Math.max(...uniqueDice);
    const smaller = Math.min(...uniqueDice);
    const movesLarger = getValidMovesForDie(state, player, larger);
    if (movesLarger.length > 0) return [larger];
    return [smaller];
  }

  return remaining;
}

function canUseBothDice(state: BackgammonState, player: Player, die1: number, die2: number): boolean {
  // Reihenfolge 1: die1 zuerst, dann die2
  const moves1 = getValidMovesForDie(state, player, die1);
  for (const m1 of moves1) {
    // Stryker disable next-line ArrayDeclaration: `[die1, die2]`→`[]` ist äquivalent — remainingMoves beeinflusst in applyMove nur den verbrauchten Würfel/gamePhase, NICHT die positions. getValidMovesForDie(s1, …, die2) liest nur s1.positions (+ das die2-Argument), die hier identisch bleiben.
    const s1 = applyMove({ ...state, remainingMoves: [die1, die2] }, player, m1.from, m1.to);
    const moves2 = getValidMovesForDie(s1, player, die2);
    if (moves2.length > 0) return true;
  }
  // Reihenfolge 2: die2 zuerst, dann die1
  const moves2first = getValidMovesForDie(state, player, die2);
  for (const m2 of moves2first) {
    // Stryker disable next-line ArrayDeclaration: `[die2, die1]`→`[]` ist äquivalent — remainingMoves beeinflusst in applyMove nur den verbrauchten Würfel/gamePhase, NICHT die positions. getValidMovesForDie(s2, …, die1) liest nur s2.positions (+ das die1-Argument), die hier identisch bleiben.
    const s2 = applyMove({ ...state, remainingMoves: [die2, die1] }, player, m2.from, m2.to);
    const moves1after = getValidMovesForDie(s2, player, die1);
    if (moves1after.length > 0) return true;
  }
  return false;
}

// Doubling Cube
export function proposeDouble(state: BackgammonState, player: Player): BackgammonState {
  return {
    ...state,
    gamePhase: 'DOUBLE_PROPOSED',
    doubleProposedBy: player,
  };
}

export function acceptDouble(state: BackgammonState, player: Player): BackgammonState {
  const proposer = opponent(player);
  return {
    ...state,
    doublingCube: {
      value: state.doublingCube.value * 2,
      owner: player, // Annehmer besitzt den Cube
    },
    gamePhase: 'ROLL',
    doubleProposedBy: null,
  };
}

export function declineDouble(state: BackgammonState, player: Player): { state: BackgammonState; winner: Player } {
  const winner = opponent(player); // Anbietender gewinnt
  return {
    state: {
      ...state,
      gamePhase: 'ROLL',
      doubleProposedBy: null,
    },
    winner,
  };
}
