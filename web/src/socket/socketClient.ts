// Socket.io-Client (§5.8). Verbindet mit auth.token, Handler-Registry, 60s-Heartbeat.
import { io, type Socket } from "socket.io-client";
import { API_URL } from "../config";

type Handler = (payload: unknown) => void;

let socket: Socket | null = null;
let heartbeat: ReturnType<typeof setInterval> | null = null;
const handlers = new Map<string, Set<Handler>>();

/** Verbindet (oder reconnectet) mit aktuellem JWT. */
export function connectSocket(token: string): Socket {
  disconnectSocket();
  // Leerer API_URL (same-origin-PROD) ⇒ auf die aktuelle Origin verbinden.
  socket = io(API_URL || window.location.origin, {
    path: "/socket.io/",
    transports: ["websocket", "polling"],
    auth: { token },
  });

  // Registrierte Handler wieder anhängen.
  for (const [event, set] of handlers) {
    for (const h of set) socket.on(event, h);
  }

  socket.on("connect", () => {
    startHeartbeat();
  });
  socket.on("disconnect", () => {
    stopHeartbeat();
  });

  return socket;
}

export function disconnectSocket(): void {
  stopHeartbeat();
  if (socket) {
    socket.removeAllListeners();
    socket.disconnect();
    socket = null;
  }
}

function startHeartbeat(): void {
  stopHeartbeat();
  heartbeat = setInterval(() => {
    socket?.emit("heartbeat");
  }, 60_000);
}

function stopHeartbeat(): void {
  if (heartbeat) {
    clearInterval(heartbeat);
    heartbeat = null;
  }
}

/** Registriert einen Event-Handler (überlebt Reconnects). Gibt Deregister-Funktion zurück. */
export function on(event: string, handler: Handler): () => void {
  let set = handlers.get(event);
  if (!set) {
    set = new Set();
    handlers.set(event, set);
  }
  set.add(handler);
  socket?.on(event, handler);
  return () => {
    set?.delete(handler);
    socket?.off(event, handler);
  };
}

/** Sendet ein Event an den Server. */
export function emit(event: string, payload?: unknown): void {
  socket?.emit(event, payload);
}

export function isConnected(): boolean {
  return socket?.connected ?? false;
}
