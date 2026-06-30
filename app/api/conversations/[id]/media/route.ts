import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: conversationId } = await params;
    const { searchParams } = new URL(request.url);
    const before = searchParams.get('before');
    const limit = Math.min(parseInt(searchParams.get('limit') || '30'), 50);

    const participant = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: auth.userId } },
    });

    if (!participant || participant.leftAt) {
      return NextResponse.json({ error: 'Kein Zugriff' }, { status: 403 });
    }

    const messages = await prisma.message.findMany({
      where: {
        conversationId,
        type: { in: ['IMAGE', 'VIDEO'] },
        mediaUrl: { not: null },
        ...(before ? { createdAt: { lt: new Date(before) } } : {}),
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
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Medien konnten nicht geladen werden');
  }
}
