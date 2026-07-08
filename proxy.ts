import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { MIN_CLIENT_VERSION } from '@/lib/version';

// Web-Messenger-CORS (QR-Login SPA), env-getrieben (specs/web-messenger-qr-login.md §4.4).
// KEINE Wildcard, KEINE hartkodierten Origins. Leer/unset ⇒ kein REST-CORS (heutiges
// Verhalten für native Clients bleibt unberührt; sie senden keinen Origin-Header).
const WEB_APP_ORIGINS = (process.env.WEB_APP_ORIGINS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const webAppOriginSet = new Set(WEB_APP_ORIGINS);

// Nur für exakt gelistete Origins gibt es ACAO. KEIN Allow-Credentials (Bearer-Token,
// keine Cookies). Rückgabe null ⇒ Origin nicht erlaubt (oder gar nicht gesetzt).
function allowedOrigin(request: NextRequest): string | null {
  const origin = request.headers.get('Origin');
  return origin && webAppOriginSet.has(origin) ? origin : null;
}

function semverCompare(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  // `i < 3 -> i <= 3` reads a 4th version segment. semverCompare is only reachable via
  // proxy() comparing X-API-Version against MIN_CLIENT_VERSION ('0.9.0'). For the 4th
  // segment to flip proxy's 426/next decision, the client would need segment[3] < min
  // segment[3] = (undefined||0) = 0 — impossible (client segment[3] = num||0 >= 0). So
  // the only observable output (426 vs next) is identical. Equivalent via the public API.
  // Stryker disable next-line EqualityOperator: 4th semver segment cannot flip proxy's 426/next decision (min seg[3]=0, client seg[3]>=0)
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
  }
  return 0;
}

// Basis-Antwort für /api/*: Health/Config immer durch, sonst 426 bei zu altem Client,
// sonst durchlassen. CORS-Header werden vom Aufrufer ergänzt.
function apiResponse(request: NextRequest, pathname: string): NextResponse {
  // Health + Config immer erreichbar (für Version-Discovery)
  if (pathname === '/api/health' || pathname === '/api/config') {
    return NextResponse.next();
  }

  const clientVersion = request.headers.get('X-API-Version');

  // Phase 1: Ohne Header durchlassen (für curl/Tests)
  if (clientVersion && semverCompare(clientVersion, MIN_CLIENT_VERSION) < 0) {
    return NextResponse.json(
      {
        error: 'Client-Version zu alt. Bitte App updaten.',
        minVersion: MIN_CLIENT_VERSION,
        code: 'CLIENT_OUTDATED',
      },
      { status: 426 }
    );
  }

  return NextResponse.next();
}

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // --- API Version Check + CORS ---
  if (pathname.startsWith('/api/')) {
    const corsOrigin = allowedOrigin(request);

    // CORS-Preflight VOR dem 426-Gate beantworten — Preflights tragen KEINE
    // Custom-Header (X-API-Version), sonst würde ein erlaubter Web-Origin am
    // Versions-Gate hängenbleiben.
    if (request.method === 'OPTIONS' && corsOrigin) {
      return new NextResponse(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Origin': corsOrigin,
          'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-API-Version, X-Channel-Secret',
          'Access-Control-Max-Age': '86400',
          Vary: 'Origin',
        },
      });
    }

    const response = apiResponse(request, pathname);

    // ACAO auf die Antwort setzen — auch auf die 426-Antwort des Gates, sonst
    // sieht der Browser einen opaken Netzwerkfehler.
    if (corsOrigin) {
      response.headers.set('Access-Control-Allow-Origin', corsOrigin);
      response.headers.set('Vary', 'Origin');
    }
    return response;
  }

  // --- Admin Auth ---
  if (pathname.startsWith('/admin-login')) {
    return NextResponse.next();
  }

  // Alle /admin Routen: Cookie prüfen
  const session = request.cookies.get('admin_session');
  if (!session?.value) {
    return NextResponse.redirect(new URL('/admin-login', request.url));
  }

  return NextResponse.next();
}

// `config.matcher` is static Next.js middleware metadata — the framework reads it at
// build/route time to decide WHICH requests invoke the middleware. It is never consumed
// by any runtime code path inside this module, so no unit test of proxy() can observe a
// change to the object, the array, or the individual matcher strings. Equivalent (and
// not unit-testable; it would require a full Next.js routing integration test).
// Stryker disable next-line ObjectLiteral,ArrayDeclaration,StringLiteral: Next.js build-time route metadata, not consumed by runtime code (not unit-observable)
export const config = {
  matcher: ['/api/:path*', '/admin/:path*', '/admin-login'],
};
