import { NextResponse } from 'next/server';

/**
 * Registrierung ist Invite-only (Ansatz A — siehe specs/registration-invite-only.md).
 *
 * Die offene Selbst-Registrierung ist deaktiviert: der EINZIGE Weg ein Konto anzulegen
 * ist der Web-Invite-Flow (GET/POST /api/invite/[code]). Diese Route bleibt als Datei
 * bestehen und antwortet konsistent mit 403 — VOR jeder Verarbeitung. Es wird KEIN User
 * angelegt, KEIN Token ausgegeben und der Request-Body wird nicht einmal gelesen.
 *
 * Alte Clients mit offener Register-Erwartung bekommen so ein sauberes 403 statt eines
 * Crashes; der Login-Pfad bleibt unverändert abwärtskompatibel.
 */
export async function POST() {
  return NextResponse.json(
    { error: 'Registrierung nur per Einladung', code: 'INVITE_ONLY' },
    { status: 403 },
  );
}
