// Call-Log-Chat-Nachrichten (specs/video-calls.md §15) — server-generierte
// System-Message im Chat-Verlauf bei jedem terminalen Call-Ende.
//
// Mechanismus (§15.1, ENTSCHIEDEN): bestehender System-Nachrichten-Mechanismus
// (contentType 'system', type 'TEXT', KEINE MessageRecipient-/Receipt-Rows) —
// dadurch greifen alle bestehenden Guards (kein Edit, keine Reaktionen) und das
// zentrierte Fallback-Rendering der Clients automatisch. content ist ein
// strukturiertes JSON (Clients lokalisieren selbst, de/en/fr).
//
// E2E-Prinzip: hier fließt AUSSCHLIESSLICH Call-Metadatenwissen, das der Server
// ohnehin in der Call-Tabelle hat (wer/wann/wie lange/Ausgang). NIEMALS das
// Signaling-`payload` (SDP/ICE-Ciphertext) — es wird hier weder übergeben noch
// persistiert noch geloggt.
//
// server.js läuft als rohe Quelle → plain JS unter lib/ (Dockerfile-Prod-Stage
// COPYt lib/ komplett, §15.3 Deployment-Check).

/**
 * Baut den content-JSON-String (§15.2, Feldnamen exakt + case-sensitive):
 * {"kind":"call","callId":…,"media":…,"outcome":…,"durationSec":…,"endedBy":…}
 *
 * @param {{
 *   callId: string,
 *   media: 'audio' | 'video',
 *   outcome: 'completed' | 'declined' | 'missed' | 'failed',
 *   durationSec?: number | null,
 *   endedBy?: 'caller' | 'callee' | null,
 * }} fields
 * @returns {string}
 */
export function buildCallLogContent({ callId, media, outcome, durationSec = null, endedBy = null }) {
  return JSON.stringify({ kind: 'call', callId, media, outcome, durationSec, endedBy });
}

/**
 * Erzeugt die Call-Log-Message-Row, aktualisiert die Conversation
 * (lastMessageAt + Auto-Unhide) und emittiert `message:new` an BEIDE
 * User-Rooms (§15.2) — bewusst NICHT zusätzlich an `conversation:<id>`
 * (sonst Doppel-Delivery an Sockets, die in beiden Rooms sind).
 *
 * KEIN unreadCount-Increment, KEINE Receipts, KEIN Push (§15.2).
 *
 * Wird vom Aufrufer (lib/calls.js) im persist()-Fire-and-forget-Pattern
 * ausgeführt: DB-Fehler crashen das Signaling NIE und sind unabhängig vom
 * Call-Update (§15.3).
 *
 * @param {{ prisma: any, io: { to: (room: string) => { emit: Function } } }} deps
 * @param {{ callId: string, conversationId: string, callerId: string, calleeId: string, media: string }} call
 * @param {{ outcome: string, durationSec?: number | null, endedBy?: string | null }} result
 * @returns {Promise<object>} die erzeugte Message-Row
 */
export async function createCallLogMessage(
  { prisma, io },
  { callId, conversationId, callerId, calleeId, media },
  { outcome, durationSec = null, endedBy = null },
) {
  // senderId = IMMER callerId (§15.2) — Richtung leiten Clients über die
  // normale isMine-Logik ab, KEIN eigenes direction-Feld.
  const message = await prisma.message.create({
    data: {
      conversationId,
      senderId: callerId,
      type: 'TEXT',
      contentType: 'system',
      content: buildCallLogContent({ callId, media, outcome, durationSec, endedBy }),
    },
  });

  // Echtzeit direkt nach erfolgreichem Create (id/createdAt aus der DB):
  // Payload wie der Legacy-Pfad in messages/route.ts (Message-Spalten +
  // media: []; kein tempId, kein x3dh, kein encMediaKey).
  const payload = { ...message, media: [] };
  io.to(`user:${callerId}`).emit('message:new', payload);
  io.to(`user:${calleeId}`).emit('message:new', payload);

  // Conversation-Seiteneffekte (§15.2): Chat sortiert hoch + Auto-Unhide für
  // aktive Teilnehmer (wie der REST-Send-Pfad). GROUP-irrelevant (Calls sind
  // DIRECT-only), leftAt-Guard trotzdem konsistent.
  await prisma.conversationParticipant.updateMany({
    where: { conversationId, leftAt: null, hiddenAt: { not: null } },
    data: { hiddenAt: null },
  });
  await prisma.conversation.update({
    where: { id: conversationId },
    data: { lastMessageAt: message.createdAt },
  });

  return message;
}
