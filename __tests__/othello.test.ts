import { describe, it, expect, vi, afterEach } from 'vitest';
import jwt from 'jsonwebtoken';
import { NextRequest } from 'next/server';
import {
  initialBoard,
  opponent,
  isValidMove,
  getValidMoves,
  makeMove,
  isGameOver,
  getScore,
  type Board,
  type Player,
} from '@/lib/game/othello';
import { getAuthFromRequest } from '@/lib/auth';
import { logger } from '@/lib/logger';

// Helper: leeres 8x8 Board
function emptyBoard(): Board {
  return Array.from({ length: 8 }, () => Array(8).fill(null));
}

// Helper: Board klonen
function cloneBoard(board: Board): Board {
  return board.map(r => [...r]) as Board;
}

describe('Othello — Board Initialization', () => {
  it('initialBoard() returns 8x8 board', () => {
    const board = initialBoard();
    expect(board).toHaveLength(8);
    for (const row of board) {
      expect(row).toHaveLength(8);
    }
  });

  it('initial board has correct 4 center pieces', () => {
    const board = initialBoard();
    expect(board[3][3]).toBe('W');
    expect(board[3][4]).toBe('B');
    expect(board[4][3]).toBe('B');
    expect(board[4][4]).toBe('W');
  });

  it('initial board has exactly 4 pieces total', () => {
    const board = initialBoard();
    const { black, white } = getScore(board);
    expect(black).toBe(2);
    expect(white).toBe(2);
  });

  it('all non-center cells are null', () => {
    const board = initialBoard();
    let nullCount = 0;
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 8; c++) {
        if ((r === 3 || r === 4) && (c === 3 || c === 4)) continue;
        expect(board[r][c]).toBeNull();
        nullCount++;
      }
    }
    expect(nullCount).toBe(60);
  });
});

describe('Othello — opponent()', () => {
  it('B → W', () => {
    expect(opponent('B')).toBe('W');
  });
  it('W → B', () => {
    expect(opponent('W')).toBe('B');
  });
});

describe('Othello — Valid Moves (Initial Board)', () => {
  it('Black has 4 valid moves on initial board', () => {
    const board = initialBoard();
    const moves = getValidMoves(board, 'B');
    expect(moves).toHaveLength(4);
  });

  it('Black valid moves are (2,3), (3,2), (4,5), (5,4)', () => {
    const board = initialBoard();
    const moves = getValidMoves(board, 'B');
    const keys = moves.map(m => `${m.row},${m.col}`).sort();
    expect(keys).toEqual(['2,3', '3,2', '4,5', '5,4']);
  });

  it('White has 4 valid moves on initial board', () => {
    const board = initialBoard();
    const moves = getValidMoves(board, 'W');
    expect(moves).toHaveLength(4);
  });

  it('White valid moves are (2,4), (3,5), (4,2), (5,3)', () => {
    const board = initialBoard();
    const moves = getValidMoves(board, 'W');
    const keys = moves.map(m => `${m.row},${m.col}`).sort();
    expect(keys).toEqual(['2,4', '3,5', '4,2', '5,3']);
  });
});

describe('Othello — isValidMove()', () => {
  it('rejects occupied cell', () => {
    const board = initialBoard();
    // (3,3) is occupied by W
    expect(isValidMove(board, 'B', 3, 3)).toBe(false);
    expect(isValidMove(board, 'W', 3, 3)).toBe(false);
  });

  it('rejects cell where no flip happens', () => {
    const board = initialBoard();
    // (0,0) — weit weg, kein Flip möglich
    expect(isValidMove(board, 'B', 0, 0)).toBe(false);
  });

  it('rejects out-of-bounds', () => {
    const board = initialBoard();
    expect(isValidMove(board, 'B', -1, 0)).toBe(false);
    expect(isValidMove(board, 'B', 8, 0)).toBe(false);
    expect(isValidMove(board, 'B', 0, -1)).toBe(false);
    expect(isValidMove(board, 'B', 0, 8)).toBe(false);
  });

  it('accepts valid initial move for Black at (2,3)', () => {
    const board = initialBoard();
    expect(isValidMove(board, 'B', 2, 3)).toBe(true);
  });
});

describe('Othello — makeMove()', () => {
  it('places piece and flips opponent pieces', () => {
    const board = initialBoard();
    // Black plays at (2,3) — should flip W at (3,3) to B
    const result = makeMove(board, 'B', 2, 3);
    expect(result.board[2][3]).toBe('B');
    expect(result.board[3][3]).toBe('B'); // flipped from W
    expect(result.flipped).toEqual(
      expect.arrayContaining([{ row: 3, col: 3 }]),
    );
    expect(result.flipped).toHaveLength(1);
  });

  it('does not mutate the original board', () => {
    const board = initialBoard();
    const originalW = board[3][3];
    makeMove(board, 'B', 2, 3);
    expect(board[3][3]).toBe(originalW); // still W
    expect(board[2][3]).toBeNull(); // still empty
  });

  it('returns correct score after first move', () => {
    const board = initialBoard();
    const result = makeMove(board, 'B', 2, 3);
    const score = getScore(result.board);
    // B: originally 2 + placed 1 + flipped 1 = 4, W: originally 2 - flipped 1 = 1
    expect(score.black).toBe(4);
    expect(score.white).toBe(1);
  });
});

describe('Othello — Flipping in all 8 directions', () => {
  it('flips horizontally (left)', () => {
    const board = emptyBoard();
    // B at (3,0), W at (3,1), place B at (3,2) — should flip (3,1)
    board[3][0] = 'B';
    board[3][1] = 'W';
    const result = makeMove(board, 'B', 3, 2);
    // Wait — direction is *from placed cell*. Placing at (3,2), looking left: (3,1)=W, (3,0)=B → flip (3,1)
    expect(result.board[3][1]).toBe('B');
    expect(result.flipped).toContainEqual({ row: 3, col: 1 });
  });

  it('flips horizontally (right)', () => {
    const board = emptyBoard();
    board[3][7] = 'B';
    board[3][6] = 'W';
    // Place B at (3,5), looking right: (3,6)=W, (3,7)=B → flip
    const result = makeMove(board, 'B', 3, 5);
    expect(result.board[3][6]).toBe('B');
    expect(result.flipped).toContainEqual({ row: 3, col: 6 });
  });

  it('flips vertically (up)', () => {
    const board = emptyBoard();
    board[0][3] = 'B';
    board[1][3] = 'W';
    // Place B at (2,3), looking up: (1,3)=W, (0,3)=B → flip
    const result = makeMove(board, 'B', 2, 3);
    expect(result.board[1][3]).toBe('B');
    expect(result.flipped).toContainEqual({ row: 1, col: 3 });
  });

  it('flips vertically (down)', () => {
    const board = emptyBoard();
    board[7][3] = 'B';
    board[6][3] = 'W';
    // Place B at (5,3), looking down: (6,3)=W, (7,3)=B → flip
    const result = makeMove(board, 'B', 5, 3);
    expect(result.board[6][3]).toBe('B');
    expect(result.flipped).toContainEqual({ row: 6, col: 3 });
  });

  it('flips diagonally (up-left)', () => {
    const board = emptyBoard();
    board[0][0] = 'B';
    board[1][1] = 'W';
    // Place B at (2,2)
    const result = makeMove(board, 'B', 2, 2);
    expect(result.board[1][1]).toBe('B');
    expect(result.flipped).toContainEqual({ row: 1, col: 1 });
  });

  it('flips diagonally (up-right)', () => {
    const board = emptyBoard();
    board[0][7] = 'B';
    board[1][6] = 'W';
    // Place B at (2,5)
    const result = makeMove(board, 'B', 2, 5);
    expect(result.board[1][6]).toBe('B');
    expect(result.flipped).toContainEqual({ row: 1, col: 6 });
  });

  it('flips diagonally (down-left)', () => {
    const board = emptyBoard();
    board[7][0] = 'B';
    board[6][1] = 'W';
    // Place B at (5,2)
    const result = makeMove(board, 'B', 5, 2);
    expect(result.board[6][1]).toBe('B');
    expect(result.flipped).toContainEqual({ row: 6, col: 1 });
  });

  it('flips diagonally (down-right)', () => {
    const board = emptyBoard();
    board[7][7] = 'B';
    board[6][6] = 'W';
    // Place B at (5,5)
    const result = makeMove(board, 'B', 5, 5);
    expect(result.board[6][6]).toBe('B');
    expect(result.flipped).toContainEqual({ row: 6, col: 6 });
  });

  it('flips multiple pieces in one direction', () => {
    const board = emptyBoard();
    board[3][0] = 'B';
    board[3][1] = 'W';
    board[3][2] = 'W';
    board[3][3] = 'W';
    // Place B at (3,4), looking left: (3,3)=W, (3,2)=W, (3,1)=W, (3,0)=B → flip 3
    const result = makeMove(board, 'B', 3, 4);
    expect(result.board[3][1]).toBe('B');
    expect(result.board[3][2]).toBe('B');
    expect(result.board[3][3]).toBe('B');
    expect(result.flipped).toHaveLength(3);
  });

  it('flips in multiple directions simultaneously', () => {
    const board = emptyBoard();
    // Set up so placing B at (4,4) flips in two directions
    board[4][5] = 'W'; board[4][6] = 'B'; // horizontal right
    board[5][4] = 'W'; board[6][4] = 'B'; // vertical down
    const result = makeMove(board, 'B', 4, 4);
    expect(result.board[4][5]).toBe('B'); // horizontal flip
    expect(result.board[5][4]).toBe('B'); // vertical flip
    expect(result.flipped).toHaveLength(2);
  });
});

describe('Othello — Auto-pass detection', () => {
  it('detects when a player has no valid moves', () => {
    // Construct a board where Black has no moves but White does
    const board = emptyBoard();
    // Fill row 0 with W except (0,7)=B — no B moves possible from typical setups
    // Simpler: a board where B is completely surrounded
    board[0][0] = 'W';
    board[0][1] = 'W';
    board[1][0] = 'W';
    board[1][1] = 'B';
    // B at (1,1), surrounded by W. No valid B moves because placing next to W
    // requires own piece on the other side.
    const blackMoves = getValidMoves(board, 'B');
    expect(blackMoves).toHaveLength(0);
    // White can still potentially move (even if nowhere useful, test the concept)
  });
});

describe('Othello — Game Over', () => {
  it('initial board is NOT game over', () => {
    expect(isGameOver(initialBoard())).toBe(false);
  });

  it('game is over when neither player can move', () => {
    // Full board = no moves for anyone
    const board: Board = Array.from({ length: 8 }, () =>
      Array(8).fill('B'),
    );
    expect(isGameOver(board)).toBe(true);
  });

  it('game is NOT over when only one player has no moves', () => {
    // A board where W has moves but B doesn't
    const board = emptyBoard();
    board[0][0] = 'B';
    board[0][1] = 'W';
    // W can place at (0,2)? No, need B on the other side. Let's be more explicit:
    // B at (0,0), W at (0,1), B at (0,2) — now W can place at... this gets complex.
    // Simpler: use a board where at least one player has a move
    board[0][2] = 'B'; // B-W-B, W could place? No, cell must be empty.
    // Reset and use a known pattern:
    const board2 = emptyBoard();
    board2[0][0] = 'W';
    board2[0][1] = 'B';
    board2[0][2] = null; // W can play here (flips B at 0,1 if W at 0,0)
    // isValidMove checks: (0,2) for W: left → (0,1)=B, (0,0)=W → flip! Valid.
    const wMoves = getValidMoves(board2, 'W');
    expect(wMoves.length).toBeGreaterThan(0);
    // B has no moves: only (0,2) could work, but left → (0,1)=B, not opponent.
    // Right → nothing. etc. So B likely has 0 moves.
    const bMoves = getValidMoves(board2, 'B');
    expect(bMoves).toHaveLength(0);
    expect(isGameOver(board2)).toBe(false);
  });

  it('empty board is game over (no pieces to flip)', () => {
    const board = emptyBoard();
    expect(isGameOver(board)).toBe(true);
  });
});

describe('Othello — Score', () => {
  it('counts initial board correctly', () => {
    const score = getScore(initialBoard());
    expect(score.black).toBe(2);
    expect(score.white).toBe(2);
  });

  it('counts a full board', () => {
    const board: Board = Array.from({ length: 8 }, (_, r) =>
      Array.from({ length: 8 }, (_, c) => (r < 4 ? 'B' : 'W') as 'B' | 'W'),
    );
    const score = getScore(board);
    expect(score.black).toBe(32);
    expect(score.white).toBe(32);
  });

  it('counts empty board as 0/0', () => {
    const score = getScore(emptyBoard());
    expect(score.black).toBe(0);
    expect(score.white).toBe(0);
  });

  it('counts correctly after a move', () => {
    const board = initialBoard();
    // Black plays (2,3), flipping (3,3) from W to B
    const result = makeMove(board, 'B', 2, 3);
    const score = getScore(result.board);
    // B: 2 original + 1 placed + 1 flipped = 4
    // W: 2 original - 1 flipped = 1
    expect(score.black).toBe(4);
    expect(score.white).toBe(1);
  });
});

describe('Othello — Edge Cases', () => {
  it('no flips when line does not end with own piece', () => {
    const board = emptyBoard();
    board[3][0] = 'W';
    board[3][1] = 'W';
    // Place B at (3,2) — looking left: (3,1)=W, (3,0)=W — no B to close → no flip
    expect(isValidMove(board, 'B', 3, 2)).toBe(false);
  });

  it('no flip when adjacent cell is own color', () => {
    const board = emptyBoard();
    board[3][0] = 'B';
    // Place B at (3,1) — looking left: (3,0)=B — same color, not opponent → no flip
    expect(isValidMove(board, 'B', 3, 1)).toBe(false);
  });

  it('edge of board: flip along border', () => {
    const board = emptyBoard();
    board[0][0] = 'B';
    board[0][1] = 'W';
    // Place B at (0,2) — looking left along row 0: (0,1)=W, (0,0)=B → flip
    const result = makeMove(board, 'B', 0, 2);
    expect(result.board[0][1]).toBe('B');
    expect(result.flipped).toHaveLength(1);
  });

  it('corner placement', () => {
    const board = emptyBoard();
    board[0][1] = 'W';
    board[0][2] = 'B';
    // Place B at (0,0) — looking right: (0,1)=W, (0,2)=B → flip
    const result = makeMove(board, 'B', 0, 0);
    expect(result.board[0][1]).toBe('B');
    expect(result.flipped).toContainEqual({ row: 0, col: 1 });
  });
});

// =====================================================================
// MUTATION-HARDENING — gezielte Survivor-Killer
// Jeder Test killt einen konkreten plausiblen Mutanten in othello.ts.
// VERHALTEN getestet, deterministisch (kein Math.random im Modul → kein Mock nötig).
// =====================================================================

describe('Othello — Mutation: capturedInDirection closing-piece guard', () => {
  // Mutant: Zeile 40 — die Bedingung `board[r][c] === player` entfernt/zu `!== opp` mutiert.
  // Dann wuerde eine Linie aus Gegnersteinen, die auf einem LEEREN Feld (null) endet,
  // faelschlich geflippt. Korrektes Verhalten: KEIN Flip.
  it('does NOT flip when opponent line ends on an EMPTY cell (not own piece)', () => {
    const board = emptyBoard();
    board[3][1] = 'W';
    board[3][2] = 'W';
    // (3,3) bleibt null. Place B at (3,0), looking right: (3,1)=W, (3,2)=W, (3,3)=null
    // → schliesst NICHT auf eigenem Stein → kein Flip.
    expect(isValidMove(board, 'B', 3, 0)).toBe(false);
    const result = makeMove(board, 'B', 3, 0);
    expect(result.flipped).toHaveLength(0);
    expect(result.board[3][1]).toBe('W'); // unveraendert
    expect(result.board[3][2]).toBe('W');
  });

  // Mutant: die `board[r][c] === player` Pruefung zu `board[r][c] === opp` o.ae.
  // Wenn die Linie direkt auf einem Gegnerstein "endet" (kein eigener), darf nicht geflippt werden.
  it('does NOT flip when line of opponents runs off the board edge with no own piece', () => {
    const board = emptyBoard();
    board[0][5] = 'W';
    board[0][6] = 'W';
    board[0][7] = 'W';
    // Place B at (0,4), looking right: W,W,W dann r=8/c=8 ausserhalb → kein eigener Stein → kein Flip.
    expect(isValidMove(board, 'B', 0, 4)).toBe(false);
    const result = makeMove(board, 'B', 0, 4);
    expect(result.flipped).toHaveLength(0);
  });
});

describe('Othello — Mutation: walk loop condition board[r][c] === opp', () => {
  // Mutant: Schleifenbedingung `board[r][c] === opp` → `=== player` oder `!== opp`.
  // Direkt angrenzender EIGENER Stein darf KEINE Linie starten.
  it('adjacent own piece does not start a capture line (=== opp guard)', () => {
    const board = emptyBoard();
    board[4][3] = 'B'; // eigener Stein direkt links
    board[4][2] = 'W';
    board[4][1] = 'B';
    // Place B at (4,4). Richtung links: (4,3)=B (eigen) → Schleife startet NICHT → kein Flip links.
    // Es gibt keine andere flippbare Richtung → Zug ungueltig.
    expect(isValidMove(board, 'B', 4, 4)).toBe(false);
  });

  // Mutant: Schleife endet erst auf eigenem Stein; bei nur EINEM Gegnerstein zwischen
  // zwei eigenen muss genau dieser eine geflippt werden — nicht 0, nicht 2.
  it('captures exactly the opponents between own pieces — not one more, not one less', () => {
    const board = emptyBoard();
    board[2][0] = 'B';
    board[2][1] = 'W';
    board[2][2] = 'W';
    board[2][3] = 'B';
    // Place B at... muss leeres Feld neben Linie sein. Wir flippen von der anderen Seite:
    // Setze (2,4) leer, place B at (2,4)? Linie links: (2,3)=B eigen → kein Flip.
    // Stattdessen: place B at (2,0)? belegt. Nutze sauberes Setup:
    const b2 = emptyBoard();
    b2[5][1] = 'W';
    b2[5][2] = 'W';
    b2[5][3] = 'B';
    // Place B at (5,0): rechts → (5,1)=W,(5,2)=W,(5,3)=B → genau 2 geflippt.
    const result = makeMove(b2, 'B', 5, 0);
    expect(result.flipped).toHaveLength(2);
    expect(result.board[5][1]).toBe('B');
    expect(result.board[5][2]).toBe('B');
    expect(result.board[5][3]).toBe('B'); // war schon B
  });
});

describe('Othello — Mutation: direction-delta sign isolation', () => {
  // Jeder dieser Tests konstruiert ein Board, in dem GENAU EINE Richtung flippt
  // und die raeumlich benachbarten/gespiegelten Richtungen INS LEERE laufen.
  // Killt Mutanten, die ein Delta-Vorzeichen kippen ([-1,-1] -> [1,-1] etc.).

  it('up-direction [-1,0]: flip only upward, mirror (down) is empty', () => {
    const board = emptyBoard();
    board[2][4] = 'W';
    board[1][4] = 'B';
    // Place B at (3,4). Hoch: (2,4)=W,(1,4)=B → flip (2,4). Runter (4,4)/(5,4) leer.
    const result = makeMove(board, 'B', 3, 4);
    expect(result.flipped).toEqual([{ row: 2, col: 4 }]);
  });

  it('left-direction [0,-1]: flip only leftward, mirror (right) is empty', () => {
    const board = emptyBoard();
    board[4][3] = 'W';
    board[4][2] = 'B';
    // Place B at (4,4). Links: (4,3)=W,(4,2)=B → flip (4,3). Rechts leer.
    const result = makeMove(board, 'B', 4, 4);
    expect(result.flipped).toEqual([{ row: 4, col: 3 }]);
  });

  it('down-right [1,1]: flip only down-right, not down-left/up-right', () => {
    const board = emptyBoard();
    board[4][4] = 'W';
    board[5][5] = 'B';
    // Place B at (3,3). Down-right: (4,4)=W,(5,5)=B → flip (4,4).
    // down-left (4,2) / up-right (2,4) leer.
    const result = makeMove(board, 'B', 3, 3);
    expect(result.flipped).toEqual([{ row: 4, col: 4 }]);
  });

  it('up-left [-1,-1]: flip only up-left, not up-right/down-left', () => {
    const board = emptyBoard();
    board[4][4] = 'W';
    board[3][3] = 'B';
    // Place B at (5,5). Up-left: (4,4)=W,(3,3)=B → flip (4,4).
    const result = makeMove(board, 'B', 5, 5);
    expect(result.flipped).toEqual([{ row: 4, col: 4 }]);
  });
});

describe('Othello — Mutation: getValidMoves loop bounds (off-by-one)', () => {
  // Mutant: `r < 8` → `r < 7` (verliert Zeile 7) oder `c < 8` → `c < 7` (verliert Spalte 7).
  it('finds a valid move located in the LAST row (row 7)', () => {
    const board = emptyBoard();
    board[7][0] = 'B';
    board[7][1] = 'W';
    // (7,2) ist gueltiger B-Zug: links (7,1)=W,(7,0)=B.
    const moves = getValidMoves(board, 'B');
    expect(moves).toContainEqual({ row: 7, col: 2 });
  });

  it('finds a valid move located in the LAST column (col 7)', () => {
    const board = emptyBoard();
    board[0][7] = 'B';
    board[1][7] = 'W';
    // (2,7) ist gueltiger B-Zug: hoch (1,7)=W,(0,7)=B.
    const moves = getValidMoves(board, 'B');
    expect(moves).toContainEqual({ row: 2, col: 7 });
  });
});

describe('Othello — Mutation: getScore counts B and W independently', () => {
  // Mutant: `black++` <-> `white++` vertauscht, oder eine Verzweigung entfernt.
  // Asymmetrisches Board killt Swaps, die symmetrische Boards (2/2, 32/32) ueberleben.
  it('counts an asymmetric board: 3 black, 1 white', () => {
    const board = emptyBoard();
    board[0][0] = 'B';
    board[0][1] = 'B';
    board[0][2] = 'B';
    board[7][7] = 'W';
    const score = getScore(board);
    expect(score.black).toBe(3);
    expect(score.white).toBe(1);
  });

  // Mutant: `else if (... === 'W')` Guard entfernt → null wuerde mitzaehlen,
  // oder `=== 'W'` zu `!== 'B'` → null als white gezaehlt.
  it('null cells are counted as neither black nor white', () => {
    const board = emptyBoard();
    board[0][0] = 'W';
    const score = getScore(board);
    expect(score.black).toBe(0);
    expect(score.white).toBe(1); // die 63 null-Felder zaehlen NICHT
  });
});

describe('Othello — Mutation: isGameOver && vs || operator', () => {
  // Mutant: `&& ` → `||`. Board, auf dem GENAU EIN Spieler Zuege hat.
  // Mit `||` waere Ergebnis true; korrekt ist false (Spiel laeuft, da W ziehen kann).
  it('NOT game over when exactly one player (White) has moves', () => {
    const board = emptyBoard();
    board[0][0] = 'W';
    board[0][1] = 'B';
    // W kann (0,2) spielen: links (0,1)=B,(0,0)=W → flip. B hat keine Zuege.
    expect(getValidMoves(board, 'W').length).toBeGreaterThan(0);
    expect(getValidMoves(board, 'B')).toHaveLength(0);
    expect(isGameOver(board)).toBe(false);
  });

  // Spiegelfall: nur Black hat Zuege → auch hier muss false rauskommen.
  it('NOT game over when exactly one player (Black) has moves', () => {
    const board = emptyBoard();
    board[0][0] = 'B';
    board[0][1] = 'W';
    expect(getValidMoves(board, 'B').length).toBeGreaterThan(0);
    expect(getValidMoves(board, 'W')).toHaveLength(0);
    expect(isGameOver(board)).toBe(false);
  });
});

describe('Othello — Mutation: makeMove places piece on target cell', () => {
  // Mutant: `newBoard[row][col] = player` entfernt oder zu opponent mutiert.
  it('the played cell holds the CURRENT player (not opponent, not null)', () => {
    const board = emptyBoard();
    board[3][0] = 'W';
    board[3][1] = 'B';
    const result = makeMove(board, 'W', 3, 2);
    // Place W at (3,2): links (3,1)=B,(3,0)=W → flip (3,1). Zielzelle muss W sein.
    expect(result.board[3][2]).toBe('W');
    expect(result.board[3][1]).toBe('W');
  });
});

describe('Othello — Mutation: opponent() exhaustive', () => {
  // Mutant: Rueckgabe-Flip / Ternaer-Vertauschung. Beide Richtungen explizit.
  it('opponent is an involution: opponent(opponent(p)) === p', () => {
    expect(opponent(opponent('B'))).toBe('B');
    expect(opponent(opponent('W'))).toBe('W');
    // und nie identisch:
    expect(opponent('B')).not.toBe('B');
    expect(opponent('W')).not.toBe('W');
  });
});

// =====================================================================
// MUTATION-HARDENING — Survivor-Killer aus Stryker-Digest (Runde 2)
// =====================================================================

describe('Othello — Mutation: isValidMove occupancy guard (line 48)', () => {
  // Mutant: `if (board[row][col] !== null) return false;` -> `if (false) return false;`
  // Der Belegt-Guard verschwindet. Auf einer BELEGTEN Zelle, die rein geometrisch
  // einen Flip ermoeglichen wuerde, liefert der Mutant faelschlich `true`.
  // Korrektes Verhalten: belegte Zelle ist IMMER ungueltig.
  it('rejects an occupied cell EVEN when the geometry would allow a flip', () => {
    const board = emptyBoard();
    board[3][3] = 'W'; // Zielzelle belegt (durch GEGNER)
    board[3][4] = 'W'; // opp
    board[3][5] = 'B'; // eigener Schlussstein
    // Geometrie: B an (3,3), rechts (3,4)=W,(3,5)=B -> wuerde flippen, WENN (3,3) leer waere.
    // (3,3) ist aber belegt -> muss false sein.
    expect(isValidMove(board, 'B', 3, 3)).toBe(false);
  });

  it('rejects a cell occupied by the SAME player even with flip geometry', () => {
    const board = emptyBoard();
    board[3][3] = 'B'; // Zielzelle bereits vom eigenen Spieler belegt
    board[3][4] = 'W';
    board[3][5] = 'B';
    expect(isValidMove(board, 'B', 3, 3)).toBe(false);
  });
});

describe('Othello — Mutation: isValidMove col-lower-bound (line 47, col < 0)', () => {
  // Mutant: `col < 0` -> `col <= 0`. Damit wuerde Spalte 0 faelschlich als
  // out-of-bounds verworfen. Ein GUELTIGER Zug in Spalte 0 deckt das auf.
  it('accepts a valid move in column 0 (col-bound is `< 0`, not `<= 0`)', () => {
    const board = emptyBoard();
    board[1][0] = 'W';
    board[2][0] = 'B';
    // (0,0) gueltig: runter (1,0)=W,(2,0)=B -> flip.
    expect(isValidMove(board, 'B', 0, 0)).toBe(true);
    expect(getValidMoves(board, 'B')).toContainEqual({ row: 0, col: 0 });
  });

  // Mutant: `row < 0` -> `row <= 0`. Symmetrisch fuer Zeile 0.
  it('accepts a valid move in row 0 (row-bound is `< 0`, not `<= 0`)', () => {
    const board = emptyBoard();
    board[0][1] = 'W';
    board[0][2] = 'B';
    // (0,0) gueltig: rechts (0,1)=W,(0,2)=B -> flip.
    expect(isValidMove(board, 'B', 0, 0)).toBe(true);
    expect(getValidMoves(board, 'B')).toContainEqual({ row: 0, col: 0 });
  });
});

// =====================================================================
// MUTATION-HARDENING — lib/auth.ts catch-branch OptionalChaining (l.58, l.61)
// Cross-module: getAuthFromRequest's catch block uses `err?.name` (l.58) and
// `err?.message` (l.61). jwt.verify normally throws Error objects, so under the
// existing auth.test.ts suite `err` is always non-null and `err?.x` vs `err.x`
// are indistinguishable -> the OptionalChaining mutants survive. We force the
// defensive path by mocking jwt.verify to throw a NULLISH value: with the optional
// chaining the function logs the invalid branch and returns null; the mutant
// (`err.name` / `err.message`) dereferences null -> TypeError escapes the catch
// (it is not re-caught) -> getAuthFromRequest THROWS. Asserting graceful null kills both.
// =====================================================================
describe('Auth — Mutation: getAuthFromRequest optional chaining on thrown error (l.58/l.61)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function bearerReq(path = '/api/x'): NextRequest {
    return new NextRequest(`http://localhost${path}`, {
      headers: { Authorization: 'Bearer header.payload.sig' },
    });
  }

  it('returns null (does NOT throw) when verify throws null — kills `err?.name`/`err?.message` -> non-optional', async () => {
    vi.spyOn(jwt, 'verify').mockImplementation(() => {
      throw null;
    });
    const logSpy = vi.spyOn(logger, 'auth').mockImplementation(() => {});

    // Original code: err?.name === undefined -> else branch -> logs invalid with
    // { error: err?.message } (=== undefined) -> returns null. The `err.name`
    // mutant throws at l.58; the `err.message` mutant throws at l.61. Either way
    // an unhandled TypeError would propagate out of getAuthFromRequest.
    let result: unknown;
    await expect(
      (async () => {
        result = await getAuthFromRequest(bearerReq('/api/null-throw'));
      })(),
    ).resolves.not.toThrow();
    expect(result).toBeNull();

    // The invalid branch ran with the interpolated path and an (undefined) error meta.
    expect(logSpy).toHaveBeenCalledTimes(1);
    const [message, meta] = logSpy.mock.calls[0];
    expect(message).toBe('Token invalid → 401 /api/null-throw');
    // err?.message on a null err is undefined -> meta.error must be undefined,
    // and crucially the call must have happened WITHOUT throwing.
    expect((meta as { error?: unknown }).error).toBeUndefined();
  });

  it('returns null (does NOT throw) when verify throws undefined — second nullish witness', async () => {
    vi.spyOn(jwt, 'verify').mockImplementation(() => {
      throw undefined;
    });
    vi.spyOn(logger, 'auth').mockImplementation(() => {});

    let result: unknown;
    await expect(
      (async () => {
        result = await getAuthFromRequest(bearerReq('/api/undef-throw'));
      })(),
    ).resolves.not.toThrow();
    expect(result).toBeNull();
  });
});
