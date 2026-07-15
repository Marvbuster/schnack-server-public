// 1:1 WebRTC-Call-Signaling — Socket.io-Relay + Autorisierung + Call-Metadaten
// (specs/video-calls.md §3, §7).
//
// server.js läuft als ROHE Quelle und importiert dieses Modul zur Laufzeit —
// deshalb plain JS und unter lib/ (Dockerfile-Prod-Stage COPYt lib/ komplett).
//
// E2E-Prinzip: der Server relayed das Feld `payload` (E2E-verschlüsseltes
// SDP/ICE, Base64) als OPAKEN String. `payload` wird NIE geloggt und NIE
// persistiert — nur Metadaten (wer/wann/Dauer/Status) landen in der Call-Tabelle.
//
// Auth-Architektur: Socket.io geht an der Next16-Middleware proxy.ts VORBEI.
// Die Identität kommt aus dem io.use-JWT (socket.data.userId); sämtliche
// Call-Autorisierung passiert HIER in den Event-Handlern.

import { createRateLimiter } from './rate-limit.js';
import { createCallLogMessage } from './call-log.js';

/** Payload-Größen-Cap: max. 64 KiB Base64 (Base64 ist ASCII → chars == bytes).
 *  Gilt für ALLE payload-tragenden Events (offer/answer/ice) — verhindert
 *  Missbrauch des Relays als Datenkanal (Spec §3.5.5, §10). */
export const MAX_PAYLOAD_B64_CHARS = 64 * 1024;

/** Offer-Rate-Limit: max. 10 call:offer / 60 s pro User (Spec §3.5.4). */
export const OFFER_RATE_LIMIT = { windowMs: 60_000, max: 10 };

/** Renegotiate-Rate-Limit: max. 20 call:renegotiate / 60 s pro User (Spec §16.2.5). */
export const RENEGOTIATE_RATE_LIMIT = { windowMs: 60_000, max: 20 };

/** senderIdentityKey ist ein 32-Byte-Curve25519-Pubkey → Base64 ~44 Zeichen.
 *  Harte Obergrenze, damit das Feld nicht als ungecappter Relay-Datenkanal
 *  missbraucht werden kann (der 64-KiB-Cap gilt nur für `payload`; Spec §3.1/§10). */
export const MAX_IDENTITY_KEY_B64_CHARS = 64;

/** Nicht-leerer String, gecappt auf einen plausiblen Pubkey. @param {unknown} v */
export function isValidIdentityKey(v) {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_IDENTITY_KEY_B64_CHARS;
}

/** Backstop-Sweep: Ring-Einträge älter als 60 s ohne Answer → missed (Spec §3.5). */
export const RING_BACKSTOP_MS = 60_000;

// callId ist client-generierte UUID v4, LOWERCASE (Spec §3.1).
const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** @param {unknown} v */
export function isValidCallId(v) {
  return typeof v === 'string' && UUID_V4_RE.test(v);
}

/** Nicht-leerer Base64-String innerhalb des 64-KiB-Caps. @param {unknown} v */
export function isValidPayload(v) {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_PAYLOAD_B64_CHARS;
}

/**
 * Offer-Autorisierung (Spec §3.5.2–3, Reihenfolge normativ):
 * - Conversation existiert, type=DIRECT
 * - Caller ist AKTIVER Teilnehmer (leftAt=null)
 * - toUserId ist der ANDERE Teilnehmer derselben Conversation
 * - Block-Check: Callee hat Caller blockiert → ebenfalls unauthorized
 *   (bewusst nicht unterscheidbar von "kein Zugriff" — kein Block-Oracle).
 *
 * @param {{ conversation: { findUnique: Function }, contact: { findUnique: Function } }} prisma
 * @param {{ callerId: string, conversationId: string, toUserId: string }} args
 * @returns {Promise<boolean>} true = Anruf erlaubt
 */
export async function authorizeCallOffer(prisma, { callerId, conversationId, toUserId }) {
  const convo = await prisma.conversation.findUnique({
    where: { id: conversationId },
    select: {
      type: true,
      participants: { select: { userId: true, leftAt: true } },
    },
  });
  if (!convo || convo.type !== 'DIRECT') return false;

  const caller = convo.participants.find((p) => p.userId === callerId);
  if (!caller || caller.leftAt) return false;

  if (toUserId === callerId) return false;
  const callee = convo.participants.find((p) => p.userId === toUserId);
  if (!callee) return false;

  // Block-Check: hat der CALLEE den CALLER blockiert?
  const block = await prisma.contact.findUnique({
    where: { userId_contactId: { userId: toUserId, contactId: callerId } },
    select: { isBlocked: true },
  });
  if (block && block.isBlocked) return false;

  return true;
}

/**
 * In-memory Call-State (Spec §3.5): callId → { callerId, calleeId,
 * conversationId, media, answeredBySocketId, answeredAtMs, createdAt }.
 * Nicht persistent — bei Server-Restart laufende Ring-Phasen gehen verloren
 * (Client-Timeouts fangen das).
 *
 * @param {{ now?: () => number }} [opts]
 */
export function createCallRegistry({ now = Date.now } = {}) {
  /** @type {Map<string, { callerId: string, calleeId: string, conversationId: string, media: string, answeredBySocketId: string | null, answeredAtMs: number | null, createdAt: number }>} */
  const calls = new Map();

  return {
    get size() {
      return calls.size;
    },
    /** @param {string} id */
    has(id) {
      return calls.has(id);
    },
    /** @param {string} id */
    get(id) {
      return calls.get(id);
    },
    /**
     * @param {string} id
     * @param {{ callerId: string, calleeId: string, conversationId: string, media: string, payload?: string | null, senderIdentityKey?: string | null }} meta
     * @returns {boolean} false wenn callId bereits vergeben (Spec §3.5.1)
     */
    register(id, { callerId, calleeId, conversationId, media, payload = null, senderIdentityKey = null }) {
      if (calls.has(id)) return false;
      calls.set(id, {
        callerId,
        calleeId,
        conversationId,
        media,
        // TRANSIENT (RAM, nie DB/Log): E2E-opakes Offer für Re-Delivery an einen
        // frisch per VoIP-Push geweckten Callee-Socket (§8). Fällt mit dem Registry-
        // Eintrag weg (Answer/End/60s-Sweep). Server bleibt E2E-blind.
        payload,
        senderIdentityKey,
        answeredBySocketId: null,
        answeredAtMs: null,
        createdAt: now(),
      });
      return true;
    },
    /**
     * Offene (unbeantwortete) Offer für einen Callee — zum erneuten Zustellen an
     * einen frisch verbundenen Socket (VoIP-Push-geweckte App, §8). Der Server
     * relayed das Offer nur EINMAL an den (damals leeren) Room; ohne diese
     * Re-Delivery klingelt CallKit ewig ohne je das Offer zu sehen → "missed".
     * @param {string} userId
     * @returns {{ callId: string, conversationId: string, fromUserId: string, media: string, payload: string, senderIdentityKey: string | null }[]}
     */
    pendingOffersFor(userId) {
      const out = [];
      for (const [id, c] of calls) {
        if (c.calleeId === userId && !c.answeredBySocketId && c.payload) {
          out.push({
            callId: id,
            conversationId: c.conversationId,
            fromUserId: c.callerId,
            media: c.media,
            payload: c.payload,
            senderIdentityKey: c.senderIdentityKey,
          });
        }
      }
      return out;
    },
    /**
     * First-to-answer (Spec §3.4): nur die ERSTE Answer gewinnt.
     * @param {string} id @param {string} socketId
     * @returns {boolean} true = dieser Socket ist der Gewinner
     */
    answer(id, socketId) {
      const c = calls.get(id);
      if (!c || c.answeredBySocketId) return false;
      c.answeredBySocketId = socketId;
      // Dauer-Basis für den Call-Log (§15.3): completed → round((end − answeredAtMs)/1000).
      c.answeredAtMs = now();
      return true;
    },
    /** @param {string} id */
    remove(id) {
      return calls.delete(id);
    },
    /**
     * Backstop-Sweep: unbeantwortete Einträge älter als maxAgeMs entfernen
     * und MIT Metadaten zurückgeben (→ als "missed" finalisieren + Call-Log-
     * Eintrag erzeugen, Spec §3.5/§7.2/§15.3 — callerId/calleeId/
     * conversationId/media werden für Message-Row + Emit gebraucht).
     * @param {number} [maxAgeMs]
     * @returns {{ callId: string, callerId: string, calleeId: string, conversationId: string, media: string }[]}
     */
    sweepUnanswered(maxAgeMs = RING_BACKSTOP_MS) {
      const t = now();
      const missed = [];
      for (const [id, c] of calls) {
        if (!c.answeredBySocketId && t - c.createdAt >= maxAgeMs) {
          missed.push({
            callId: id,
            callerId: c.callerId,
            calleeId: c.calleeId,
            conversationId: c.conversationId,
            media: c.media,
          });
          calls.delete(id);
        }
      }
      return missed;
    },
  };
}

/**
 * Call-Modul: bündelt Registry, Offer-Rate-Limiter, DB-Metadaten und die
 * Socket-Event-Handler. server.js erzeugt EIN Modul und ruft `attach(socket)`
 * pro Connection auf; `sweep()` läuft periodisch als Backstop.
 *
 * @param {{
 *   io: { to: (room: string) => { emit: Function }, sockets?: { adapter?: { rooms?: Map<string, Set<string>> } } },
 *   prisma: any,
 *   sendCallPush?: ((calleeUserId: string, info: { callId: string, fromUserId: string, conversationId: string, media: string }) => Promise<void> | void) | null,
 *   now?: () => number,
 *   log?: (tag: string, msg: string) => void,
 * }} deps
 */
export function createCallModule({ io, prisma, sendCallPush = null, now = Date.now, log = () => {} }) {
  const registry = createCallRegistry({ now });
  const offerLimiter = createRateLimiter({ ...OFFER_RATE_LIMIT, now });
  const renegotiateLimiter = createRateLimiter({ ...RENEGOTIATE_RATE_LIMIT, now });

  // DB-Writes sind fire-and-forget und dürfen das Signaling NIE crashen
  // (z. B. Call-Tabelle noch nicht deployed → P2021). Kein payload im Log.
  function persist(op) {
    Promise.resolve()
      .then(op)
      .catch((err) => {
        log('CALL', `DB write failed: ${err?.code || err?.message || 'unknown'}`);
      });
  }

  function roomSize(room) {
    try {
      return io.sockets?.adapter?.rooms?.get(room)?.size || 0;
    } catch {
      return 0;
    }
  }

  // Timestamp aus der injizierten Uhr (testbar mit Fake-`now`).
  function ts() {
    return new Date(now());
  }

  /**
   * Call-Log-Chat-Eintrag (§15.3): genau EINMAL pro Call an den terminalen
   * Stellen (Einmaligkeit garantiert die Registry — remove()/Sweep-Delete
   * passieren pro callId exakt einmal). Fire-and-forget wie die Call-Writes,
   * UNABHÄNGIG vom Call-Update (das eine darf scheitern, ohne das andere zu
   * verhindern). NIEMALS `payload` hier hineinreichen.
   *
   * @param {{ callId: string, callerId: string, calleeId: string, conversationId: string, media: string }} call
   * @param {{ outcome: string, durationSec?: number | null, endedBy?: string | null }} result
   */
  function persistCallLog(call, result) {
    persist(() => createCallLogMessage({ prisma, io }, call, result));
  }

  /** Registriert alle call:* Handler auf einem authentifizierten Socket. */
  function attach(socket) {
    const userId = socket.data.userId;

    // --- call:offer (Caller) — Validierungs-Reihenfolge normativ (§3.5) ---
    socket.on('call:offer', async (data) => {
      const d = data || {};
      const { callId, conversationId, toUserId, media, payload, senderIdentityKey } = d;

      // Shape-Checks (garbage → drop, kommentarlos)
      if (!isValidCallId(callId)) return;                       // §3.5.1: UUID v4 lowercase
      if (registry.has(callId)) return;                         // §3.5.1: bereits vergeben
      if (typeof conversationId !== 'string' || !conversationId) return;
      if (typeof toUserId !== 'string' || !toUserId) return;
      if (media !== 'audio' && media !== 'video') return;
      if (typeof payload !== 'string' || payload.length === 0) return;
      if (!isValidIdentityKey(senderIdentityKey)) return;       // §3.1: gecappt, kein Relay-Datenkanal

      // §3.5.5: payload > 64 KiB Base64 → drop (billiger Local-Check, VOR der DB).
      if (payload.length > MAX_PAYLOAD_B64_CHARS) return;

      // §3.5.4: Rate-Limit 10 Offers / 60 s pro User → Überschuss: drop.
      // Läuft VOR der DB-Autorisierung (Sicherheit > Spec-Reihenfolge): sonst
      // verbrauchen fehlgeschlagene/bogus Offers (Zufalls-UUIDs) das Fenster NIE
      // und ein einzelner JWT kann ungedrosselt DB-Queries fluten (DoS).
      if (!offerLimiter.take(userId).allowed) return;

      // §3.5.2–3: DIRECT-Conversation + aktive Teilnahme + Block-Check (DB).
      let ok = false;
      try {
        ok = await authorizeCallOffer(prisma, { callerId: userId, conversationId, toUserId });
      } catch (err) {
        log('CALL', `offer authz error: ${err?.message || 'unknown'}`);
        ok = false;
      }
      if (!ok) {
        // Diagnose (server-only, KEIN Oracle an den Client): warum wurde abgelehnt?
        // Läuft nur auf dem seltenen Reject-Pfad. Hilft z. B. beim „sim→iPhone sofort
        // abgelehnt"-Symptom (falscher Conversation-type / verwaiste Block-Row).
        try {
          const c = await prisma.conversation.findUnique({
            where: { id: conversationId },
            select: { type: true, participants: { select: { userId: true, leftAt: true } } },
          });
          const reason = !c
            ? 'convo-not-found'
            : c.type !== 'DIRECT'
              ? `convo-type=${c.type}`
              : !c.participants.some((p) => p.userId === userId && !p.leftAt)
                ? 'caller-not-active-participant'
                : !c.participants.some((p) => p.userId === toUserId)
                  ? 'callee-not-participant'
                  : 'blocked-or-other';
          log('CALL', `offer ${callId.slice(0, 8)} REJECTED unauthorized: ${reason} (${userId.slice(0, 8)} → ${toUserId.slice(0, 8)})`);
        } catch { /* Diagnose best-effort */ }
        // NUR an den Caller-Socket, fromUserId = toUserId (Spec §3.5.2).
        socket.emit('call:reject', { callId, fromUserId: toUserId, reason: 'unauthorized' });
        return;
      }

      // Race-Guard: das await oben kann zwei parallele Offers mit derselben
      // callId beide durchlassen — nur die erste Registrierung gewinnt.
      if (!registry.register(callId, { callerId: userId, calleeId: toUserId, conversationId, media, payload, senderIdentityKey })) return;
      persist(() =>
        prisma.call.create({
          data: {
            id: callId,
            conversationId,
            callerId: userId,
            calleeId: toUserId,
            media,
            status: 'ringing',
            startedAt: ts(),
          },
        }),
      );

      // Relay an ALLE Sockets des Callee (Room, Multi-Device §3.4).
      // fromUserId wird SERVERSEITIG gesetzt (aus dem Socket-JWT), nie vom
      // Client vertraut.
      io.to(`user:${toUserId}`).emit('call:offer', {
        callId,
        conversationId,
        fromUserId: userId,
        media,
        payload,
        senderIdentityKey,
      });

      // Offline-Callee (kein Socket im Room) → VoIP-Push (§8). E2E-konform:
      // NUR Metadaten (callId, Anrufer, media, conversationId) — kein payload.
      if (roomSize(`user:${toUserId}`) === 0 && sendCallPush) {
        Promise.resolve(
          sendCallPush(toUserId, { callId, fromUserId: userId, conversationId, media }),
        ).catch((err) => log('CALL', `VoIP push failed: ${err?.message || 'unknown'}`));
      }

      log('CALL', `offer ${callId.slice(0, 8)} ${userId.slice(0, 8)} → ${toUserId.slice(0, 8)} (${media})`);
    });

    // --- call:ringing (Callee → Caller) ---
    socket.on('call:ringing', (data) => {
      const callId = data?.callId;
      const call = typeof callId === 'string' ? registry.get(callId) : undefined;
      if (!call || call.calleeId !== userId) return;
      io.to(`user:${call.callerId}`).emit('call:ringing', { callId, fromUserId: userId });
    });

    // --- call:answer (Callee → Caller, first-to-answer §3.4) ---
    socket.on('call:answer', (data) => {
      const d = data || {};
      const call = typeof d.callId === 'string' ? registry.get(d.callId) : undefined;
      if (!call || call.calleeId !== userId) return;
      if (!isValidPayload(d.payload)) return;
      if (!isValidIdentityKey(d.senderIdentityKey)) return;

      // Nur die ERSTE Answer gewinnt; jede weitere wird verworfen (§3.4.4) —
      // das Verlierer-Gerät hat bereits answered-elsewhere erhalten.
      if (!registry.answer(d.callId, socket.id)) return;

      persist(() =>
        prisma.call.update({
          where: { id: d.callId },
          data: { status: 'answered', answeredAt: ts() },
        }),
      );

      io.to(`user:${call.callerId}`).emit('call:answer', {
        callId: d.callId,
        fromUserId: userId,
        payload: d.payload,
        senderIdentityKey: d.senderIdentityKey,
      });

      // Übrige Callee-Geräte: Klingeln stoppen, KEIN Missed-Call (§3.4.3).
      // socket.to(room) erreicht alle Room-Sockets AUSSER dem antwortenden.
      socket.to(`user:${call.calleeId}`).emit('call:cancel', {
        callId: d.callId,
        fromUserId: userId,
        reason: 'answered-elsewhere',
      });

      log('CALL', `answer ${d.callId.slice(0, 8)} by ${userId.slice(0, 8)}`);
    });

    // --- call:ice (beide Richtungen, Trickle) ---
    socket.on('call:ice', (data) => {
      const d = data || {};
      const call = typeof d.callId === 'string' ? registry.get(d.callId) : undefined;
      if (!call) return; // unbekannte/beendete callId → kommentarlos ignorieren (§3.3)
      const peerId =
        call.callerId === userId ? call.calleeId : call.calleeId === userId ? call.callerId : null;
      if (!peerId) return; // Dritter → drop
      if (!isValidPayload(d.payload)) return;
      io.to(`user:${peerId}`).emit('call:ice', {
        callId: d.callId,
        fromUserId: userId,
        payload: d.payload,
      });
    });

    // --- call:reject (Callee → Caller; beendet den Call für ALLE Geräte §3.4.5) ---
    socket.on('call:reject', (data) => {
      const d = data || {};
      const call = typeof d.callId === 'string' ? registry.get(d.callId) : undefined;
      if (!call || call.calleeId !== userId) return;
      // Race nach Answer (anderes Gerät): verwerfen (§3.4.4).
      if (call.answeredBySocketId) return;

      const reason = d.reason === 'busy' ? 'busy' : 'declined';
      registry.remove(d.callId);
      // declined UND busy → beide status "declined" (§7.2); endedBy = callee (§15.3).
      persist(() =>
        prisma.call.update({
          where: { id: d.callId },
          data: { status: 'declined', endedAt: ts(), endedBy: 'callee' },
        }),
      );
      persistCallLog({ callId: d.callId, ...call }, { outcome: 'declined', endedBy: 'callee' });

      io.to(`user:${call.callerId}`).emit('call:reject', {
        callId: d.callId,
        fromUserId: userId,
        reason,
      });
      // Übrige Callee-Geräte hören auf zu klingeln (§3.4.5).
      socket.to(`user:${call.calleeId}`).emit('call:cancel', {
        callId: d.callId,
        fromUserId: userId,
        reason: 'answered-elsewhere',
      });

      log('CALL', `reject ${d.callId.slice(0, 8)} by ${userId.slice(0, 8)} (${reason})`);
    });

    // --- call:cancel (Caller, vor Annahme / Ring-Timeout) ---
    socket.on('call:cancel', (data) => {
      const d = data || {};
      const call = typeof d.callId === 'string' ? registry.get(d.callId) : undefined;
      if (!call || call.callerId !== userId) return;
      // Nach Annahme ist hangup der richtige Weg → drop.
      if (call.answeredBySocketId) return;

      registry.remove(d.callId);
      // Caller legt vor Annahme auf / Ring-Timeout → missed, endedBy = caller (§15.3).
      persist(() =>
        prisma.call.update({
          where: { id: d.callId },
          data: { status: 'missed', endedAt: ts(), endedBy: 'caller' },
        }),
      );
      persistCallLog({ callId: d.callId, ...call }, { outcome: 'missed', endedBy: 'caller' });

      io.to(`user:${call.calleeId}`).emit('call:cancel', {
        callId: d.callId,
        fromUserId: userId,
        reason: 'cancelled',
      });

      log('CALL', `cancel ${d.callId.slice(0, 8)} by ${userId.slice(0, 8)}`);
    });

    // --- call:hangup (beide; aktiver Call beendet bzw. ICE-Fail-Teardown) ---
    socket.on('call:hangup', (data) => {
      const d = data || {};
      const call = typeof d.callId === 'string' ? registry.get(d.callId) : undefined;
      if (!call) return;
      const peerId =
        call.callerId === userId ? call.calleeId : call.calleeId === userId ? call.callerId : null;
      if (!peerId) return;

      const failed = d.reason === 'failed';
      // §7.2: hangup ohne reason NACH Answer → completed; reason "failed" →
      // failed (vor oder nach Answer). Defensiv: hangup ohne reason VOR Answer
      // (Clients senden dann eigentlich cancel) → missed.
      const wasAnswered = !!call.answeredBySocketId;
      const status = failed ? 'failed' : wasAnswered ? 'completed' : 'missed';

      // §15.3: endedBy = Seite des Senders; Dauer NUR bei completed
      // (round((now − answeredAtMs)/1000), Basis aus registry.answer()).
      const endedBy = call.callerId === userId ? 'caller' : 'callee';
      const durationSec =
        status === 'completed' && call.answeredAtMs != null
          ? Math.round((now() - call.answeredAtMs) / 1000)
          : null;

      registry.remove(d.callId);
      persist(() =>
        prisma.call.update({
          where: { id: d.callId },
          data: { status, endedAt: ts(), endedBy },
        }),
      );
      persistCallLog({ callId: d.callId, ...call }, { outcome: status, durationSec, endedBy });

      const out = { callId: d.callId, fromUserId: userId };
      if (failed) out.reason = 'failed';
      io.to(`user:${peerId}`).emit('call:hangup', out);

      log('CALL', `hangup ${d.callId.slice(0, 8)} by ${userId.slice(0, 8)} (${status})`);
    });

    // --- call:renegotiate (beide; Audio→Video-Upgrade §16 — ephemerer Blind-Relay) ---
    // KEINE neue Call-Registrierung, kein Persist (weder Call-Row noch Log),
    // kein Registry-Update — der Server relayed das E2E-opake SDP nur weiter.
    // Autorisierungs-Reihenfolge normativ (§16.2): Registry → Teilnehmer → kind
    // → Payload-Cap → Rate-Limit.
    socket.on('call:renegotiate', (data) => {
      const d = data || {};
      const call = typeof d.callId === 'string' ? registry.get(d.callId) : undefined;
      if (!call) return; // unbekannte/beendete callId → kommentarlos drop (§16.2.1)
      const peerId =
        call.callerId === userId ? call.calleeId : call.calleeId === userId ? call.callerId : null;
      if (!peerId) return; // Sender weder caller noch callee → drop (§16.2.2)
      if (d.kind !== 'offer' && d.kind !== 'answer') return; // §16.2.3
      if (!isValidPayload(d.payload)) return; // leer/non-string/>64 KiB → drop (§16.2.4)
      if (!renegotiateLimiter.take(userId).allowed) return; // §16.2.5: 20/60 s pro User

      // Blind-Relay an ALLE Sockets der Gegenseite; fromUserId SERVERSEITIG aus
      // dem Socket-JWT — nie vom Client vertraut. `payload` NIE loggen (§3.5).
      io.to(`user:${peerId}`).emit('call:renegotiate', {
        callId: d.callId,
        fromUserId: userId,
        kind: d.kind,
        payload: d.payload,
      });

      log('CALL', `renegotiate ${d.callId.slice(0, 8)} by ${userId.slice(0, 8)} (${d.kind})`);
    });

    // §8: Frisch verbundener Socket (typisch: per VoIP-Push geweckte iOS-App).
    // Noch offene Offer an DIESEN Callee direkt nachreichen — das ursprüngliche
    // Relay ging an den damals leeren Room. Ohne das klingelt CallKit ohne Offer
    // → 45s → "missed". Direkt an den Socket (nicht Room), payload bleibt opak.
    for (const offer of registry.pendingOffersFor(userId)) {
      socket.emit('call:offer', offer);
      log('CALL', `re-deliver offer ${offer.callId.slice(0, 8)} → ${userId.slice(0, 8)} (fresh socket)`);
    }
  }

  /** Backstop-Sweep (§3.5): >60 s ohne Answer → als "missed" finalisieren.
   *  endedBy bleibt null — niemand hat aktiv beendet (§15.3). */
  function sweep() {
    for (const entry of registry.sweepUnanswered()) {
      persist(() =>
        prisma.call.update({
          where: { id: entry.callId },
          data: { status: 'missed', endedAt: ts() },
        }),
      );
      persistCallLog(entry, { outcome: 'missed', endedBy: null });
      log('CALL', `sweep → missed ${entry.callId.slice(0, 8)}`);
    }
  }

  return { attach, sweep, registry };
}
