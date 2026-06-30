import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { logger } from '@/lib/logger';
import { handleRouteError } from '@/lib/route-utils';

// Upload eigener PreKeyBundle + OneTimePreKeys
export async function POST(request: NextRequest) {
  try {
    const auth = requireAuth(request);
    const {
      identityKey,
      identitySigningKey,
      signedPreKey,
      signedPreKeyId,
      signedPreKeySig,
      oneTimePreKeys,
    } = await request.json();

    if (!identityKey || !signedPreKey || signedPreKeyId == null || !signedPreKeySig) {
      return NextResponse.json(
        { error: 'Alle Key-Bundle-Felder sind erforderlich' },
        { status: 400 },
      );
    }

    // identitySigningKey ist optional für Abwärtskompat: Legacy-Clients senden es nicht.
    // Default "" markiert ein Pre-X3DH-Bundle (siehe Spec §7.2/§7.3).
    const signingKey = typeof identitySigningKey === 'string' ? identitySigningKey : '';

    // Prüfen ob Key sich ändert (wichtig für E2E Debugging)
    const existing = await prisma.preKeyBundle.findUnique({ where: { userId: auth.userId } });
    if (existing && existing.identityKey !== identityKey) {
      logger.crypto(`KEY CHANGED: ${logger.userName(auth.userId)}`, {
        old: existing.identityKey.slice(0, 12) + '...',
        new: identityKey.slice(0, 12) + '...',
      });
    } else if (!existing) {
      logger.crypto(`Key upload (new): ${logger.userName(auth.userId)}`, { key: identityKey.slice(0, 12) + '...' });
    }

    // Upsert PreKeyBundle
    await prisma.preKeyBundle.upsert({
      where: { userId: auth.userId },
      update: {
        identityKey,
        identitySigningKey: signingKey,
        signedPreKey,
        signedPreKeyId,
        signedPreKeySig,
      },
      create: {
        userId: auth.userId,
        identityKey,
        identitySigningKey: signingKey,
        signedPreKey,
        signedPreKeyId,
        signedPreKeySig,
      },
    });

    // Store OneTimePreKeys if provided.
    //
    // Eine NICHT-leere OTP-Batch wird vom Client NUR bei der (Neu-)Einrichtung eines Geräts
    // hochgeladen (Erst-Setup oder nach Reinstall/Daten-Löschen; inkrementelles Nachfüllen läuft
    // über /api/keys/replenish). Bei einer Neu-Registrierung erzeugt der Client wieder OTP-Key-IDs
    // ab 1 — mit NEUEN privaten Schlüsseln. Mit `createMany({ skipDuplicates: true })` würden die
    // alten (userId, keyId)-Zeilen bestehen bleiben und die NEUEN übersprungen → der Server lieferte
    // beim Claim einen veralteten OTP-Public, für den das neu installierte Gerät keinen passenden
    // privaten Schlüssel mehr hat → 4-DH (DH4) divergiert → X3DH BAD_DECRYPT für ALLE Peers.
    // Deshalb: bei einer vollen Batch die bestehenden OTPs des Users ZUERST verwerfen und dann die
    // frischen schreiben (vollständiger Bundle-Replace, analog zum PreKeyBundle-Upsert oben).
    if (Array.isArray(oneTimePreKeys) && oneTimePreKeys.length > 0) {
      const preKeyData = oneTimePreKeys.map(
        (key: { keyId: number; publicKey: string }) => ({
          userId: auth.userId,
          keyId: key.keyId,
          publicKey: key.publicKey,
        }),
      );

      await prisma.oneTimePreKey.deleteMany({ where: { userId: auth.userId } });
      await prisma.oneTimePreKey.createMany({ data: preKeyData });
    }

    return NextResponse.json({
      data: { success: true, oneTimePreKeysStored: oneTimePreKeys?.length ?? 0 },
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    return handleRouteError(err, 'Key-Bundle-Upload fehlgeschlagen');
  }
}
