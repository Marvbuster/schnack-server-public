import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { uploadToS3, buildFileS3Key } from '@/lib/upload/s3';
import { v4 as uuidv4 } from 'uuid';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

const MAX_SIZE = parseInt(process.env.MAX_FILE_SIZE || '52428800'); // 50MB

export async function POST(request: NextRequest) {
  try {
    const auth = await requireAuth(request);

    const formData = await request.formData();
    const file = formData.get('file') as File | null;
    const conversationId = formData.get('conversationId') as string | null;
    const fileName = formData.get('fileName') as string | null;
    const mimeType = formData.get('mimeType') as string | null;
    const size = parseInt(formData.get('size') as string || '0');

    if (!file || !conversationId || !fileName || !mimeType) {
      return apiError(request, 'MEDIA_FILE_INVALID_REQUEST', 400);
    }

    // Membership prüfen
    const participant = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: auth.userId } },
    });
    if (!participant || participant.leftAt) {
      return apiError(request, 'MEDIA_ACCESS_DENIED', 403);
    }

    // Kein MIME-Check (E2E-Blob ist opak). Nur Größen-Limit.
    if (file.size > MAX_SIZE) {
      return apiError(request, 'MEDIA_FILE_TOO_LARGE', 413, {
        max: Math.round(MAX_SIZE / 1024 / 1024),
      });
    }

    const fileId = uuidv4();
    const buffer = Buffer.from(await file.arrayBuffer());

    await uploadToS3(buildFileS3Key(conversationId, fileId), buffer, 'application/octet-stream');

    return NextResponse.json({ data: { fileId, fileName, mimeType, size } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return apiError(request, 'AUTH_UNAUTHORIZED', 401);
    }
    return handleRouteError(request, err, 'Datei-Upload fehlgeschlagen');
  }
}
