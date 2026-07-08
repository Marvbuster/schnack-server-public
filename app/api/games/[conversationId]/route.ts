import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getAuthFromRequest } from '@/lib/auth';
import { initialBoard, getScore } from '@/lib/game/othello';
import { initialState as backgammonInitialState } from '@/lib/game/backgammon';
import { initialBoardData as schnakeInitialBoardData } from '@/lib/game/schnake';

// GET /api/games/{conversationId} — Aktives Spiel holen
export async function GET(request: NextRequest, { params }: { params: Promise<{ conversationId: string }> }) {
  const auth = getAuthFromRequest(request);
  if (!auth) return NextResponse.json({ error: 'Nicht autorisiert' }, { status: 401 });

  const { conversationId } = await params;

  // Teilnehmer-Check
  const participant = await prisma.conversationParticipant.findFirst({
    where: { conversationId, userId: auth.userId, leftAt: null },
  });
  if (!participant) return NextResponse.json({ error: 'Kein Zugriff' }, { status: 403 });

  const session = await prisma.gameSession.findFirst({
    where: { conversationId, status: 'ACTIVE' },
  });

  if (!session) {
    return NextResponse.json({ data: null });
  }

  return NextResponse.json({
    data: {
      ...session,
      board: JSON.parse(session.board),
      gameType: session.gameType,
    },
  });
}

// POST /api/games/{conversationId} — Spiel erstellen
export async function POST(request: NextRequest, { params }: { params: Promise<{ conversationId: string }> }) {
  const auth = getAuthFromRequest(request);
  if (!auth) return NextResponse.json({ error: 'Nicht autorisiert' }, { status: 401 });

  const { conversationId } = await params;
  const body = await request.json();
  const { inviteMessageId, gameType = 'othello' } = body;

  if (!inviteMessageId) {
    return NextResponse.json({ error: 'inviteMessageId fehlt' }, { status: 400 });
  }

  if (gameType !== 'othello' && gameType !== 'backgammon' && gameType !== 'schnake') {
    return NextResponse.json({ error: 'Ungültiger gameType' }, { status: 400 });
  }

  // Teilnehmer-Check
  const participant = await prisma.conversationParticipant.findFirst({
    where: { conversationId, userId: auth.userId, leftAt: null },
  });
  if (!participant) return NextResponse.json({ error: 'Kein Zugriff' }, { status: 403 });

  // Bereits ein aktives Spiel gleichen Typs?
  const existing = await prisma.gameSession.findFirst({
    where: { conversationId, status: 'ACTIVE' },
  });
  if (existing) {
    if (existing.gameType === gameType) {
      return NextResponse.json({
        data: { ...existing, board: JSON.parse(existing.board), gameType: existing.gameType },
      });
    }
    // Anderer Spieltyp → altes Spiel beenden
    await prisma.gameSession.update({
      where: { id: existing.id },
      data: { status: 'FINISHED', winner: 'draw' },
    });
  }

  // Invite-Message finden → Sender = Schwarz.
  // An die Conversation binden (IDOR-Schutz: keine fremde Message als Invite missbrauchen).
  const inviteMsg = await prisma.message.findFirst({
    where: { id: inviteMessageId, conversationId },
    select: { senderId: true },
  });
  if (!inviteMsg) {
    return NextResponse.json({ error: 'Invite-Message nicht gefunden' }, { status: 404 });
  }

  let boardData: any;
  let scoreBlack = 0;
  let scoreWhite = 0;

  if (gameType === 'backgammon') {
    boardData = backgammonInitialState();
    scoreBlack = 0;
    scoreWhite = 0;
  } else if (gameType === 'schnake') {
    boardData = schnakeInitialBoardData(); // { seed, gridW, gridH, scores{null,null}, details{null,null} }
    scoreBlack = 0;
    scoreWhite = 0;
  } else {
    boardData = initialBoard();
    const score = getScore(boardData);
    scoreBlack = score.black;
    scoreWhite = score.white;
  }

  const session = await prisma.gameSession.create({
    data: {
      conversationId,
      inviteMessageId,
      gameType,
      board: JSON.stringify(boardData),
      currentPlayer: 'B',
      playerBlack: auth.userId,          // Annehmender = Schwarz (beginnt)
      playerWhite: inviteMsg.senderId,   // Einladender = Weiß
      status: 'ACTIVE',
      scoreBlack,
      scoreWhite,
    },
  });

  return NextResponse.json({
    data: { ...session, board: boardData, gameType },
  });
}
