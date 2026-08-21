import type { NextConfig } from "next";

// Security-Header für alle Routen. API-Responses sind davon unberührt;
// frame-ancestors/X-Frame-Options schützen v.a. die Admin-HTML-Seiten gegen Clickjacking.
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  {
    // Kein 'preload' — das ist eine schwer reversible Browser-Liste. max-age 2 Jahre.
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains",
  },
  {
    key: "Content-Security-Policy",
    value: "frame-ancestors 'none'",
  },
];

const nextConfig: NextConfig = {
  // Dev-Geräte hängen via ngrok am lokalen Dev-Server — ohne diesen Eintrag
  // blockt Next 16 deren Zugriff auf Dev-Ressourcen (/_next/webpack-hmr etc.).
  // Wirkt nur im Dev-Modus, im Prod-Build ignoriert.
  allowedDevOrigins: ["localhost"],
  experimental: {
    // Next 16 puffert Request-Bodies, die durch die Middleware (proxy.ts, Matcher
    // /api/:path*) laufen, standardmäßig nur bis 10 MB. Größere Uploads (Video bis
    // 100 MB, Multi-Image) kamen dadurch ABGESCHNITTEN in /api/upload/* an →
    // "Failed to parse body as FormData". Auf den Upload-Cap aus server.js
    // (MAX_UPLOAD_BYTES = 550 MB) anheben. Die echte Größen-Enforcement bleibt
    // server.js (413, pfad-bewusst) + Traefik + Route-MAX_SIZE; das hier ist nur der
    // Next-interne Middleware-Puffer. (Key war <16.2 `middlewareClientMaxBodySize`.)
    proxyClientMaxBodySize: "550mb",
  },
  // Landingpage-i18n (specs/i18n.md §4.3, E4): reale Routen liegen unter /[lang]
  // (/de, /en, /fr). Die Bestands-URLs / und /server werden OHNE Redirect auf die
  // DE-Fassung ge-rewrited (URL bleibt sichtbar unverändert → kein SEO-/Link-Bruch).
  async rewrites() {
    return [
      { source: "/", destination: "/de" },
      { source: "/server", destination: "/de/server" },
      // Rechtstexte: DE bleibt auf den Bestands-URLs (ohne Redirect), en/fr unter /<lang>.
      { source: "/impressum", destination: "/de/impressum" },
      { source: "/datenschutz", destination: "/de/datenschutz" },
      { source: "/nutzungsbedingungen", destination: "/de/nutzungsbedingungen" },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
    ];
  },
};

export default nextConfig;
