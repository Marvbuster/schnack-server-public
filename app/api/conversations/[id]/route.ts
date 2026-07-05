import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { checkGroupRole } from '@/lib/group-permissions';
import { maskPresence } from '@/lib/privacy';

// GET: Conversation detail
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: conversationId } = await params;

    const participant = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: auth.userId } },
    });

    // Nur-Lese-Archiv (Spec group-join-v2 §6): Ex-Mitglieder dürfen das Detail weiter
    // LESEN — nur die Participant-Row muss existieren (nie Mitglied → 403). Der eigene
    // Mitgliedsstatus geht als isMember mit (Android bezieht ihn hier, LIVE-Archiv-Zustand).
    if (!participant) {
      return NextResponse.json({ error: 'Kein Zugriff' }, { status: 403 });
    }

    // SNAPSHOT-NÄHERUNG (Spec group-join-v2 §6): Ein Ex-Mitglied (leftAt != null) sieht
    // nur Teilnehmer, die vor SEINEM Austritt beigetreten sind (joinedAt < leftAt). Echte
    // historische Snapshots gibt es nicht — spätere Beitritte bleiben unsichtbar
    // (bewusste, dokumentierte Näherung).
    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
      include: {
        participants: {
          where: {
            leftAt: null,
            ...(participant.leftAt != null ? { joinedAt: { lt: participant.leftAt } } : {}),
          },
          include: {
            user: {
              select: {
                id: true, name: true, avatarUrl: true, isOnline: true,
                settings: { select: { showOnlineStatus: true, showLastSeen: true } },
              },
            },
          },
        },
      },
    });

    if (!conversation) {
      return NextResponse.json({ error: 'Nicht gefunden' }, { status: 404 });
    }

    return NextResponse.json({
      data: {
        ...conversation,
        // Eigener Mitgliedsstatus: false = verlassenes Nur-Lese-Archiv (Spec §6).
        isMember: participant.leftAt == null,
        participants: conversation.participants.map((p) => ({
          ...maskPresence(p.user),
          role: p.role,
        })),
      },
    });
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
}

// PATCH: Update group info (ADMIN oder MODERATOR — specs/group-management.md §2)
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: conversationId } = await params;
    const body = await request.json();

    const conversation = await prisma.conversation.findUnique({
      where: { id: conversationId },
    });

    if (!conversation || conversation.type !== 'GROUP') {
      return NextResponse.json({ error: 'Gruppe nicht gefunden' }, { status: 404 });
    }

    // Info bearbeiten darf ADMIN ODER MODERATOR (Rollen/Löschen bleibt ADMIN-only).
    const perm = await checkGroupRole(conversationId, auth.userId, 'MODERATOR');
    if (!perm.ok) {
      return NextResponse.json({ error: perm.error }, { status: perm.status });
    }

    const updateData: Record<string, unknown> = {};
    if ('name' in body) updateData.name = body.name;
    if ('description' in body) updateData.description = body.description;
    // avatarUrl via PATCH nur noch ENTFERNEN (null). Setzen läuft ausschließlich über
    // POST /avatar (Upload+Set) — sonst könnte ein Moderator beliebige fremde S3-Keys
    // als Gruppenbild eintragen, die der GET-Resolver dann brav signieren würde.
    if ('avatarUrl' in body) {
      if (body.avatarUrl !== null) {
        return NextResponse.json(
          { error: 'avatarUrl kann nur entfernt werden (null) — Upload über POST /avatar' },
          { status: 400 },
        );
      }
      updateData.avatarUrl = null;
    }

    const updated = await prisma.conversation.update({
      where: { id: conversationId },
      data: updateData,
    });

    const io = (globalThis as any).io;
    if (io) {
      io.to(`conversation:${conversationId}`).emit('group:updated', {
        conversationId, name: updated.name, description: updated.description, avatarUrl: updated.avatarUrl,
      });
    }

    return NextResponse.json({ data: updated });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Gruppe konnte nicht aktualisiert werden');
  }
}

// DELETE entfernt (Lebenszyklus-Regel 03.07.): Gruppen werden NIE explizit
// gelöscht — sie löschen sich selbst, wenn das letzte Mitglied sie verlässt
// (siehe leave/route.ts). tasks/active/group-join-v2.md Teil 3.
