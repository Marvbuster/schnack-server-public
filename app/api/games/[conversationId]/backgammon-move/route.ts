import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';
import {
  rollDice, opponent, getAllValidMoves, applyMove, isGameOver,
  proposeDouble, acceptDouble, declineDouble,
  type BackgammonState, type Player,
} from '@/lib/game/backgammon';

function emitGameUpdate(conversationId: string, payload: Record<string, unknown>) {
  const io = (globalThis as any).io;
  if (io) io.to(`conversation:${conversationId}`).emit('game:update', payload);
}

function buildPayload(
  session: { inviteMessageId: string },
  conversationId: string,
  state: BackgammonState,
  extra: Record<string, unknown>,
) {
  return {
    gameId: session.inviteMessageId,
    gameType: 'backgammon',
    conversationId,
    board: state,
    ...extra,
  };
}

// POST /api/games/{conversationId}/backgammon-move
export async function POST(request: NextRequest, { params }: { params: Promise<{ conversationId: string }> }) {
  try {
    const auth = await getAuthFromRequest(request);
    if (!auth) return apiError(request, 'AUTH_UNAUTHORIZED', 401);

    const { conversationId } = await params;
    const body = await request.json();
    const { action } = body;

    const session = await prisma.gameSession.findFirst({
      where: { conversationId, status: 'ACTIVE', gameType: 'backgammon' },
    });
    if (!session) return apiError(request, 'GAME_NOT_ACTIVE', 404);

    let myColor: Player;
    if (auth.userId === session.playerBlack) myColor = 'B';
    else if (auth.userId === session.playerWhite) myColor = 'W';
    else return apiError(request, 'GAME_NOT_PARTICIPANT', 403);

    let state = JSON.parse(session.board) as BackgammonState;
    let currentPlayer = session.currentPlayer as Player;
    let status: string = session.status;
    let winner: string | null = session.winner;
    let moveCount = session.moveCount;

    // --- Resign ---
    if (action === 'resign') {
      const winnerColor = opponent(myColor);
      const updated = await prisma.gameSession.update({
        where: { id: session.id },
        data: { status: 'FINISHED', winner: winnerColor === 'B' ? 'black' : 'white' },
      });
      const payload = buildPayload(session, conversationId, state, {
        currentPlayer, status: 'FINISHED',
        winner: winnerColor === 'B' ? 'black' : 'white',
        moveCount, senderId: auth.userId,
      });
      emitGameUpdate(conversationId, payload);
      return NextResponse.json({ data: { ...updated, board: state, gameType: 'backgammon' } });
    }

    // --- Doubling: proposeDouble ---
    if (action === 'proposeDouble') {
      if (currentPlayer !== myColor) return apiError(request, 'GAME_NOT_YOUR_TURN', 403);
      if (state.gamePhase !== 'ROLL') return apiError(request, 'GAME_DOUBLE_BEFORE_ROLL', 400);
      const { owner } = state.doublingCube;
      if (owner !== null && owner !== myColor) return apiError(request, 'GAME_NO_CUBE_OWNERSHIP', 400);

      state = proposeDouble(state, myColor);
      const updated = await prisma.gameSession.update({
        where: { id: session.id },
        data: { board: JSON.stringify(state) },
      });
      const payload = buildPayload(session, conversationId, state, {
        currentPlayer, status, winner, moveCount, senderId: auth.userId,
      });
      emitGameUpdate(conversationId, payload);
      return NextResponse.json({ data: { ...updated, board: state, gameType: 'backgammon' } });
    }

    // --- acceptDouble ---
    if (action === 'acceptDouble') {
      if (state.gamePhase !== 'DOUBLE_PROPOSED') return apiError(request, 'GAME_NO_DOUBLE_PENDING', 400);
      if (state.doubleProposedBy === myColor) return apiError(request, 'GAME_OWN_DOUBLE', 400);

      state = acceptDouble(state, myColor);
      const updated = await prisma.gameSession.update({
        where: { id: session.id },
        data: { board: JSON.stringify(state) },
      });
      const payload = buildPayload(session, conversationId, state, {
        currentPlayer, status, winner, moveCount, senderId: auth.userId,
      });
      emitGameUpdate(conversationId, payload);
      return NextResponse.json({ data: { ...updated, board: state, gameType: 'backgammon' } });
    }

    // --- declineDouble ---
    if (action === 'declineDouble') {
      if (state.gamePhase !== 'DOUBLE_PROPOSED') return apiError(request, 'GAME_NO_DOUBLE_PENDING', 400);
      if (state.doubleProposedBy === myColor) return apiError(request, 'GAME_OWN_DOUBLE', 400);

      const result = declineDouble(state, myColor);
      state = result.state;
      winner = result.winner === 'B' ? 'black' : 'white';
      status = 'FINISHED';

      const updated = await prisma.gameSession.update({
        where: { id: session.id },
        data: { board: JSON.stringify(state), status: 'FINISHED', winner },
      });
      const payload = buildPayload(session, conversationId, state, {
        currentPlayer, status: 'FINISHED', winner, moveCount, senderId: auth.userId,
      });
      emitGameUpdate(conversationId, payload);
      return NextResponse.json({ data: { ...updated, board: state, gameType: 'backgammon' } });
    }

    // Ab hier: Am-Zug-Check
    if (currentPlayer !== myColor) return apiError(request, 'GAME_NOT_YOUR_TURN', 403);

    // --- Roll ---
    if (action === 'roll') {
      if (state.gamePhase !== 'ROLL') return apiError(request, 'GAME_NOT_ROLL_PHASE', 400);

      const dice = rollDice();
      const isDoubles = dice[0] === dice[1];
      const remaining = isDoubles ? [dice[0], dice[0], dice[0], dice[0]] : [dice[0], dice[1]];

      state = {
        ...state, dice, remainingMoves: remaining, gamePhase: 'MOVE',
        // Snapshot des Zustands direkt nach dem Würfeln → "Zug zurücksetzen"
        turnStart: {
          positions: state.positions,
          borneOff: state.borneOff,
          dice,
          remainingMoves: remaining,
          moveCount,
        },
      };

      // Auto-Check: keine gültigen Züge → Zug automatisch beenden
      const validMoves = getAllValidMoves(state, myColor);
      if (validMoves.length === 0) {
        state = { ...state, remainingMoves: [], gamePhase: 'ROLL' };
        currentPlayer = opponent(myColor);
      }

      const updated = await prisma.gameSession.update({
        where: { id: session.id },
        data: { board: JSON.stringify(state), currentPlayer, moveCount },
      });
      const payload = buildPayload(session, conversationId, state, {
        currentPlayer, status, winner, moveCount, senderId: auth.userId,
      });
      emitGameUpdate(conversationId, payload);
      return NextResponse.json({ data: { ...updated, board: state, gameType: 'backgammon' } });
    }

    // --- Move ---
    if (action === 'move') {
      if (state.gamePhase !== 'MOVE') return apiError(request, 'GAME_NOT_MOVE_PHASE', 400);
      const { from, to } = body;
      if (from === undefined || to === undefined) {
        return apiError(request, 'GAME_MOVE_COORDS_REQUIRED', 400);
      }

      const validMoves = getAllValidMoves(state, myColor);
      const isValid = validMoves.some(m => m.from === from && m.to === to);
      if (!isValid) return apiError(request, 'GAME_INVALID_MOVE', 400);
      // Hinweis: Must-Use-Max wird (wie bisher) client-seitig erzwungen — eine
      // server-seitige Durchsetzung ist offen (s. drift-report H17), da applyMove
      // den genutzten Würfel auto-wählt und Bear-off-Kollisionen sonst legitime Züge ablehnen.

      state = applyMove(state, myColor, from, to);
      moveCount++;

      // Game over check
      const gameResult = isGameOver(state);
      if (gameResult.over) {
        status = 'FINISHED';
        winner = gameResult.winner === 'B' ? 'black' : 'white';
      } else if (state.remainingMoves.length === 0) {
        currentPlayer = opponent(myColor);
        state = { ...state, gamePhase: 'ROLL' };
      } else {
        // Noch Würfel übrig — nächsten Zug prüfen
        const nextMoves = getAllValidMoves(state, myColor);
        if (nextMoves.length === 0) {
          currentPlayer = opponent(myColor);
          state = { ...state, remainingMoves: [], gamePhase: 'ROLL' };
        }
      }

      const updated = await prisma.gameSession.update({
        where: { id: session.id },
        data: {
          board: JSON.stringify(state), currentPlayer,
          status: status as any, winner, moveCount,
        },
      });
      const payload = buildPayload(session, conversationId, state, {
        currentPlayer, status, winner, moveCount, senderId: auth.userId,
      });
      emitGameUpdate(conversationId, payload);
      return NextResponse.json({ data: { ...updated, board: state, gameType: 'backgammon' } });
    }

    // --- End Turn ---
    if (action === 'endTurn') {
      if (state.gamePhase !== 'MOVE') return apiError(request, 'GAME_NOT_MOVE_PHASE', 400);
      const validMoves = getAllValidMoves(state, myColor);
      if (validMoves.length > 0) {
        return apiError(request, 'GAME_MOVES_REMAINING', 400);
      }

      currentPlayer = opponent(myColor);
      state = { ...state, remainingMoves: [], gamePhase: 'ROLL' };

      const updated = await prisma.gameSession.update({
        where: { id: session.id },
        data: { board: JSON.stringify(state), currentPlayer },
      });
      const payload = buildPayload(session, conversationId, state, {
        currentPlayer, status, winner, moveCount, senderId: auth.userId,
      });
      emitGameUpdate(conversationId, payload);
      return NextResponse.json({ data: { ...updated, board: state, gameType: 'backgammon' } });
    }

    // --- Reset Turn (alle Züge dieses Zuges rückgängig auf den Stand nach dem Würfeln) ---
    if (action === 'resetTurn') {
      if (state.gamePhase !== 'MOVE') {
        return apiError(request, 'GAME_NOTHING_TO_RESET', 400);
      }
      const ts = state.turnStart;
      if (!ts) {
        return apiError(request, 'GAME_NO_MOVE_TO_RESET', 400);
      }

      state = {
        ...state,
        positions: ts.positions,
        borneOff: ts.borneOff,
        dice: ts.dice,
        remainingMoves: ts.remainingMoves,
        gamePhase: 'MOVE',
      };
      moveCount = ts.moveCount;

      const updated = await prisma.gameSession.update({
        where: { id: session.id },
        data: { board: JSON.stringify(state), moveCount },
      });
      const payload = buildPayload(session, conversationId, state, {
        currentPlayer, status, winner, moveCount, senderId: auth.userId,
      });
      emitGameUpdate(conversationId, payload);
      return NextResponse.json({ data: { ...updated, board: state, gameType: 'backgammon' } });
    }

    return apiError(request, 'GAME_UNKNOWN_ACTION', 400);
  } catch (err) {
    return handleRouteError(request, err, 'Backgammon-Zug fehlgeschlagen');
  }
}
