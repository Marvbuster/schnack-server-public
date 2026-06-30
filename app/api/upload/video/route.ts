import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { uploadToS3, buildVideoS3Key } from '@/lib/upload/s3';
import { v4 as uuidv4 } from 'uuid';
import { handleRouteError } from '@/lib/route-utils';

const MAX_SIZE = parseInt(process.env.MAX_VIDEO_SIZE || '104857600'); // 100MB
const MAX_DURATION = 180; // 3 Minuten

export async function POST(request: NextRequest) {
  try {
    const auth = requireAuth(request);

    const formData = await request.formData();
    const file = formData.get('file') as File | null;
    const thumbnail = formData.get('thumbnail') as File | null;
    const conversationId = formData.get('conversationId') as string | null;
    const duration = parseInt(formData.get('duration') as string || '0');
    const width = parseInt(formData.get('width') as string || '0');
    const height = parseInt(formData.get('height') as string || '0');

    if (!file || !conversationId) {
      return NextResponse.json({ error: 'file und conversationId erforderlich' }, { status: 400 });
    }

    // Membership prüfen
    const participant = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: auth.userId } },
    });
    if (!participant || participant.leftAt) {
      return NextResponse.json({ error: 'Kein Zugriff' }, { status: 403 });
    }

    if (file.size > MAX_SIZE) {
      return NextResponse.json(
        { error: `Video zu groß (max ${Math.round(MAX_SIZE / 1024 / 1024)}MB)` },
        { status: 413 },
      );
    }

    if (!file.type.startsWith('video/')) {
      return NextResponse.json({ error: 'Nur Videodateien erlaubt' }, { status: 400 });
    }

    if (duration > MAX_DURATION) {
      return NextResponse.json(
        { error: `Video zu lang (max ${MAX_DURATION / 60} Minuten)` },
        { status: 400 },
      );
    }

    const videoId = uuidv4();
    const videoBuffer = Buffer.from(await file.arrayBuffer());

    // Video + Thumbnail parallel zu S3 hochladen
    const uploads: Promise<void>[] = [
      uploadToS3(buildVideoS3Key(conversationId, videoId, 'original'), videoBuffer, file.type),
    ];

    if (thumbnail && thumbnail.type.startsWith('image/')) {
      const thumbBuffer = Buffer.from(await thumbnail.arrayBuffer());
      uploads.push(
        uploadToS3(buildVideoS3Key(conversationId, videoId, 'thumb'), thumbBuffer, thumbnail.type),
      );
    }

    await Promise.all(uploads);

    return NextResponse.json({
      data: {
        videoId,
        width,
        height,
        duration,
        size: file.size,
        mimeType: file.type,
      },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Video-Upload fehlgeschlagen');
  }
}
