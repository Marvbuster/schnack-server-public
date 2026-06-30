import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { uploadToS3, buildFileS3Key } from '@/lib/upload/s3';
import { v4 as uuidv4 } from 'uuid';
import { handleRouteError } from '@/lib/route-utils';

const MAX_SIZE = parseInt(process.env.MAX_FILE_SIZE || '52428800'); // 50MB

export async function POST(request: NextRequest) {
  try {
    const auth = requireAuth(request);

    const formData = await request.formData();
    const file = formData.get('file') as File | null;
    const conversationId = formData.get('conversationId') as string | null;
    const fileName = formData.get('fileName') as string | null;
    const mimeType = formData.get('mimeType') as string | null;
    const size = parseInt(formData.get('size') as string || '0');

    if (!file || !conversationId || !fileName || !mimeType) {
      return NextResponse.json(
        { error: 'file, conversationId, fileName und mimeType erforderlich' },
        { status: 400 },
      );
    }

    // Membership prüfen
    const participant = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: auth.userId } },
    });
    if (!participant || participant.leftAt) {
      return NextResponse.json({ error: 'Kein Zugriff' }, { status: 403 });
    }

    // Kein MIME-Check (E2E-Blob ist opak). Nur Größen-Limit.
    if (file.size > MAX_SIZE) {
      return NextResponse.json(
        { error: `Datei zu groß (max ${Math.round(MAX_SIZE / 1024 / 1024)}MB)` },
        { status: 413 },
      );
    }

    const fileId = uuidv4();
    const buffer = Buffer.from(await file.arrayBuffer());

    await uploadToS3(buildFileS3Key(conversationId, fileId), buffer, 'application/octet-stream');

    return NextResponse.json({ data: { fileId, fileName, mimeType, size } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Datei-Upload fehlgeschlagen');
  }
}
