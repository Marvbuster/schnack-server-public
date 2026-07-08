import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  mulberry32, foodStreamSeed, spawnFood, replayRun,
  opposite, tickMs, initialBoardData,
  GRID_W, LIFE_BONUS,
} from '../lib/game/schnake';

// --- Prisma mock (hoisted) for the route tests below -----------------------
const { gameSessionMock } = vi.hoisted(() => ({
  gameSessionMock: { findFirst: vi.fn(), update: vi.fn() },
}));
vi.mock('@/lib/prisma', () => ({ prisma: { gameSession: gameSessionMock } }));

// Imports AFTER the mock so the route picks up the mocked prisma.
import { authedRequest, makeRequest, params, installIoSpy, MALFORMED_BODY } from './helpers/request';
import { POST as SCHNAKE_MOVE } from '@/app/api/games/[conversationId]/schnake-move/route';

// ===========================================================================
// Engine-KAT (§4.5) — MÜSSEN byte-genau auf allen 3 Plattformen laufen.
// ===========================================================================

function first(rng: () => number, n: number): number[] {
  return Array.from({ length: n }, () => rng());
}

// --- (a) PRNG-Basis-Stream (§4.5a) -----------------------------------------
describe('KAT (a): mulberry32 base stream', () => {
  it('seed 1337 → first 5 next()', () => {
    expect(first(mulberry32(1337), 5)).toEqual([
      792042790, 815997621, 3480950701, 2764880138, 1850162886,
    ]);
  });

  it('seed 0xDEADBEEF (3735928559) → first 5 next()', () => {
    expect(first(mulberry32(3735928559), 5)).toEqual([
      4043151706, 1147597007, 3315858022, 1538288752, 2042435954,
    ]);
  });
});

// --- (b) Food-Substreams (§4.5b) -------------------------------------------
describe('KAT (b): food substreams (foodStreamSeed + first 3 candidates)', () => {
  // [k, foodStreamSeed, cand1, cand2, cand3]
  const SEED_1337: Array<[number, number, number, number, number]> = [
    [0, 1337, 38, 181, 173],
    [1, 2654436480, 10, 192, 16],
    [2, 1013904971, 72, 53, 20],
    [3, 3668338706, 49, 149, 165],
    [4, 2027807709, 189, 65, 95],
    [5, 387278244, 234, 135, 79],
    [6, 3041714031, 4, 241, 135],
    [7, 1401180470, 24, 191, 172],
  ];
  const SEED_DEAD: Array<[number, number, number, number, number]> = [
    [0, 3735928559, 90, 207, 102],
    [1, 1083885398, 150, 139, 164],
    [2, 3804450205, 100, 188, 204],
    [3, 67883972, 47, 102, 138],
    [4, 2792380427, 10, 43, 140],
    [5, 3384335986, 5, 205, 217],
    [6, 1809933497, 242, 23, 31],
    [7, 2368334560, 89, 157, 162],
  ];

  for (const [seed, table] of [[1337, SEED_1337], [3735928559, SEED_DEAD]] as const) {
    for (const [k, fss, c1, c2, c3] of table) {
      it(`seed ${seed}, k=${k}`, () => {
        expect(foodStreamSeed(seed, k)).toBe(fss);
        const rng = mulberry32(foodStreamSeed(seed, k));
        expect([rng() % 256, rng() % 256, rng() % 256]).toEqual([c1, c2, c3]);
      });
    }
  }

  it('cell → (x,y) mapping matches spec (row-major)', () => {
    // c=38 → (6,2), c=10 → (10,0), c=181 → (5,11)
    const xy = (c: number) => [c % GRID_W, Math.floor(c / GRID_W)];
    expect(xy(38)).toEqual([6, 2]);
    expect(xy(10)).toEqual([10, 0]);
    expect(xy(181)).toEqual([5, 11]);
  });
});

// --- (c) spawnFood inkl. Rejection-Pfad (§4.5c) ----------------------------
describe('KAT (c): spawnFood with rejection path', () => {
  it('spawnFood(1337, 0, {134,135,136}) → 38 (1st candidate free)', () => {
    expect(spawnFood(1337, 0, new Set([134, 135, 136]))).toBe(38);
  });
  it('spawnFood(1337, 0, {38}) → 181 (1st candidate rejected)', () => {
    expect(spawnFood(1337, 0, new Set([38]))).toBe(181);
  });
  it('spawnFood(1337, 0, {38,181}) → 173 (2 rejections)', () => {
    expect(spawnFood(1337, 0, new Set([38, 181]))).toBe(173);
  });
  it('spawnFood(3735928559, 0, {134,135,136}) → 90', () => {
    expect(spawnFood(3735928559, 0, new Set([134, 135, 136]))).toBe(90);
  });
});

// --- (d) Vollständige Run-Replays (§4.5d) ----------------------------------
describe('KAT (d): full run replays → authoritative score', () => {
  it('Vektor A — seed 1337, 5 Food, 1 Tod, cashOut mit 2 Leben → 15', () => {
    const moves = [
      { t: 1, d: 'U' }, { t: 7, d: 'L' }, { t: 9, d: 'U' }, { t: 11, d: 'R' },
      { t: 15, d: 'D' }, { t: 19, d: 'L' }, { t: 30, d: 'U' }, { t: 35, d: 'L' },
      { t: 42, d: 'D' }, { t: 50, d: 'R' },
    ];
    const r = replayRun(1337, moves, { t: 61, cause: 'cashOut' });
    expect(r.ok).toBe(true);
    expect(r).toMatchObject({
      score: 15, foodScore: 5, livesLeft: 2, cause: 'cashOut', ticks: 61,
    });
    // 15 = 5 Food + 2 × LIFE_BONUS
    if (r.ok) expect(r.score).toBe(r.foodScore + r.livesLeft * LIFE_BONUS);
  });

  it('Vektor B — seed 3735928559, 1 Food, 3 Tode → dead OHNE Bonus (1)', () => {
    const moves = [{ t: 1, d: 'U' }, { t: 4, d: 'R' }];
    const r = replayRun(3735928559, moves, { t: 27, cause: 'dead' });
    expect(r.ok).toBe(true);
    expect(r).toMatchObject({
      score: 1, foodScore: 1, livesLeft: 0, cause: 'dead', ticks: 27,
    });
  });

  it('Vektor C — sofortiges Sichern (t=0) → 15', () => {
    const r = replayRun(1337, [], { t: 0, cause: 'cashOut' });
    expect(r.ok).toBe(true);
    expect(r).toMatchObject({
      score: 15, foodScore: 0, livesLeft: 3, cause: 'cashOut', ticks: 0,
    });
  });

  it('Vektor D — leeres Log, 3× rechte Wand → dead (0)', () => {
    const r = replayRun(1337, [], { t: 24, cause: 'dead' });
    expect(r.ok).toBe(true);
    expect(r).toMatchObject({
      score: 0, foodScore: 0, livesLeft: 0, cause: 'dead', ticks: 24,
    });
  });
});

// --- (e) Negativ-Vektoren (§4.5e) → Validierungsfehler ---------------------
describe('KAT (e): negative vectors → validation error', () => {
  const cases: Array<[string, unknown, unknown]> = [
    ['180°-Turn', [{ t: 1, d: 'L' }], { t: 5, cause: 'cashOut' }],
    ['gleiche Richtung', [{ t: 1, d: 'R' }], { t: 5, cause: 'cashOut' }],
    ['nicht strikt monoton', [{ t: 3, d: 'U' }, { t: 3, d: 'D' }], { t: 5, cause: 'cashOut' }],
    ['move nach end.t', [{ t: 6, d: 'U' }], { t: 5, cause: 'cashOut' }],
    ['cause-Mismatch (dead, lebt aber)', [], { t: 5, cause: 'dead' }],
    ['terminiert vor end.t (dead@24, behauptet cashOut@30)', [], { t: 30, cause: 'cashOut' }],
  ];
  for (const [name, moves, end] of cases) {
    it(name, () => {
      expect(replayRun(1337, moves, end).ok).toBe(false);
    });
  }

  it('malformed structure (moves not array, bad cause, out-of-range t, bad direction)', () => {
    expect(replayRun(1337, null, { t: 5, cause: 'cashOut' }).ok).toBe(false);
    expect(replayRun(1337, [], { t: 5, cause: 'quit' }).ok).toBe(false);
    expect(replayRun(1337, [], { t: -1, cause: 'cashOut' }).ok).toBe(false);
    expect(replayRun(1337, [], { t: 50001, cause: 'cashOut' }).ok).toBe(false);
    expect(replayRun(1337, [{ t: 1, d: 'X' }], { t: 5, cause: 'cashOut' }).ok).toBe(false);
    expect(replayRun(1337, [{ t: 1.5, d: 'U' }], { t: 5, cause: 'cashOut' }).ok).toBe(false);
    expect(replayRun(1337, [{ t: 0, d: 'U' }], { t: 5, cause: 'cashOut' }).ok).toBe(false); // t≥1
  });
});

// --- Engine-Helfer ----------------------------------------------------------
describe('Engine helpers', () => {
  it('opposite pairs', () => {
    expect(opposite('U')).toBe('D');
    expect(opposite('D')).toBe('U');
    expect(opposite('L')).toBe('R');
    expect(opposite('R')).toBe('L');
  });

  it('tickMs ramps from 220 to floor 80', () => {
    expect(tickMs(0)).toBe(220); // langsamer Start
    expect(tickMs(10)).toBe(190); // pro Food nur −3 ms
    expect(tickMs(47)).toBe(80); // Boden erreicht (220 − 141 = 79 → geclampt 80)
    expect(tickMs(100)).toBe(80); // geclampt
  });

  it('initialBoardData has null scores/details and a uint32 seed', () => {
    const b = initialBoardData();
    expect(b.gridW).toBe(16);
    expect(b.gridH).toBe(16);
    expect(b.scores).toEqual({ black: null, white: null });
    expect(b.details).toEqual({ black: null, white: null });
    expect(Number.isInteger(b.seed)).toBe(true);
    expect(b.seed).toBeGreaterThanOrEqual(0);
    expect(b.seed).toBeLessThanOrEqual(0xffffffff);
  });
});

// ===========================================================================
// Route-Tests — POST /api/games/{conversationId}/schnake-move
// ===========================================================================

const CONV = 'conv-1';
const BLACK = 'user-black';
const WHITE = 'user-white';
const OUTSIDER = 'user-outsider';
const SEED = 1337;

function p() {
  return params({ conversationId: CONV });
}

function schnakeSession(overrides: Record<string, unknown> = {}) {
  const board = {
    seed: SEED,
    gridW: 16,
    gridH: 16,
    scores: { black: null, white: null },
    details: { black: null, white: null },
  };
  return {
    id: 'gs-schnake',
    conversationId: CONV,
    inviteMessageId: 'invite-schnake',
    gameType: 'schnake',
    board: JSON.stringify(board),
    currentPlayer: 'B',
    playerBlack: BLACK,
    playerWhite: WHITE,
    status: 'ACTIVE',
    scoreBlack: 0,
    scoreWhite: 0,
    moveCount: 0,
    lastMoveRow: null,
    lastMoveCol: null,
    winner: null,
    createdAt: new Date(0), // far past → no timing warn
    ...overrides,
  };
}

// The Vektor-A move log (5 Food, 1 Tod, cashOut → score 15).
const RUN_A = {
  moves: [
    { t: 1, d: 'U' }, { t: 7, d: 'L' }, { t: 9, d: 'U' }, { t: 11, d: 'R' },
    { t: 15, d: 'D' }, { t: 19, d: 'L' }, { t: 30, d: 'U' }, { t: 35, d: 'L' },
    { t: 42, d: 'D' }, { t: 50, d: 'R' },
  ],
  end: { t: 61, cause: 'cashOut' },
};

function echoUpdate(prior: Record<string, unknown>) {
  return ({ data }: { data: Record<string, unknown> }) => ({ ...prior, ...data });
}

let io: ReturnType<typeof installIoSpy>;

beforeEach(() => {
  vi.clearAllMocks();
  io = installIoSpy();
});
afterEach(() => {
  io.restore();
});

describe('POST /api/games/[conversationId]/schnake-move', () => {
  it('401 when no auth', async () => {
    const res = await SCHNAKE_MOVE(
      makeRequest(`/api/games/${CONV}/schnake-move`, { method: 'POST', body: { action: 'resign' } }), p());
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe('Nicht autorisiert');
  });

  it('404 when no active schnake game', async () => {
    gameSessionMock.findFirst.mockResolvedValue(null);
    const res = await SCHNAKE_MOVE(
      authedRequest(`/api/games/${CONV}/schnake-move`, BLACK, { method: 'POST', body: { action: 'resign' } }), p());
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe('Kein aktives Schnake-Spiel');
  });

  it('findFirst is scoped to gameType schnake + ACTIVE', async () => {
    gameSessionMock.findFirst.mockResolvedValue(null);
    await SCHNAKE_MOVE(
      authedRequest(`/api/games/${CONV}/schnake-move`, BLACK, { method: 'POST', body: { action: 'resign' } }), p());
    expect(gameSessionMock.findFirst).toHaveBeenCalledWith({
      where: { conversationId: CONV, status: 'ACTIVE', gameType: 'schnake' },
    });
  });

  it('403 when caller is not a player', async () => {
    gameSessionMock.findFirst.mockResolvedValue(schnakeSession());
    const res = await SCHNAKE_MOVE(
      authedRequest(`/api/games/${CONV}/schnake-move`, OUTSIDER, { method: 'POST', body: { action: 'resign' } }), p());
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('Kein Spielteilnehmer');
  });

  it('400 on unknown action', async () => {
    gameSessionMock.findFirst.mockResolvedValue(schnakeSession());
    const res = await SCHNAKE_MOVE(
      authedRequest(`/api/games/${CONV}/schnake-move`, BLACK, { method: 'POST', body: { action: 'frobnicate' } }), p());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Unbekannte Aktion');
  });

  it('submitRun: replays Vektor A → authoritative score 15, WAITING (only one run)', async () => {
    const session = schnakeSession();
    gameSessionMock.findFirst.mockResolvedValue(session);
    gameSessionMock.update.mockImplementation(echoUpdate(session));

    const res = await SCHNAKE_MOVE(
      authedRequest(`/api/games/${CONV}/schnake-move`, BLACK, {
        method: 'POST', body: { action: 'submitRun', ...RUN_A, clientScore: 15 },
      }), p());
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.data.gameType).toBe('schnake');
    expect(json.data.board.scores.black).toBe(15);
    expect(json.data.board.scores.white).toBeNull();
    expect(json.data.board.details.black).toEqual({
      foodScore: 5, livesLeft: 2, cause: 'cashOut', ticks: 61,
    });
    expect(json.data.scoreBlack).toBe(15);
    expect(json.data.moveCount).toBe(1);
    expect(json.data.status).toBe('ACTIVE'); // opponent not yet played
    expect(json.data.winner).toBeNull();

    // persisted board is a JSON string
    expect(typeof gameSessionMock.update.mock.calls[0][0].data.board).toBe('string');

    // flat game:update broadcast (§7/§8)
    const events = io.emittedTo(`conversation:${CONV}`);
    expect(events).toHaveLength(1);
    expect(events[0].event).toBe('game:update');
    expect(events[0].payload).toMatchObject({
      gameId: 'invite-schnake', gameType: 'schnake', conversationId: CONV,
      currentPlayer: 'B', status: 'ACTIVE', scoreBlack: 15, scoreWhite: 0,
      winner: null, moveCount: 1, senderId: BLACK,
    });
    expect((events[0].payload as any).board.scores.black).toBe(15);
  });

  it('submitRun: authoritative score wins over clientScore (divergence → warn)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const session = schnakeSession();
    gameSessionMock.findFirst.mockResolvedValue(session);
    gameSessionMock.update.mockImplementation(echoUpdate(session));

    const res = await SCHNAKE_MOVE(
      authedRequest(`/api/games/${CONV}/schnake-move`, BLACK, {
        method: 'POST', body: { action: 'submitRun', ...RUN_A, clientScore: 999 },
      }), p());
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.data.board.scores.black).toBe(15); // server, not 999
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('submitRun: second player finishes the game with higher score → FINISHED + winner', async () => {
    // Black already submitted 15; White submits Vektor A too (also 15 → draw? no, white run).
    const board = {
      seed: SEED, gridW: 16, gridH: 16,
      scores: { black: 20, white: null },
      details: { black: { foodScore: 20, livesLeft: 0, cause: 'dead', ticks: 400 }, white: null },
    };
    const session = schnakeSession({ board: JSON.stringify(board), scoreBlack: 20, moveCount: 1 });
    gameSessionMock.findFirst.mockResolvedValue(session);
    gameSessionMock.update.mockImplementation(echoUpdate(session));

    // White submits Vektor A → 15 < 20 → black wins
    const res = await SCHNAKE_MOVE(
      authedRequest(`/api/games/${CONV}/schnake-move`, WHITE, {
        method: 'POST', body: { action: 'submitRun', ...RUN_A },
      }), p());
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.data.status).toBe('FINISHED');
    expect(json.data.winner).toBe('black');
    expect(json.data.scoreBlack).toBe(20);
    expect(json.data.scoreWhite).toBe(15);
    expect(json.data.moveCount).toBe(2);
    expect(io.emittedTo(`conversation:${CONV}`)[0].payload).toMatchObject({
      status: 'FINISHED', winner: 'black',
    });
  });

  it('submitRun: equal scores → draw', async () => {
    const board = {
      seed: SEED, gridW: 16, gridH: 16,
      scores: { black: 15, white: null },
      details: { black: { foodScore: 5, livesLeft: 2, cause: 'cashOut', ticks: 61 }, white: null },
    };
    const session = schnakeSession({ board: JSON.stringify(board), scoreBlack: 15, moveCount: 1 });
    gameSessionMock.findFirst.mockResolvedValue(session);
    gameSessionMock.update.mockImplementation(echoUpdate(session));

    const res = await SCHNAKE_MOVE(
      authedRequest(`/api/games/${CONV}/schnake-move`, WHITE, {
        method: 'POST', body: { action: 'submitRun', ...RUN_A },
      }), p());
    const json = await res.json();
    expect(json.data.status).toBe('FINISHED');
    expect(json.data.winner).toBe('draw');
  });

  it('submitRun: 400 when run already submitted (double submit)', async () => {
    const board = {
      seed: SEED, gridW: 16, gridH: 16,
      scores: { black: 15, white: null },
      details: { black: { foodScore: 5, livesLeft: 2, cause: 'cashOut', ticks: 61 }, white: null },
    };
    gameSessionMock.findFirst.mockResolvedValue(schnakeSession({ board: JSON.stringify(board) }));
    const res = await SCHNAKE_MOVE(
      authedRequest(`/api/games/${CONV}/schnake-move`, BLACK, {
        method: 'POST', body: { action: 'submitRun', ...RUN_A },
      }), p());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Run bereits eingetragen');
    expect(gameSessionMock.update).not.toHaveBeenCalled();
  });

  it('submitRun: 400 on invalid move log (180° turn)', async () => {
    gameSessionMock.findFirst.mockResolvedValue(schnakeSession());
    const res = await SCHNAKE_MOVE(
      authedRequest(`/api/games/${CONV}/schnake-move`, BLACK, {
        method: 'POST',
        body: { action: 'submitRun', moves: [{ t: 1, d: 'L' }], end: { t: 5, cause: 'cashOut' } },
      }), p());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Ungültiges Move-Log');
    expect(gameSessionMock.update).not.toHaveBeenCalled();
  });

  it('resign: winner = opponent, FINISHED, board unchanged', async () => {
    const session = schnakeSession();
    gameSessionMock.findFirst.mockResolvedValue(session);
    gameSessionMock.update.mockImplementation(echoUpdate(session));
    const res = await SCHNAKE_MOVE(
      authedRequest(`/api/games/${CONV}/schnake-move`, BLACK, { method: 'POST', body: { action: 'resign' } }), p());
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.data.status).toBe('FINISHED');
    expect(json.data.winner).toBe('white'); // opponent of black
    expect(json.data.board.scores.black).toBeNull(); // board unchanged
    const updateArg = gameSessionMock.update.mock.calls[0][0].data;
    expect(updateArg).toEqual({ status: 'FINISHED', winner: 'white' });
    expect(io.emittedTo(`conversation:${CONV}`)[0].payload).toMatchObject({
      status: 'FINISHED', winner: 'white', senderId: BLACK,
    });
  });

  it('resign: 400 after own run already submitted', async () => {
    const board = {
      seed: SEED, gridW: 16, gridH: 16,
      scores: { black: 15, white: null },
      details: { black: { foodScore: 5, livesLeft: 2, cause: 'cashOut', ticks: 61 }, white: null },
    };
    gameSessionMock.findFirst.mockResolvedValue(schnakeSession({ board: JSON.stringify(board) }));
    const res = await SCHNAKE_MOVE(
      authedRequest(`/api/games/${CONV}/schnake-move`, BLACK, { method: 'POST', body: { action: 'resign' } }), p());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Run bereits eingetragen');
  });

  it('500 + generic message on malformed JSON body', async () => {
    gameSessionMock.findFirst.mockResolvedValue(schnakeSession());
    const res = await SCHNAKE_MOVE(
      makeRequest(`/api/games/${CONV}/schnake-move`, { method: 'POST', authUserId: BLACK, body: MALFORMED_BODY }), p());
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe('Schnake-Zug fehlgeschlagen');
  });

  it('response never leaks secrets', async () => {
    const session = schnakeSession();
    gameSessionMock.findFirst.mockResolvedValue(session);
    gameSessionMock.update.mockImplementation(echoUpdate(session));
    const res = await SCHNAKE_MOVE(
      authedRequest(`/api/games/${CONV}/schnake-move`, BLACK, {
        method: 'POST', body: { action: 'submitRun', ...RUN_A },
      }), p());
    const raw = JSON.stringify(await res.json()).toLowerCase();
    expect(raw).not.toContain('password');
    expect(raw).not.toContain('privatekey');
  });
});
