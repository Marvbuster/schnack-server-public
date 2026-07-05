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
