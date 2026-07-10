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

  // Initial-Board vorbereiten (pure, kein DB-Zugriff — bewusst vor der Transaktion)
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

  // Guard + Create atomar: Pro Konversation darf es nur EIN nicht-beendetes Spiel
  // geben. Ein Postgres Advisory-Lock (transaktionsgebunden, wird beim Commit/
  // Rollback automatisch freigegeben) serialisiert konkurrierende Spiel-Starts
  // derselben Konversation — beim echten Race gewinnt genau einer, der andere
  // sieht danach das aktive Spiel und bekommt 409.
  const outcome = await prisma.$transaction(async (tx) => {
    // $executeRaw (nicht $queryRaw): pg_advisory_xact_lock() liefert `void` — $queryRaw kann
    // die void-Spalte nicht deserialisieren (P2010). $executeRaw führt nur aus (Lock wird gesetzt).
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('game-create:' || ${conversationId}, 0))`;

    // Bereits ein aktives Spiel?
    const existing = await tx.gameSession.findFirst({
      where: { conversationId, status: 'ACTIVE' },
    });
    if (existing) {
      if (existing.gameType === gameType) {
        // Idempotenter Accept (z. B. beide Spieler nehmen dieselbe Einladung an)
        return { kind: 'existing' as const, session: existing };
      }
      // Anderer Spieltyp → NICHT das laufende Spiel killen, sondern ablehnen
      return { kind: 'conflict' as const, session: existing };
    }

    // Invite-Message finden → Sender = Weiß.
    // An die Conversation binden (IDOR-Schutz: keine fremde Message als Invite missbrauchen).
    const inviteMsg = await tx.message.findFirst({
      where: { id: inviteMessageId, conversationId },
      select: { senderId: true },
    });
    if (!inviteMsg) {
      return { kind: 'invite-missing' as const };
    }

    const session = await tx.gameSession.create({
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

    // Invite-Invalidierung (specs/socket-events.md „Invite-Invalidierung"):
    // Beim Spielstart werden alle ANDEREN noch offenen Spiel-Einladungen dieser
    // Conversation zurückgezogen. „Offen" = GAME-Message, die zu KEINER Session
    // gehört (weder aktiv noch beendet) — die gerade angenommene Einladung ist
    // über die frische Session bereits ausgenommen. E2E-Grenze: der Server kann
    // invite/accept/decline/result-Messages nicht unterscheiden (Content ist
    // verschlüsselt) — er flaggt daher ALLE verwaisten GAME-Messages; Clients
    // werten das Flag ausschließlich auf invite-Bubbles aus.
    // Rennsicher: läuft innerhalb der Advisory-Lock-Transaktion.
    const sessions = await tx.gameSession.findMany({
      where: { conversationId },
      select: { inviteMessageId: true },
    });
    const claimedInviteIds = sessions.map((s) => s.inviteMessageId);
    const orphanedInvites = await tx.message.findMany({
      where: {
        conversationId,
        type: 'GAME',
        isDeleted: false,
        gameInviteCancelledAt: null,
        id: { notIn: claimedInviteIds },
      },
      select: { id: true },
    });
    let cancelledInviteMessageIds: string[] = [];
    let cancelledAt: Date | null = null;
    if (orphanedInvites.length > 0) {
      cancelledInviteMessageIds = orphanedInvites.map((m) => m.id);
      cancelledAt = new Date();
      await tx.message.updateMany({
        where: { id: { in: cancelledInviteMessageIds } },
        data: { gameInviteCancelledAt: cancelledAt },
      });
    }

    return { kind: 'created' as const, session, cancelledInviteMessageIds, cancelledAt };
  });

  if (outcome.kind === 'conflict') {
    return NextResponse.json(
      { error: 'In diesem Chat läuft bereits ein Spiel', code: 'GAME_ALREADY_ACTIVE' },
      { status: 409 },
    );
  }
  if (outcome.kind === 'invite-missing') {
    return NextResponse.json({ error: 'Invite-Message nicht gefunden' }, { status: 404 });
  }
  if (outcome.kind === 'existing') {
    const s = outcome.session;
    return NextResponse.json({
      data: { ...s, board: JSON.parse(s.board), gameType: s.gameType },
    });
  }

  // Socket game:invites-cancelled — an user:<uid> JEDES aktiven Teilnehmers,
  // INKL. Actor (Multi-Device, analog message:reaction-*): Clients entfernen
  // die betroffenen invite-Bubbles (bzw. zeigen sie als zurückgezogen).
  if (outcome.cancelledInviteMessageIds.length > 0 && outcome.cancelledAt) {
    const io = (globalThis as any).io;
    if (io) {
      const activeParticipants = await prisma.conversationParticipant.findMany({
        where: { conversationId, leftAt: null },
        select: { userId: true },
      });
      const payload = {
        conversationId,
        messageIds: outcome.cancelledInviteMessageIds,
        acceptedInviteMessageId: inviteMessageId,
        cancelledAt: outcome.cancelledAt.toISOString(),
      };
      for (const p of activeParticipants) {
        io.to(`user:${p.userId}`).emit('game:invites-cancelled', payload);
      }
    }
  }

  return NextResponse.json({
    data: { ...outcome.session, board: boardData, gameType },
  });
}
