import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

// Neue OneTimePreKeys nachliefern
export async function POST(request: NextRequest) {
  try {
    const auth = requireAuth(request);
    const { oneTimePreKeys } = await request.json();

    if (!Array.isArray(oneTimePreKeys) || oneTimePreKeys.length === 0) {
      return NextResponse.json(
        { error: 'oneTimePreKeys Array erforderlich' },
        { status: 400 },
      );
    }

    // Storage-Abuse verhindern: Anzahl pro Aufruf begrenzen.
    const MAX_PREKEYS = 200;
    if (oneTimePreKeys.length > MAX_PREKEYS) {
      return NextResponse.json(
        { error: `Maximal ${MAX_PREKEYS} Keys pro Aufruf` },
        { status: 400 },
      );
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
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Key-Nachlieferung fehlgeschlagen');
  }
}
