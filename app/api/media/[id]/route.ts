import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { getSignedDownloadUrl, buildS3Key, buildVideoS3Key, buildFileS3Key } from '@/lib/upload/s3';
import { handleRouteError } from '@/lib/route-utils';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const auth = requireAuth(request);
    const { id: mediaId } = await params;
    const { searchParams } = new URL(request.url);
    const typeParam = searchParams.get('type') ?? '';
    const type = (typeParam === 'thumb' || typeParam === 'thumbs') ? 'thumb' : 'original';

    // Message finden die dieses Medium enthält
    let conversationId: string | null = null;
    let messageType: string | null = null;
    let messageCreatedAt: Date | null = null;

    // 1. Legacy: mediaUrl auf Message
    const message = await prisma.message.findFirst({
      where: { mediaUrl: mediaId },
      select: { conversationId: true, type: true, createdAt: true },
    });
    if (message) {
      conversationId = message.conversationId;
      messageType = message.type;
      messageCreatedAt = message.createdAt;
    } else {
      // 2. Multi-Image: MessageMedia
      const media = await prisma.messageMedia.findFirst({
        where: { imageId: mediaId },
        select: { message: { select: { conversationId: true, type: true, createdAt: true } } },
      });
      if (media) {
        conversationId = media.message.conversationId;
        messageType = media.message.type;
        messageCreatedAt = media.message.createdAt;
      }
    }

    if (!conversationId) {
      return NextResponse.json({ error: 'Medium nicht gefunden' }, { status: 404 });
    }

    // Zugriffsprüfung
    const participant = await prisma.conversationParticipant.findUnique({
      where: {
        conversationId_userId: {
          conversationId,
          userId: auth.userId,
        },
      },
    });

    // Nur-Lese-Archiv (Spec group-join-v2 §6): Ex-Mitglieder dürfen weiter LADEN —
    // nur die Participant-Row muss existieren (nie Mitglied → 403). FREEZE: für
    // leftAt != null nur Medien aus Nachrichten VOR dem Austritt (createdAt < leftAt);
    // spätere Medien (nach dem Verlassen entstanden) → 403.
    if (!participant) {
      return NextResponse.json({ error: 'Kein Zugriff' }, { status: 403 });
    }
    if (
      participant.leftAt != null &&
      !(messageCreatedAt != null && messageCreatedAt < participant.leftAt)
    ) {
      return NextResponse.json({ error: 'Kein Zugriff' }, { status: 403 });
    }

    // S3 Key basierend auf Medientyp
    let key: string;
    switch (messageType) {
      case 'VIDEO':
        key = buildVideoS3Key(conversationId, mediaId, type as 'original' | 'thumb');
        break;
      case 'DOCUMENT':
        // Dateien haben kein thumb-Variant — immer original.bin
        key = buildFileS3Key(conversationId, mediaId);
        break;
      default:
        key = buildS3Key(conversationId, mediaId, type as 'original' | 'thumb');
    }

    const url = await getSignedDownloadUrl(key);
    const expiresIn = parseInt(process.env.S3_SIGNED_URL_EXPIRY || '3600');

    return NextResponse.json({ data: { url, expiresIn } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Medien-URL konnte nicht erstellt werden');
  }
}
