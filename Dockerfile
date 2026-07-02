FROM node:22-alpine AS builder

RUN apk add --no-cache openssl

WORKDIR /app

# Dependencies (inkl. devDeps für Prisma + Build)
COPY package*.json ./
RUN NODE_ENV=development npm ci

# Source
COPY . .

# Telemetry deaktivieren
RUN npx next telemetry disable

# Build-time Dummy: löst nur env("DATABASE_URL") im Prisma-Schema auf —
# validate/generate/next build verbinden sich NICHT zur DB. Echte URL kommt zur
# Laufzeit (compose/Coolify); dieser Builder-Stage landet nicht im Final-Image.
ENV DATABASE_URL="postgresql://build:build@localhost:5432/build?schema=public"

# Schema validieren
RUN npx prisma validate

# Prisma Client generieren
RUN npx prisma generate

# Next.js Build
RUN npm run build

# --- Production Stage ---
FROM node:22-alpine

RUN apk add --no-cache openssl curl

WORKDIR /app

# Ohne dies läuft Next im Dev-Modus (dev = NODE_ENV !== 'production') —
# unsichere Cookies, APNs-Sandbox, kein optimierter Build.
ENV NODE_ENV=production

# Nur Production Dependencies
COPY package*.json ./
RUN npm ci --omit=dev

# Prisma aus Builder (Client + CLI für migrate deploy)
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/node_modules/@prisma ./node_modules/@prisma
COPY --from=builder /app/node_modules/prisma ./node_modules/prisma

# Built App + Source für server.js
COPY --from=builder /app/.next ./.next
# Statische Assets: Next served public/ zur LAUFZEIT vom Dateisystem (nicht aus .next
# gebündelt!) — ohne diese Zeile 404en install.sh, APK-Download & alle public/-Dateien.
COPY --from=builder /app/public ./public
COPY --from=builder /app/server.js ./server.js
# server.js läuft als rohe Quelle und importiert lib/rate-limit.js zur Laufzeit.
COPY --from=builder /app/lib ./lib
COPY --from=builder /app/prisma ./prisma
# Idempotenter Admin-Bootstrap (plain JS, läuft beim Start nach migrate deploy).
COPY --from=builder /app/scripts/bootstrap-admin.cjs ./scripts/bootstrap-admin.cjs

# Port konfigurierbar (Coolify setzt PORT via ENV)
ENV PORT=3000
EXPOSE 3000

HEALTHCHECK --interval=10s --timeout=5s --start-period=40s --retries=5 \
  CMD curl -f http://127.0.0.1:${PORT}/api/health || exit 1

# Migrations + Start
CMD ["sh", "-c", "npx prisma migrate deploy && node scripts/bootstrap-admin.cjs && node server.js"]
