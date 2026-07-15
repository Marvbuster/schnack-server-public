import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { apiError } from '@/lib/i18n';

// Fetch PreKeyBundle eines Users (reiner Profil-/Key-Lookup).
//
// WICHTIG (Spec §3.2, fixt C6): Dieser Endpoint konsumiert KEINEN OneTimePreKey
// mehr. Er ist idempotent. OTP-Konsum passiert ausschließlich im dedizierten
// POST /api/keys/bundle/[userId]/claim. Legacy-Bundles (identitySigningKey == "")
// werden unverändert geliefert.
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ userId: string }> },
) {
  try {
    await requireAuth(request);
    const { userId } = await params;

    const bundle = await prisma.preKeyBundle.findUnique({
      where: { userId },
    });

    if (!bundle) {
      return apiError(request, 'KEYS_BUNDLE_NOT_FOUND', 404);
    }

    return NextResponse.json({
      data: {
        userId: bundle.userId,
        identityKey: bundle.identityKey,
        identitySigningKey: bundle.identitySigningKey,
        signedPreKey: bundle.signedPreKey,
        signedPreKeyId: bundle.signedPreKeyId,
        signedPreKeySig: bundle.signedPreKeySig,
      },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return apiError(request, 'AUTH_UNAUTHORIZED', 401);
    }
    return handleRouteError(request, err, 'Key-Bundle-Abruf fehlgeschlagen');
  }
}
