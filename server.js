import { createServer } from "node:http";
import { createReadStream, statSync } from "node:fs";
import { extname, resolve as resolvePath, sep as pathSep } from "node:path";
import next from "next";
import { Server } from "socket.io";
import jwt from "jsonwebtoken";
import dotenv from "dotenv";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { createRateLimiter, clientIp } from "./lib/rate-limit.js";
import { joinActiveConversationRooms } from "./lib/socket-rooms.js";
// 1:1 WebRTC-Call-Signaling (specs/video-calls.md). Beide Module liegen unter
// lib/ — das Dockerfile-Prod-Stage COPYt lib/ bereits komplett (server.js läuft
// als rohe Quelle, jeder lokale Import MUSS im Prod-Image liegen).
import { createCallModule } from "./lib/calls.js";
import { sendVoipCallPush } from "./lib/push/voip.js";
// Live-Standort-Relay (specs/location-sharing.md §3) — ebenfalls unter lib/.
import { createLocationModule } from "./lib/location-live.js";

dotenv.config({ path: '.env.local' });

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }) });
const dev = process.env.NODE_ENV !== "production";
const hostname = "0.0.0.0";
const port = parseInt(process.env.PORT || "3000");
const JWT_SECRET = process.env.JWT_SECRET;

// Reject startup on a weak/placeholder secret — a forgeable JWT_SECRET lets anyone
// mint user AND admin tokens (server.js socket auth + admin cookies share it).
const JWT_SECRET_PLACEHOLDER = "generate-with-openssl-rand-base64-64";
if (!JWT_SECRET || JWT_SECRET.length < 32 || JWT_SECRET === JWT_SECRET_PLACEHOLDER) {
  console.error(
    "JWT_SECRET is missing, too short (<32 chars), or still the placeholder. " +
    "Set a strong secret (openssl rand -base64 64). Exiting."
  );
  process.exit(1);
}

// --- Rate limiting (raw HTTP edge, per client IP) -----------------------------
// Covers all REST/Next traffic. Socket.io handshakes are handled by socket.io
// before this gate (deeper socket throttling is P1).

// Radix-10 + NaN/positive guard: a bad env value must fall back to the default,
// never silently disable the cap (NaN) or self-DoS the limiter (max=NaN -> all 429).
function intEnv(name, def) {
  const raw = process.env[name];
  if (raw === undefined) return def;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : def;
}

const MAX_REQUEST_BYTES = intEnv("MAX_REQUEST_BYTES", 120 * 1024 * 1024); // 120 MB for JSON/API
const MAX_UPLOAD_BYTES = intEnv("MAX_UPLOAD_BYTES", 550 * 1024 * 1024);   // /api/upload/* (10×50MB + multipart overhead)
// General default is generous: legit clients (incl. several behind one NAT, gallery
// sync) stay under it; a real flood is orders of magnitude higher.
const generalLimiter = createRateLimiter({ windowMs: 60_000, max: intEnv("RATE_LIMIT_GENERAL_MAX", 3000) });
const authLimiter = createRateLimiter({ windowMs: 60_000, max: intEnv("RATE_LIMIT_AUTH_MAX", 10) });

// Brute-force-sensitive endpoints get the strict bucket.
const AUTH_PATHS = new Set([
  "/api/auth/login",
  "/api/auth/register",
  "/api/auth/refresh",
  "/api/admin/login",
  // QR-Web-Login: Channel-Erzeugung + Autorisierung sind brute-force-sensibel
  // (exact-match → der Poll-Pfad /api/auth/web/channel/<uuid> bleibt generalLimiter).
  "/api/auth/web/channel",
  "/api/auth/web/authorize",
]);

// Socket.io CORS allowlist (native clients send no Origin and are unaffected).
const socketCorsOrigins = (process.env.SOCKET_CORS_ORIGINS || "http://localhost:3003")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

// Web-Messenger-Origins (QR-Login SPA). env-getrieben, KEINE Wildcard, KEINE
// hartkodierten Origins. Leer/unset ⇒ kein REST-CORS (heutiges Verhalten für native
// Clients bleibt unberührt). Inline geparst (kein neuer lokaler Import in server.js —
// Dockerfile-COPY-Falle). Speist Socket.io-CORS + ACAO auf Edge-Gate-Antworten (429/413).
const webAppOrigins = (process.env.WEB_APP_ORIGINS || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const webAppOriginSet = new Set(webAppOrigins);

// --- Web-Messenger-SPA (QR-Login) statisch unter /app -------------------------
// Self-Hoster bekommen den Web-Client automatisch mit: der Server serviert das
// gebaute Vite-SPA (web/dist) same-origin unter <server>/app — kein separater
// Service/keine Sub-Domain nötig. server.js liest web/dist zur LAUFZEIT vom
// Dateisystem (analog Next's public/) — NUR Node-Builtins, KEINE neue Dependency.
const WEB_DIST = resolvePath(process.cwd(), "web", "dist");
const WEB_INDEX = resolvePath(WEB_DIST, "index.html");

const WEB_MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
};

// Datei streamen; bei Fehler (fehlt/nicht lesbar) 404 statt Crash.
function streamWebFile(res, filePath) {
  const type = WEB_MIME[extname(filePath).toLowerCase()] || "application/octet-stream";
  const stream = createReadStream(filePath);
  stream.on("open", () => res.writeHead(200, { "Content-Type": type }));
  stream.on("error", () => {
    if (!res.headersSent) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    }
    res.end("Not found");
  });
  stream.pipe(res);
}

// Bedient /app und /app/*. SPA nutzt KEIN URL-Routing, aber /app (ohne konkrete
// Datei) muss index.html laden; existierende Assets werden direkt ausgeliefert,
// alles andere fällt auf index.html zurück (SPA-Fallback). Pfad-Traversal via
// resolve + Prefix-Check gegen WEB_DIST abgesichert (kein ../-Ausbruch).
function serveWebApp(req, res, pathname) {
  const rel = pathname.slice("/app".length); // "" | "/" | "/assets/x.js" ...
  if (rel === "" || rel === "/") {
    streamWebFile(res, WEB_INDEX);
    return;
  }
  let decoded;
  try {
    decoded = decodeURIComponent(rel.replace(/^\/+/, ""));
  } catch {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad request");
    return;
  }
  const target = resolvePath(WEB_DIST, decoded);
  // Muss innerhalb WEB_DIST liegen (Prefix-Check inkl. Separator gegen ..-Ausbruch).
  if (target !== WEB_DIST && !target.startsWith(WEB_DIST + pathSep)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }
  try {
    if (statSync(target).isFile()) {
      streamWebFile(res, target);
      return;
    }
  } catch {
    // Datei fehlt → SPA-Fallback.
  }
  streamWebFile(res, WEB_INDEX);
}

const app = next({ dev, hostname, port });
const handler = app.getRequestHandler();

// CORS-Header für Edge-Gate-Antworten (429/413): ohne diese sähe ein Browser einen
// opaken Netzwerkfehler statt der 429/413-JSON. Nur für gelistete Web-Origins; native
// Clients (kein Origin-Header) und fremde Origins bekommen KEINE ACAO-Header.
function gateCorsHeaders(req, base) {
  const origin = req.headers.origin;
  if (origin && webAppOriginSet.has(origin)) {
    return { ...base, "Access-Control-Allow-Origin": origin, "Vary": "Origin" };
  }
  return base;
}

// Raw-edge gate: body-size cap + per-IP rate limiting, in front of Next.
function gate(req, res) {
  const pathname = (req.url || "/").split("?")[0];

  // Cheap pre-check: reject oversized bodies before anything buffers them.
  // NOTE: header-only (chunked/lying Content-Length slips through) — the hard
  // enforcement is Traefik maxRequestBodyBytes (see hardening task, pre-deploy).
  const maxBytes = pathname.startsWith("/api/upload/") ? MAX_UPLOAD_BYTES : MAX_REQUEST_BYTES;
  const contentLength = parseInt(req.headers["content-length"] || "0", 10);
  if (contentLength > maxBytes) {
    res.writeHead(413, gateCorsHeaders(req, { "Content-Type": "application/json" }));
    res.end(JSON.stringify({ error: "Payload zu groß", code: "PAYLOAD_TOO_LARGE" }));
    return;
  }

  // Health must never be throttled (Coolify liveness probe).
  if (pathname !== "/api/health") {
    const ip = clientIp(req);
    const limiter = AUTH_PATHS.has(pathname) ? authLimiter : generalLimiter;
    const result = limiter.take(ip);
    if (!result.allowed) {
      res.writeHead(429, gateCorsHeaders(req, {
        "Content-Type": "application/json",
        "Retry-After": String(Math.ceil(result.retryAfterMs / 1000)),
      }));
      res.end(JSON.stringify({ error: "Zu viele Anfragen. Bitte später erneut.", code: "RATE_LIMITED" }));
      return;
    }
  }

  // Web-Messenger-SPA (QR-Login) statisch unter /app bedienen — VOR Next.
  // /api & /socket.io beginnen nicht mit /app und bleiben unberührt.
  if (pathname === "/app" || pathname.startsWith("/app/")) {
    serveWebApp(req, res, pathname);
    return;
  }

  return handler(req, res);
}

app.prepare().then(() => {
  const httpServer = createServer(gate);

  const io = new Server(httpServer, {
    path: '/socket.io/',
    cors: {
      // Web-Messenger-Origins additiv mergen (native Clients senden keinen Origin).
      origin: [...socketCorsOrigins, ...webAppOrigins],
      methods: ['GET', 'POST'],
      credentials: true
    },
    transports: ['websocket', 'polling']
  });

  // Global reference for emitting from API routes
  global.io = io;

  // Auth middleware — verify JWT from handshake
  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token
        || socket.handshake.query?.token
        || socket.handshake.headers?.authorization?.replace('Bearer ', '');
      if (!token) {
        return next(new Error('Authentication required'));
      }

      const decoded = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
      // Token-Widerruf (Audit #14/#16): Account muss aktiv/existent sein und die tokenVersion
      // muss stimmen — sonst ist der Socket-Token widerrufen (Passwort-/E-Mail-Change/Deaktivierung).
      // Alt-Tokens ohne Version (?? 0) matchen den Default 0 (Backward-Compat).
      const user = await prisma.user.findUnique({
        where: { id: decoded.userId },
        select: { isActive: true, isDeleted: true, tokenVersion: true },
      });
      if (!user || user.isDeleted || !user.isActive || (decoded.tokenVersion ?? 0) !== user.tokenVersion) {
        return next(new Error('Invalid token'));
      }
      socket.data.userId = decoded.userId;
      socket.data.email = decoded.email;
      next();
    } catch (err) {
      next(new Error('Invalid token'));
    }
  });

  // User name cache for readable logs
  const userNames = new Map();
  async function resolveUser(id) {
    if (userNames.has(id)) return userNames.get(id);
    try {
      const u = await prisma.user.findUnique({ where: { id }, select: { name: true } });
      if (u) { userNames.set(id, u.name); return u.name; }
    } catch {}
    return id.slice(0, 8);
  }
  function slog(tag, msg) {
    const ts = new Date().toISOString().slice(11, 23);
    console.log(`\x1b[2m${ts}\x1b[0m \x1b[36m[${tag}]\x1b[0m ${msg}`);
  }

  // Client-Telemetrie aus dem Socket-Handshake ableiten (Node lowercased die Header).
  // Phase 2 (X-Client-*): exakt, für neue Builds beider Plattformen.
  // Phase 1 (Fallback): rückwirkend für Alt-Clients aus User-Agent + X-API-Version —
  // Plattform via Darwin/CFNetwork (iOS) bzw. okhttp/android; iOS-Build steckt im
  // Default-URLSession-UA "Schnack/<build>". Android-Build ist bei Alt-Clients nicht
  // rekonstruierbar (OkHttp-UA trägt ihn nicht) → bleibt null.
  function deriveClientInfo(headers) {
    const h = headers || {};
    const ua = h['user-agent'] || null;
    const apiVersion = h['x-api-version'] || null;
    let platform = (h['x-client-platform'] || '').toLowerCase() || null;
    let appVersion = h['x-client-version'] || null;
    let appBuild = h['x-client-build'] || null;
    if (!platform && ua) {
      if (/darwin|cfnetwork/i.test(ua)) platform = 'ios';
      else if (/okhttp|android/i.test(ua)) platform = 'android';
    }
    if (!appBuild && ua) {
      const m = ua.match(/Schnack\/(\S+)/i);
      if (m) appBuild = m[1];
    }
    return { platform, apiVersion, appVersion, appBuild, userAgent: ua };
  }

  // --- 1:1 WebRTC-Call-Signaling (specs/video-calls.md §3) -------------------
  // Server = reiner Relay + Autorisierung + Metadaten. Auth kommt aus dem
  // io.use-JWT oben (proxy.ts greift für Sockets NICHT). `payload` (E2E-SDP/ICE)
  // wird NIE geloggt oder persistiert. Offline-Callee → VoIP-Push (§8).
  const callModule = createCallModule({
    io,
    prisma,
    sendCallPush: (calleeUserId, info) => sendVoipCallPush(prisma, calleeUserId, info),
    log: slog,
  });
  // Backstop-Sweep (§3.5): Ring-Einträge >60 s ohne Answer → "missed".
  setInterval(() => callModule.sweep(), 15_000).unref();

  // --- Live-Standort-Relay (specs/location-sharing.md §3) --------------------
  // Blinder, zustandsloser Relay verschlüsselter Ticks — nichts wird
  // persistiert, `payload` wird nie geloggt.
  const locationModule = createLocationModule({ io, prisma, log: slog });

  // Connection handler
  io.on("connection", async (socket) => {
    const userId = socket.data.userId;
    const name = await resolveUser(userId);
    slog('SOCKET', `Connected: ${name} (${userId.slice(0, 8)})`);

    // Join user-specific room
    socket.join(`user:${userId}`);

    // Auto-join all active conversation rooms (server-authoritative, reconnect-safe).
    // A reconnected socket gets a new id; without this it would only sit in
    // `user:<id>` and miss `message:new` until the client re-emits conversation:join.
    await joinActiveConversationRooms(socket, prisma, userId);

    // Call-Signaling-Handler (call:offer/ringing/answer/ice/reject/cancel/hangup).
    callModule.attach(socket);

    // Live-Standort-Handler (location:live — ephemerer blinder Relay).
    locationModule.attach(socket);

    // Set online in DB (+ Client-Telemetrie mitschreiben). Conditional-Spread:
    // fehlende Header (z. B. Reconnect ohne UA) überschreiben KEINE bekannten Werte.
    const ci = deriveClientInfo(socket.handshake.headers);
    prisma.user.update({
      where: { id: userId },
      data: {
        isOnline: true,
        lastSeen: new Date(),
        ...(ci.platform   ? { lastPlatform:   ci.platform }   : {}),
        ...(ci.apiVersion ? { lastApiVersion: ci.apiVersion } : {}),
        ...(ci.appVersion ? { lastAppVersion: ci.appVersion } : {}),
        ...(ci.appBuild   ? { lastAppBuild:   ci.appBuild }   : {}),
        ...(ci.userAgent  ? { lastUserAgent:  ci.userAgent }  : {}),
      },
    }).catch(() => {});

    // showOnlineStatus/showLastSeen EINMAL bei Connect laden + auf socket.data cachen
    // (Presence-Broadcasts gaten; Disconnect nutzt die gecachten Werte).
    // Fehlende Settings-Row == Default true (Schema-Default).
    let showOnlineStatus = true;
    let showLastSeen = true;
    try {
      const s = await prisma.userSettings.findUnique({
        where: { userId },
        select: { showOnlineStatus: true, showLastSeen: true },
      });
      if (s) {
        showOnlineStatus = s.showOnlineStatus;
        showLastSeen = s.showLastSeen;
      }
    } catch {}
    socket.data.showOnlineStatus = showOnlineStatus;
    socket.data.showLastSeen = showLastSeen;
    // showLastSeen=false → lastSeen: null im Broadcast (Spec §B2 — sonst leakte der
    // Presence-Kanal „zuletzt online" trotz maskierter REST-Responses).
    const broadcastLastSeen = () =>
      socket.data.showLastSeen ? new Date().toISOString() : null;

    // Broadcast online status — nur wenn showOnlineStatus !== false.
    if (socket.data.showOnlineStatus) {
      socket.broadcast.emit('user:online', {
        userId,
        lastSeen: broadcastLastSeen()
      });
    }

    // --- Presence (Foreground/Background) ---
    socket.on('user:presence', async (data) => {
      const online = !!data?.online;
      try {
        await prisma.user.update({
          where: { id: userId },
          data: { isOnline: online, lastSeen: new Date() },
        });
      } catch {}
      if (socket.data.showOnlineStatus) {
        socket.broadcast.emit(online ? 'user:online' : 'user:offline', {
          userId,
          lastSeen: broadcastLastSeen()
        });
      }
    });

    // --- Conversation rooms ---
    // Socket-Hygiene (Spec group-join-v2 §6): nur AKTIVE Mitglieder (leftAt null)
    // dürfen dem Live-Room beitreten. Ex-Mitglieder sehen ihr Archiv nur noch über
    // REST-Reads — ihr Verlauf ist beim Austritt eingefroren, keine Live-Events mehr.
    socket.on('conversation:join', async (conversationId) => {
      try {
        const p = await prisma.conversationParticipant.findUnique({
          where: { conversationId_userId: { conversationId, userId } },
          select: { leftAt: true },
        });
        if (!p || p.leftAt) return;
      } catch (err) {
        console.error('[Socket] join membership check failed:', err);
        return;
      }
      socket.join(`conversation:${conversationId}`);
    });

    socket.on('conversation:leave', (conversationId) => {
      socket.leave(`conversation:${conversationId}`);
    });

    // --- Messages (E2E: server only relays ciphertext) ---
    socket.on('message:send', async (data) => {
      // Socket-Hygiene (Spec group-join-v2 §6): nur AKTIVE Mitglieder dürfen in den Room
      // broadcasten — sonst könnte ein Nichtmitglied/Ex-Mitglied bei allen aktiven Membern
      // eine gefälschte Live-Bubble einblenden (Audit #13/#15). Echter Sende-Pfad ist REST.
      if (!(await isActiveMember(data.conversationId))) return;
      const message = {
        ...data,
        senderId: userId,
        createdAt: new Date().toISOString()
      };

      // Broadcast to conversation room (excluding sender)
      socket.to(`conversation:${data.conversationId}`).emit('message:new', message);

      // Confirm to sender
      socket.emit('message:sent', {
        tempId: data.tempId,
        messageId: data.messageId,
        createdAt: message.createdAt
      });
    });

    // --- Delivery Confirmation ---
    socket.on('message:delivered', async (data) => {
      const { messageId, conversationId } = data;
      if (!messageId) return;

      try {
        const now = new Date();

        await prisma.messageReceipt.updateMany({
          where: { messageId, userId, deliveredAt: null },
          data: { deliveredAt: now },
        });

        // Sender benachrichtigen
        const msg = await prisma.message.findUnique({ where: { id: messageId }, select: { senderId: true } });
        if (msg) {
          io.to(`user:${msg.senderId}`).emit('message:delivered-ack', {
            messageId,
            conversationId,
            userId,
            deliveredAt: now.toISOString(),
          });
        }
      } catch (err) {
        console.error('[Socket] Delivery update error:', err);
      }
    });

    socket.on('message:read', async (data) => {
      const { conversationId } = data;
      const now = new Date();

      // Socket-Hygiene (Spec group-join-v2 §6): Ex-Mitglieder (leftAt != null) setzen
      // KEINE Receipts und bekommen KEIN read-ack — ihr Archiv ist eingefroren.
      try {
        const membership = await prisma.conversationParticipant.findUnique({
          where: { conversationId_userId: { conversationId, userId } },
          select: { leftAt: true },
        });
        if (!membership || membership.leftAt) return;
      } catch (err) {
        console.error('[Socket] read membership check failed:', err);
        return;
      }

      // showReadReceipts des Lesenden laden (Default true wenn keine Row).
      let showReadReceipts = true;
      try {
        const s = await prisma.userSettings.findUnique({
          where: { userId },
          select: { showReadReceipts: true },
        });
        if (s) showReadReceipts = s.showReadReceipts;
      } catch {}

      try {
        // unreadCount + lastReadAt bleiben immer (eigener State des Readers).
        await prisma.conversationParticipant.updateMany({
          where: { conversationId, userId },
          data: { unreadCount: 0, lastReadAt: now },
        });

        if (showReadReceipts) {
          // Receipts als gelesen markieren (+ implizit zugestellt).
          await prisma.messageReceipt.updateMany({
            where: { userId, readAt: null, message: { conversationId } },
            data: { readAt: now, deliveredAt: now },
          });
        } else {
          // Lesebestätigung AUS: NUR deliveredAt setzen (wo null), KEIN readAt.
          // Delivered bleibt immer aktiv (wie WhatsApp: „zugestellt" nicht abschaltbar).
          await prisma.messageReceipt.updateMany({
            where: { userId, deliveredAt: null, message: { conversationId } },
            data: { deliveredAt: now },
          });
        }
      } catch (err) {
        console.error('[Socket] Read update error:', err);
      }

      // read-ack NUR broadcasten, wenn Lesebestätigung aktiv.
      if (showReadReceipts) {
        io.to(`conversation:${conversationId}`).emit('message:read-ack', {
          conversationId,
          userId,
          readAt: now.toISOString(),
        });
      }
    });

    // DEPRECATED (specs/chat-messaging-v2.md §3.2): relayed ohne Persistenz.
    // Clients nutzen stattdessen PATCH /api/conversations/[id]/messages/[messageId],
    // der message:edited per-recipient emittiert UND persistiert (isEdited/editedAt).
    // Handler bleibt vorerst für Alt-Clients stehen — aber mit Membership-Guard (Audit #41):
    // ohne ihn könnte ein Nichtmitglied fremde Nachrichten im Client-State „editieren"/„löschen".
    socket.on('message:edit', async (data) => {
      if (!(await isActiveMember(data.conversationId))) return;
      socket.to(`conversation:${data.conversationId}`).emit('message:edited', {
        messageId: data.messageId,
        content: data.content,
        editedAt: new Date().toISOString()
      });
    });

    socket.on('message:delete', async (data) => {
      if (!(await isActiveMember(data.conversationId))) return;
      socket.to(`conversation:${data.conversationId}`).emit('message:deleted', {
        messageId: data.messageId,
        conversationId: data.conversationId
      });
    });

    // --- Heartbeat (Client sendet alle 60s) ---
    socket.on('heartbeat', () => {
      prisma.user.update({
        where: { id: userId },
        data: { lastSeen: new Date() },
      }).catch(() => {});
    });

    // --- Typing ---
    // Socket-Hygiene (Spec group-join-v2 §6): Ex-Mitglieder (leftAt != null) senden
    // keine Tipp-Indikatoren mehr — nicht relayen. Ein findUnique je Event genügt.
    async function isActiveMember(conversationId) {
      try {
        const p = await prisma.conversationParticipant.findUnique({
          where: { conversationId_userId: { conversationId, userId } },
          select: { leftAt: true },
        });
        return !!p && !p.leftAt;
      } catch (err) {
        console.error('[Socket] typing membership check failed:', err);
        return false;
      }
    }

    socket.on('typing:start', async (data) => {
      if (!(await isActiveMember(data.conversationId))) return;
      socket.to(`conversation:${data.conversationId}`).emit('typing:update', {
        conversationId: data.conversationId,
        userId,
        isTyping: true
      });
    });

    socket.on('typing:stop', async (data) => {
      if (!(await isActiveMember(data.conversationId))) return;
      socket.to(`conversation:${data.conversationId}`).emit('typing:update', {
        conversationId: data.conversationId,
        userId,
        isTyping: false
      });
    });

    // Game Moves gehen jetzt über REST (/api/games/{conversationId}/move)
    // Server emittiert game:update aus dem Move-Endpoint

    // --- Disconnect ---
    socket.on('disconnect', async (reason) => {
      slog('SOCKET', `Disconnected: ${name} (${reason})`);
      try {
        await prisma.user.update({
          where: { id: userId },
          data: { isOnline: false, lastSeen: new Date() },
        });
      } catch (err) {
        slog('ERROR', `Failed to set ${name} offline: ${err.message}`);
      }
      if (socket.data.showOnlineStatus) {
        socket.broadcast.emit('user:offline', {
          userId,
          lastSeen: broadcastLastSeen()
        });
      }
    });
  });

  httpServer.listen(port, hostname, async () => {
    // Reset all users to offline on server start (stale state from previous run)
    await prisma.user.updateMany({ data: { isOnline: false } });
    console.log(`Schnack server ready on http://${hostname}:${port}`);
  });
});
