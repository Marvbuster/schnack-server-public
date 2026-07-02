/**
 * Socket room helpers.
 *
 * server.js runs as raw source and imports this at runtime (the whole `lib/`
 * dir is COPYed into the Docker prod stage). The prisma client is passed in by
 * the caller — this module never instantiates its own.
 */

/**
 * Auto-join a freshly-connected socket into every active conversation room of
 * the user, so a reconnected socket (new socket id) immediately receives
 * `message:new` etc. without relying on a client-initiated `conversation:join`.
 *
 * Server-authoritative: makes the event flow reconnect-safe independent of the
 * client. Resilient by design — a DB hiccup must never crash the connection
 * handler (the client-driven `conversation:join` remains as a fallback).
 *
 * @param {{ join: (room: string) => void }} socket - the connected socket.io socket
 * @param {{ conversationParticipant: { findMany: Function } }} prisma - prisma client from server.js
 * @param {string} userId - authenticated user id
 * @returns {Promise<number>} number of conversation rooms joined
 */
export async function joinActiveConversationRooms(socket, prisma, userId) {
  try {
    const parts = await prisma.conversationParticipant.findMany({
      where: { userId, leftAt: null },
      select: { conversationId: true },
    });
    for (const { conversationId } of parts) {
      socket.join(`conversation:${conversationId}`);
    }
    return parts.length;
  } catch {
    // DB hiccup: swallow so the connection handler can't crash. The
    // client-initiated `conversation:join` handler still covers room joins.
    return 0;
  }
}
