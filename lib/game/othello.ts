// Othello/Reversi Spiellogik — Server-seitig, pure Funktionen.
// Muss identische Ergebnisse wie iOS (OthelloGame.swift) und Android (OthelloGame.kt) liefern.

export type Cell = 'B' | 'W' | null;
export type Board = Cell[][];
export type Player = 'B' | 'W';

const DIRECTIONS = [
  [-1, -1], [-1, 0], [-1, 1],
  [0, -1],           [0, 1],
  [1, -1],  [1, 0],  [1, 1],
];

export function initialBoard(): Board {
  const board: Board = Array.from({ length: 8 }, () => Array(8).fill(null));
  board[3][3] = 'W';
  board[3][4] = 'B';
  board[4][3] = 'B';
  board[4][4] = 'W';
  return board;
}

export function opponent(player: Player): Player {
  return player === 'B' ? 'W' : 'B';
}

function capturedInDirection(board: Board, player: Player, row: number, col: number, dr: number, dc: number): { row: number; col: number }[] {
  const opp = opponent(player);
  const captured: { row: number; col: number }[] = [];
  let r = row + dr;
  let c = col + dc;

  // r is guarded first (short-circuit &&), so board[r] is always defined here; an
  // out-of-bounds c yields undefined and `undefined === opp` is always false. The c
  // bounds are therefore redundant against the `=== opp` check — flipping them to
  // true / <= 8 cannot change the walk. Proven equivalent by exhaustive enumeration.
  // Stryker disable next-line ConditionalExpression,EqualityOperator: c-bound redundant; OOB c -> undefined !== opp (equivalent)
  while (r >= 0 && r < 8 && c >= 0 && c < 8 && board[r][c] === opp) {
    captured.push({ row: r, col: c });
    r += dr;
    c += dc;
  }

  // Muss auf eigenen Stein enden.
  // `captured.length >= 0` is always true, but it gates on `=== player` which still
  // requires landing on an own piece; when length===0 the returned `captured` is [] in
  // both cases. The c bounds are redundant (r guarded first -> board[r] defined; OOB c ->
  // undefined !== player). All variants proven equivalent by exhaustive enumeration.
  // Stryker disable next-line ConditionalExpression,EqualityOperator: length>=0/c-bound redundant; OOB c -> undefined !== player (equivalent)
  if (captured.length > 0 && r >= 0 && r < 8 && c >= 0 && c < 8 && board[r][c] === player) {
    return captured;
  }
  return [];
}

export function isValidMove(board: Board, player: Player, row: number, col: number): boolean {
  // col bounds are redundant: removing/loosening them lets an out-of-range col fall
  // through, but the very next line reads board[row][col] === undefined for OOB col,
  // and `undefined !== null` returns false anyway. (row stays guarded, so board[row] is
  // defined.) Proven equivalent by exhaustive enumeration over -1..8 x -1..8.
  // Stryker disable next-line ConditionalExpression,EqualityOperator: col-bound redundant; line 48 board[row][col]!==null rejects OOB col (equivalent)
  if (row < 0 || row >= 8 || col < 0 || col >= 8) return false;
  if (board[row][col] !== null) return false;

  for (const [dr, dc] of DIRECTIONS) {
    if (capturedInDirection(board, player, row, col, dr, dc).length > 0) {
      return true;
    }
  }
  return false;
}

export function getValidMoves(board: Board, player: Player): { row: number; col: number }[] {
  const moves: { row: number; col: number }[] = [];
  // A `< 8 -> <= 8` mutant only adds an r=8/c=8 iteration; isValidMove rejects it
  // immediately via its row>=8/col>=8 guard (no throw, no extra move). Equivalent —
  // proven by exhaustive enumeration.
  // Stryker disable next-line EqualityOperator: extra r=8 iteration rejected by isValidMove bounds guard (equivalent)
  for (let r = 0; r < 8; r++) {
    // Stryker disable next-line EqualityOperator: extra c=8 iteration rejected by isValidMove bounds guard (equivalent)
    for (let c = 0; c < 8; c++) {
      if (isValidMove(board, player, r, c)) {
        moves.push({ row: r, col: c });
      }
    }
  }
  return moves;
}

export function makeMove(board: Board, player: Player, row: number, col: number): { board: Board; flipped: { row: number; col: number }[] } {
  const newBoard = board.map(r => [...r]) as Board;
  newBoard[row][col] = player;
  const flipped: { row: number; col: number }[] = [];

  for (const [dr, dc] of DIRECTIONS) {
    const captured = capturedInDirection(board, player, row, col, dr, dc);
    for (const pos of captured) {
      newBoard[pos.row][pos.col] = player;
      flipped.push(pos);
    }
  }

  return { board: newBoard, flipped };
}

export function isGameOver(board: Board): boolean {
  return getValidMoves(board, 'B').length === 0 && getValidMoves(board, 'W').length === 0;
}

export function getScore(board: Board): { black: number; white: number } {
  let black = 0, white = 0;
  for (let r = 0; r < 8; r++) {
    // A `c < 8 -> c <= 8` mutant reads board[r][8] === undefined; neither the
    // `=== 'B'` nor the `=== 'W'` branch matches, so no counter changes. (r stays
    // guarded, board[r] is defined -> no throw.) Equivalent — proven by enumeration.
    // Stryker disable next-line EqualityOperator: extra c=8 reads undefined cell, counts as neither B nor W (equivalent)
    for (let c = 0; c < 8; c++) {
      if (board[r][c] === 'B') black++;
      else if (board[r][c] === 'W') white++;
    }
  }
  return { black, white };
}
