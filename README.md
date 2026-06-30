# Schnack Server

Backend für **Schnack** — einen privaten, Ende-zu-Ende-verschlüsselten Messenger.
Next.js 16 (App Router) + Socket.io auf einem eigenen HTTP-Server, Prisma/PostgreSQL,
S3-kompatibler Medien-Storage.

> **Der Server ist E2E-blind:** Alle Nachrichteninhalte werden auf den Geräten
> ver- und entschlüsselt. Der Server speichert und relayed ausschließlich
> verschlüsselte Daten — er sieht niemals Klartext.

## Selbst hosten

Läuft identisch lokal und auf einem VPS. Schnellster Weg (interaktives Onboarding):

```bash
curl -fsSL https://raw.githubusercontent.com/Marvbuster/schnack-server-public/main/deploy/install.sh | sh
```

Vollständige Anleitung (lokal/Prod, TLS, Medien, Push, Härtung): **[`deploy/README.md`](deploy/README.md)**.

Die Schnack-Apps (iOS/Android) tragen die Server-URL in den Einstellungen ein —
ein selbst gehosteter Server ist damit direkt nutzbar.

## Entwicklung

```bash
docker compose up -d            # PostgreSQL (lokal)
cp .env.example .env            # Secrets setzen (openssl rand -base64 48)
npm install
npx prisma migrate deploy
npm run dev                     # Next.js + Socket.io
npm test                        # Vitest
```

## Architektur (Kurz)
- `server.js` — Custom HTTP-Server (Next.js + Socket.io, Rate-Limiting, Body-Cap)
- `app/api/*` — REST-Endpunkte (Auth, Conversations, Messages, Keys/X3DH, Upload, Admin)
- `lib/` — Auth (JWT), Crypto-naher Code, Push (APNs/FCM), S3
- `prisma/` — Schema + Migrations
- `proxy.ts` — globales Gate (Next.js 16 „proxy" = ehemals middleware)

## Lizenz

[Elastic License 2.0](LICENSE) — Self-Hosting, Studium und Modifikation sind
erlaubt. **Das Anbieten als gehosteter/managed Dienst für Dritte ist nicht
gestattet.** „Schnack" (Name/Logo) ist nicht Teil der Code-Lizenz — Forks bitte
umbenennen.

Sicherheitslücken: siehe [SECURITY.md](SECURITY.md).
