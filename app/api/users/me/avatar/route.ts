import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { uploadToS3, getSignedDownloadUrl, listS3Objects } from '@/lib/upload/s3';
import sharp from 'sharp';
import { v4 as uuidv4 } from 'uuid';
import { handleRouteError } from '@/lib/route-utils';
import { emitUserUpdated } from '@/lib/user-events';

const MAX_SIZE = 10 * 1024 * 1024;

// POST: Avatar hochladen
export async function POST(request: NextRequest) {
  try {
    const auth = requireAuth(request);

    const formData = await request.formData();
    const file = formData.get('file') as File | null;

    if (!file) {
      return NextResponse.json({ error: 'Datei erforderlich' }, { status: 400 });
    }

    if (file.size > MAX_SIZE) {
      return NextResponse.json({ error: 'Datei zu groß (max 10MB)' }, { status: 413 });
    }

    if (!file.type.startsWith('image/')) {
      return NextResponse.json({ error: 'Nur Bilddateien erlaubt' }, { status: 400 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const avatarId = uuidv4();

    const processed = await sharp(buffer)
      .resize(400, 400, { fit: 'cover' })
      .webp({ quality: 80 })
      .toBuffer();

    const key = `avatars/${auth.userId}/${avatarId}.webp`;
    await uploadToS3(key, processed, 'image/webp');

    await prisma.user.update({
      where: { id: auth.userId },
      data: { avatarUrl: key },
    });

    // LIVE-Sync: alle Mit-Teilnehmer + Kontakte + eigene Geräte über den neuen Avatar
    // informieren (fire-and-forget, darf den Upload nie kippen).
    void emitUserUpdated(auth.userId, { avatarUrl: key }).catch(() => {});

    return NextResponse.json({ data: { avatarUrl: key } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Avatar-Upload fehlgeschlagen');
  }
}

// GET: Avatar URL(s) abrufen
export async function GET(request: NextRequest) {
  try {
    const auth = requireAuth(request);
    const { searchParams } = new URL(request.url);
    const userId = searchParams.get('userId') || auth.userId;
    const list = searchParams.get('list') === 'true';

    // Fremdes Avatar: Zugriff, wenn Kontakt ODER gemeinsame aktive Konversation.
    // (Gruppenmitglieder müssen die Avatare ihrer Mitglieder sehen, auch ohne
    // gegenseitige Kontakt-Beziehung — sonst zeigt die Gruppe nur Initialen.)
    if (userId !== auth.userId) {
      const isContact = await prisma.contact.findUnique({
        where: { userId_contactId: { userId: auth.userId, contactId: userId } },
      });
      let allowed = isContact != null;
      if (!allowed) {
        const shared = await prisma.conversationParticipant.findFirst({
          where: {
            userId: auth.userId,
            leftAt: null,
            conversation: {
              participants: { some: { userId, leftAt: null } },
            },
          },
          select: { conversationId: true },
        });
        allowed = shared != null;
      }
      if (!allowed) {
        return NextResponse.json({ error: 'Kein Zugriff' }, { status: 403 });
      }
    }

    // Liste aller Avatare (Galerie)
    if (list && userId === auth.userId) {
      const keys = await listS3Objects(`avatars/${auth.userId}/`);
      const urls = await Promise.all(
        keys.map(async (key) => ({
          key,
          url: await getSignedDownloadUrl(key),
        })),
      );
      return NextResponse.json({ data: urls });
    }

    // Einzelnes aktuelles Avatar
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { avatarUrl: true },
    });

    if (!user?.avatarUrl) {
      return NextResponse.json({ error: 'Kein Avatar vorhanden' }, { status: 404 });
    }

    const url = await getSignedDownloadUrl(user.avatarUrl);
    return NextResponse.json({ data: { url, expiresIn: 3600 } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Avatar-URL konnte nicht erstellt werden');
  }
}

// PATCH: Bestehendes Avatar als aktiv setzen (aus Galerie auswählen)
export async function PATCH(request: NextRequest) {
  try {
    const auth = requireAuth(request);
    const { avatarKey } = await request.json();

    if (!avatarKey || !avatarKey.startsWith(`avatars/${auth.userId}/`)) {
      return NextResponse.json({ error: 'Ungültiger Avatar-Key' }, { status: 400 });
    }

    await prisma.user.update({
      where: { id: auth.userId },
      data: { avatarUrl: avatarKey },
    });

    return NextResponse.json({ data: { avatarUrl: avatarKey } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Avatar konnte nicht gesetzt werden');
  }
}
