import { describe, it, expect } from 'vitest';
import {
  initialState, rollDice, opponent,
  getValidMovesForDie, getAllValidMoves, applyMove,
  canBearOff, isGameOver, mustUseMaxDice,
  proposeDouble, acceptDouble, declineDouble,
  type BackgammonState, type Player,
} from '../lib/game/backgammon';

// Helper: leeres Board erzeugen
function emptyState(overrides?: Partial<BackgammonState>): BackgammonState {
  return {
    positions: new Array(26).fill(0),
    borneOff: { black: 0, white: 0 },
    dice: null,
    remainingMoves: [],
    doublingCube: { value: 1, owner: null },
    gamePhase: 'ROLL',
    doubleProposedBy: null,
    ...overrides,
  };
}

describe('Initial State', () => {
  it('should have 15 checkers per player', () => {
    const state = initialState();
    let black = 0, white = 0;
    for (let i = 0; i <= 25; i++) {
      if (state.positions[i] > 0) black += state.positions[i];
      if (state.positions[i] < 0) white += Math.abs(state.positions[i]);
    }
    expect(black).toBe(15);
    expect(white).toBe(15);
  });

  it('should have correct starting positions for Black', () => {
    const state = initialState();
    expect(state.positions[24]).toBe(2);
    expect(state.positions[13]).toBe(5);
    expect(state.positions[8]).toBe(3);
    expect(state.positions[6]).toBe(5);
  });

  it('should have correct starting positions for White', () => {
    const state = initialState();
    expect(state.positions[1]).toBe(-2);
    expect(state.positions[12]).toBe(-5);
    expect(state.positions[17]).toBe(-3);
    expect(state.positions[19]).toBe(-5);
  });

  it('should start in ROLL phase with no dice', () => {
    const state = initialState();
    expect(state.gamePhase).toBe('ROLL');
    expect(state.dice).toBeNull();
    expect(state.remainingMoves).toEqual([]);
  });

  it('should have doubling cube at 1, centered', () => {
    const state = initialState();
    expect(state.doublingCube.value).toBe(1);
    expect(state.doublingCube.owner).toBeNull();
  });

  it('should have 0 borne off', () => {
    const state = initialState();
    expect(state.borneOff.black).toBe(0);
    expect(state.borneOff.white).toBe(0);
  });
});

describe('Roll Dice', () => {
  it('should return two values between 1 and 6', () => {
    for (let i = 0; i < 50; i++) {
      const [d1, d2] = rollDice();
      expect(d1).toBeGreaterThanOrEqual(1);
      expect(d1).toBeLessThanOrEqual(6);
      expect(d2).toBeGreaterThanOrEqual(1);
      expect(d2).toBeLessThanOrEqual(6);
    }
  });
});

describe('Opponent', () => {
  it('should return W for B and B for W', () => {
    expect(opponent('B')).toBe('W');
    expect(opponent('W')).toBe('B');
  });
});

describe('Valid Moves - Basic', () => {
  it('should generate valid moves from starting position for Black with dice 3,5', () => {
    const state = { ...initialState(), remainingMoves: [3, 5], gamePhase: 'MOVE' as const };
    const moves3 = getValidMovesForDie(state, 'B', 3);
    // Black moves 24→1: 24-3=21, 13-3=10, 8-3=5, 6-3=3
    expect(moves3.length).toBeGreaterThan(0);
    expect(moves3.some(m => m.from === 24 && m.to === 21)).toBe(true);
    expect(moves3.some(m => m.from === 13 && m.to === 10)).toBe(true);
    expect(moves3.some(m => m.from === 8 && m.to === 5)).toBe(true);
    expect(moves3.some(m => m.from === 6 && m.to === 3)).toBe(true);
  });

  it('should not allow landing on a point with 2+ opponent checkers', () => {
    const state = emptyState({ remainingMoves: [5], gamePhase: 'MOVE' });
    state.positions[10] = 1;  // Black on 10
    state.positions[5] = -2;  // White blocks 5
    const moves = getValidMovesForDie(state, 'B', 5);
    expect(moves.some(m => m.from === 10 && m.to === 5)).toBe(false);
  });

  it('should allow hitting a single opponent checker', () => {
    const state = emptyState({ remainingMoves: [3], gamePhase: 'MOVE' });
    state.positions[10] = 1;  // Black on 10
    state.positions[7] = -1;  // White lone on 7
    const moves = getValidMovesForDie(state, 'B', 3);
    expect(moves.some(m => m.from === 10 && m.to === 7)).toBe(true);
  });

  it('should generate valid moves for White', () => {
    const state = emptyState({ remainingMoves: [4], gamePhase: 'MOVE' });
    state.positions[3] = -1;  // White on 3
    const moves = getValidMovesForDie(state, 'W', 4);
    // White moves 1→24: 3+4=7
    expect(moves.some(m => m.from === 3 && m.to === 7)).toBe(true);
  });
});

describe('Valid Moves - Bar Re-entry', () => {
  it('should force Black to re-enter from bar', () => {
    const state = emptyState({ remainingMoves: [3], gamePhase: 'MOVE' });
    state.positions[0] = 1;   // Black on bar
    state.positions[10] = 1;  // Black on 10
    const moves = getValidMovesForDie(state, 'B', 3);
    // Black re-enters at 25-3=22 (opponent's home)
    expect(moves.length).toBe(1);
    expect(moves[0].from).toBe(0);
    expect(moves[0].to).toBe(22);
  });

  it('should force White to re-enter from bar', () => {
    const state = emptyState({ remainingMoves: [2], gamePhase: 'MOVE' });
    state.positions[25] = -1;  // White on bar
    state.positions[10] = -1;  // White on 10
    const moves = getValidMovesForDie(state, 'W', 2);
    // White re-enters at die=2 (opponent's home)
    expect(moves.length).toBe(1);
    expect(moves[0].from).toBe(25);
    expect(moves[0].to).toBe(2);
  });

  it('should block bar re-entry when point is occupied', () => {
    const state = emptyState({ remainingMoves: [4], gamePhase: 'MOVE' });
    state.positions[0] = 1;   // Black on bar
    state.positions[21] = -2;  // White blocks point 21 (25-4=21)
    const moves = getValidMovesForDie(state, 'B', 4);
    expect(moves.length).toBe(0);
  });
});

describe('Valid Moves - Bearing Off', () => {
  it('should allow bearing off with exact die', () => {
    const state = emptyState({ remainingMoves: [3], gamePhase: 'MOVE', borneOff: { black: 12, white: 0 } });
    state.positions[3] = 2;  // Black on 3
    state.positions[1] = 1;  // Black on 1
    const moves = getValidMovesForDie(state, 'B', 3);
    expect(moves.some(m => m.from === 3 && m.to === 0)).toBe(true);
  });

  it('should allow bearing off with higher die when no checker on higher point', () => {
    const state = emptyState({ remainingMoves: [6], gamePhase: 'MOVE', borneOff: { black: 13, white: 0 } });
    state.positions[2] = 1;  // Black on 2
    state.positions[1] = 1;  // Black on 1
    const moves = getValidMovesForDie(state, 'B', 6);
    expect(moves.some(m => m.from === 2 && m.to === 0)).toBe(true);
  });

  it('should not allow bearing off with higher die when checker on higher point', () => {
    const state = emptyState({ remainingMoves: [6], gamePhase: 'MOVE', borneOff: { black: 12, white: 0 } });
    state.positions[2] = 1;  // Black on 2
    state.positions[4] = 1;  // Black on 4 (higher)
    state.positions[1] = 1;  // Black on 1
    const moves = getValidMovesForDie(state, 'B', 6);
    // Can bear off from 4 (6>4, no higher), but not from 2 (4 is higher)
    expect(moves.some(m => m.from === 2 && m.to === 0)).toBe(false);
    expect(moves.some(m => m.from === 4 && m.to === 0)).toBe(true);
  });

  it('should not allow bearing off when not all checkers in home', () => {
    const state = emptyState({ remainingMoves: [3], gamePhase: 'MOVE' });
    state.positions[3] = 1;   // Black on 3 (home)
    state.positions[10] = 14; // Black on 10 (not home)
    const moves = getValidMovesForDie(state, 'B', 3);
    expect(moves.some(m => m.to === 0)).toBe(false);
  });

  it('should allow White bearing off', () => {
    const state = emptyState({ remainingMoves: [2], gamePhase: 'MOVE', borneOff: { black: 0, white: 13 } });
    state.positions[23] = -1;  // White on 23
    state.positions[22] = -1;  // White on 22
    // White bears off at 25: 23+2=25
    const moves = getValidMovesForDie(state, 'W', 2);
    expect(moves.some(m => m.from === 23 && m.to === 25)).toBe(true);
  });
});

describe('Apply Move', () => {
  it('should move a checker normally', () => {
    const state = emptyState({ remainingMoves: [3, 5], gamePhase: 'MOVE' });
    state.positions[13] = 2;  // Black on 13
    const result = applyMove(state, 'B', 13, 10);
    expect(result.positions[13]).toBe(1);
    expect(result.positions[10]).toBe(1);
    expect(result.remainingMoves).toEqual([5]);
  });

  it('should hit an opponent checker', () => {
    const state = emptyState({ remainingMoves: [3, 5], gamePhase: 'MOVE' });
    state.positions[10] = 1;  // Black on 10
    state.positions[7] = -1;  // White lone on 7
    const result = applyMove(state, 'B', 10, 7);
    expect(result.positions[7]).toBe(1);   // Black now on 7
    expect(result.positions[25]).toBe(-1); // White sent to bar
  });

  it('should bear off a checker', () => {
    const state = emptyState({ remainingMoves: [3], gamePhase: 'MOVE', borneOff: { black: 14, white: 0 } });
    state.positions[3] = 1;
    const result = applyMove(state, 'B', 3, 0);
    expect(result.positions[3]).toBe(0);
    expect(result.borneOff.black).toBe(15);
    expect(result.remainingMoves).toEqual([]);
  });

  it('should consume the correct die', () => {
    const state = emptyState({ remainingMoves: [2, 5], gamePhase: 'MOVE' });
    state.positions[10] = 1;
    const result = applyMove(state, 'B', 10, 5);
    expect(result.remainingMoves).toEqual([2]);
  });

  it('should set gamePhase to ROLL when no remaining moves', () => {
    const state = emptyState({ remainingMoves: [3], gamePhase: 'MOVE' });
    state.positions[10] = 1;
    const result = applyMove(state, 'B', 10, 7);
    expect(result.remainingMoves).toEqual([]);
    expect(result.gamePhase).toBe('ROLL');
  });

  it('should handle doubles (4 moves)', () => {
    const state = emptyState({ remainingMoves: [3, 3, 3, 3], gamePhase: 'MOVE' });
    state.positions[24] = 2;
    state.positions[13] = 5;
    let s = applyMove(state, 'B', 24, 21);
    expect(s.remainingMoves.length).toBe(3);
    s = applyMove(s, 'B', 24, 21);
    expect(s.remainingMoves.length).toBe(2);
    s = applyMove(s, 'B', 21, 18);
    expect(s.remainingMoves.length).toBe(1);
    s = applyMove(s, 'B', 21, 18);
    expect(s.remainingMoves.length).toBe(0);
  });
});

describe('Can Bear Off', () => {
  it('should return true when all in home board', () => {
    const state = emptyState({ borneOff: { black: 10, white: 0 } });
    state.positions[3] = 3;
    state.positions[5] = 2;
    expect(canBearOff(state, 'B')).toBe(true);
  });

  it('should return false when checker outside home', () => {
    const state = emptyState({ borneOff: { black: 10, white: 0 } });
    state.positions[3] = 3;
    state.positions[10] = 2;
    expect(canBearOff(state, 'B')).toBe(false);
  });

  it('should return true for White with all in home (19-24)', () => {
    const state = emptyState({ borneOff: { black: 0, white: 12 } });
    state.positions[20] = -2;
    state.positions[24] = -1;
    expect(canBearOff(state, 'W')).toBe(true);
  });

  it('should count borne off checkers', () => {
    const state = emptyState({ borneOff: { black: 14, white: 0 } });
    state.positions[1] = 1;
    expect(canBearOff(state, 'B')).toBe(true);
  });
});

describe('Game Over', () => {
  it('should detect normal win', () => {
    const state = emptyState({ borneOff: { black: 15, white: 3 } });
    const result = isGameOver(state);
    expect(result.over).toBe(true);
    expect(result.winner).toBe('B');
    expect(result.type).toBe('normal');
  });

  it('should detect gammon', () => {
    const state = emptyState({ borneOff: { black: 15, white: 0 } });
    state.positions[20] = -5;
    state.positions[19] = -5;
    state.positions[22] = -5;
    const result = isGameOver(state);
    expect(result.over).toBe(true);
    expect(result.winner).toBe('B');
    expect(result.type).toBe('gammon');
  });

  it('should detect backgammon (checker on bar)', () => {
    const state = emptyState({ borneOff: { black: 15, white: 0 } });
    state.positions[25] = -1;  // White on bar
    state.positions[20] = -14;
    const result = isGameOver(state);
    expect(result.over).toBe(true);
    expect(result.winner).toBe('B');
    expect(result.type).toBe('backgammon');
  });

  it('should detect backgammon (checker in winner home)', () => {
    const state = emptyState({ borneOff: { black: 15, white: 0 } });
    // Black home is 1-6, White has checker there
    state.positions[3] = -1;
    state.positions[20] = -14;
    const result = isGameOver(state);
    expect(result.over).toBe(true);
    expect(result.winner).toBe('B');
    expect(result.type).toBe('backgammon');
  });

  it('should not be over when nobody has 15 borne off', () => {
    const state = emptyState({ borneOff: { black: 14, white: 10 } });
    expect(isGameOver(state).over).toBe(false);
  });

  it('should detect White win', () => {
    const state = emptyState({ borneOff: { black: 2, white: 15 } });
    const result = isGameOver(state);
    expect(result.over).toBe(true);
    expect(result.winner).toBe('W');
    expect(result.type).toBe('normal');
  });
});

describe('Must Use Max Dice', () => {
  it('should return both dice when both usable', () => {
    const state = { ...initialState(), remainingMoves: [3, 5], gamePhase: 'MOVE' as const };
    const result = mustUseMaxDice(state, 'B');
    expect(result).toEqual([3, 5]);
  });

  it('should return larger die when only one usable', () => {
    const state = emptyState({ remainingMoves: [2, 5], gamePhase: 'MOVE' });
    state.positions[6] = 1;  // Black on 6
    // Block points 1 and 4 for White
    state.positions[1] = -2;
    state.positions[4] = -2;
    // die=2: 6→4 blocked, die=5: 6→1 blocked
    // Actually both blocked. Let me make only the larger usable.
    state.positions[4] = 0;  // Unblock 4
    state.positions[1] = -2; // Still block 1
    // die=2: 6→4 OK, die=5: 6→1 blocked
    // But need scenario where only larger is usable...
    // Reset: Black on 10, block 8 and 5
    state.positions[6] = 0;
    state.positions[10] = 1;
    state.positions[8] = -2;  // block die=2 target
    state.positions[5] = 0;   // die=5 target free
    // die=2: 10→8 blocked, die=5: 10→5 OK
    // Can use die 5. Try both: die5 first → 10→5, then die2: 5→3 OK if point 3 is free
    // So both might be usable if 5 first then 2.
    // Let's block point 3 too:
    state.positions[3] = -2;
    // Now: die5 first → 10→5, then die2: 5→3 blocked. die2 first → 10→8 blocked.
    // So only die=5 is usable alone.
    const result = mustUseMaxDice(state, 'B');
    expect(result).toEqual([5]);
  });

  it('should return empty when no moves available', () => {
    const state = emptyState({ remainingMoves: [2, 4], gamePhase: 'MOVE' });
    state.positions[0] = 1;  // Black on bar
    state.positions[23] = -2;  // Block 25-2=23
    state.positions[21] = -2;  // Block 25-4=21
    const result = mustUseMaxDice(state, 'B');
    expect(result).toEqual([]);
  });
});

describe('Doubling Cube', () => {
  it('should propose double', () => {
    const state = initialState();
    const result = proposeDouble(state, 'B');
    expect(result.gamePhase).toBe('DOUBLE_PROPOSED');
    expect(result.doubleProposedBy).toBe('B');
  });

  it('should accept double', () => {
    const state = proposeDouble(initialState(), 'B');
    const result = acceptDouble(state, 'W');
    expect(result.doublingCube.value).toBe(2);
    expect(result.doublingCube.owner).toBe('W');
    expect(result.gamePhase).toBe('ROLL');
    expect(result.doubleProposedBy).toBeNull();
  });

  it('should decline double — proposer wins', () => {
    const state = proposeDouble(initialState(), 'B');
    const result = declineDouble(state, 'W');
    expect(result.winner).toBe('B');
    expect(result.state.gamePhase).toBe('ROLL');
    expect(result.state.doubleProposedBy).toBeNull();
  });

  it('should double from 2 to 4', () => {
    let state = initialState();
    state = proposeDouble(state, 'B');
    state = acceptDouble(state, 'W');
    expect(state.doublingCube.value).toBe(2);
    // Now W owns cube, proposes double
    state = proposeDouble(state, 'W');
    state = acceptDouble(state, 'B');
    expect(state.doublingCube.value).toBe(4);
    expect(state.doublingCube.owner).toBe('B');
  });
});

describe('Edge Cases', () => {
  it('should handle all points blocked for bar re-entry', () => {
    const state = emptyState({ remainingMoves: [1, 2], gamePhase: 'MOVE' });
    state.positions[0] = 1;   // Black on bar
    state.positions[24] = -2;  // Block 25-1=24
    state.positions[23] = -2;  // Block 25-2=23
    const allMoves = getAllValidMoves(state, 'B');
    expect(allMoves.length).toBe(0);
  });

  it('should prioritize bar before normal moves', () => {
    const state = emptyState({ remainingMoves: [3], gamePhase: 'MOVE' });
    state.positions[0] = 1;   // Black on bar
    state.positions[10] = 3;  // Black on 10
    const moves = getValidMovesForDie(state, 'B', 3);
    // Black enters at 25-3=22, must prioritize bar
    expect(moves.every(m => m.from === 0)).toBe(true);
    expect(moves[0].to).toBe(22);
  });

  it('should getAllValidMoves include die info', () => {
    const state = emptyState({ remainingMoves: [2, 4], gamePhase: 'MOVE' });
    state.positions[10] = 1;
    const allMoves = getAllValidMoves(state, 'B');
    expect(allMoves.length).toBeGreaterThan(0);
    for (const m of allMoves) {
      expect(m.die).toBeDefined();
      expect([2, 4]).toContain(m.die);
    }
  });

  it('should handle White bar re-entry with hit', () => {
    const state = emptyState({ remainingMoves: [3], gamePhase: 'MOVE' });
    state.positions[25] = -1;  // White on bar
    state.positions[3] = 1;    // Black lone on 3
    // White enters at die=3, hitting Black
    const moves = getValidMovesForDie(state, 'W', 3);
    expect(moves.some(m => m.from === 25 && m.to === 3)).toBe(true);

    const result = applyMove({ ...state, remainingMoves: [3] }, 'W', 25, 3);
    expect(result.positions[3]).toBe(-1);   // White on 3
    expect(result.positions[0]).toBe(1);    // Black sent to bar
  });

  it('should deduplicate moves with same dice value', () => {
    const state = emptyState({ remainingMoves: [3, 3], gamePhase: 'MOVE' });
    state.positions[10] = 1;
    const allMoves = getAllValidMoves(state, 'B');
    // Should not have duplicate from=10, to=7, die=3
    const keys = allMoves.map(m => `${m.from}-${m.to}-${m.die}`);
    const unique = new Set(keys);
    expect(keys.length).toBe(unique.size);
  });
});

// =====================================================================
// MUTATION-HARDENING — gezielte Survivor-Killer (angehängt, nichts geändert)
// =====================================================================

describe('Mutation: opponent return-flip', () => {
  // Killt Mutant: `player === 'B' ? 'W' : 'B'` → vertauschte Rückgaben ('B':'W')
  // bzw. konstante Rückgabe. Beide Richtungen explizit geprüft (vorhandener
  // Test prüft beides bereits, hier zusätzlich via Round-Trip-Identität).
  it('opponent is an involution but never identity', () => {
    expect(opponent('B')).not.toBe('B');
    expect(opponent('W')).not.toBe('W');
    expect(opponent(opponent('B'))).toBe('B');
    expect(opponent(opponent('W'))).toBe('W');
  });
});

describe('Mutation: rollDice determinism (randomInt range)', () => {
  // rollDice nutzt crypto.randomInt(1,7). Wir prüfen verhaltensbasiert die
  // EXAKTEN Grenzen über viele Würfe: jeder Wert in [1,6], sowohl 1 als auch 6
  // müssen real vorkommen. Killt Off-by-one-Mutanten randomInt(1,7) → (1,6)/(2,7)/(0,7).
  it('produces both 1 and 6, never 0 or 7', () => {
    let saw1 = false, saw6 = false;
    for (let i = 0; i < 2000; i++) {
      const [a, b] = rollDice();
      for (const d of [a, b]) {
        expect(d).toBeGreaterThanOrEqual(1);
        expect(d).toBeLessThanOrEqual(6);
        if (d === 1) saw1 = true;
        if (d === 6) saw6 = true;
      }
    }
    expect(saw1).toBe(true);
    expect(saw6).toBe(true);
  });
});

describe('Mutation: canLandOn boundary (>= 2 blocking)', () => {
  // Killt Mutant `checkerCount(count) >= 2` → `> 2`: bei EXAKT 2 Gegnersteinen
  // muss blockiert sein. Und `>= 2` → `>= 1`: ein einzelner Gegnerstein (Blot)
  // darf NICHT blockieren (Hit erlaubt).
  it('blocks landing on exactly 2 opponent checkers', () => {
    const state = emptyState({ remainingMoves: [4], gamePhase: 'MOVE' });
    state.positions[10] = 1;
    state.positions[6] = -2; // exactly 2 White
    const moves = getValidMovesForDie(state, 'B', 4);
    expect(moves.some(m => m.from === 10 && m.to === 6)).toBe(false);
  });

  it('allows landing on exactly 1 opponent checker (blot)', () => {
    // Killt `>= 2` → `>= 1`: ein Blot darf betreten werden.
    const state = emptyState({ remainingMoves: [4], gamePhase: 'MOVE' });
    state.positions[10] = 1;
    state.positions[6] = -1; // single White blot
    const moves = getValidMovesForDie(state, 'B', 4);
    expect(moves.some(m => m.from === 10 && m.to === 6)).toBe(true);
  });

  it('allows landing on 3 own checkers (not blocked by own)', () => {
    const state = emptyState({ remainingMoves: [4], gamePhase: 'MOVE' });
    state.positions[10] = 1;
    state.positions[6] = 5; // own stack — never blocks
    const moves = getValidMovesForDie(state, 'B', 4);
    expect(moves.some(m => m.from === 10 && m.to === 6)).toBe(true);
  });
});

describe('Mutation: bar index 0 vs 25 + re-enter point', () => {
  // Killt Off-by-one bei barIndex (Black=0, White=25) und re-enter-Formel.
  it('Black re-enters at 25-die for several dice', () => {
    for (const die of [1, 3, 6]) {
      const state = emptyState({ remainingMoves: [die], gamePhase: 'MOVE' });
      state.positions[0] = 1; // Black on bar (index 0!)
      const moves = getValidMovesForDie(state, 'B', die);
      expect(moves.length).toBe(1);
      expect(moves[0].from).toBe(0);
      expect(moves[0].to).toBe(25 - die); // Killt 25-die → die or (25-die)±1
    }
  });

  it('White re-enters at die for several dice', () => {
    for (const die of [1, 3, 6]) {
      const state = emptyState({ remainingMoves: [die], gamePhase: 'MOVE' });
      state.positions[25] = -1; // White on bar (index 25!)
      const moves = getValidMovesForDie(state, 'W', die);
      expect(moves.length).toBe(1);
      expect(moves[0].from).toBe(25);
      expect(moves[0].to).toBe(die); // Killt die → 25-die
    }
  });

  it('Black on bar ignores normal points entirely (bar guard)', () => {
    // Killt entfernten `return moves` nach Bar: ohne ihn kämen Normalzüge dazu.
    const state = emptyState({ remainingMoves: [3], gamePhase: 'MOVE' });
    state.positions[0] = 1;
    state.positions[15] = 1; // would-be normal move 15→12 must NOT appear
    const moves = getValidMovesForDie(state, 'B', 3);
    expect(moves.every(m => m.from === 0)).toBe(true);
  });
});

describe('Mutation: bearing-off higher-die loop bounds', () => {
  // Killt Off-by-one in `for (j = i+1; j <= 6; j++)` (Black) bzw.
  // `for (j = i-1; j >= 19; j--)` (White) und das `!hasHigher`-Branch.

  it('Black: blocks bear-off-from-2 with higher die when checker on 3 (i+1 boundary)', () => {
    // Stein auf 3 ist genau i+1 von 2 → muss als "higher" zählen.
    const state = emptyState({ remainingMoves: [6], gamePhase: 'MOVE', borneOff: { black: 13, white: 0 } });
    state.positions[2] = 1;
    state.positions[3] = 1; // exactly one higher than 2
    const moves = getValidMovesForDie(state, 'B', 6);
    expect(moves.some(m => m.from === 2 && m.to === 0)).toBe(false);
    // 3 itself can bear off with 6 (nothing higher than 3)
    expect(moves.some(m => m.from === 3 && m.to === 0)).toBe(true);
  });

  it('Black: checker on 6 (upper loop bound) blocks bear-off from 1 with die 6 only via exactness', () => {
    // die=6 from 6 is exact bear-off; from 1 with die 6 needs no-higher → blocked by 6.
    const state = emptyState({ remainingMoves: [6], gamePhase: 'MOVE', borneOff: { black: 13, white: 0 } });
    state.positions[1] = 1;
    state.positions[6] = 1; // highest possible home point → loop bound j<=6
    const moves = getValidMovesForDie(state, 'B', 6);
    expect(moves.some(m => m.from === 1 && m.to === 0)).toBe(false);
    expect(moves.some(m => m.from === 6 && m.to === 0)).toBe(true); // exact
  });

  it('White: blocks bear-off-from-23 with higher die when checker on 22 (i-1 boundary)', () => {
    const state = emptyState({ remainingMoves: [6], gamePhase: 'MOVE', borneOff: { black: 0, white: 13 } });
    state.positions[23] = -1; // White, distance = 25-23 = 2
    state.positions[22] = -1; // higher point (closer to 19) than 23
    const moves = getValidMovesForDie(state, 'W', 6);
    expect(moves.some(m => m.from === 23 && m.to === 25)).toBe(false);
    expect(moves.some(m => m.from === 22 && m.to === 25)).toBe(true);
  });

  it('White: checker on 19 (lower loop bound) blocks bear-off from 24 with die 6', () => {
    const state = emptyState({ remainingMoves: [6], gamePhase: 'MOVE', borneOff: { black: 0, white: 13 } });
    state.positions[24] = -1; // distance = 1
    state.positions[19] = -1; // distance = 6, exact; bound j>=19
    const moves = getValidMovesForDie(state, 'W', 6);
    expect(moves.some(m => m.from === 24 && m.to === 25)).toBe(false);
    expect(moves.some(m => m.from === 19 && m.to === 25)).toBe(true); // exact
  });

  it('exact bear-off ignores higher-checker rule', () => {
    // to === 0 branch must fire regardless of higher checkers. Killt `to === 0` → `to !== 0`.
    const state = emptyState({ remainingMoves: [3], gamePhase: 'MOVE', borneOff: { black: 12, white: 0 } });
    state.positions[3] = 1; // exact for die 3
    state.positions[5] = 1; // higher, but irrelevant for exact
    state.positions[6] = 1;
    const moves = getValidMovesForDie(state, 'B', 3);
    expect(moves.some(m => m.from === 3 && m.to === 0)).toBe(true);
  });
});

describe('Mutation: canBearOff total === 15 boundary', () => {
  // Killt `total === 15` → `>= 15`/`> 14` (equivalent) bzw. `=== 14`.
  // Bei genau 15 im Home: true; bei 14 (einer noch außerhalb): false.
  it('false when exactly one checker still outside home (total 14)', () => {
    const state = emptyState({ borneOff: { black: 0, white: 0 } });
    for (let i = 1; i <= 6; i++) state.positions[i] = 0;
    state.positions[6] = 14;
    state.positions[10] = 1; // 1 outside
    expect(canBearOff(state, 'B')).toBe(false);
  });

});

describe('Mutation: applyMove hit semantics + bar index', () => {
  it('sends hit White checker to bar index 25 (not 0)', () => {
    // Killt barIndex(opp) Off-by-one: opponent of B is W → bar 25.
    const state = emptyState({ remainingMoves: [3], gamePhase: 'MOVE' });
    state.positions[10] = 1;
    state.positions[7] = -1;
    const r = applyMove(state, 'B', 10, 7);
    expect(r.positions[25]).toBe(-1); // White bar
    expect(r.positions[0]).toBe(0);   // NOT Black bar
    expect(r.positions[7]).toBe(1);
  });

  it('sends hit Black checker to bar index 0 (not 25)', () => {
    // White on 4, Black blot on 7, die 3 → 4+3=7 hits Black to bar (index 0).
    const s2 = emptyState({ remainingMoves: [3], gamePhase: 'MOVE' });
    s2.positions[4] = -1;
    s2.positions[7] = 1;
    const r2 = applyMove(s2, 'W', 4, 7);
    expect(r2.positions[0]).toBe(1);  // Black bar index 0
    expect(r2.positions[25]).toBe(0); // NOT White bar
    expect(r2.positions[7]).toBe(-1);
  });

  it('does NOT hit when 2 own-side stacking and does not falsely send to bar', () => {
    // Landing on own checkers must never trigger hit logic.
    const state = emptyState({ remainingMoves: [3], gamePhase: 'MOVE' });
    state.positions[10] = 1;
    state.positions[7] = 2; // own stack
    const r = applyMove(state, 'B', 10, 7);
    expect(r.positions[7]).toBe(3);
    expect(r.positions[0]).toBe(0);
    expect(r.positions[25]).toBe(0);
  });

  it('consumes the higher die when bearing off with overflow die', () => {
    // dieUsed: kein exakter → ersten >= dist. Killt `d >= dist` → `d > dist`
    // und die fallback `sorted[len-1]`-Auswahl.
    const state = emptyState({ remainingMoves: [4, 6], gamePhase: 'MOVE', borneOff: { black: 13, white: 0 } });
    state.positions[2] = 1; // dist 2, no exact 2 → smallest >= 2 is 4
    const r = applyMove(state, 'B', 2, 0);
    expect(r.borneOff.black).toBe(14);
    expect(r.remainingMoves).toEqual([6]); // 4 consumed, not 6
  });

  it('consumes the exact die when bearing off with exact match present', () => {
    const state = emptyState({ remainingMoves: [2, 6], gamePhase: 'MOVE', borneOff: { black: 13, white: 0 } });
    state.positions[2] = 1; // dist 2, exact present
    const r = applyMove(state, 'B', 2, 0);
    expect(r.remainingMoves).toEqual([6]); // exact 2 consumed
  });

  it('White bar re-entry consumes die = to (not 25-to)', () => {
    const state = emptyState({ remainingMoves: [3, 5], gamePhase: 'MOVE' });
    state.positions[25] = -1; // White bar
    const r = applyMove(state, 'W', 25, 3); // die should be 3
    expect(r.remainingMoves).toEqual([5]);
    expect(r.positions[3]).toBe(-1);
    expect(r.positions[25]).toBe(0);
  });

  it('Black bar re-entry consumes die = 25-to', () => {
    const state = emptyState({ remainingMoves: [3, 5], gamePhase: 'MOVE' });
    state.positions[0] = 1; // Black bar
    const r = applyMove(state, 'B', 0, 22); // 25-22 = 3
    expect(r.remainingMoves).toEqual([5]);
    expect(r.positions[22]).toBe(1);
  });
});

describe('Mutation: applyMove gamePhase boundary', () => {
  // Killt `newRemaining.length === 0 ? 'ROLL' : 'MOVE'` → `> 0`/`<= 0` Inversion.
  it('stays MOVE while dice remain', () => {
    const state = emptyState({ remainingMoves: [3, 5], gamePhase: 'MOVE' });
    state.positions[10] = 2;
    const r = applyMove(state, 'B', 10, 7);
    expect(r.remainingMoves.length).toBe(1);
    expect(r.gamePhase).toBe('MOVE');
  });
});

describe('Mutation: getWinType thresholds', () => {
  it('normal requires loserBorneOff > 0 — exactly 1 is normal', () => {
    // Killt `loserBorneOff > 0` → `>= 0` (würde immer normal liefern)
    // und → `> 1` (1 borne off würde fälschlich gammon/backgammon).
    const state = emptyState({ borneOff: { black: 15, white: 1 } });
    state.positions[20] = -14; // rest of White still on board
    const r = isGameOver(state);
    expect(r.type).toBe('normal');
  });

  it('gammon when loser has 0 off and no checker on bar or winner-home', () => {
    // Killt: backgammon-Branch fälschlich aktiv. Loser stones live in 19-24
    // (NOT in Black-home 1-6, NOT on bar).
    const state = emptyState({ borneOff: { black: 15, white: 0 } });
    state.positions[20] = -8;
    state.positions[21] = -7;
    const r = isGameOver(state);
    expect(r.type).toBe('gammon');
  });

  it('backgammon when loser checker sits on bar (index 25 for White)', () => {
    const state = emptyState({ borneOff: { black: 15, white: 0 } });
    state.positions[25] = -1; // White bar
    state.positions[20] = -14;
    const r = isGameOver(state);
    expect(r.type).toBe('backgammon');
  });

  it('backgammon when loser checker in winner home boundary points 1 and 6', () => {
    // Killt homeRange-Loop-Bounds für Black-Gewinner (1..6).
    const s1 = emptyState({ borneOff: { black: 15, white: 0 } });
    s1.positions[1] = -1;          // lower bound
    s1.positions[20] = -14;
    expect(isGameOver(s1).type).toBe('backgammon');

    const s6 = emptyState({ borneOff: { black: 15, white: 0 } });
    s6.positions[6] = -1;          // upper bound
    s6.positions[20] = -14;
    expect(isGameOver(s6).type).toBe('backgammon');
  });

  it('White winner: backgammon when loser (Black) in White-home 19..24 bounds', () => {
    const s19 = emptyState({ borneOff: { black: 0, white: 15 } });
    s19.positions[19] = 1;
    s19.positions[5] = 14;
    expect(isGameOver(s19).type).toBe('backgammon');

    const s24 = emptyState({ borneOff: { black: 0, white: 15 } });
    s24.positions[24] = 1;
    s24.positions[5] = 14;
    expect(isGameOver(s24).type).toBe('backgammon');
  });

  it('White winner: gammon when Black loser only outside White-home and not on bar', () => {
    const state = emptyState({ borneOff: { black: 0, white: 15 } });
    state.positions[10] = 8; // Black, outside 19-24, not on bar index 0
    state.positions[11] = 7;
    expect(isGameOver(state).type).toBe('gammon');
  });
});

describe('Mutation: isGameOver borneOff === 15 boundary', () => {
  it('not over at 14, over at 15 (Black)', () => {
    expect(isGameOver(emptyState({ borneOff: { black: 14, white: 0 } })).over).toBe(false);
    expect(isGameOver(emptyState({ borneOff: { black: 15, white: 0 } })).over).toBe(true);
  });
});

describe('Mutation: mustUseMaxDice larger-die selection', () => {
  it('picks the LARGER die (not smaller) when only one is playable', () => {
    // Killt `Math.max` → `Math.min`. Szenario: nur der größere Würfel spielbar.
    const state = emptyState({ remainingMoves: [2, 5], gamePhase: 'MOVE' });
    state.positions[10] = 1;
    state.positions[8] = -2;  // die=2 target 10→8 blocked
    state.positions[3] = -2;  // after die=5 (10→5), die=2 5→3 blocked
    // die=5 alone: 10→5 OK. die=2 alone: blocked. both: 5 then 2 blocked.
    const result = mustUseMaxDice(state, 'B');
    expect(result).toEqual([5]);
  });

  it('picks smaller die when only smaller is playable', () => {
    // Komplementär zu Math.max: nur der kleinere Würfel spielbar → smaller zurück.
    const s = emptyState({ remainingMoves: [2, 5], gamePhase: 'MOVE' });
    s.positions[10] = 1;
    s.positions[5] = -2;  // 10→5 (die5) blocked
    s.positions[3] = -2;  // 8→3 (die5 after die2) blocked
    // die2: 10→8 OK; die5 alone: blocked; both orders blocked → only die2 usable.
    const result = mustUseMaxDice(s, 'B');
    expect(result).toEqual([2]);
  });

  it('returns all dice on doubles (4 entries)', () => {
    // Killt `remaining.length > 2` → `>= 2` und Pasch-Branch-Entfernung.
    const state = { ...initialState(), remainingMoves: [3, 3, 3, 3], gamePhase: 'MOVE' as const };
    expect(mustUseMaxDice(state, 'B')).toEqual([3, 3, 3, 3]);
  });

  it('returns both dice when both are usable (no reduction)', () => {
    const state = { ...initialState(), remainingMoves: [3, 5], gamePhase: 'MOVE' as const };
    expect(mustUseMaxDice(state, 'B')).toEqual([3, 5]);
  });
});

describe('Mutation: doubling cube owner + value', () => {
  it('acceptDouble doubles value and assigns owner to acceptor (not proposer)', () => {
    // Killt `value * 2` → `* 1`/`+ 2` und `owner: player` → `owner: opponent`.
    const s = proposeDouble(initialState(), 'B');
    const r = acceptDouble(s, 'W');
    expect(r.doublingCube.value).toBe(2);
    expect(r.doublingCube.owner).toBe('W'); // acceptor, NOT 'B'
  });

  it('declineDouble: proposer wins (opponent of decliner)', () => {
    // Killt `winner = opponent(player)` → `player`.
    const s = proposeDouble(initialState(), 'B');
    const r = declineDouble(s, 'W');
    expect(r.winner).toBe('B');
  });

  it('proposeDouble records proposer and phase', () => {
    const r = proposeDouble(initialState(), 'W');
    expect(r.doubleProposedBy).toBe('W');
    expect(r.gamePhase).toBe('DOUBLE_PROPOSED');
  });

  it('value chain 1→2→4 doubles each accept (multiplicative, not additive)', () => {
    let s = initialState();
    s = acceptDouble(proposeDouble(s, 'B'), 'W');
    expect(s.doublingCube.value).toBe(2);
    s = acceptDouble(proposeDouble(s, 'W'), 'B');
    expect(s.doublingCube.value).toBe(4); // *2 again → 4, an additive +2 would give 4 too,
    s = acceptDouble(proposeDouble(s, 'B'), 'W');
    expect(s.doublingCube.value).toBe(8); // here multiplicative=8 vs additive=6 → kills +2
  });
});

describe('Mutation: applyMove direction (+1/-1 checker placement)', () => {
  it('Black move increments destination by +1, decrements source', () => {
    const state = emptyState({ remainingMoves: [3], gamePhase: 'MOVE' });
    state.positions[13] = 3;
    const r = applyMove(state, 'B', 13, 10);
    expect(r.positions[13]).toBe(2); // -1
    expect(r.positions[10]).toBe(1); // +1
  });

  it('White move decrements destination by -1 (negative = White)', () => {
    const state = emptyState({ remainingMoves: [3], gamePhase: 'MOVE' });
    state.positions[10] = -3;
    const r = applyMove(state, 'W', 10, 13);
    expect(r.positions[10]).toBe(-2); // +1 toward 0
    expect(r.positions[13]).toBe(-1); // -1 (White direction)
  });
});

// =====================================================================
// MUTATION-HARDENING ROUND 2 — NoCoverage-Survivor (applyMove White bear-off,
// mustUseMaxDice empty, canUseBothDice order-2 path)
// =====================================================================

describe('Mutation: applyMove White bearing-off (distance + counter)', () => {
  // Vorher NICHT abgedeckt: applyMove mit White bear-off (to === 25).
  // Killt zugleich Line 214 (dist = 25 - from), Line 238 (borneOff.white++)
  // und Line 221 (Fallback sorted[length - 1]).

  it('White bear-off increments borneOff.white and removes the source checker', () => {
    // Killt `newBorneOff.white++` → `--` (Line 238).
    const state = emptyState({ remainingMoves: [2], gamePhase: 'MOVE', borneOff: { black: 0, white: 14 } });
    state.positions[23] = -1; // dist = 25 - 23 = 2, exact die present
    const r = applyMove(state, 'W', 23, 25);
    expect(r.borneOff.white).toBe(15); // ++ not --
    expect(r.positions[23]).toBe(0);
    expect(r.remainingMoves).toEqual([]); // exact die 2 consumed
  });

  it('White bear-off uses dist = 25 - from to pick the consumed die', () => {
    // Killt `25 - from` → `25 + from` (Line 214). from=23 → dist=2.
    // remaining [4,6], kein exakter 2 → kleinster >= 2 ist 4. Bei `25 + from`
    // wäre dist=48 → kein Treffer → Fallback nähme 6.
    const state = emptyState({ remainingMoves: [4, 6], gamePhase: 'MOVE', borneOff: { black: 0, white: 13 } });
    state.positions[23] = -1;
    const r = applyMove(state, 'W', 23, 25);
    expect(r.borneOff.white).toBe(14);
    expect(r.remainingMoves).toEqual([6]); // die 4 consumed, NOT 6
  });

  it('White bear-off with no die >= dist falls back to the largest remaining die', () => {
    // Killt `sorted[sorted.length - 1]` → `sorted[sorted.length + 1]` (Line 221).
    // from=19 → dist = 25-19 = 6. remaining [2,4]: kein d >= 6 → Fallback = größter (4).
    // Mutant `length + 1` ⇒ undefined ⇒ kein splice ⇒ remaining unverändert.
    const state = emptyState({ remainingMoves: [2, 4], gamePhase: 'MOVE', borneOff: { black: 0, white: 14 } });
    state.positions[19] = -1;
    const r = applyMove(state, 'W', 19, 25);
    expect(r.borneOff.white).toBe(15);
    expect(r.remainingMoves).toEqual([2]); // largest (4) consumed via fallback
  });

  it('Black bear-off with no die >= dist falls back to the largest remaining die', () => {
    // Spiegelbildlich für Black (dist = from). from=6, remaining [2,4]: kein d>=6 → 4.
    const state = emptyState({ remainingMoves: [2, 4], gamePhase: 'MOVE', borneOff: { black: 14, white: 0 } });
    state.positions[6] = 1;
    const r = applyMove(state, 'B', 6, 0);
    expect(r.borneOff.black).toBe(15);
    expect(r.remainingMoves).toEqual([2]); // largest (4) consumed via fallback
  });
});

describe('Mutation: mustUseMaxDice empty remainingMoves', () => {
  // Killt `if (remaining.length === 0) return []` → `return ["Stryker was here"]`
  // (Line 292) und die ConditionalExpression-Mutante (Line 292:7).
  it('returns an empty array when there are no remaining moves', () => {
    const state = emptyState({ remainingMoves: [], gamePhase: 'MOVE' });
    const result = mustUseMaxDice(state, 'B');
    expect(result).toEqual([]);
    expect(result.length).toBe(0);
  });
});

describe('Mutation: canUseBothDice order-2 (die2-first) path', () => {
  // Killt Line 333 (`if (moves1after.length > 0) return true` → `return false`):
  // Szenario in dem AUSSCHLIESSLICH die Reihenfolge "kleinerer-Würfel-zuletzt"
  // (also die2 zuerst, dann die1) beide Würfel nutzbar macht.
  it('reports both dice usable when only the die2-then-die1 order works', () => {
    // remaining [2,5] → die1=2, die2=5.
    // Reihenfolge 1 (die1=2 zuerst): 10→8 ist durch -2 auf 8 blockiert → keine m1 → scheitert.
    // Reihenfolge 2 (die2=5 zuerst): 10→5, danach die1=2: 5→3 frei → erfolgreich (Line 333).
    // Also nutzbar beide → mustUseMaxDice gibt das volle remaining zurück.
    const state = emptyState({ remainingMoves: [2, 5], gamePhase: 'MOVE' });
    state.positions[10] = 1;  // single Black checker
    state.positions[8] = -2;  // blocks die1-first target (10→8)
    // points 5 and 3 are free
    expect(getValidMovesForDie(state, 'B', 2)).toEqual([]); // die1-first impossible
    const result = mustUseMaxDice(state, 'B');
    // Wenn Line 333 fälschlich `false` liefert: canUseBothDice=false →
    // mustUseMaxDice würde nur [5] (größerer) zurückgeben.
    expect(result).toEqual([2, 5]);
  });

  it('reports both dice usable when only the die1-then-die2 order works', () => {
    // Spiegelbild zum vorigen Test, killt den ORDER-1-Pfad (Z.330 Loop-Body,
    // Z.333 `if (moves2.length > 0) return true`).
    // remaining [2,5] → die1=2, die2=5.
    // Reihenfolge 1 (die1=2 zuerst): 10→8 frei, dann die2=5: 8→3 frei → erfolgreich.
    // Reihenfolge 2 (die2=5 zuerst): 10→5 durch -2 blockiert → keine m2 → scheitert.
    const state = emptyState({ remainingMoves: [2, 5], gamePhase: 'MOVE' });
    state.positions[10] = 1;  // single Black checker
    state.positions[5] = -2;  // blocks die2-first target (10→5)
    // points 8 and 3 are free
    expect(getValidMovesForDie(state, 'B', 5)).toEqual([]); // die2-first impossible
    // Sanity: order-1 chain exists.
    expect(getValidMovesForDie(state, 'B', 2).some(m => m.from === 10 && m.to === 8)).toBe(true);
    const result = mustUseMaxDice(state, 'B');
    // Bei kaputtem Order-1-Pfad (leerer Loop / `if(false)`): canUseBothDice=false →
    // movesLarger (die 5: 10→5 blockiert) leer → return [smaller]=[2]. Real: [2,5].
    expect(result).toEqual([2, 5]);
  });
});

// =====================================================================
// MUTATION-HARDENING ROUND 3 — verbleibende Survivor (isOpponent, canBearOff-Loop,
// bear-off-Branch-Grenzen, Normalzug-Grenzwerte, Hit-Semantik, Würfel-Sortierung)
// =====================================================================

describe('Mutation: isOpponent White-branch constant-fold (Z.79)', () => {
  // Killt `count > 0 → true` (ConditionalExpression): für White ist ein eigener
  // Stapel (count < 0) KEIN Gegner. Mutant `true` würde via canLandOn (Z.116,
  // `&& checkerCount >= 2`) das Landen auf 2+ EIGENEN Steinen fälschlich blockieren.
  it('White may land on its own stack of 2 (own checkers never block)', () => {
    const state = emptyState({ remainingMoves: [4], gamePhase: 'MOVE' });
    state.positions[5] = -1;  // White single, moves 5→9
    state.positions[9] = -2;  // own White stack of 2 at target
    const moves = getValidMovesForDie(state, 'W', 4);
    expect(moves.some(m => m.from === 5 && m.to === 9)).toBe(true);
  });
});

describe('Mutation: canBearOff loop own-guard (Z.99)', () => {
  // Killt `if (isOwn(...)) → if(true)`: ohne den isOwn-Guard würden auch
  // GEGNER-Steine im eigenen Home mitgezählt → total != 15 → canBearOff flippt.
  it('ignores opponent checkers sitting in the home range', () => {
    const state = emptyState({ borneOff: { black: 14, white: 0 } });
    state.positions[3] = 1;   // letzter Black-Stein im Home → total 1+14 = 15 → true
    state.positions[5] = -2;  // White-Steine im Black-Home: müssen IGNORIERT werden
    // Real: total = 15 → true. Mutant `if(true)`: addiert |−2| = 2 → 17 != 15 → false.
    expect(canBearOff(state, 'B')).toBe(true);
  });
});

describe('Mutation: Black bear-off branch boundary (Z.141)', () => {
  // Killt `to < 1 → to <= 1`, `to < 1 → true`, `&& → ||`. In allen drei Fällen
  // würde ein NORMALER Zug nach Point 1 (to===1) fälschlich als Bear-off behandelt.
  it('Black moving exactly onto point 1 is a normal move, not a bear-off', () => {
    // canBearOff true (alle Steine im Home), aber Zug 4→1 hat to=1 (kein Bear-off).
    const state = emptyState({ remainingMoves: [3], gamePhase: 'MOVE', borneOff: { black: 12, white: 0 } });
    state.positions[4] = 1;  // 4 - 3 = 1
    state.positions[6] = 2;  // sorgt für canBearOff (3 Steine im Home: 1×4 + 2×6 + 12 = 15)
    const moves = getValidMovesForDie(state, 'B', 3);
    // Real: normaler Zug 4→1 vorhanden, KEIN Bear-off 4→0.
    expect(moves.some(m => m.from === 4 && m.to === 1)).toBe(true);
    expect(moves.some(m => m.from === 4 && m.to === 0)).toBe(false);
  });
});

describe('Mutation: White bear-off branch boundary (Z.155)', () => {
  // Spiegelbild zu Z.141. Killt `to > 24 → to >= 24`, `to > 24 → true`, `&& → ||`.
  it('White moving exactly onto point 24 is a normal move, not a bear-off', () => {
    const state = emptyState({ remainingMoves: [3], gamePhase: 'MOVE', borneOff: { black: 0, white: 12 } });
    state.positions[21] = -1;  // 21 + 3 = 24
    state.positions[19] = -2;  // canBearOff (3 Steine: 1×21 + 2×19 + 12 = 15)
    const moves = getValidMovesForDie(state, 'W', 3);
    // Real: normaler Zug 21→24, KEIN Bear-off 21→25.
    expect(moves.some(m => m.from === 21 && m.to === 24)).toBe(true);
    expect(moves.some(m => m.from === 21 && m.to === 25)).toBe(false);
  });
});

describe('Mutation: normal-move guard sharp bounds (Z.170)', () => {
  // EqualityOperator/LogicalOperator-Killer (die ConditionalExpression-Mutanten
  // dieser Zeile sind via canLandOn-Guard äquivalent und im Source disabled).

  it('to===1 is a valid landing (kills to>=1 → to>1)', () => {
    // canBearOff FALSE (Stein außerhalb Home) → Bear-off-Branch wird übersprungen,
    // Normalzug 4→1 muss erlaubt sein.
    const state = emptyState({ remainingMoves: [3], gamePhase: 'MOVE' });
    state.positions[4] = 1;
    state.positions[20] = 1;  // außerhalb Home → canBearOff false
    const moves = getValidMovesForDie(state, 'B', 3);
    expect(moves.some(m => m.from === 4 && m.to === 1)).toBe(true);
  });

  it('White to===24 is a valid landing (kills to<=24 → to<24)', () => {
    const state = emptyState({ remainingMoves: [3], gamePhase: 'MOVE' });
    state.positions[21] = -1;  // 21 + 3 = 24
    state.positions[5] = -1;   // außerhalb White-Home → canBearOff false
    const moves = getValidMovesForDie(state, 'W', 3);
    expect(moves.some(m => m.from === 21 && m.to === 24)).toBe(true);
  });

  it('a blocked in-range point yields NO move (kills && → ||)', () => {
    // Bei `&& → ||` würde `to>=1 || (...)` immer true → blockierter Point würde
    // fälschlich als gültiger Zug erscheinen.
    const state = emptyState({ remainingMoves: [3], gamePhase: 'MOVE' });
    state.positions[10] = 1;
    state.positions[7] = -2;  // Point 7 durch 2 White blockiert (10→7)
    const moves = getValidMovesForDie(state, 'B', 3);
    expect(moves.some(m => m.from === 10 && m.to === 7)).toBe(false);
    expect(moves.length).toBe(0); // kein anderer Zug möglich
  });
});

describe('Mutation: bear-off die-selection sort order (Z.220)', () => {
  // Killt MethodExpression (`.sort` entfernt), ArithmeticOperator (`a-b → a+b`)
  // und ArrowFunction (`() => undefined`): in allen Fällen wäre die Reihenfolge
  // nicht aufsteigend → `find(d >= dist)` würde einen GRÖSSEREN Würfel wählen.
  it('picks the SMALLEST die >= dist regardless of remaining order', () => {
    // remaining absteigend [6,4], dist=3 (Black auf Point 3, kein exakter 3).
    // Real (sortiert [4,6]): find(d>=3)=4 → verbraucht 4 → remaining [6].
    // Ohne korrekte Sortierung ([6,4]): find=6 → verbraucht 6 → remaining [4].
    const state = emptyState({ remainingMoves: [6, 4], gamePhase: 'MOVE', borneOff: { black: 13, white: 0 } });
    state.positions[3] = 1;
    const r = applyMove(state, 'B', 3, 0);
    expect(r.borneOff.black).toBe(14);
    expect(r.remainingMoves).toEqual([6]); // 4 (kleinster >= 3) verbraucht, NICHT 6
  });
});

describe('Mutation: hit-detection logic (Z.242)', () => {
  it('landing on a single OWN checker does NOT hit (kills && → ||)', () => {
    // Bei `&& → ||` würde `checkerCount===1` allein einen "Hit" auf den eigenen
    // einzelnen Stein auslösen → Gegner fälschlich auf die Bar.
    const state = emptyState({ remainingMoves: [3], gamePhase: 'MOVE' });
    state.positions[10] = 1;
    state.positions[7] = 1;  // EIGENER einzelner Stein am Ziel
    const r = applyMove(state, 'B', 10, 7);
    expect(r.positions[7]).toBe(2);   // beide Black-Steine gestapelt
    expect(r.positions[25]).toBe(0);  // KEIN White auf der Bar
    expect(r.positions[0]).toBe(0);
  });

  it('does NOT hit a stack of 2 opponents (kills checkerCount===1 → true)', () => {
    // Reines applyMove-Verhalten: bei 2 Gegnersteinen am Ziel darf NICHT
    // geschlagen werden. Mutant `&& true` würde dennoch schlagen.
    const state = emptyState({ remainingMoves: [3], gamePhase: 'MOVE' });
    state.positions[10] = 1;
    state.positions[7] = -2;  // 2 White am Ziel
    const r = applyMove(state, 'B', 10, 7);
    // Real: kein Hit → addChecker B: -2 + 1 = -1, keine Bar-Bewegung.
    expect(r.positions[7]).toBe(-1);
    expect(r.positions[25]).toBe(0);  // Mutant würde hier -1 setzen (White auf Bar)
  });
});
