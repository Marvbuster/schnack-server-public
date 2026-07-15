import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { processImageUpload, type ImageUploadResult } from '@/lib/upload/image';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

const MAX_SIZE = parseInt(process.env.MAX_FILE_SIZE || '52428800');
const MAX_FILES = 10;

export async function POST(request: NextRequest) {
  try {
    const auth = await requireAuth(request);

    const formData = await request.formData();
    const conversationId = formData.get('conversationId') as string | null;

    if (!conversationId) {
      return apiError(request, 'MEDIA_CONVERSATION_ID_REQUIRED', 400);
    }

    // Membership prüfen
    const participant = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: auth.userId } },
    });
    if (!participant || participant.leftAt) {
      return apiError(request, 'MEDIA_ACCESS_DENIED', 403);
    }

    // Thumbnail (optional, für E2E verschlüsselte Uploads)
    const thumbnailFile = formData.get('thumbnail') as File | null;
    const thumbnailBuffer = thumbnailFile ? Buffer.from(await thumbnailFile.arrayBuffer()) : undefined;
    const width = parseInt(formData.get('width') as string || '0') || undefined;
    const height = parseInt(formData.get('height') as string || '0') || undefined;

    // Alle file Fields sammeln
    const files: File[] = [];
    for (const [key, value] of formData.entries()) {
      if (key === 'file' && value instanceof File) {
        files.push(value);
      }
    }

    if (files.length === 0) {
      return apiError(request, 'MEDIA_NO_FILES', 400);
    }

    if (files.length > MAX_FILES) {
      return apiError(request, 'MEDIA_TOO_MANY_FILES', 400, { max: MAX_FILES });
    }

    // Größen-Validierung (kein MIME-Check für E2E encrypted Blobs)
    for (const file of files) {
      if (file.size > MAX_SIZE) {
        return apiError(request, 'MEDIA_FILE_TOO_LARGE', 413, {
          max: Math.round(MAX_SIZE / 1024 / 1024),
        });
      }
    }

    // Parallel verarbeiten
    const results: ImageUploadResult[] = await Promise.all(
      files.map(async (file) => {
        const buffer = Buffer.from(await file.arrayBuffer());
        return processImageUpload(buffer, conversationId, thumbnailBuffer, { width, height });
      }),
    );

    if (results.length === 1) {
      return NextResponse.json({ data: results[0] });
    }
    return NextResponse.json({ data: results });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return apiError(request, 'AUTH_UNAUTHORIZED', 401);
    }
    return handleRouteError(request, err, 'Bild-Upload fehlgeschlagen');
  }
}
