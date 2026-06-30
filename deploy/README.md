# Schnack-Server selbst hosten

Self-hosting des Schnack-Backends (E2E-verschlüsselter Messenger). Der Server
sieht **nie** Klartext — alle Inhalte werden auf den Geräten ver-/entschlüsselt.

Läuft **identisch lokal und auf dem VPS** — einziger Unterschied ist TLS.

## Voraussetzungen
- **Docker** + **Docker Compose** (Linux/macOS, amd64 oder arm64)
- Für Produktion zusätzlich: eine **Domain** auf den Server + Ports **80/443** offen

## Schnellstart (interaktives Onboarding)
```bash
curl -fsSL https://raw.githubusercontent.com/Marvbuster/schnack-server-public/main/deploy/install.sh | sh
```
Fragt **lokal oder Domain**, **generiert alle Secrets**, fragt optionale Features
(Medien, Push) ab — oder überspringt sie — und startet alles. Migrations +
Admin-Bootstrap laufen automatisch.

## Manuell
```bash
mkdir schnack && cd schnack
curl -fsSLO https://raw.githubusercontent.com/Marvbuster/schnack-server-public/main/deploy/compose.yaml
curl -fsSLO https://raw.githubusercontent.com/Marvbuster/schnack-server-public/main/deploy/Caddyfile
curl -fsSL  https://raw.githubusercontent.com/Marvbuster/schnack-server-public/main/deploy/.env.example -o .env
# .env ausfüllen (Secrets via `openssl rand -base64 48`)
```
**Lokal / Dev** (kein Domain/TLS nötig → `http://localhost:3000`):
```bash
docker compose up -d
```
**Produktion** (eigene Domain → automatisches HTTPS via Caddy):
```bash
# in .env: PUBLIC_URL=https://chat.example.com  und  DOMAIN=chat.example.com
docker compose --profile tls up -d
```
Danach in der Schnack-App unter **Server-URL** die `PUBLIC_URL` eintragen.

## Was läuft, was optional ist
| Feature | Status ohne Konfiguration |
|---|---|
| Text-Chat (E2E) | ✅ läuft sofort |
| Admin-Konsole (`/admin`) | ✅ Admin wird aus `ADMIN_EMAIL`/`ADMIN_PASSWORD` beim Start angelegt |
| **Foto-/Datei-Versand** | ⚠️ braucht S3-kompatiblen Speicher (`S3_*`) — sonst deaktiviert |
| **Push-Benachrichtigungen** | ⚠️ siehe unten |

### Medien-Storage (S3)
Funktioniert mit jedem S3-kompatiblen Anbieter (AWS, Cloudflare R2, Backblaze
B2, MinIO, …). `S3_*` in `.env` setzen, dann `docker compose up -d`.

### Push — wichtige Einschränkung
Push-Benachrichtigungen (APNs/FCM) sind an einen **konkreten App-Build**
gebunden (Apple Bundle-ID + dein Apple-/Google-Developer-Account). Mit der
**offiziellen Schnack-App** kann dein selbst gehosteter Server **keine** Pushes
senden — dafür bräuchtest du einen **eigenen App-Build mit eigenen Keys**.
Ohne Push kommen Nachrichten an, solange die App offen/verbunden ist (WebSocket).

## Betrieb
```bash
docker compose logs -f app      # Logs
docker compose pull && docker compose up -d   # Update auf neues Image
docker compose down             # Stoppen (Daten bleiben im Volume)
```

## Härtungs-Checkliste (Produktion)
- Starke, zufällige `JWT_SECRET` / `ADMIN_JWT_SECRET` (≥32 Zeichen) — das Onboarding erledigt das
- `TRUSTED_PROXY_HOPS` an deine Proxy-Kette anpassen (Caddy = 1; +1 falls CDN davor)
- Regelmäßige Backups des `db_data`-Volumes
- `.env` nur lokal, `chmod 600` (Onboarding setzt das)

## Lizenz
Elastic License 2.0 — Self-Hosting erlaubt, **Anbieten als gehosteter/managed
Dienst für Dritte nicht**. Siehe [`../LICENSE`](../LICENSE).
