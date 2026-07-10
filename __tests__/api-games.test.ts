import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { authedRequest, makeRequest, params, installIoSpy } from './helpers/request';

// ---------------------------------------------------------------------------
// Pure unit tests for the Games API.
//
// We import the route handlers directly and call them with hand-built
// NextRequests. The only boundaries mocked are:
//   - '@/lib/prisma'        — DB (no Postgres, no docker)
//   - '@/lib/game/backgammon' rollDice() — stubbed for deterministic dice
//   - globalThis.io          — Socket.io spy (via installIoSpy)
// The real game logic (othello.ts + backgammon.ts) and the real auth lib
// (JWT verification with the injected JWT_SECRET) run unmocked, so we assert
// on the actual server behavior.
// ---------------------------------------------------------------------------

// --- Prisma mock -----------------------------------------------------------
const { gameSessionMock, participantMock, messageMock, executeRawMock, transactionMock } = vi.hoisted(() => {
  const gameSessionMock = {
    findFirst: vi.fn(),
    findMany: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  };
  const participantMock = { findFirst: vi.fn(), findMany: vi.fn() };
  const messageMock = { findFirst: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() };
  // Advisory-Lock ($executeRaw) im Create-Flow — Spy, damit Tests die
  // Lock-vor-Check-Reihenfolge verifizieren können.
  const executeRawMock = vi.fn().mockResolvedValue([]);
  // Interaktive Transaktion: führt den Callback mit einem tx-Client aus,
  // der dieselben Model-Mocks teilt (Verhalten wie der echte Client).
  const transactionMock = vi.fn(async (fn: (tx: unknown) => unknown) =>
    fn({ gameSession: gameSessionMock, message: messageMock, $executeRaw: executeRawMock }),
  );
  return { gameSessionMock, participantMock, messageMock, executeRawMock, transactionMock };
});

vi.mock('@/lib/prisma', () => ({
  prisma: {
    gameSession: gameSessionMock,
    conversationParticipant: participantMock,
    message: messageMock,
    $transaction: transactionMock,
  },
}));

// --- rollDice stub (deterministic dice) ------------------------------------
// We keep the rest of backgammon.ts real and only override rollDice.
const { rollDiceMock } = vi.hoisted(() => ({ rollDiceMock: vi.fn() }));

vi.mock('@/lib/game/backgammon', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/game/backgammon')>();
  return { ...actual, rollDice: rollDiceMock };
});

// Imports AFTER mocks so the route modules pick up the mocked prisma.
import { GET, POST as CREATE } from '@/app/api/games/[conversationId]/route';
import { POST as MOVE } from '@/app/api/games/[conversationId]/move/route';
import { POST as BG_MOVE } from '@/app/api/games/[conversationId]/backgammon-move/route';
import { initialBoard } from '@/lib/game/othello';
import { initialState as bgInitialState } from '@/lib/game/backgammon';

// --- Fixtures --------------------------------------------------------------
const CONV = 'conv-1';
const BLACK = 'user-black';
const WHITE = 'user-white';
const OUTSIDER = 'user-outsider';

function p() {
  return params({ conversationId: CONV });
}

/** A persisted othello session as prisma would return it (board is a JSON string). */
function othelloSession(overrides: Record<string, unknown> = {}) {
  const board = initialBoard();
  return {
    id: 'gs-1',
    conversationId: CONV,
    inviteMessageId: 'invite-1',
    gameType: 'othello',
    board: JSON.stringify(board),
    currentPlayer: 'B',
    playerBlack: BLACK,
    playerWhite: WHITE,
    status: 'ACTIVE',
    scoreBlack: 2,
    scoreWhite: 2,
    moveCount: 0,
    lastMoveRow: null,
    lastMoveCol: null,
    winner: null,
    ...overrides,
  };
}

/** A persisted backgammon session. `state` overrides the default initial state. */
function bgSession(state?: ReturnType<typeof bgInitialState>, overrides: Record<string, unknown> = {}) {
  const s = state ?? bgInitialState();
  return {
    id: 'gs-bg',
    conversationId: CONV,
    inviteMessageId: 'invite-bg',
    gameType: 'backgammon',
    board: JSON.stringify(s),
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
    ...overrides,
  };
}

// update() echoes back what it was asked to write, merged onto the prior row.
function echoUpdate(prior: Record<string, unknown>) {
  return ({ data }: { data: Record<string, unknown> }) => ({ ...prior, ...data });
}

let io: ReturnType<typeof installIoSpy>;

beforeEach(() => {
  vi.clearAllMocks();
  io = installIoSpy();
  // Invite-Invalidierung (Create-Flow): Defaults = keine verwaisten Invites,
  // keine weiteren Sessions — Tests überschreiben gezielt.
  gameSessionMock.findMany.mockResolvedValue([]);
  messageMock.findMany.mockResolvedValue([]);
  messageMock.updateMany.mockResolvedValue({ count: 0 });
  participantMock.findMany.mockResolvedValue([]);
});

afterEach(() => {
  io.restore();
});

// ===========================================================================
// GET /api/games/{conversationId}
// ===========================================================================
describe('GET /api/games/[conversationId]', () => {
  it('401 JSON when no auth (getAuthFromRequest returns null → clean 401)', async () => {
    const res = await GET(makeRequest(`/api/games/${CONV}`), p());
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe('Nicht autorisiert');
  });

  it('403 when caller is not a participant', async () => {
    participantMock.findFirst.mockResolvedValue(null);
    const res = await GET(authedRequest(`/api/games/${CONV}`, BLACK), p());
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('Kein Zugriff');
    // short-circuits before touching gameSession
    expect(gameSessionMock.findFirst).not.toHaveBeenCalled();
  });

  it('returns data:null when no active game', async () => {
    participantMock.findFirst.mockResolvedValue({ id: 'cp' });
    gameSessionMock.findFirst.mockResolvedValue(null);
    const res = await GET(authedRequest(`/api/games/${CONV}`, BLACK), p());
    expect(res.status).toBe(200);
    expect((await res.json()).data).toBeNull();
  });

  it('returns active session with parsed board', async () => {
    participantMock.findFirst.mockResolvedValue({ id: 'cp' });
    gameSessionMock.findFirst.mockResolvedValue(othelloSession());
    const res = await GET(authedRequest(`/api/games/${CONV}`, BLACK), p());
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.data.gameType).toBe('othello');
    expect(Array.isArray(json.data.board)).toBe(true); // parsed, not a string
    expect(json.data.board).toEqual(initialBoard());
  });

  it('participant lookup is scoped to the authed user (no IDOR via params)', async () => {
    participantMock.findFirst.mockResolvedValue({ id: 'cp' });
    gameSessionMock.findFirst.mockResolvedValue(null);
    await GET(authedRequest(`/api/games/${CONV}`, BLACK), p());
    expect(participantMock.findFirst).toHaveBeenCalledWith({
      where: { conversationId: CONV, userId: BLACK, leftAt: null },
    });
  });
});

// ===========================================================================
// POST /api/games/{conversationId} — create
// ===========================================================================
describe('POST /api/games/[conversationId] (create)', () => {
  it('401 JSON when no auth (getAuthFromRequest returns null → clean 401)', async () => {
    const res = await CREATE(
      makeRequest(`/api/games/${CONV}`, { method: 'POST', body: { inviteMessageId: 'x' } }), p(),
    );
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe('Nicht autorisiert');
  });

  it('400 when inviteMessageId missing', async () => {
    const res = await CREATE(authedRequest(`/api/games/${CONV}`, BLACK, { method: 'POST', body: {} }), p());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('inviteMessageId fehlt');
  });

  it('400 on invalid gameType', async () => {
    const res = await CREATE(
      authedRequest(`/api/games/${CONV}`, BLACK, { method: 'POST', body: { inviteMessageId: 'm', gameType: 'chess' } }),
      p(),
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Ungültiger gameType');
  });

  it('403 when not a participant', async () => {
    participantMock.findFirst.mockResolvedValue(null);
    const res = await CREATE(
      authedRequest(`/api/games/${CONV}`, BLACK, { method: 'POST', body: { inviteMessageId: 'm' } }),
      p(),
    );
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('Kein Zugriff');
  });

  it('returns existing session unchanged when same gameType already active', async () => {
    participantMock.findFirst.mockResolvedValue({ id: 'cp' });
    gameSessionMock.findFirst.mockResolvedValue(othelloSession({ id: 'existing' }));
    const res = await CREATE(
      authedRequest(`/api/games/${CONV}`, BLACK, { method: 'POST', body: { inviteMessageId: 'm', gameType: 'othello' } }),
      p(),
    );
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.data.id).toBe('existing');
    expect(Array.isArray(json.data.board)).toBe(true);
    // does not create a new session
    expect(gameSessionMock.create).not.toHaveBeenCalled();
  });

  it('409 GAME_ALREADY_ACTIVE when a different gameType is active (does NOT kill or replace it)', async () => {
    participantMock.findFirst.mockResolvedValue({ id: 'cp' });
    gameSessionMock.findFirst.mockResolvedValue(othelloSession({ id: 'old-othello' }));
    messageMock.findFirst.mockResolvedValue({ senderId: WHITE });

    const res = await CREATE(
      authedRequest(`/api/games/${CONV}`, BLACK, { method: 'POST', body: { inviteMessageId: 'm', gameType: 'backgammon' } }),
      p(),
    );
    expect(res.status).toBe(409);
    const json = await res.json();
    expect(json.code).toBe('GAME_ALREADY_ACTIVE');
    expect(json.error).toBe('In diesem Chat läuft bereits ein Spiel');
    // the running othello stays untouched, no second session is created
    expect(gameSessionMock.update).not.toHaveBeenCalled();
    expect(gameSessionMock.create).not.toHaveBeenCalled();
  });

  it('guard runs inside a transaction, behind the per-conversation advisory lock (race safety)', async () => {
    participantMock.findFirst.mockResolvedValue({ id: 'cp' });
    gameSessionMock.findFirst.mockResolvedValue(null);
    messageMock.findFirst.mockResolvedValue({ senderId: WHITE });
    gameSessionMock.create.mockImplementation(({ data }: any) => ({ id: 'gs-new', ...data }));

    const res = await CREATE(
      authedRequest(`/api/games/${CONV}`, BLACK, { method: 'POST', body: { inviteMessageId: 'invite-1' } }),
      p(),
    );
    expect(res.status).toBe(200);

    // check + create happen inside prisma.$transaction
    expect(transactionMock).toHaveBeenCalledTimes(1);
    // pg_advisory_xact_lock is taken BEFORE the active-game check and the create
    expect(executeRawMock).toHaveBeenCalledTimes(1);
    const lockOrder = executeRawMock.mock.invocationCallOrder[0];
    const checkOrder = gameSessionMock.findFirst.mock.invocationCallOrder[0];
    const createOrder = gameSessionMock.create.mock.invocationCallOrder[0];
    expect(lockOrder).toBeLessThan(checkOrder);
    expect(checkOrder).toBeLessThan(createOrder);
    // the lock statement is scoped to this conversation
    const [strings, ...values] = executeRawMock.mock.calls[0];
    expect(strings.join('?')).toContain('pg_advisory_xact_lock');
    expect(values).toContain(CONV);
  });

  it('active-game guard is scoped to THIS conversation (games in other conversations do not block)', async () => {
    participantMock.findFirst.mockResolvedValue({ id: 'cp' });
    gameSessionMock.findFirst.mockResolvedValue(null); // no active game in CONV
    messageMock.findFirst.mockResolvedValue({ senderId: WHITE });
    gameSessionMock.create.mockImplementation(({ data }: any) => ({ id: 'gs-new', ...data }));

    const res = await CREATE(
      authedRequest(`/api/games/${CONV}`, BLACK, { method: 'POST', body: { inviteMessageId: 'invite-1' } }),
      p(),
    );
    expect(res.status).toBe(200);
    expect(gameSessionMock.findFirst).toHaveBeenCalledWith({
      where: { conversationId: CONV, status: 'ACTIVE' },
    });
    expect(gameSessionMock.create).toHaveBeenCalledTimes(1);
  });

  it('race loser (simultaneous start of a second game type) gets 409, no second session', async () => {
    // Simulates the production race: request A already created othello inside its
    // locked transaction; request B acquires the lock afterwards and now SEES the
    // active othello during its check → must be rejected, not create schnake.
    participantMock.findFirst.mockResolvedValue({ id: 'cp' });
    gameSessionMock.findFirst.mockResolvedValue(othelloSession({ id: 'winner-othello' }));
    messageMock.findFirst.mockResolvedValue({ senderId: WHITE });

    const res = await CREATE(
      authedRequest(`/api/games/${CONV}`, WHITE, { method: 'POST', body: { inviteMessageId: 'invite-schnake', gameType: 'schnake' } }),
      p(),
    );
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('GAME_ALREADY_ACTIVE');
    expect(gameSessionMock.create).not.toHaveBeenCalled();
  });

  it('404 when invite message not found', async () => {
    participantMock.findFirst.mockResolvedValue({ id: 'cp' });
    gameSessionMock.findFirst.mockResolvedValue(null);
    messageMock.findFirst.mockResolvedValue(null);
    const res = await CREATE(
      authedRequest(`/api/games/${CONV}`, BLACK, { method: 'POST', body: { inviteMessageId: 'missing' } }),
      p(),
    );
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe('Invite-Message nicht gefunden');
  });

  it('creates othello: accepter=Black(B begins), inviter(sender)=White, score 2/2', async () => {
    participantMock.findFirst.mockResolvedValue({ id: 'cp' });
    gameSessionMock.findFirst.mockResolvedValue(null);
    messageMock.findFirst.mockResolvedValue({ senderId: WHITE });
    gameSessionMock.create.mockImplementation(({ data }: any) => ({ id: 'gs-new', ...data }));

    const res = await CREATE(
      authedRequest(`/api/games/${CONV}`, BLACK, { method: 'POST', body: { inviteMessageId: 'invite-1' } }),
      p(),
    );
    const json = await res.json();
    expect(res.status).toBe(200);

    const createArg = gameSessionMock.create.mock.calls[0][0].data;
    expect(createArg.playerBlack).toBe(BLACK); // accepter is Black
    expect(createArg.playerWhite).toBe(WHITE); // inviter (message sender) is White
    expect(createArg.currentPlayer).toBe('B');
    expect(createArg.gameType).toBe('othello');
    expect(createArg.scoreBlack).toBe(2);
    expect(createArg.scoreWhite).toBe(2);
    expect(typeof createArg.board).toBe('string'); // persisted as JSON string
    // response board is the parsed object
    expect(json.data.board).toEqual(initialBoard());
  });

  it('creates backgammon with the real initial state and 0/0 score', async () => {
    participantMock.findFirst.mockResolvedValue({ id: 'cp' });
    gameSessionMock.findFirst.mockResolvedValue(null);
    messageMock.findFirst.mockResolvedValue({ senderId: WHITE });
    gameSessionMock.create.mockImplementation(({ data }: any) => ({ id: 'gs-bg', ...data }));

    const res = await CREATE(
      authedRequest(`/api/games/${CONV}`, BLACK, { method: 'POST', body: { inviteMessageId: 'invite-bg', gameType: 'backgammon' } }),
      p(),
    );
    const json = await res.json();
    expect(res.status).toBe(200);
    const createArg = gameSessionMock.create.mock.calls[0][0].data;
    expect(createArg.scoreBlack).toBe(0);
    expect(createArg.scoreWhite).toBe(0);
    expect(JSON.parse(createArg.board)).toEqual(bgInitialState());
    expect(json.data.board).toEqual(bgInitialState());
  });

  it('response never leaks password/passwordHash/private key', async () => {
    participantMock.findFirst.mockResolvedValue({ id: 'cp' });
    gameSessionMock.findFirst.mockResolvedValue(null);
    messageMock.findFirst.mockResolvedValue({ senderId: WHITE });
    gameSessionMock.create.mockImplementation(({ data }: any) => ({ id: 'gs-new', ...data }));
    const res = await CREATE(
      authedRequest(`/api/games/${CONV}`, BLACK, { method: 'POST', body: { inviteMessageId: 'invite-1' } }),
      p(),
    );
    const raw = JSON.stringify(await res.json()).toLowerCase();
    expect(raw).not.toContain('password');
    expect(raw).not.toContain('passwordhash');
    expect(raw).not.toContain('privatekey');
  });
});

// ===========================================================================
// Invite-Invalidierung beim Spielstart (specs/socket-events.md)
// ===========================================================================
describe('POST /api/games/[conversationId] (create) — Invite-Invalidierung', () => {
  function happyCreate() {
    participantMock.findFirst.mockResolvedValue({ id: 'cp' });
    gameSessionMock.findFirst.mockResolvedValue(null);
    messageMock.findFirst.mockResolvedValue({ senderId: WHITE });
    gameSessionMock.create.mockImplementation(({ data }: any) => ({ id: 'gs-new', ...data }));
  }
  const createReq = () =>
    authedRequest(`/api/games/${CONV}`, BLACK, {
      method: 'POST',
      body: { inviteMessageId: 'invite-1' },
    });

  it('flaggt verwaiste GAME-Messages (gameInviteCancelledAt) — Session-Invites bleiben verschont', async () => {
    happyCreate();
    // Sessions (inkl. der frisch erstellten + einer alten FINISHED) beanspruchen ihre Invites.
    gameSessionMock.findMany.mockResolvedValue([
      { inviteMessageId: 'invite-1' },
      { inviteMessageId: 'invite-finished' },
    ]);
    messageMock.findMany.mockResolvedValue([{ id: 'orphan-a' }, { id: 'orphan-b' }]);
    messageMock.updateMany.mockResolvedValue({ count: 2 });

    const res = await CREATE(createReq(), p());
    expect(res.status).toBe(200);

    // Kandidaten-Query: nur GAME, nicht gelöscht, noch nicht geflaggt, KEIN Session-Invite.
    expect(messageMock.findMany).toHaveBeenCalledWith({
      where: {
        conversationId: CONV,
        type: 'GAME',
        isDeleted: false,
        gameInviteCancelledAt: null,
        id: { notIn: ['invite-1', 'invite-finished'] },
      },
      select: { id: true },
    });
    const upd = messageMock.updateMany.mock.calls[0][0];
    expect(upd.where).toEqual({ id: { in: ['orphan-a', 'orphan-b'] } });
    expect(upd.data.gameInviteCancelledAt).toBeInstanceOf(Date);
  });

  it('emittiert game:invites-cancelled an ALLE aktiven Teilnehmer INKL. Actor', async () => {
    happyCreate();
    gameSessionMock.findMany.mockResolvedValue([{ inviteMessageId: 'invite-1' }]);
    messageMock.findMany.mockResolvedValue([{ id: 'orphan-a' }]);
    messageMock.updateMany.mockResolvedValue({ count: 1 });
    participantMock.findMany.mockResolvedValue([{ userId: BLACK }, { userId: WHITE }]);

    const res = await CREATE(createReq(), p());
    expect(res.status).toBe(200);

    for (const uid of [BLACK, WHITE]) {
      const events = io.emittedTo(`user:${uid}`).filter((e) => e.event === 'game:invites-cancelled');
      expect(events).toHaveLength(1);
      expect(events[0].payload).toEqual({
        conversationId: CONV,
        messageIds: ['orphan-a'],
        acceptedInviteMessageId: 'invite-1',
        cancelledAt: (events[0].payload as any).cancelledAt,
      });
      expect(typeof (events[0].payload as any).cancelledAt).toBe('string');
    }
  });

  it('keine verwaisten Invites → kein updateMany, KEIN Event', async () => {
    happyCreate();
    gameSessionMock.findMany.mockResolvedValue([{ inviteMessageId: 'invite-1' }]);
    messageMock.findMany.mockResolvedValue([]);

    const res = await CREATE(createReq(), p());
    expect(res.status).toBe(200);
    expect(messageMock.updateMany).not.toHaveBeenCalled();
    expect(io.emitted.filter((e) => e.event === 'game:invites-cancelled')).toHaveLength(0);
  });

  it('läuft INNERHALB der Advisory-Lock-Transaktion (rennsicher)', async () => {
    happyCreate();
    gameSessionMock.findMany.mockResolvedValue([{ inviteMessageId: 'invite-1' }]);
    messageMock.findMany.mockResolvedValue([{ id: 'orphan-a' }]);
    messageMock.updateMany.mockResolvedValue({ count: 1 });

    await CREATE(createReq(), p());

    const lockOrder = executeRawMock.mock.invocationCallOrder[0];
    const updateOrder = messageMock.updateMany.mock.invocationCallOrder[0];
    expect(lockOrder).toBeLessThan(updateOrder);
    // updateMany lief im tx-Callback (Transaktion umschließt die Invalidierung).
    expect(transactionMock).toHaveBeenCalledTimes(1);
  });

  it('conflict (409) und existing (idempotent) invalidieren NICHTS', async () => {
    participantMock.findFirst.mockResolvedValue({ id: 'cp' });
    gameSessionMock.findFirst.mockResolvedValue(othelloSession({ id: 'running' }));

    // existing (gleicher Typ, idempotent)
    let res = await CREATE(createReq(), p());
    expect(res.status).toBe(200);

    // conflict (anderer Typ)
    res = await CREATE(
      authedRequest(`/api/games/${CONV}`, BLACK, {
        method: 'POST',
        body: { inviteMessageId: 'invite-bg', gameType: 'backgammon' },
      }),
      p(),
    );
    expect(res.status).toBe(409);

    expect(messageMock.updateMany).not.toHaveBeenCalled();
    expect(io.emitted.filter((e) => e.event === 'game:invites-cancelled')).toHaveLength(0);
  });
});

// ===========================================================================
// POST /api/games/{conversationId}/move — othello move
// ===========================================================================
describe('POST /api/games/[conversationId]/move (othello)', () => {
  it('401 JSON when no auth (getAuthFromRequest returns null → clean 401)', async () => {
    const res = await MOVE(makeRequest(`/api/games/${CONV}/move`, { method: 'POST', body: {} }), p());
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe('Nicht autorisiert');
  });

  it('404 when no active game', async () => {
    gameSessionMock.findFirst.mockResolvedValue(null);
    const res = await MOVE(authedRequest(`/api/games/${CONV}/move`, BLACK, { method: 'POST', body: {} }), p());
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe('Kein aktives Spiel');
  });

  it('403 when caller is neither black nor white player', async () => {
    gameSessionMock.findFirst.mockResolvedValue(othelloSession());
    const res = await MOVE(authedRequest(`/api/games/${CONV}/move`, OUTSIDER, { method: 'POST', body: { row: 2, col: 3 } }), p());
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('Kein Spielteilnehmer');
  });

  it('403 when it is not the caller’s turn (turn enforcement)', async () => {
    // currentPlayer B, but White tries to move
    gameSessionMock.findFirst.mockResolvedValue(othelloSession({ currentPlayer: 'B' }));
    const res = await MOVE(authedRequest(`/api/games/${CONV}/move`, WHITE, { method: 'POST', body: { row: 2, col: 4 } }), p());
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('Nicht am Zug');
    expect(gameSessionMock.update).not.toHaveBeenCalled();
  });

  it('400 when row/col missing on a normal move', async () => {
    gameSessionMock.findFirst.mockResolvedValue(othelloSession({ currentPlayer: 'B' }));
    const res = await MOVE(authedRequest(`/api/games/${CONV}/move`, BLACK, { method: 'POST', body: {} }), p());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('row und col fehlen');
  });

  it('400 on an illegal move', async () => {
    gameSessionMock.findFirst.mockResolvedValue(othelloSession({ currentPlayer: 'B' }));
    // (0,0) is not a valid opening othello move
    const res = await MOVE(authedRequest(`/api/games/${CONV}/move`, BLACK, { method: 'POST', body: { row: 0, col: 0 } }), p());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Ungültiger Zug');
  });

  it('happy path: valid B move flips, advances to W, emits game:update', async () => {
    const session = othelloSession({ currentPlayer: 'B' });
    gameSessionMock.findFirst.mockResolvedValue(session);
    gameSessionMock.update.mockImplementation(echoUpdate(session));

    // (2,3) is a valid opening move for Black on the standard board.
    const res = await MOVE(authedRequest(`/api/games/${CONV}/move`, BLACK, { method: 'POST', body: { row: 2, col: 3 } }), p());
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.data.currentPlayer).toBe('W'); // turn advanced to opponent
    expect(json.data.moveCount).toBe(1);
    expect(json.data.lastMoveRow).toBe(2);
    expect(json.data.lastMoveCol).toBe(3);

    // persisted board is a JSON string
    const updateArg = gameSessionMock.update.mock.calls[0][0].data;
    expect(typeof updateArg.board).toBe('string');

    // socket emit to the conversation room
    const events = io.emittedTo(`conversation:${CONV}`);
    expect(events).toHaveLength(1);
    expect(events[0].event).toBe('game:update');
    expect((events[0].payload as any).gameId).toBe('invite-1');
    expect((events[0].payload as any).senderId).toBe(BLACK);
    expect((events[0].payload as any).currentPlayer).toBe('W');
  });

  it('400 when passing although valid moves exist', async () => {
    gameSessionMock.findFirst.mockResolvedValue(othelloSession({ currentPlayer: 'B' }));
    const res = await MOVE(authedRequest(`/api/games/${CONV}/move`, BLACK, { method: 'POST', body: { action: 'pass' } }), p());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Passen nicht erlaubt — gültige Züge vorhanden');
  });

  it('resign: finishes game, winner = opponent, emits, returns parsed board', async () => {
    const session = othelloSession({ currentPlayer: 'B' });
    gameSessionMock.findFirst.mockResolvedValue(session);
    gameSessionMock.update.mockImplementation(echoUpdate(session));

    // Black resigns → White wins
    const res = await MOVE(authedRequest(`/api/games/${CONV}/move`, BLACK, { method: 'POST', body: { action: 'resign' } }), p());
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.data.status).toBe('FINISHED');
    expect(json.data.winner).toBe('white');
    expect(Array.isArray(json.data.board)).toBe(true);

    const updateArg = gameSessionMock.update.mock.calls[0][0].data;
    expect(updateArg.status).toBe('FINISHED');
    expect(updateArg.winner).toBe('white');

    const events = io.emittedTo(`conversation:${CONV}`);
    expect(events[0].payload).toMatchObject({ status: 'FINISHED', winner: 'white', senderId: BLACK });
  });

  it('resign works even when it is not the caller’s turn (resign before turn-check)', async () => {
    // currentPlayer is B; White resigns and that is allowed (short-circuit before Am-Zug-Check)
    const session = othelloSession({ currentPlayer: 'B' });
    gameSessionMock.findFirst.mockResolvedValue(session);
    gameSessionMock.update.mockImplementation(echoUpdate(session));
    const res = await MOVE(authedRequest(`/api/games/${CONV}/move`, WHITE, { method: 'POST', body: { action: 'resign' } }), p());
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.data.winner).toBe('black'); // opponent of White
  });
});

// ===========================================================================
// POST /api/games/{conversationId}/backgammon-move
// ===========================================================================
describe('POST /api/games/[conversationId]/backgammon-move', () => {
  it('401 JSON when no auth (getAuthFromRequest returns null → clean 401)', async () => {
    const res = await BG_MOVE(makeRequest(`/api/games/${CONV}/backgammon-move`, { method: 'POST', body: { action: 'roll' } }), p());
    expect(res.status).toBe(401);
    expect((await res.json()).error).toBe('Nicht autorisiert');
  });

  it('404 when no active backgammon game', async () => {
    gameSessionMock.findFirst.mockResolvedValue(null);
    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, BLACK, { method: 'POST', body: { action: 'roll' } }), p());
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe('Kein aktives Backgammon-Spiel');
  });

  it('findFirst is scoped to gameType backgammon + ACTIVE', async () => {
    gameSessionMock.findFirst.mockResolvedValue(null);
    await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, BLACK, { method: 'POST', body: { action: 'roll' } }), p());
    expect(gameSessionMock.findFirst).toHaveBeenCalledWith({
      where: { conversationId: CONV, status: 'ACTIVE', gameType: 'backgammon' },
    });
  });

  it('403 when caller is not a player', async () => {
    gameSessionMock.findFirst.mockResolvedValue(bgSession());
    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, OUTSIDER, { method: 'POST', body: { action: 'roll' } }), p());
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('Kein Spielteilnehmer');
  });

  it('400 on unknown action', async () => {
    gameSessionMock.findFirst.mockResolvedValue(bgSession());
    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, BLACK, { method: 'POST', body: { action: 'frobnicate' } }), p());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Unbekannte Aktion');
  });

  it('403 roll when not your turn', async () => {
    // currentPlayer B, White attempts to roll
    gameSessionMock.findFirst.mockResolvedValue(bgSession(undefined, { currentPlayer: 'B' }));
    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, WHITE, { method: 'POST', body: { action: 'roll' } }), p());
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('Nicht am Zug');
  });

  it('roll: deterministic dice via stub → MOVE phase, turnStart snapshot written, emits', async () => {
    rollDiceMock.mockReturnValue([3, 5]); // non-doubles
    const session = bgSession();
    gameSessionMock.findFirst.mockResolvedValue(session);
    gameSessionMock.update.mockImplementation(echoUpdate(session));

    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, BLACK, { method: 'POST', body: { action: 'roll' } }), p());
    const json = await res.json();
    expect(res.status).toBe(200);

    const state = json.data.board;
    expect(state.dice).toEqual([3, 5]);
    expect(state.remainingMoves).toEqual([3, 5]);
    expect(state.gamePhase).toBe('MOVE');
    // turnStart snapshot captured directly after the roll
    expect(state.turnStart).toBeDefined();
    expect(state.turnStart.dice).toEqual([3, 5]);
    expect(state.turnStart.remainingMoves).toEqual([3, 5]);
    expect(state.turnStart.moveCount).toBe(0);

    const events = io.emittedTo(`conversation:${CONV}`);
    expect(events).toHaveLength(1);
    expect(events[0].event).toBe('game:update');
    expect((events[0].payload as any).gameType).toBe('backgammon');
    expect((events[0].payload as any).gameId).toBe('invite-bg');
  });

  it('roll: doubles produce four remaining moves', async () => {
    rollDiceMock.mockReturnValue([4, 4]);
    const session = bgSession();
    gameSessionMock.findFirst.mockResolvedValue(session);
    gameSessionMock.update.mockImplementation(echoUpdate(session));
    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, BLACK, { method: 'POST', body: { action: 'roll' } }), p());
    const json = await res.json();
    expect(json.data.board.remainingMoves).toEqual([4, 4, 4, 4]);
  });

  it('400 roll when not in ROLL phase', async () => {
    const s = bgInitialState();
    s.gamePhase = 'MOVE';
    gameSessionMock.findFirst.mockResolvedValue(bgSession(s));
    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, BLACK, { method: 'POST', body: { action: 'roll' } }), p());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Nicht in der Würfel-Phase');
  });

  it('400 move when not in MOVE phase', async () => {
    gameSessionMock.findFirst.mockResolvedValue(bgSession()); // ROLL phase
    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, BLACK, { method: 'POST', body: { action: 'move', from: 24, to: 21 } }), p());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Nicht in der Zug-Phase');
  });

  it('400 move when from/to missing', async () => {
    const s = bgInitialState();
    s.gamePhase = 'MOVE';
    s.dice = [3, 5];
    s.remainingMoves = [3, 5];
    gameSessionMock.findFirst.mockResolvedValue(bgSession(s));
    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, BLACK, { method: 'POST', body: { action: 'move' } }), p());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('from und to fehlen');
  });

  it('400 move on an invalid from/to', async () => {
    const s = bgInitialState();
    s.gamePhase = 'MOVE';
    s.dice = [3, 5];
    s.remainingMoves = [3, 5];
    gameSessionMock.findFirst.mockResolvedValue(bgSession(s));
    // 24→1 is not reachable with a 3 or 5
    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, BLACK, { method: 'POST', body: { action: 'move', from: 24, to: 1 } }), p());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Ungültiger Zug');
  });

  it('move: valid Black move applies, consumes a die, emits', async () => {
    const s = bgInitialState();
    s.gamePhase = 'MOVE';
    s.dice = [3, 5];
    s.remainingMoves = [3, 5];
    const session = bgSession(s);
    gameSessionMock.findFirst.mockResolvedValue(session);
    gameSessionMock.update.mockImplementation(echoUpdate(session));

    // Black 24 → 21 uses the die 3 (Black moves high→low)
    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, BLACK, { method: 'POST', body: { action: 'move', from: 24, to: 21 } }), p());
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.data.moveCount).toBe(1);
    expect(json.data.board.remainingMoves).toEqual([5]); // 3 consumed
    expect(json.data.board.positions[21]).toBe(1); // one black checker landed
    const events = io.emittedTo(`conversation:${CONV}`);
    expect(events).toHaveLength(1);
  });

  it('resetTurn restores positions/dice from the turnStart snapshot', async () => {
    // Build a MOVE-phase state with a turnStart snapshot that differs from the
    // current (already-moved) positions.
    const snapshotPositions = bgInitialState().positions;
    const movedPositions = [...snapshotPositions];
    movedPositions[24] = 1;   // a checker was moved away from 24...
    movedPositions[21] = 1;   // ...to 21

    const s = bgInitialState();
    s.positions = movedPositions;
    s.gamePhase = 'MOVE';
    s.dice = [3, 5];
    s.remainingMoves = [5]; // already used the 3
    s.turnStart = {
      positions: snapshotPositions,
      borneOff: { black: 0, white: 0 },
      dice: [3, 5],
      remainingMoves: [3, 5],
      moveCount: 0,
    };
    const session = bgSession(s, { moveCount: 1 });
    gameSessionMock.findFirst.mockResolvedValue(session);
    gameSessionMock.update.mockImplementation(echoUpdate(session));

    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, BLACK, { method: 'POST', body: { action: 'resetTurn' } }), p());
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.data.board.positions).toEqual(snapshotPositions); // rolled back
    expect(json.data.board.remainingMoves).toEqual([3, 5]);       // dice restored
    expect(json.data.board.gamePhase).toBe('MOVE');
    expect(json.data.moveCount).toBe(0); // restored from snapshot

    const updateArg = gameSessionMock.update.mock.calls[0][0].data;
    expect(updateArg.moveCount).toBe(0);
  });

  it('400 resetTurn when not in MOVE phase', async () => {
    gameSessionMock.findFirst.mockResolvedValue(bgSession()); // ROLL
    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, BLACK, { method: 'POST', body: { action: 'resetTurn' } }), p());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Nichts zum Zurücksetzen');
  });

  it('400 resetTurn when MOVE phase but no turnStart snapshot', async () => {
    const s = bgInitialState();
    s.gamePhase = 'MOVE';
    s.dice = [3, 5];
    s.remainingMoves = [5];
    // no turnStart set
    gameSessionMock.findFirst.mockResolvedValue(bgSession(s));
    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, BLACK, { method: 'POST', body: { action: 'resetTurn' } }), p());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Kein Zug zum Zurücksetzen');
  });

  it('proposeDouble: 400 when not in ROLL phase', async () => {
    const s = bgInitialState();
    s.gamePhase = 'MOVE';
    gameSessionMock.findFirst.mockResolvedValue(bgSession(s, { currentPlayer: 'B' }));
    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, BLACK, { method: 'POST', body: { action: 'proposeDouble' } }), p());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Verdopplung nur vor dem Würfeln');
  });

  it('proposeDouble: 403 when not your turn', async () => {
    gameSessionMock.findFirst.mockResolvedValue(bgSession(undefined, { currentPlayer: 'B' }));
    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, WHITE, { method: 'POST', body: { action: 'proposeDouble' } }), p());
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe('Nicht am Zug');
  });

  it('proposeDouble: 400 when cube owned by the opponent', async () => {
    const s = bgInitialState();
    s.doublingCube = { value: 2, owner: 'W' }; // White owns the cube; Black cannot propose
    gameSessionMock.findFirst.mockResolvedValue(bgSession(s, { currentPlayer: 'B' }));
    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, BLACK, { method: 'POST', body: { action: 'proposeDouble' } }), p());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Kein Cube-Besitz');
  });

  it('proposeDouble: happy path → DOUBLE_PROPOSED, emits', async () => {
    const session = bgSession(undefined, { currentPlayer: 'B' });
    gameSessionMock.findFirst.mockResolvedValue(session);
    gameSessionMock.update.mockImplementation(echoUpdate(session));
    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, BLACK, { method: 'POST', body: { action: 'proposeDouble' } }), p());
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.data.board.gamePhase).toBe('DOUBLE_PROPOSED');
    expect(json.data.board.doubleProposedBy).toBe('B');
    expect(io.emittedTo(`conversation:${CONV}`)).toHaveLength(1);
  });

  it('acceptDouble: 400 when no proposal open', async () => {
    gameSessionMock.findFirst.mockResolvedValue(bgSession()); // ROLL, nothing proposed
    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, WHITE, { method: 'POST', body: { action: 'acceptDouble' } }), p());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Keine Verdopplung offen');
  });

  it('acceptDouble: 400 when accepting your own proposal', async () => {
    const s = bgInitialState();
    s.gamePhase = 'DOUBLE_PROPOSED';
    s.doubleProposedBy = 'B';
    gameSessionMock.findFirst.mockResolvedValue(bgSession(s));
    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, BLACK, { method: 'POST', body: { action: 'acceptDouble' } }), p());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Eigene Verdopplung');
  });

  it('acceptDouble: happy path → cube doubled & owned by accepter, back to ROLL', async () => {
    const s = bgInitialState();
    s.gamePhase = 'DOUBLE_PROPOSED';
    s.doubleProposedBy = 'B';
    s.doublingCube = { value: 1, owner: null };
    const session = bgSession(s);
    gameSessionMock.findFirst.mockResolvedValue(session);
    gameSessionMock.update.mockImplementation(echoUpdate(session));
    // White accepts Black's proposal
    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, WHITE, { method: 'POST', body: { action: 'acceptDouble' } }), p());
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.data.board.doublingCube.value).toBe(2);
    expect(json.data.board.doublingCube.owner).toBe('W');
    expect(json.data.board.gamePhase).toBe('ROLL');
  });

  it('declineDouble: proposer wins, game FINISHED, emits', async () => {
    const s = bgInitialState();
    s.gamePhase = 'DOUBLE_PROPOSED';
    s.doubleProposedBy = 'B';
    const session = bgSession(s);
    gameSessionMock.findFirst.mockResolvedValue(session);
    gameSessionMock.update.mockImplementation(echoUpdate(session));
    // White declines → Black (proposer) wins
    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, WHITE, { method: 'POST', body: { action: 'declineDouble' } }), p());
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.data.status).toBe('FINISHED');
    expect(json.data.winner).toBe('black');
    const updateArg = gameSessionMock.update.mock.calls[0][0].data;
    expect(updateArg.status).toBe('FINISHED');
    expect(updateArg.winner).toBe('black');
    expect(io.emittedTo(`conversation:${CONV}`)[0].payload).toMatchObject({ status: 'FINISHED', winner: 'black' });
  });

  it('resign: winner = opponent, FINISHED, allowed regardless of turn', async () => {
    const session = bgSession(undefined, { currentPlayer: 'B' });
    gameSessionMock.findFirst.mockResolvedValue(session);
    gameSessionMock.update.mockImplementation(echoUpdate(session));
    // White resigns (not their turn) → Black wins
    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, WHITE, { method: 'POST', body: { action: 'resign' } }), p());
    const json = await res.json();
    expect(res.status).toBe(200);
    expect(json.data.status).toBe('FINISHED');
    expect(json.data.winner).toBe('black');
    expect(json.data.gameType).toBe('backgammon');
  });

  it('500 + generic message when request body is malformed JSON (catch masks real error)', async () => {
    gameSessionMock.findFirst.mockResolvedValue(bgSession());
    const { MALFORMED_BODY } = await import('./helpers/request');
    const res = await BG_MOVE(
      makeRequest(`/api/games/${CONV}/backgammon-move`, { method: 'POST', authUserId: BLACK, body: MALFORMED_BODY }),
      p(),
    );
    expect(res.status).toBe(500);
    expect((await res.json()).error).toBe('Backgammon-Zug fehlgeschlagen');
  });

  it('endTurn: 400 when valid moves still remain', async () => {
    const s = bgInitialState();
    s.gamePhase = 'MOVE';
    s.dice = [3, 5];
    s.remainingMoves = [3, 5]; // opening position has valid moves
    gameSessionMock.findFirst.mockResolvedValue(bgSession(s, { currentPlayer: 'B' }));
    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, BLACK, { method: 'POST', body: { action: 'endTurn' } }), p());
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Noch gültige Züge vorhanden');
  });

  it('response never leaks secrets', async () => {
    rollDiceMock.mockReturnValue([3, 5]);
    const session = bgSession();
    gameSessionMock.findFirst.mockResolvedValue(session);
    gameSessionMock.update.mockImplementation(echoUpdate(session));
    const res = await BG_MOVE(authedRequest(`/api/games/${CONV}/backgammon-move`, BLACK, { method: 'POST', body: { action: 'roll' } }), p());
    const raw = JSON.stringify(await res.json()).toLowerCase();
    expect(raw).not.toContain('password');
    expect(raw).not.toContain('privatekey');
  });
});
