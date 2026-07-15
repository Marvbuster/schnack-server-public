import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

// Neue OneTimePreKeys nachliefern
export async function POST(request: NextRequest) {
  try {
    const auth = await requireAuth(request);
    const { oneTimePreKeys } = await request.json();

    if (!Array.isArray(oneTimePreKeys) || oneTimePreKeys.length === 0) {
      return apiError(request, 'KEYS_PREKEYS_REQUIRED', 400);
    }

    // Storage-Abuse verhindern: Anzahl pro Aufruf begrenzen.
    const MAX_PREKEYS = 200;
    if (oneTimePreKeys.length > MAX_PREKEYS) {
      return apiError(request, 'KEYS_TOO_MANY_PREKEYS', 400, { max: MAX_PREKEYS });
    }

    const preKeyData = oneTimePreKeys.map(
      (key: { keyId: number; publicKey: string }) => ({
        userId: auth.userId,
        keyId: key.keyId,
        publicKey: key.publicKey,
      }),
    );

    await prisma.oneTimePreKey.createMany({
      data: preKeyData,
      skipDuplicates: true,
    });

    return NextResponse.json({
      data: { stored: oneTimePreKeys.length },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return apiError(request, 'AUTH_UNAUTHORIZED', 401);
    }
    return handleRouteError(request, err, 'Key-Nachlieferung fehlgeschlagen');
  }
}
