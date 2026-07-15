import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

// POST: Verschlüsselten Identity Key hochladen
export async function POST(request: NextRequest) {
  try {
    const auth = await requireAuth(request);
    const { encryptedKey, salt } = await request.json();

    if (!encryptedKey || !salt) {
      return apiError(request, 'KEYS_BACKUP_INCOMPLETE', 400);
    }

    await prisma.keyBackup.upsert({
      where: { userId: auth.userId },
      update: { encryptedKey, salt },
      create: { userId: auth.userId, encryptedKey, salt },
    });

    return NextResponse.json({ data: { success: true } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return apiError(request, 'AUTH_UNAUTHORIZED', 401);
    }
    return handleRouteError(request, err, 'Backup fehlgeschlagen');
  }
}

// GET: Verschlüsselten Identity Key abrufen
export async function GET(request: NextRequest) {
  try {
    const auth = await requireAuth(request);

    const backup = await prisma.keyBackup.findUnique({
      where: { userId: auth.userId },
    });

    if (!backup) {
      return apiError(request, 'KEYS_BACKUP_NOT_FOUND', 404);
    }

    return NextResponse.json({
      data: {
        encryptedKey: backup.encryptedKey,
        salt: backup.salt,
      },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return apiError(request, 'AUTH_UNAUTHORIZED', 401);
    }
    return handleRouteError(request, err, 'Backup konnte nicht geladen werden');
  }
}
