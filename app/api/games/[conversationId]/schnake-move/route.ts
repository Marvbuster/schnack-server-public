import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';
import { replayRun, type SchnakeBoardData } from '@/lib/game/schnake';

type Color = 'black' | 'white';

function opponentColor(c: Color): Color {
  return c === 'black' ? 'white' : 'black';
}

function emitGameUpdate(conversationId: string, payload: Record<string, unknown>) {
  const io = (globalThis as any).io;
  if (io) io.to(`conversation:${conversationId}`).emit('game:update', payload);
}

function buildPayload(
  session: { inviteMessageId: string; currentPlayer: string },
  conversationId: string,
  board: SchnakeBoardData,
  extra: Record<string, unknown>,
) {
  return {
    gameId: session.inviteMessageId,
    gameType: 'schnake',
    conversationId,
    board,
    currentPlayer: session.currentPlayer,
    ...extra,
  };
}

// POST /api/games/{conversationId}/schnake-move
// Async Score-Duell, server-autoritativ: submitRun (Move-Log-Replay) + resign.
export async function POST(request: NextRequest, { params }: { params: Promise<{ conversationId: string }> }) {
  try {
    const auth = await getAuthFromRequest(request);
    if (!auth) return apiError(request, 'AUTH_UNAUTHORIZED', 401);

    const { conversationId } = await params;
    const body = await request.json();
    const { action } = body;

    const session = await prisma.gameSession.findFirst({
      where: { conversationId, status: 'ACTIVE', gameType: 'schnake' },
    });
    if (!session) return apiError(request, 'GAME_NOT_ACTIVE', 404);

    let myColor: Color;
    if (auth.userId === session.playerBlack) myColor = 'black';
    else if (auth.userId === session.playerWhite) myColor = 'white';
    else return apiError(request, 'GAME_NOT_PARTICIPANT', 403);

    const board = JSON.parse(session.board) as SchnakeBoardData;

    // --- Resign ---
    if (action === 'resign') {
      // Nach eigenem Submit ist Aufgeben sinnlos (§6.3).
      if (board.scores[myColor] !== null) {
        return apiError(request, 'GAME_RUN_ALREADY_SUBMITTED', 400);
      }
      const winner = opponentColor(myColor);
      const updated = await prisma.gameSession.update({
        where: { id: session.id },
        data: { status: 'FINISHED', winner },
      });
      const payload = buildPayload(session, conversationId, board, {
        status: 'FINISHED',
        scoreBlack: session.scoreBlack,
        scoreWhite: session.scoreWhite,
        winner,
        moveCount: session.moveCount,
        senderId: auth.userId,
      });
      emitGameUpdate(conversationId, payload);
      return NextResponse.json({ data: { ...updated, board, gameType: 'schnake' } });
    }

    // --- submitRun (autoritatives Replay) ---
    if (action === 'submitRun') {
      // 1. Genau EIN Run pro Spieler.
      if (board.scores[myColor] !== null) {
        return apiError(request, 'GAME_RUN_ALREADY_SUBMITTED', 400);
      }

      // 2. + 3. Statische Validierung + deterministisches Replay (§4.4).
      const result = replayRun(board.seed, body.moves, body.end);
      if (!result.ok) {
        return apiError(request, 'GAME_INVALID_MOVE_LOG', 400);
      }

      // 4. Konsistenz-Check: clientScore dient nur der Diagnose; Server gewinnt.
      const clientScore = body.clientScore;
      if (typeof clientScore === 'number' && clientScore !== result.score) {
        console.warn(
          `[schnake] clientScore-Divergenz gameId=${session.inviteMessageId} userId=${auth.userId} ` +
          `client=${clientScore} server=${result.score} — Server-Score gewinnt`,
        );
      }

      // 5. Timing-Plausibilität (warn-only, SHOULD): Run schneller eingereicht als spielbar?
      const elapsedMs = Date.now() - new Date(session.createdAt).getTime();
      if (elapsedMs < result.minDurationMs) {
        console.warn(
          `[schnake] Timing-Anomalie gameId=${session.inviteMessageId} userId=${auth.userId} ` +
          `elapsed=${elapsedMs}ms min=${result.minDurationMs}ms ticks=${result.ticks} — schneller als physisch spielbar`,
        );
      }

      // 6. Autoritativen Score + Aufschlüsselung eintragen.
      board.scores[myColor] = result.score;
      board.details[myColor] = {
        foodScore: result.foodScore,
        livesLeft: result.livesLeft,
        cause: result.cause,
        ticks: result.ticks,
      };
      const scoreBlack = board.scores.black ?? 0;
      const scoreWhite = board.scores.white ?? 0;
      const moveCount = session.moveCount + 1;

      // 7. Beide Runs da → FINISHED + winner.
      let status: string = session.status;
      let winner: string | null = session.winner;
      if (board.scores.black !== null && board.scores.white !== null) {
        status = 'FINISHED';
        winner =
          board.scores.black > board.scores.white ? 'black'
          : board.scores.white > board.scores.black ? 'white'
          : 'draw';
      }

      // 8. Persistieren + Broadcast + Response. (Move-Log wird NICHT persistiert.)
      const updated = await prisma.gameSession.update({
        where: { id: session.id },
        data: {
          board: JSON.stringify(board),
          scoreBlack,
          scoreWhite,
          moveCount,
          status: status as any,
          winner,
        },
      });
      const payload = buildPayload(session, conversationId, board, {
        status,
        scoreBlack,
        scoreWhite,
        winner,
        moveCount,
        senderId: auth.userId,
      });
      emitGameUpdate(conversationId, payload);
      return NextResponse.json({ data: { ...updated, board, gameType: 'schnake' } });
    }

    return apiError(request, 'GAME_UNKNOWN_ACTION', 400);
  } catch (err) {
    return handleRouteError(request, err, 'Schnake-Zug fehlgeschlagen');
  }
}
