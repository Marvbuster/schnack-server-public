import { NextRequest, NextResponse } from 'next/server';
import { getAuthFromRequest } from '@/lib/auth';
import { readTurnEnv, buildIceServersResponse } from '@/lib/turn';
import { handleRouteError } from '@/lib/route-utils';

/**
 * GET /api/calls/ice-servers — STUN/TURN(S)-URLs + kurzlebige HMAC-Credentials
 * für 1:1-WebRTC-Calls (specs/video-calls.md §4).
 *
 * - Auth: Bearer-JWT wie alle anderen Endpoints (läuft zusätzlich durchs
 *   proxy.ts-Versions-Gate).
 * - Credentials: coturn `use-auth-secret` (username `<expiry>:<userId>`,
 *   credential = Base64-HMAC-SHA1) — Berechnung in lib/turn.ts.
 * - 503 wenn TURN_SECRET/TURN_HOST fehlen (Self-Host ohne coturn): Clients
 *   behandeln das als "Feature nicht verfügbar" (Call-UI ausblenden).
 * - Fehler-Bodies sind im Contract EXAKT festgeschrieben (§4.1) — bewusst
 *   kein apiError()-Code-Envelope hier.
 */
export async function GET(request: NextRequest) {
  try {
    const auth = await getAuthFromRequest(request);
    if (!auth) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    // ENV zur Request-Zeit lesen (nicht Modul-Load): testbar + Self-Hoster
    // können TURN nachrüsten, ohne dass ein alter 503-Zustand einfriert.
    const cfg = readTurnEnv();
    if (!cfg) {
      return NextResponse.json(
        { error: 'Anrufe sind auf diesem Server nicht konfiguriert' },
        { status: 503 },
      );
    }

    return NextResponse.json({ data: buildIceServersResponse(auth.userId, cfg) });
  } catch (err) {
    return handleRouteError(request, err, 'ICE-Server-Konfiguration fehlgeschlagen');
  }
}
