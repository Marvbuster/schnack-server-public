import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { maskPresence } from '@/lib/privacy';
import { apiError } from '@/lib/i18n';

// Direkt-Add ENTFERNT (Spec group-join-v2 §0/§2 — wie zuvor die „Gruppe löschen"-Route):
// Mitgliedschaft entsteht NUR durch Zustimmung. Das Hinzufügen läuft jetzt über
// POST /api/conversations/[id]/invites (Einladung) → POST /api/invites/[id]/accept.
// GET (Mitglieder auflisten) bleibt.

// GET: List members with roles
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await requireAuth(request);
    const { id: conversationId } = await params;

    // Nur-Lese-Archiv (Spec group-join-v2 §6): Ex-Mitglieder dürfen die Mitgliederliste
    // weiter LESEN — nur die Participant-Row muss existieren (nie Mitglied → 403).
    const participant = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: auth.userId } },
    });

    if (!participant) {
      return apiError(request, 'CONV_FORBIDDEN', 403);
    }

    // SNAPSHOT-NÄHERUNG (Spec group-join-v2 §6): Ein Ex-Mitglied sieht nur Teilnehmer,
    // die vor SEINEM Austritt beigetreten sind (joinedAt < leftAt-des-Anfragers). Echte
    // historische Snapshots gibt es nicht — spätere Beitritte bleiben unsichtbar
    // (bewusste, dokumentierte Näherung).
    const members = await prisma.conversationParticipant.findMany({
      where: {
        conversationId,
        leftAt: null,
        ...(participant.leftAt != null ? { joinedAt: { lt: participant.leftAt } } : {}),
      },
      include: {
        user: {
          select: {
            id: true, name: true, email: true, avatarUrl: true, isOnline: true, lastSeen: true, statusText: true,
            settings: { select: { showOnlineStatus: true, showLastSeen: true } },
          },
        },
      },
      orderBy: { role: 'asc' }, // ADMIN first
    });

    const data = members.map((m) => {
      const u = maskPresence(m.user);
      return {
        id: u.id,
        name: u.name,
        email: u.email,
        avatarUrl: u.avatarUrl,
        isOnline: u.isOnline,
        statusText: u.statusText,
        role: m.role,
        joinedAt: m.joinedAt,
      };
    });

    return NextResponse.json({ data });
  } catch {
    return apiError(request, 'AUTH_UNAUTHORIZED', 401);
  }
}
