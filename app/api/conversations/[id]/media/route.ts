import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = await requireAuth(request);
    const { id: conversationId } = await params;
    const { searchParams } = new URL(request.url);
    const before = searchParams.get('before');
    const limit = Math.min(parseInt(searchParams.get('limit') || '30'), 50);

    const participant = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: auth.userId } },
    });

    // Nur-Lese-Archiv (Spec group-join-v2 §6): Ex-Mitglieder dürfen die Mediengalerie
    // weiter LESEN — nur die Participant-Row muss existieren (nie Mitglied → 403).
    if (!participant) {
      return apiError(request, 'CONV_FORBIDDEN', 403);
    }

    // FREEZE (Spec group-join-v2 §6): Ex-Mitglieder (leftAt != null) sehen NUR Medien
    // aus der Historie VOR ihrem Austritt (createdAt < leftAt), gemergt mit dem
    // before-Cursor (beide Obergrenzen gelten → die frühere gewinnt).
    const upperBounds: number[] = [];
    if (before) upperBounds.push(new Date(before).getTime());
    if (participant.leftAt != null) upperBounds.push((participant.leftAt as Date).getTime());
    const createdAtFilter =
      upperBounds.length > 0 ? { lt: new Date(Math.min(...upperBounds)) } : undefined;

    const messages = await prisma.message.findMany({
      where: {
        conversationId,
        type: { in: ['IMAGE', 'VIDEO'] },
        mediaUrl: { not: null },
        ...(createdAtFilter ? { createdAt: createdAtFilter } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: limit + 1,
      select: {
        id: true,
        senderId: true,
        mediaUrl: true,
        mediaWidth: true,
        mediaHeight: true,
        createdAt: true,
      },
    });

    const hasMore = messages.length > limit;
    const data = hasMore ? messages.slice(0, limit) : messages;

    return NextResponse.json({
      data,
      pagination: {
        hasMore,
        nextCursor: hasMore ? data[data.length - 1].createdAt.toISOString() : null,
      },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return apiError(request, 'AUTH_UNAUTHORIZED', 401);
    }
    return handleRouteError(request, err, 'Medien konnten nicht geladen werden');
  }
}
