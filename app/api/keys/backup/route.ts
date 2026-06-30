import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

// POST: Verschlüsselten Identity Key hochladen
export async function POST(request: NextRequest) {
  try {
    const auth = requireAuth(request);
    const { encryptedKey, salt } = await request.json();

    if (!encryptedKey || !salt) {
      return NextResponse.json(
        { error: 'encryptedKey und salt erforderlich' },
        { status: 400 },
      );
    }

    await prisma.keyBackup.upsert({
      where: { userId: auth.userId },
      update: { encryptedKey, salt },
      create: { userId: auth.userId, encryptedKey, salt },
    });

    return NextResponse.json({ data: { success: true } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Backup fehlgeschlagen');
  }
}

// GET: Verschlüsselten Identity Key abrufen
export async function GET(request: NextRequest) {
  try {
    const auth = requireAuth(request);

    const backup = await prisma.keyBackup.findUnique({
      where: { userId: auth.userId },
    });

    if (!backup) {
      return NextResponse.json({ error: 'Kein Backup vorhanden' }, { status: 404 });
    }

    return NextResponse.json({
      data: {
        encryptedKey: backup.encryptedKey,
        salt: backup.salt,
      },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Backup konnte nicht geladen werden');
  }
}
