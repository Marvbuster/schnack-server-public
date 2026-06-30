import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';

// Claim PreKey Bundle (Handshake-Initiation) — Spec §3.3.
//
// Die EINZIGE Stelle, die einen OneTimePreKey konsumiert. Aufrufen genau einmal,
// wenn der Initiator erstmals eine X3DH-Session zum Ziel-User aufbaut.
// Atomar FIFO (ältester unbenutzter OTP) markieren + zurückgeben.
// Pool leer ⇒ oneTimePreKey: null (3-DH-Fallback ohne DH4).
//
// Auth required; Tenant-Scope (OTP wird nur für den angefragten userId konsumiert).
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  try {
    requireAuth(request);
    const { userId } = await params;

    const bundle = await prisma.preKeyBundle.findUnique({
      where: { userId },
    });

    if (!bundle) {
      return NextResponse.json(
        { error: 'Kein Key-Bundle für diesen Nutzer vorhanden' },
        { status: 404 },
      );
    }

    // Atomarer FIFO-Konsum: ältesten unbenutzten OTP suchen, dann via
    // updateMany(where: {id, isUsed:false}) markieren. Der zusätzliche
    // isUsed:false-Filter im Update schützt gegen ein Race zweier paralleler
    // Claims auf denselben OTP — nur einer trifft count===1.
    let claimed: { keyId: number; publicKey: string } | null = null;

    const candidate = await prisma.oneTimePreKey.findFirst({
      where: { userId, isUsed: false },
      orderBy: { createdAt: 'asc' },
    });

    if (candidate) {
      const res = await prisma.oneTimePreKey.updateMany({
        where: { id: candidate.id, isUsed: false },
        data: { isUsed: true },
      });
      if (res.count === 1) {
        claimed = { keyId: candidate.keyId, publicKey: candidate.publicKey };
      } else {
        // Verlorenes Race: ein anderer Claim hat diesen OTP bereits verbrannt.
        // Einmaliger Retry auf den nächsten unbenutzten OTP.
        const next = await prisma.oneTimePreKey.findFirst({
          where: { userId, isUsed: false },
          orderBy: { createdAt: 'asc' },
        });
        if (next) {
          const res2 = await prisma.oneTimePreKey.updateMany({
            where: { id: next.id, isUsed: false },
            data: { isUsed: true },
          });
          if (res2.count === 1) {
            claimed = { keyId: next.keyId, publicKey: next.publicKey };
          }
        }
      }
    }

    return NextResponse.json({
      data: {
        userId: bundle.userId,
        identityKey: bundle.identityKey,
        identitySigningKey: bundle.identitySigningKey,
        signedPreKey: bundle.signedPreKey,
        signedPreKeyId: bundle.signedPreKeyId,
        signedPreKeySig: bundle.signedPreKeySig,
        oneTimePreKey: claimed,
      },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Key-Bundle-Claim fehlgeschlagen');
  }
}
