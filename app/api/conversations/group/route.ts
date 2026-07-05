import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { maskPresence } from '@/lib/privacy';
import { createGroupInvites } from '@/lib/group-invites';

// POST: Create group conversation
//
// REVIDIERT (Spec group-join-v2 §0.4, 04.07.): Konsens gilt AUSNAHMSLOS. Die Gruppe
// wird NUR mit dem Gründer (ADMIN) angelegt; alle übergebenen `participantIds` bekommen
// normale GroupInvites (historyShare NONE — bei Gründung existiert keine Historie) inkl.
// `group:invite`-Socket + Push. Mitgliedschaft entsteht erst per Accept. `group:created`
// geht nur noch an den Gründer. Leere `participantIds` sind erlaubt (Gruppe startet solo).
export async function POST(request: NextRequest) {
  try {
    const auth = requireAuth(request);
    const { name, participantIds } = await request.json();

    if (!name?.trim()) {
      return NextResponse.json({ error: 'Gruppenname erforderlich' }, { status: 400 });
    }

    // Leere/fehlende participantIds sind erlaubt (Solo-Gründung). Nicht-Array degradiert
    // nicht still — malformte Anfrage → 400 (Broadcast-Härtung).
    if (participantIds !== undefined && !Array.isArray(participantIds)) {
      return NextResponse.json({ error: 'participantIds muss ein Array sein' }, { status: 400 });
    }
    // Element-Validierung VOR dem conversation.create: Nicht-String-Elemente ließen
    // vorher prisma.user.findMany NACH dem Create werfen → 500 + verwaiste Gruppe.
    if (Array.isArray(participantIds) && participantIds.some((id: unknown) => typeof id !== 'string')) {
      return NextResponse.json({ error: 'participantIds dürfen nur Strings sein' }, { status: 400 });
    }
    const requestedIds: string[] = Array.isArray(participantIds) ? participantIds : [];

    // Fan-out-DoS begrenzen: jede spätere Nachricht erzeugt N DB-Writes/Socket-Emits/Pushes.
    const MAX_GROUP_PARTICIPANTS = parseInt(process.env.MAX_GROUP_PARTICIPANTS || '256');
    if (requestedIds.length > MAX_GROUP_PARTICIPANTS) {
      return NextResponse.json(
        { error: `Maximal ${MAX_GROUP_PARTICIPANTS} Teilnehmer pro Gruppe` },
        { status: 400 },
      );
    }

    // Gruppe wird NUR mit dem Gründer (ADMIN) angelegt — initiale Mitglieder werden
    // eingeladen (siehe unten), nicht direkt hinzugefügt.
    const conversation = await prisma.conversation.create({
      data: {
        type: 'GROUP',
        name: name.trim(),
        createdBy: auth.userId,
        participants: {
          create: [{ userId: auth.userId, role: 'ADMIN' }],
        },
      },
      include: {
        participants: {
          include: {
            user: {
              select: {
                id: true, name: true, avatarUrl: true, isOnline: true,
                // Nur für maskPresence (Spec §B2) — wird gestrippt, nie ausgeliefert.
                settings: { select: { showOnlineStatus: true, showLastSeen: true } },
              },
            },
          },
        },
      },
    });

    const mapped = {
      id: conversation.id,
      type: conversation.type,
      name: conversation.name,
      avatarUrl: conversation.avatarUrl,
      lastMessageAt: conversation.lastMessageAt,
      lastMessagePreview: null,
      unreadCount: 0,
      isPinned: false,
      isMuted: false,
      // Gründer ist das einzige (aktive) Mitglied — Shape-Konsistenz zur Liste (Spec §6).
      isMember: true,
      // maskPresence (Spec §B2) strippt settings + maskiert isOnline; Rolle bleibt.
      // `mapped` speist Response UND den group:created-Socket-Emit → beide maskiert.
      participants: conversation.participants.map((p) => ({
        ...maskPresence(p.user),
        role: p.role,
      })),
      createdAt: conversation.createdAt,
    };

    // Initiale Mitglieder werden EINGELADEN (nicht direkt hinzugefügt) — historyShare NONE,
    // da bei Gründung keine Historie existiert. Geteilte Invite-Logik (Filter unbekannter
    // User/des Gründers/Duplikate, Upsert, group:invite-Socket + Push).
    await createGroupInvites({
      conversationId: conversation.id,
      invitedUserIds: requestedIds,
      invitedBy: auth.userId,
      historyShare: 'NONE',
      conversation: { name: conversation.name, avatarUrl: conversation.avatarUrl },
    });

    // group:created geht NUR an den Gründer (dessen weitere Sessions) — Spec §0.4.
    const io = (globalThis as any).io;
    if (io) {
      io.to(`user:${auth.userId}`).emit('group:created', mapped);
    }

    // System message
    await prisma.message.create({
      data: {
        conversationId: conversation.id,
        senderId: auth.userId,
        type: 'TEXT',
        content: `Gruppe "${name.trim()}" wurde erstellt`,
        contentType: 'system',
      },
    });

    return NextResponse.json({ data: mapped });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Gruppe konnte nicht erstellt werden');
  }
}
