import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { isValidMove, makeMove, getValidMoves, isGameOver, getScore, opponent } from '@/lib/game/othello';
import type { Board, Player } from '@/lib/game/othello';

// POST /api/games/{conversationId}/move
export async function POST(request: NextRequest, { params }: { params: Promise<{ conversationId: string }> }) {
  const auth = getAuthFromRequest(request);
  if (!auth) return NextResponse.json({ error: 'Nicht autorisiert' }, { status: 401 });

  const { conversationId } = await params;
  const body = await request.json();

  // Aktives Spiel finden
  const session = await prisma.gameSession.findFirst({
    where: { conversationId, status: 'ACTIVE' },
  });
  if (!session) {
    return NextResponse.json({ error: 'Kein aktives Spiel' }, { status: 404 });
  }

  // Spieler-Farbe bestimmen
  let myColor: Player;
  if (auth.userId === session.playerBlack) myColor = 'B';
  else if (auth.userId === session.playerWhite) myColor = 'W';
  else return NextResponse.json({ error: 'Kein Spielteilnehmer' }, { status: 403 });

  let board = JSON.parse(session.board) as Board;
  let currentPlayer = session.currentPlayer as Player;
  let moveCount = session.moveCount;
  let lastMoveRow = session.lastMoveRow;
  let lastMoveCol = session.lastMoveCol;
  let status = session.status;
  let winner = session.winner;

  // Resign
  if (body.action === 'resign') {
    const score = getScore(board);
    const winnerColor = opponent(myColor);

    const updated = await prisma.gameSession.update({
      where: { id: session.id },
      data: {
        status: 'FINISHED',
        winner: winnerColor === 'B' ? 'black' : 'white',
        scoreBlack: score.black,
        scoreWhite: score.white,
      },
    });

    const payload = {
      gameId: session.inviteMessageId,
      conversationId,
      board,
      currentPlayer,
      status: 'FINISHED',
      scoreBlack: score.black,
      scoreWhite: score.white,
      winner: winnerColor === 'B' ? 'black' : 'white',
      moveCount,
      lastMoveRow,
      lastMoveCol,
      senderId: auth.userId,
    };

    const io = (globalThis as any).io;
    if (io) io.to(`conversation:${conversationId}`).emit('game:update', payload);

    return NextResponse.json({ data: { ...updated, board } });
  }

  // Am-Zug-Check
  if (currentPlayer !== myColor) {
    return NextResponse.json({ error: 'Nicht am Zug' }, { status: 403 });
  }

  // Pass
  if (body.action === 'pass') {
    if (getValidMoves(board, myColor).length > 0) {
      return NextResponse.json({ error: 'Passen nicht erlaubt — gültige Züge vorhanden' }, { status: 400 });
    }
    currentPlayer = opponent(myColor);

    // Auto-Pass: wenn nächster Spieler auch keine Züge hat → Game Over
    if (getValidMoves(board, currentPlayer).length === 0) {
      status = 'FINISHED' as any;
      const score = getScore(board);
      winner = score.black > score.white ? 'black' : score.white > score.black ? 'white' : 'draw';
    }
  }
  // Normaler Zug
  else {
    const { row, col } = body;
    if (row === undefined || col === undefined) {
      return NextResponse.json({ error: 'row und col fehlen' }, { status: 400 });
    }

    if (!isValidMove(board, myColor, row, col)) {
      return NextResponse.json({ error: 'Ungültiger Zug' }, { status: 400 });
    }

    const result = makeMove(board, myColor, row, col);
    board = result.board;
    moveCount++;
    lastMoveRow = row;
    lastMoveCol = col;
    currentPlayer = opponent(myColor);

    // Auto-Pass: nächster Spieler hat keine Züge
    if (getValidMoves(board, currentPlayer).length === 0) {
      if (isGameOver(board)) {
        status = 'FINISHED' as any;
        const score = getScore(board);
        winner = score.black > score.white ? 'black' : score.white > score.black ? 'white' : 'draw';
      } else {
        // Nächster Spieler muss passen → zurück zum aktuellen
        currentPlayer = myColor;
      }
    }
  }

  const score = getScore(board);

  const updated = await prisma.gameSession.update({
    where: { id: session.id },
    data: {
      board: JSON.stringify(board),
      currentPlayer,
      status: status as any,
      scoreBlack: score.black,
      scoreWhite: score.white,
      winner,
      moveCount,
      lastMoveRow,
      lastMoveCol,
    },
  });

  // Socket: voller State an Conversation
  const payload = {
    gameId: session.inviteMessageId,
    conversationId,
    board,
    currentPlayer: updated.currentPlayer,
    status: updated.status,
    scoreBlack: score.black,
    scoreWhite: score.white,
    winner: updated.winner,
    moveCount: updated.moveCount,
    lastMoveRow: updated.lastMoveRow,
    lastMoveCol: updated.lastMoveCol,
    senderId: auth.userId,
  };

  const io = (globalThis as any).io;
  if (io) io.to(`conversation:${conversationId}`).emit('game:update', payload);

  return NextResponse.json({
    data: { ...updated, board },
  });
}
