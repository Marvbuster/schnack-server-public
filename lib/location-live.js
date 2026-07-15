// Live-Standort-Relay — ephemeres Socket-Event `location:live`
// (specs/location-sharing.md §3).
//
// server.js läuft als ROHE Quelle und importiert dieses Modul zur Laufzeit —
// deshalb plain JS und unter lib/ (Dockerfile-Prod-Stage COPYt lib/ komplett).
//
// E2E-Prinzip: der Server relayed pro Empfänger dessen `payload` (E2E-
// verschlüsseltes Koordinaten-JSON, Base64) als OPAKEN String. `payload` wird
// NIE geloggt und NIE persistiert — Ticks sind vollständig flüchtig (§3.3.2):
// kein Decrypt-Versuch, keine DB-Zeile, kein Log-Inhalt.
//
// Auth-Architektur: Socket.io geht an der Next16-Middleware proxy.ts VORBEI.
// Die Identität kommt aus dem io.use-JWT (socket.data.userId); die
// Autorisierung (aktive Teilnahme an der Conversation) passiert HIER.

import { createRateLimiter } from './rate-limit.js';

/** Payload-Größen-Cap: max. 8 KiB Base64 pro Recipient-Payload (Base64 ist
 *  ASCII → chars == bytes). Spec §3.1/§3.3.3 — ein Koordinaten-Tick ist winzig;
 *  der Cap verhindert Missbrauch des blinden Relays als Datenkanal. */
export const MAX_PAYLOAD_B64_CHARS = 8 * 1024;

/** Rate-Limit: max. 30 `location:live` / 60 s pro User (Spec §3.3.3) —
 *  Überschuss: drop (kommentarlos). */
export const LIVE_RATE_LIMIT = { windowMs: 60_000, max: 30 };

/** Nicht-leerer Base64-String innerhalb des 8-KiB-Caps. @param {unknown} v */
export function isValidPayload(v) {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_PAYLOAD_B64_CHARS;
}

/**
 * Location-Live-Modul: bündelt Rate-Limiter und den Socket-Event-Handler.
 * server.js erzeugt EIN Modul und ruft `attach(socket)` pro Connection auf
 * (Muster wie createCallModule in lib/calls.js).
 *
 * @param {{
 *   io: { to: (room: string) => { emit: Function } },
 *   prisma: { conversation: { findUnique: Function } },
 *   now?: () => number,
 *   log?: (tag: string, msg: string) => void,
 * }} deps
 */
export function createLocationModule({ io, prisma, now = Date.now, log = () => {} }) {
  const limiter = createRateLimiter({ ...LIVE_RATE_LIMIT, now });

  /** Registriert den location:live Handler auf einem authentifizierten Socket. */
  function attach(socket) {
    const userId = socket.data.userId;

    // --- location:live (Sender → Server → blinder Relay, §3.2/§3.3) ---------
    socket.on('location:live', async (data) => {
      const d = data || {};
      const { conversationId, messageId, recipients, stopped } = d;

      // Shape-Checks (garbage → drop, kommentarlos). messageId ist opake
      // Routing-Info für Clients — nur der String-Typ wird geprüft (§3.3.2).
      if (typeof conversationId !== 'string' || !conversationId) return;
      if (typeof messageId !== 'string' || !messageId) return;
      if (!Array.isArray(recipients) || recipients.length === 0) return;
      if (stopped !== undefined && typeof stopped !== 'boolean') return;
      for (const r of recipients) {
        if (!r || typeof r.userId !== 'string' || !r.userId) return;
        // §3.3.3: payload > 8 KiB Base64 → drop (billiger Local-Check, VOR der DB).
        if (!isValidPayload(r.payload)) return;
      }

      // §3.3.3: Rate-Limit 30 Ticks / 60 s pro User → Überschuss: drop.
      // Läuft VOR der DB-Autorisierung, damit ein einzelner JWT die DB nicht
      // ungedrosselt mit Lookups fluten kann (wie in lib/calls.js).
      if (!limiter.take(userId).allowed) return;

      // §3.3.1: Sender MUSS aktiver Teilnehmer (leftAt = null) der Conversation
      // sein — sonst drop (kommentarlos, kein Oracle an den Client).
      let convo = null;
      try {
        convo = await prisma.conversation.findUnique({
          where: { id: conversationId },
          select: { participants: { select: { userId: true, leftAt: true } } },
        });
      } catch (err) {
        log('LOCATION', `authz error: ${err?.message || 'unknown'}`);
        return;
      }
      if (!convo) return;
      const sender = convo.participants.find((p) => p.userId === userId);
      if (!sender || sender.leftAt) return;

      // Aktive Teilnehmer als Relay-Whitelist; Nicht-Teilnehmer werden
      // GEFILTERT (kein Relay an Fremde), der Rest normal zugestellt (§3.3.1).
      const active = new Set(
        convo.participants.filter((p) => !p.leftAt).map((p) => p.userId),
      );

      // Blinder Relay (§3.3): jeder Empfänger bekommt GENAU seinen Blob in
      // seinen Room user:<id> (alle Geräte). fromUserId wird SERVERSEITIG
      // gesetzt (aus dem Socket-JWT), nie vom Client vertraut.
      for (const r of recipients) {
        if (r.userId === userId) continue; // Sender relayed nicht an sich selbst
        if (!active.has(r.userId)) continue;
        io.to(`user:${r.userId}`).emit('location:live', {
          conversationId,
          messageId,
          fromUserId: userId,
          payload: r.payload,
          stopped: Boolean(stopped),
        });
      }
      // KEIN Log des Inhalts — Ticks sind ephemär, payload bleibt opak (§3.3.2).
    });
  }

  return { attach };
}
