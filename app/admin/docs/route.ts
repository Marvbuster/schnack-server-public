import { NextRequest, NextResponse } from 'next/server';
import { requireAdminApi } from '@/lib/admin-auth';

// Swagger-UI-Seite (nur Admin-Session). Standalone-HTML statt React-Page:
// Swagger-UI bringt eigenes CSS/JS mit und braucht weder AdminShell noch
// RSC-Hydration. Die Middleware (proxy.ts, Matcher /admin/:path*) leitet ohne
// Cookie bereits auf /admin-login um; hier wird zusätzlich die SIGNATUR des
// Cookies geprüft (Middleware testet nur Anwesenheit) und bei ungültiger
// Session ebenfalls umgeleitet — Browser-Kontext, darum Redirect statt 401.
// Spec + Assets kommen von den Cookie-gegateten Routen unter /api/admin/docs.
export async function GET(request: NextRequest) {
  try {
    requireAdminApi(request);
  } catch {
    return NextResponse.redirect(new URL('/admin-login', request.url));
  }

  const html = `<!doctype html>
<html lang="de">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Schnack Admin – API-Doku</title>
  <link rel="stylesheet" href="/api/admin/docs/assets/swagger-ui.css" />
  <style>
    body { margin: 0; background: #fafafa; }
    .topbar {
      display: flex; align-items: center; gap: 16px;
      background: #0a0a0a; color: #fff; padding: 10px 20px;
      font-family: ui-sans-serif, system-ui, sans-serif; font-size: 14px;
    }
    .topbar a { color: #60a5fa; text-decoration: none; }
    .topbar a:hover { text-decoration: underline; }
    .topbar strong { font-weight: 700; letter-spacing: -0.01em; }
  </style>
</head>
<body>
  <div class="topbar">
    <a href="/admin">&larr; Admin</a>
    <strong>Schnack API-Doku</strong>
  </div>
  <div id="swagger-ui"></div>
  <script src="/api/admin/docs/assets/swagger-ui-bundle.js"></script>
  <script>
    window.ui = SwaggerUIBundle({
      url: '/api/admin/docs/spec',
      dom_id: '#swagger-ui',
      deepLinking: true,
      docExpansion: 'none',
      defaultModelsExpandDepth: 0,
      validatorUrl: null,
      presets: [SwaggerUIBundle.presets.apis],
    });
  </script>
</body>
</html>`;

  return new NextResponse(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}
