import { NextRequest } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAdminApi, adminUnauthorizedResponse } from '@/lib/admin-auth';
import { cleanupStaleOnlineStatus } from '@/lib/presence';

// Presence-Livestream für die Admin-Benutzerliste (SSE, specs/api-rest.md:
// Admin-Routen sind KEIN Cross-Platform-Contract — nur die Web-Konsole).
//
// Contract:
//   GET /api/admin/users/stream   (Cookie: admin_session)
//   → 200 text/event-stream
//   Sofort nach Connect und dann alle ~5 s:
//     : hb                                        ← Kommentar-Heartbeat (Proxies)
//     event: presence
//     data: {"users":[{"id":…,"isOnline":…,"lastSeen":ISO|null}]}
//   → 401 (JSON, ADMIN_UNAUTHORIZED) ohne gültiges Admin-Cookie.
//
// Bewusst simpel gehalten: periodischer DB-Snapshot statt Kopplung an
// server.js/global.io-Interna — robust gegen Socket-Refactorings und
// funktioniert auch, wenn Presence nur via Stale-Cleanup kippt.

export const dynamic = 'force-dynamic';

const PUSH_INTERVAL_MS = 5_000;

const encoder = new TextEncoder();

async function presenceSnapshot(): Promise<string> {
  // Gleiche Frische-Garantie wie GET /api/admin/users: erst Stale-User kippen.
  await cleanupStaleOnlineStatus();
  const users = await prisma.user.findMany({
    select: { id: true, isOnline: true, lastSeen: true },
  });
  // JSON.stringify serialisiert lastSeen (Date) als ISO-String.
  return `event: presence\ndata: ${JSON.stringify({ users })}\n\n`;
}

export async function GET(request: NextRequest) {
  try {
    requireAdminApi(request);
  } catch {
    return adminUnauthorizedResponse(request);
  }

  let interval: ReturnType<typeof setInterval> | null = null;
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (interval) clearInterval(interval);
        try {
          controller.close();
        } catch {
          // Controller war bereits geschlossen (z. B. nach cancel()) — ok.
        }
      };

      const push = async () => {
        if (closed) return;
        try {
          const frame = await presenceSnapshot();
          if (closed) return; // Client ist während der DB-Query gegangen.
          controller.enqueue(encoder.encode(': hb\n\n'));
          controller.enqueue(encoder.encode(frame));
        } catch {
          // DB-Fehler oder Client weg → Stream sauber beenden; die EventSource
          // im Browser reconnected automatisch.
          cleanup();
        }
      };

      // Client-Disconnect (Tab zu, Navigation) → Interval stoppen, kein Leak.
      request.signal.addEventListener('abort', cleanup);

      interval = setInterval(() => {
        void push();
      }, PUSH_INTERVAL_MS);
      void push(); // Initial-Snapshot sofort, nicht erst nach 5 s.
    },
    cancel() {
      // Reader-seitiger Abbruch (z. B. res.body.cancel()) — Interval stoppen.
      closed = true;
      if (interval) clearInterval(interval);
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      // nginx & Co.: Response nicht puffern, sonst kommen Events gebündelt.
      'X-Accel-Buffering': 'no',
    },
  });
}
