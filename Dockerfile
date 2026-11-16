FROM node:24-alpine AS builder

RUN apk add --no-cache openssl

WORKDIR /app

# Dependencies (inkl. devDeps für Prisma + Build)
COPY package*.json ./
RUN NODE_ENV=development npm ci

# Source
COPY . .

# Telemetry deaktivieren
RUN npx next telemetry disable

# Prisma 7 lädt prisma.config.ts schon beim Validieren und Generieren, die
# verlangt eine DATABASE_URL. Nur Builder-Stage, zur Laufzeit setzt Coolify sie.
ENV DATABASE_URL="postgresql://dummy:dummy@localhost:5432/dummy"

# Schema validieren
RUN npx prisma validate

# Prisma Client generieren
RUN npx prisma generate

# Next.js Build
RUN npm run build

# Web-Messenger-SPA (QR-Login) bauen — wird zur Laufzeit same-origin unter <server>/app
# statisch ausgeliefert. web/ ist Teil von "COPY . ." oben. Kein VITE_API_URL nötig:
# config.ts löst im PROD-Build standardmäßig same-origin (leer) auf.
# NUR `vite build` (nicht `npm run build` = `tsc -b && vite build`): Prod-Bundling braucht
# keinen Type-Check, und `tsc` würde hier das @types/react aus dem Parent-`/app/node_modules`
# ziehen (web/ liegt im Server-Projekt) → Versions-Konflikt. Type-Check bleibt `npm run typecheck` (dev/CI).
# NODE_ENV=development wie beim Server-`npm ci` oben: Coolify baut mit NODE_ENV=production,
# und `npm ci` würde dann devDeps (vite, @vitejs/plugin-react) weglassen → Build-Abbruch.
RUN cd web && NODE_ENV=development npm ci && npx vite build

# --- Production Stage ---
FROM node:24-alpine

RUN apk add --no-cache openssl curl

WORKDIR /app

# Ohne dies läuft Next im Dev-Modus (dev = NODE_ENV !== 'production') —
# unsichere Cookies, APNs-Sandbox, kein optimierter Build.
ENV NODE_ENV=production

# Nur Production Dependencies
COPY package*.json ./
RUN npm ci --omit=dev

# Generierter Prisma-Client aus dem Builder. Die CLI für migrate deploy ist seit
# Prisma 7 eine normale Dependency und kommt mit npm ci: Ihr Abhängigkeitsbaum ist
# zu groß, um ihn wie früher einzeln aus dem Builder zu kopieren.
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma

# Built App + Source für server.js
COPY --from=builder /app/.next ./.next
# Statische Assets: Next served public/ zur LAUFZEIT vom Dateisystem (nicht aus .next
# gebündelt!) — ohne diese Zeile 404en install.sh, APK-Download & alle public/-Dateien.
COPY --from=builder /app/public ./public
# Web-Messenger-SPA: server.js liest web/dist zur LAUFZEIT vom Dateisystem (wie public/)
# und serviert es unter /app — ohne diese Zeile 404't der Web-Client.
COPY --from=builder /app/web/dist ./web/dist
COPY --from=builder /app/server.js ./server.js
# next.config.ts wird zur LAUFZEIT vom Custom-Server (next({...}) in server.js) geladen.
# rewrites/headers stecken zwar im .next-Manifest, aber experimental.* (z.B.
# proxyClientMaxBodySize für den Upload-Body-Puffer) liest Next erst zur Laufzeit aus
# der Config — ohne diese Datei fällt es auf Defaults zurück (Uploads @10MB abgeschnitten).
# Next transpiliert .ts via gebündeltem SWC, das typescript-Paket ist dafür NICHT nötig.
COPY --from=builder /app/next.config.ts ./next.config.ts
# server.js läuft als rohe Quelle und importiert lib/rate-limit.js zur Laufzeit.
COPY --from=builder /app/lib ./lib
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/prisma.config.ts ./prisma.config.ts
# OpenAPI-Spec: /api/admin/docs/spec liest docs/openapi.yaml zur LAUFZEIT vom
# Dateisystem (Swagger-UI unter /admin/docs) — ohne diese Zeile 500t die Route.
COPY --from=builder /app/docs ./docs
# Idempotenter Admin-Bootstrap (plain JS, läuft beim Start nach migrate deploy).
COPY --from=builder /app/scripts/bootstrap-admin.cjs ./scripts/bootstrap-admin.cjs

# Port konfigurierbar (Coolify setzt PORT via ENV)
ENV PORT=3000
EXPOSE 3000

HEALTHCHECK --interval=10s --timeout=5s --start-period=40s --retries=5 \
  CMD curl -f http://127.0.0.1:${PORT}/api/health || exit 1

# Migrations + Start
CMD ["sh", "-c", "npx prisma migrate deploy && node scripts/bootstrap-admin.cjs && node server.js"]
