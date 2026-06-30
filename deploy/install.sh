#!/bin/sh
# Schnack-Server — self-contained Self-Host-Installer / Onboarding.
# EINE Datei, gehostet auf deinem Server. Kein git clone, kein Repo nötig:
#
#   curl -fsSL https://deine-domain/install.sh | sh
#
# Prüft Docker, fragt Onboarding ab, generiert Secrets, schreibt compose.yaml +
# Caddyfile + .env (eingebettet, kein externer Download), startet alles. Läuft
# identisch lokal (http://localhost:3000) und auf dem VPS (Domain → Auto-HTTPS).
set -eu

DIR="${SCHNACK_DIR:-schnack}"
DEFAULT_IMAGE="${SCHNACK_IMAGE:-ghcr.io/marvbuster/schnack-server-public:latest}"

ask() {
  _d="${2:-}"
  if [ -n "$_d" ]; then printf '%s [%s]: ' "$1" "$_d" > /dev/tty
  else printf '%s: ' "$1" > /dev/tty; fi
  IFS= read -r REPLY < /dev/tty || REPLY=''
  [ -z "$REPLY" ] && REPLY="$_d"
}
yesno() { printf '%s [j/N]: ' "$1" > /dev/tty; IFS= read -r _a < /dev/tty || _a=''; case "$_a" in [jJyY]*) return 0 ;; *) return 1 ;; esac; }
gen() { openssl rand -base64 "${1:-48}" | tr -d '\n/+=' | cut -c1-"${2:-44}"; }

echo "── Schnack-Server Onboarding ─────────────────────────────"

# --- Docker sicherstellen --------------------------------------------------
if ! command -v docker >/dev/null 2>&1; then
  echo "Docker ist nicht installiert."
  if [ "$(uname)" = "Linux" ] && yesno "Docker jetzt automatisch installieren (get.docker.com)?"; then
    curl -fsSL https://get.docker.com | sh
  else
    echo "→ Bitte Docker installieren (macOS/Windows: Docker Desktop) und erneut ausführen."
    exit 1
  fi
fi
command -v openssl >/dev/null 2>&1 || { echo "❌ 'openssl' fehlt."; exit 1; }
if docker compose version >/dev/null 2>&1; then DC="docker compose"
elif command -v docker-compose >/dev/null 2>&1; then DC="docker-compose"
else echo "❌ Docker Compose fehlt."; exit 1; fi

# --- Modus: lokal oder Domain ---------------------------------------------
echo
echo "Wo läuft der Server?"
echo "  1) Lokal / Test  (http://localhost, kein Domain/TLS nötig)"
echo "  2) Produktion    (eigene Domain, automatisches HTTPS)"
ask "Auswahl" "1"; MODE="$REPLY"

PROFILE=""; DOMAIN=""; ACME_EMAIL=""; APP_PORT="${APP_PORT:-3000}"; APP_BIND="${APP_BIND:-127.0.0.1}"
if [ "$MODE" = "2" ]; then
  ask "Domain (z.B. chat.deinedomain.de)" ""
  [ -z "$REPLY" ] && { echo "❌ Domain erforderlich für Produktion."; exit 1; }
  DOMAIN="$REPLY"; PUBLIC_URL="https://$DOMAIN"; PROFILE="--profile tls"; APP_BIND="127.0.0.1"
  ask "Admin-E-Mail" "admin@$DOMAIN"; ADMIN_EMAIL="$REPLY"
  ask "E-Mail für Let's-Encrypt-Hinweise (optional)" ""; ACME_EMAIL="$REPLY"
else
  PUBLIC_URL="http://localhost:$APP_PORT"
  ask "Admin-E-Mail" "admin@localhost"; ADMIN_EMAIL="$REPLY"
fi

# --- Secrets ---------------------------------------------------------------
JWT_SECRET="$(gen 48 44)"; ADMIN_JWT_SECRET="$(gen 48 44)"
POSTGRES_PASSWORD="$(gen 32 32)"; ADMIN_PASSWORD="$(gen 24 20)"
echo "✓ Secrets generiert."

# --- Optional: Medien-Storage ---------------------------------------------
S3_ENDPOINT=""; S3_REGION=""; S3_BUCKET=""; S3_ACCESS_KEY_ID=""; S3_SECRET_ACCESS_KEY=""
echo
if yesno "Foto-/Datei-Versand jetzt einrichten? (braucht S3-kompatiblen Speicher)"; then
  ask "S3 Endpoint" ""; S3_ENDPOINT="$REPLY"
  ask "S3 Region" ""; S3_REGION="$REPLY"
  ask "S3 Bucket" ""; S3_BUCKET="$REPLY"
  ask "S3 Access Key ID" ""; S3_ACCESS_KEY_ID="$REPLY"
  ask "S3 Secret Access Key" ""; S3_SECRET_ACCESS_KEY="$REPLY"
else echo "→ übersprungen (Text-Chat läuft; später in .env nachtragbar)."; fi

# --- Optional: Push --------------------------------------------------------
APNS_KEY_ID=""; APNS_TEAM_ID=""; APNS_BUNDLE_ID=""; APNS_KEY_BASE64=""
FCM_PROJECT_ID=""; FCM_CLIENT_EMAIL=""; FCM_PRIVATE_KEY=""
echo
echo "Hinweis: Push braucht einen EIGENEN App-Build + eigene Apple/Google-Keys."
if yesno "Push jetzt einrichten?"; then
  if yesno "  APNs (iOS)?"; then
    ask "  APNS_KEY_ID" ""; APNS_KEY_ID="$REPLY"
    ask "  APNS_TEAM_ID" ""; APNS_TEAM_ID="$REPLY"
    ask "  APNS_BUNDLE_ID" ""; APNS_BUNDLE_ID="$REPLY"
    ask "  Pfad zur .p8-Datei" ""; [ -n "$REPLY" ] && [ -f "$REPLY" ] && APNS_KEY_BASE64="$(base64 < "$REPLY" | tr -d '\n')"
  fi
  if yesno "  FCM (Android)?"; then
    ask "  FCM_PROJECT_ID" ""; FCM_PROJECT_ID="$REPLY"
    ask "  FCM_CLIENT_EMAIL" ""; FCM_CLIENT_EMAIL="$REPLY"
    ask "  Pfad zum FCM private key (PEM)" ""; [ -n "$REPLY" ] && [ -f "$REPLY" ] && FCM_PRIVATE_KEY="$(awk 'BEGIN{ORS="\\n"}1' "$REPLY")"
  fi
else echo "→ übersprungen."; fi

# --- Dateien schreiben (eingebettet, kein Download) ------------------------
mkdir -p "$DIR"; cd "$DIR"

cat > compose.yaml <<'COMPOSE'
name: schnack
services:
  db:
    image: postgres:16-alpine
    restart: unless-stopped
    environment:
      POSTGRES_DB: schnack
      POSTGRES_USER: schnack
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?POSTGRES_PASSWORD fehlt}
      TZ: ${TZ:-Europe/Berlin}
    volumes: [db_data:/var/lib/postgresql/data]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U schnack -d schnack"]
      interval: 10s
      timeout: 5s
      retries: 5
  app:
    image: ${SCHNACK_IMAGE:-ghcr.io/marvbuster/schnack-server-public:latest}
    restart: unless-stopped
    depends_on:
      db: { condition: service_healthy }
    ports: ["${APP_BIND:-127.0.0.1}:${APP_PORT:-3000}:3000"]
    environment:
      NODE_ENV: production
      PORT: "3000"
      DATABASE_URL: postgresql://schnack:${POSTGRES_PASSWORD}@db:5432/schnack?schema=public
      NEXT_PUBLIC_API_URL: ${PUBLIC_URL:-http://localhost:3000}
      SOCKET_CORS_ORIGINS: ${PUBLIC_URL:-http://localhost:3000}
      TRUSTED_PROXY_HOPS: ${TRUSTED_PROXY_HOPS:-1}
      JWT_SECRET: ${JWT_SECRET:?}
      ADMIN_JWT_SECRET: ${ADMIN_JWT_SECRET:?}
      ADMIN_EMAIL: ${ADMIN_EMAIL:-admin@example.com}
      ADMIN_PASSWORD: ${ADMIN_PASSWORD:?}
      RATE_LIMIT_GENERAL_MAX: ${RATE_LIMIT_GENERAL_MAX:-3000}
      RATE_LIMIT_AUTH_MAX: ${RATE_LIMIT_AUTH_MAX:-10}
      S3_ENDPOINT: ${S3_ENDPOINT:-}
      S3_REGION: ${S3_REGION:-}
      S3_BUCKET: ${S3_BUCKET:-}
      S3_ACCESS_KEY_ID: ${S3_ACCESS_KEY_ID:-}
      S3_SECRET_ACCESS_KEY: ${S3_SECRET_ACCESS_KEY:-}
      APNS_KEY_ID: ${APNS_KEY_ID:-}
      APNS_TEAM_ID: ${APNS_TEAM_ID:-}
      APNS_BUNDLE_ID: ${APNS_BUNDLE_ID:-}
      APNS_KEY_BASE64: ${APNS_KEY_BASE64:-}
      FCM_PROJECT_ID: ${FCM_PROJECT_ID:-}
      FCM_CLIENT_EMAIL: ${FCM_CLIENT_EMAIL:-}
      FCM_PRIVATE_KEY: ${FCM_PRIVATE_KEY:-}
  caddy:
    image: caddy:2-alpine
    profiles: ["tls"]
    restart: unless-stopped
    depends_on: [app]
    ports: ["80:80", "443:443"]
    environment:
      DOMAIN: ${DOMAIN:?DOMAIN fehlt}
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy_data:/data
      - caddy_config:/config
volumes:
  db_data:
  caddy_data:
  caddy_config:
COMPOSE

cat > Caddyfile <<'CADDY'
{$DOMAIN} {
	reverse_proxy app:3000
}
CADDY

umask 077
cat > .env <<EOF
SCHNACK_IMAGE=$DEFAULT_IMAGE
PUBLIC_URL=$PUBLIC_URL
DOMAIN=$DOMAIN
ACME_EMAIL=$ACME_EMAIL
APP_BIND=$APP_BIND
APP_PORT=$APP_PORT
JWT_SECRET=$JWT_SECRET
ADMIN_JWT_SECRET=$ADMIN_JWT_SECRET
POSTGRES_PASSWORD=$POSTGRES_PASSWORD
ADMIN_EMAIL=$ADMIN_EMAIL
ADMIN_PASSWORD=$ADMIN_PASSWORD
S3_ENDPOINT=$S3_ENDPOINT
S3_REGION=$S3_REGION
S3_BUCKET=$S3_BUCKET
S3_ACCESS_KEY_ID=$S3_ACCESS_KEY_ID
S3_SECRET_ACCESS_KEY=$S3_SECRET_ACCESS_KEY
APNS_KEY_ID=$APNS_KEY_ID
APNS_TEAM_ID=$APNS_TEAM_ID
APNS_BUNDLE_ID=$APNS_BUNDLE_ID
APNS_KEY_BASE64=$APNS_KEY_BASE64
FCM_PROJECT_ID=$FCM_PROJECT_ID
FCM_CLIENT_EMAIL=$FCM_CLIENT_EMAIL
FCM_PRIVATE_KEY=$FCM_PRIVATE_KEY
EOF
echo "✓ compose.yaml + Caddyfile + .env geschrieben in ./$DIR"

# --- Start -----------------------------------------------------------------
echo; echo "Starte (zieht Image, DB/App$([ -n "$PROFILE" ] && echo '/Caddy'), Migrations + Admin-Bootstrap) …"
# shellcheck disable=SC2086
$DC $PROFILE pull
# shellcheck disable=SC2086
$DC $PROFILE up -d

cat > /dev/tty <<EOF

──────────────────────────────────────────────────────────────
✅ Schnack-Server läuft:  $PUBLIC_URL
$([ "$MODE" = "2" ] && echo "   (HTTPS-Zertifikat kann beim ersten Aufruf 1–2 Min dauern)")
Admin:  $PUBLIC_URL/admin   —   $ADMIN_EMAIL  /  $ADMIN_PASSWORD   ← sichern!
Server-URL für die App:  $PUBLIC_URL
Logs:  cd $DIR && $DC ${PROFILE:+$PROFILE }logs -f app
──────────────────────────────────────────────────────────────
EOF
