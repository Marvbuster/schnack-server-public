import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { processImageUpload, type ImageUploadResult } from '@/lib/upload/image';
import { handleRouteError } from '@/lib/route-utils';

const MAX_SIZE = parseInt(process.env.MAX_FILE_SIZE || '52428800');
const MAX_FILES = 10;

export async function POST(request: NextRequest) {
  try {
    const auth = requireAuth(request);

    const formData = await request.formData();
    const conversationId = formData.get('conversationId') as string | null;

    if (!conversationId) {
      return NextResponse.json({ error: 'conversationId erforderlich' }, { status: 400 });
    }

    // Membership prüfen
    const participant = await prisma.conversationParticipant.findUnique({
      where: { conversationId_userId: { conversationId, userId: auth.userId } },
    });
    if (!participant || participant.leftAt) {
      return NextResponse.json({ error: 'Kein Zugriff' }, { status: 403 });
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
      return NextResponse.json({ error: 'Mindestens eine Datei erforderlich' }, { status: 400 });
    }

    if (files.length > MAX_FILES) {
      return NextResponse.json({ error: `Maximal ${MAX_FILES} Dateien` }, { status: 400 });
    }

    // Größen-Validierung (kein MIME-Check für E2E encrypted Blobs)
    for (const file of files) {
      if (file.size > MAX_SIZE) {
        return NextResponse.json(
          { error: `Datei zu groß (max ${Math.round(MAX_SIZE / 1024 / 1024)}MB)` },
          { status: 413 },
        );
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
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Bild-Upload fehlgeschlagen');
  }
}
