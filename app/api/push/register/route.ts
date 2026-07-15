import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAuth } from '@/lib/auth';
import { handleRouteError } from '@/lib/route-utils';
import { apiError, isSupportedLocale } from '@/lib/i18n';

// POST: Register push token
//
// EXEMPLARISCH auf den Error-Code-Contract umgestellt (specs/i18n.md §3.2/§4,
// specs/api-error-codes.md, Entscheidung E3): Fehler-Responses tragen jetzt einen
// stabilen `code` + lokalisierten `error`-Fallback via apiError().
export async function POST(request: NextRequest) {
  try {
    const auth = await requireAuth(request);
    const { token, platform, locale, voipToken } = await request.json();

    if (!token || !platform) {
      return apiError(request, 'PUSH_INVALID_REQUEST', 400);
    }

    if (!['ios', 'android'].includes(platform)) {
      return apiError(request, 'PUSH_INVALID_PLATFORM', 400);
    }

    // Geräte-Locale (specs/i18n.md G8/§3.3, E9): optional. Nur unterstützte Werte
    // (de|en|fr) speichern — Altclients ohne Feld oder unbekannte Locales werden
    // als `null` abgelegt und beim Push-Rendern auf DE zurückgefallen.
    const pushLocale = isSupportedLocale(locale) ? locale : null;

    // VoIP-Token (specs/video-calls.md §14.1, NUR iOS/PushKit): additiv-optional.
    // Vorhanden + nicht-leer → setzen; abwesend/leer → voipPushToken UNVERÄNDERT
    // lassen (Altclients/Android/Web dürfen den gespeicherten iOS-VoIP-Token
    // nicht wegwischen); platform "android" → ignorieren.
    const data: {
      pushToken: string;
      pushPlatform: string;
      pushLocale: string | null;
      voipPushToken?: string;
    } = { pushToken: token, pushPlatform: platform, pushLocale };
    if (platform === 'ios' && typeof voipToken === 'string' && voipToken.length > 0) {
      data.voipPushToken = voipToken;
    }

    await prisma.user.update({
      where: { id: auth.userId },
      data,
    });

    return NextResponse.json({ data: { success: true } });
  } catch (err) {
    if (err instanceof Error && err.message === 'Unauthorized') {
      return apiError(request, 'AUTH_UNAUTHORIZED', 401);
    }
    return handleRouteError(request, err, 'Push-Token-Registrierung fehlgeschlagen');
  }
}

// DELETE: Unregister push token
export async function DELETE(request: NextRequest) {
  try {
    const auth = await requireAuth(request);

    await prisma.user.update({
      where: { id: auth.userId },
      // Unregister nullt AUCH den VoIP-Token (specs/video-calls.md §14.1) —
      // sonst würde ein abgemeldetes iOS-Gerät weiter VoIP-Pushes bekommen.
      data: { pushToken: null, pushPlatform: null, voipPushToken: null },
    });

    return NextResponse.json({ data: { success: true } });
  } catch {
    return apiError(request, 'AUTH_UNAUTHORIZED', 401);
  }
}
