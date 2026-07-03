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
  # WICHTIG: explizites return 0 — endete die Funktion mit dem &&-Test, wäre ihr
  # Exit-Code bei nicht-leerer Eingabe 1 und `set -e` würde das Skript lautlos
  # beenden, sobald der Nutzer IRGENDETWAS eintippt (statt nur Enter zu drücken).
  if [ -z "$REPLY" ]; then REPLY="$_d"; fi
  return 0
}
yesno() { printf '%s [j/N]: ' "$1" > /dev/tty; IFS= read -r _a < /dev/tty || _a=''; case "$_a" in [jJyY]*) return 0 ;; *) return 1 ;; esac; }
gen() { openssl rand -base64 "${1:-48}" | tr -d '\n/+=' | cut -c1-"${2:-44}"; }

# Lauscht schon etwas auf dem Port? (nc bevorzugt, lsof-Fallback; ohne beides: unbekannt→frei)
port_busy() {
  if command -v nc >/dev/null 2>&1; then nc -z 127.0.0.1 "$1" >/dev/null 2>&1
  elif command -v lsof >/dev/null 2>&1; then lsof -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
  else return 1; fi
}

# Pfeiltasten-Menü: choose "Option 1" "Option 2" …  → setzt REPLY = 1-basierter Index.
# ↑/↓ (oder k/j) bewegen, Enter bestätigt, Ziffern springen direkt. Läuft roh über
# /dev/tty (stty+dd, POSIX); ohne steuerbares TTY numerischer Fallback via ask().
choose() {
  _n=$#; _sel=1
  if ! _old_stty=$(stty -g < /dev/tty 2>/dev/null) || [ -z "$_old_stty" ]; then
    _i=1; for _o in "$@"; do printf '  %d) %s\n' "$_i" "$_o" > /dev/tty; _i=$((_i+1)); done
    ask "Auswahl" "1"
    case "$REPLY" in *[!0-9]*|'') REPLY=1;; esac
    if [ "$REPLY" -lt 1 ] || [ "$REPLY" -gt "$_n" ]; then REPLY=1; fi
    return 0
  fi
  stty -icanon -echo min 1 time 0 < /dev/tty
  # Terminal-State auch bei Strg-C sauber zurücksetzen.
  trap 'stty "$_old_stty" < /dev/tty 2>/dev/null; printf "\033[?25h" > /dev/tty' INT TERM
  printf '\033[?25l' > /dev/tty  # Cursor verstecken
  _first=1
  while :; do
    if [ "$_first" -eq 0 ]; then printf '\033[%dA' "$_n" > /dev/tty; fi
    _first=0
    _i=1
    for _o in "$@"; do
      if [ "$_i" -eq "$_sel" ]; then printf '\033[2K  \033[7m ▸ %s \033[0m\n' "$_o" > /dev/tty
      else printf '\033[2K    %s\n' "$_o" > /dev/tty; fi
      _i=$((_i+1))
    done
    _key=$(dd bs=1 count=1 2>/dev/null < /dev/tty) || _key=''
    case "$_key" in
      "$(printf '\033')")
        _k2=$(dd bs=1 count=1 2>/dev/null < /dev/tty) || _k2=''
        _k3=$(dd bs=1 count=1 2>/dev/null < /dev/tty) || _k3=''
        case "$_k3" in
          A) if [ "$_sel" -gt 1 ]; then _sel=$((_sel-1)); else _sel=$_n; fi ;;
          B) if [ "$_sel" -lt "$_n" ]; then _sel=$((_sel+1)); else _sel=1; fi ;;
        esac ;;
      k|K) if [ "$_sel" -gt 1 ]; then _sel=$((_sel-1)); else _sel=$_n; fi ;;
      j|J) if [ "$_sel" -lt "$_n" ]; then _sel=$((_sel+1)); else _sel=1; fi ;;
      [1-9]) if [ "$_key" -le "$_n" ]; then _sel=$_key; break; fi ;;
      ''|"$(printf '\r')") break ;;  # Enter ($(dd) strippt \n → leer; \r bleibt)
    esac
  done
  stty "$_old_stty" < /dev/tty
  printf '\033[?25h' > /dev/tty  # Cursor wieder anzeigen
  trap - INT TERM
  REPLY=$_sel
  return 0
}

# --- Hübsche Ausgabe -------------------------------------------------------
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
  B="$(printf '\033[1m')"; DIM="$(printf '\033[2m')"; RS="$(printf '\033[0m')"
  CY="$(printf '\033[36m')"; GR="$(printf '\033[32m')"; BL="$(printf '\033[34m')"; YL="$(printf '\033[33m')"
else B=''; DIM=''; RS=''; CY=''; GR=''; BL=''; YL=''; fi
STEP=0
step() { STEP=$((STEP + 1)); printf '\n%s%s▸ %s%s\n' "$BL" "$B" "$1" "$RS"; }
ok()   { printf '  %s✓%s %s\n' "$GR" "$RS" "$1"; }
info() { printf '  %s%s%s\n' "$DIM" "$1" "$RS"; }

printf '%s%s' "$CY" "$B"
cat <<'ART'
   ____       _                    _
  / ___|  ___| |__  _ __   __ _  ___| | __
  \___ \ / __| '_ \| '_ \ / _` |/ __| |/ /
   ___) | (__| | | | | | | (_| | (__|   <
  |____/ \___|_| |_|_| |_|\__,_|\___|_|\_\
ART
printf '%s%s  E2E-verschlüsselter Messenger · Self-Hosting%s\n' "$RS" "$DIM" "$RS"

# --- Docker sicherstellen --------------------------------------------------
step "Voraussetzungen prüfen"
if ! command -v docker >/dev/null 2>&1; then
  printf '  %sDocker ist nicht installiert.%s\n' "$YL" "$RS"
  if [ "$(uname)" = "Linux" ] && yesno "Docker jetzt automatisch installieren (get.docker.com)?"; then
    curl -fsSL https://get.docker.com | sh
  else
    printf '  → Bitte Docker installieren (macOS/Windows: Docker Desktop) und erneut ausführen.\n'
    exit 1
  fi
fi
command -v openssl >/dev/null 2>&1 || { printf '  ❌ %sopenssl%s fehlt.\n' "$B" "$RS"; exit 1; }
if docker compose version >/dev/null 2>&1; then DC="docker compose"
elif command -v docker-compose >/dev/null 2>&1; then DC="docker-compose"
else printf '  ❌ Docker Compose fehlt.\n'; exit 1; fi
ok "Docker & Compose bereit"

# --- Modus: lokal oder Domain ---------------------------------------------
step "Modus wählen"
printf '  %s↑/↓ bewegen · Enter bestätigt%s\n' "$DIM" "$RS"
choose "Lokal / Test  (http://localhost, kein Domain/TLS nötig)" \
       "Produktion    (eigene Domain, automatisches HTTPS)"
MODE="$REPLY"

PROFILE=""; DOMAIN=""; ACME_EMAIL=""; APP_PORT="${APP_PORT:-3000}"; APP_BIND="${APP_BIND:-127.0.0.1}"
if [ "$MODE" = "2" ]; then
  ask "Domain (z.B. chat.deinedomain.de)" ""
  [ -z "$REPLY" ] && { printf '  ❌ Domain erforderlich für Produktion.\n'; exit 1; }
  DOMAIN="$REPLY"; PUBLIC_URL="https://$DOMAIN"; PROFILE="--profile tls"; APP_BIND="127.0.0.1"
  ask "Admin-E-Mail" "admin@$DOMAIN"; ADMIN_EMAIL="$REPLY"
  ask "E-Mail für Let's-Encrypt-Hinweise (optional)" ""; ACME_EMAIL="$REPLY"
  ok "Produktion · $PUBLIC_URL"
else
  # Bestehende Installation? Dann IHREN Port als Default behalten — der „belegte"
  # Port ist sie ja selbst (Re-Run darf die URL nicht wandern lassen).
  _prev_port=""
  if [ -f "$DIR/.env" ]; then _prev_port="$(sed -n 's/^APP_PORT=//p' "$DIR/.env" | head -1)"; fi
  if [ -n "$_prev_port" ]; then
    ask "Port für Schnack" "$_prev_port"; APP_PORT="$REPLY"
    case "$APP_PORT" in *[!0-9]*|'') APP_PORT="$_prev_port" ;; esac
  else
    # Freien Port finden: ist der Wunsch-Port (Default 3000) belegt, den nächsten
    # freien vorschlagen — sonst zeigt das Banner am Ende eine URL, hinter der ein
    # fremder Dienst antwortet (oder docker das Publish gar nicht binden kann).
    _p="$APP_PORT"
    while port_busy "$_p" && [ "$_p" -lt $((APP_PORT + 100)) ]; do _p=$((_p + 1)); done
    if [ "$_p" != "$APP_PORT" ]; then
      info "Port $APP_PORT ist schon belegt — freier Vorschlag: $_p"
    fi
    ask "Port für Schnack" "$_p"; APP_PORT="$REPLY"
    case "$APP_PORT" in *[!0-9]*|'') APP_PORT="$_p" ;; esac
    if port_busy "$APP_PORT"; then
      printf '  ❌ Port %s ist belegt — bitte anderen wählen.\n' "$APP_PORT" > /dev/tty
      exit 1
    fi
  fi
  PUBLIC_URL="http://localhost:$APP_PORT"
  ask "Admin-E-Mail" "admin@localhost"; ADMIN_EMAIL="$REPLY"
  ok "Lokal · $PUBLIC_URL"
fi

# --- Secrets ---------------------------------------------------------------
step "Secrets generieren"
JWT_SECRET="$(gen 48 44)"; ADMIN_JWT_SECRET="$(gen 48 44)"
POSTGRES_PASSWORD="$(gen 32 32)"; ADMIN_PASSWORD="$(gen 24 20)"
# Re-Run auf bestehender Installation: Secrets aus vorhandener .env WIEDERVERWENDEN.
# Sonst passt das neu generierte DB-Passwort nicht mehr zum bestehenden Postgres-
# Volume (Passwort wird nur bei Erst-Initialisierung gesetzt) → App crash-loopt
# mit P1000 "Authentication failed". Gleiches gilt für JWT (Sessions) + Admin-PW.
_envfile="$DIR/.env"
if [ -f "$_envfile" ]; then
  _keep() { sed -n "s/^$1=//p" "$_envfile" | head -1; }
  _v="$(_keep POSTGRES_PASSWORD)"; if [ -n "$_v" ]; then POSTGRES_PASSWORD="$_v"; fi
  _v="$(_keep JWT_SECRET)";        if [ -n "$_v" ]; then JWT_SECRET="$_v"; fi
  _v="$(_keep ADMIN_JWT_SECRET)";  if [ -n "$_v" ]; then ADMIN_JWT_SECRET="$_v"; fi
  _v="$(_keep ADMIN_PASSWORD)";    if [ -n "$_v" ]; then ADMIN_PASSWORD="$_v"; fi
  ok "Bestehende Installation in ./$DIR — Secrets aus .env übernommen"
else
  ok "JWT-, Admin- & DB-Secrets erzeugt"
  # Verwaistes DB-Volume erkennen: Ordner/.env gelöscht, aber das Docker-Volume einer
  # früheren Installation existiert noch (Volumes leben außerhalb des Ordners!). Die
  # frisch generierten Zugangsdaten passen dann nicht → App crash-loopt mit P1000.
  _proj="$(basename "$DIR" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-')"
  if docker volume inspect "${_proj}_db_data" >/dev/null 2>&1; then
    printf '  ⚠ Altes Datenbank-Volume "%s_db_data" gefunden, aber keine .env dazu —\n    die neuen Zugangsdaten würden nicht zu dieser Datenbank passen.\n' "$_proj" > /dev/tty
    if yesno "Altes Volume löschen und frisch starten? (Daten darin gehen verloren)"; then
      docker rm -f "${_proj}-app-1" "${_proj}-db-1" "${_proj}-caddy-1" >/dev/null 2>&1 || true
      if ! docker volume rm "${_proj}_db_data" >/dev/null 2>&1; then
        printf '  ❌ Volume ließ sich nicht löschen. Manuell: docker volume rm %s_db_data\n' "$_proj" > /dev/tty
        exit 1
      fi
      ok "Altes Volume entfernt — Datenbank wird frisch initialisiert"
    else
      printf '  ❌ Abbruch — sonst startet die App nicht (P1000).\n     Alte Installation sauber entfernen: docker compose down -v (im alten Ordner)\n' > /dev/tty
      exit 1
    fi
  fi
fi

# --- Optional: Medien-Storage ---------------------------------------------
step "Medien-Storage (optional)"
S3_ENDPOINT=""; S3_REGION=""; S3_BUCKET=""; S3_ACCESS_KEY_ID=""; S3_SECRET_ACCESS_KEY=""
if yesno "Foto-/Datei-Versand jetzt einrichten? (braucht S3-kompatiblen Speicher)"; then
  ask "S3 Endpoint" ""; S3_ENDPOINT="$REPLY"
  ask "S3 Region" ""; S3_REGION="$REPLY"
  ask "S3 Bucket" ""; S3_BUCKET="$REPLY"
  ask "S3 Access Key ID" ""; S3_ACCESS_KEY_ID="$REPLY"
  ask "S3 Secret Access Key" ""; S3_SECRET_ACCESS_KEY="$REPLY"
  ok "S3 konfiguriert"
else info "übersprungen — Text-Chat läuft; später in .env nachtragbar"; fi

# --- Optional: Push --------------------------------------------------------
step "Push-Benachrichtigungen (optional)"
APNS_KEY_ID=""; APNS_TEAM_ID=""; APNS_BUNDLE_ID=""; APNS_KEY_BASE64=""
FCM_PROJECT_ID=""; FCM_CLIENT_EMAIL=""; FCM_PRIVATE_KEY=""
info "Push braucht einen EIGENEN App-Build + eigene Apple/Google-Keys."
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
  ok "Push konfiguriert"
else info "übersprungen — Nachrichten kommen an, solange die App verbunden ist"; fi

# --- Dateien schreiben (eingebettet, kein Download) ------------------------
step "Konfiguration schreiben"
mkdir -p "$DIR"; cd "$DIR"

cat > compose.yaml <<'COMPOSE'
# Bewusst KEIN festes `name:`: Compose nimmt den Ordnernamen als Projektname.
# Ein hartkodierter Name ließ ALLE Installationen eines Hosts dieselben
# Container/Volumes teilen — zweite Installation überschrieb die erste (P1000).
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
      DOMAIN: ${DOMAIN:-localhost}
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
ok "compose.yaml + Caddyfile + .env (in ./$DIR, chmod 600)"

# --- Start -----------------------------------------------------------------
step "Container starten"
info "zieht Image, startet DB/App$([ -n "$PROFILE" ] && echo '/Caddy'), Migrations + Admin-Bootstrap …"
# shellcheck disable=SC2086
$DC $PROFILE pull
# shellcheck disable=SC2086
$DC $PROFILE up -d

# Erst „läuft!" melden, wenn die App WIRKLICH antwortet — sonst zeigt das Banner
# Erfolg, während der Container crash-loopt (z. B. P1000 bei Secret-Drift).
step "Warten, bis der Server antwortet"
_t=0
until curl -fsS "http://127.0.0.1:$APP_PORT/api/health" >/dev/null 2>&1; do
  _t=$((_t + 2))
  if [ "$_t" -ge 90 ]; then
    printf '\n  ❌ Server ist nach 90s nicht gesund. Letzte App-Logs:\n\n' > /dev/tty
    # shellcheck disable=SC2086
    $DC $PROFILE logs --tail 20 app > /dev/tty 2>&1 || true
    printf '\n  Debug: cd %s && %s logs -f app\n' "$DIR" "$DC" > /dev/tty
    exit 1
  fi
  sleep 2
done
ok "Server antwortet (api/health)"

cat > /dev/tty <<EOF

${GR}${B}  ╭──────────────────────────────────────────────────────────╮${RS}
${GR}${B}  │  ✅  Schnack-Server läuft!                                 │${RS}
${GR}${B}  ╰──────────────────────────────────────────────────────────╯${RS}

   ${B}URL:${RS}    $PUBLIC_URL
$([ "$MODE" = "2" ] && printf '   %sHTTPS-Zertifikat kann beim ersten Aufruf 1–2 Min dauern%s\n' "$DIM" "$RS")   ${B}Admin:${RS}  $PUBLIC_URL/admin
           ${DIM}$ADMIN_EMAIL${RS}  /  ${YL}$ADMIN_PASSWORD${RS}   ${DIM}← sichern!${RS}

   ${B}In der App als Server-URL eintragen:${RS}  $PUBLIC_URL

   ${DIM}Logs:     cd $DIR && $DC ${PROFILE:+$PROFILE }logs -f app${RS}
   ${DIM}Stoppen:  cd $DIR && $DC ${PROFILE:+$PROFILE }down${RS}
EOF
