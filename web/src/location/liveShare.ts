// Standort-Sharing-Service (specs/location-sharing.md) — Web-Pendant zu iOS
// ChatLocationService: (a) statischer Snapshot als E2E-Nachricht, (b) Live-Share mit
// ephemeren `location:live`-Ticks (per-Recipient verschlüsselt, frische Nonce pro Tick,
// §3.4). App-weit max. EIN aktiver Share; der Zustand lebt hier (Modul-Singleton) und
// überlebt damit das Schließen des Chats. KEIN Klartext-Fallback: schlägt Geolocation
// oder Verschlüsselung fehl, wird nichts gesendet (§1/§6 — der Server bleibt blind).
import { encryptForRecipients } from "../crypto/messages";
import { emit } from "../socket/socketClient";
import { useAuthStore } from "../store/authStore";
import { type LocationTick, locationTickJSON } from "../store/chatHelpers";
import { useChatStore } from "../store/chatStore";
import { useLiveLocationStore } from "../store/liveLocationStore";

/** Live-Share-Dauern (Spec §0: 15 min / 1 h / 8 h), in Millisekunden. */
export const LIVE_DURATIONS_MS = {
  m15: 15 * 60_000,
  h1: 60 * 60_000,
  h8: 8 * 60 * 60_000,
} as const;

interface Position {
  lat: number;
  lng: number;
  accuracy: number | null;
}

interface ActiveShare {
  conversationId: string;
  messageId: string;
  myId: string;
  recipientIds: string[]; // aktive Teilnehmer außer mir (Snapshot beim Start, §3.2)
  lastPos: Position;
  lastTickAt: number;
  watchId: number | null;
  heartbeat: ReturnType<typeof setInterval>;
  expiryTimer: ReturnType<typeof setTimeout>;
}

let active: ActiveShare | null = null;

/** Aktuelle Position via navigator.geolocation (§5 Web). Wirft bei Denied/Timeout —
 *  der Aufrufer bricht dann mit Hinweis ab, es wurde NICHTS gesendet. */
function getPosition(): Promise<Position> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      reject(new Error("geolocation unavailable"));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (p) =>
        resolve({
          lat: p.coords.latitude,
          lng: p.coords.longitude,
          accuracy: Number.isFinite(p.coords.accuracy) ? p.coords.accuracy : null,
        }),
      (err) => reject(err),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 10_000 },
    );
  });
}

/** (a) Statischer Standort: einmaliger Snapshot als Nachricht (§2, live:false). */
export async function sendCurrentLocation(conversationId: string): Promise<void> {
  const pos = await getPosition(); // wirft bei verweigerter Permission → nichts gesendet
  const saved = await useChatStore.getState().sendLocation(conversationId, {
    lat: pos.lat,
    lng: pos.lng,
    accuracy: pos.accuracy,
    live: false,
    expiresAt: null,
    label: null,
  });
  if (!saved) throw new Error("send failed");
}

/** (b) Live-Share starten: Start-Nachricht (live:true + expiresAt + Startposition),
 *  danach Ticks via watchPosition (Kadenz §3.5: nie schneller als 1/5 s, Heartbeat ≥10 s). */
export async function startLiveShare(conversationId: string, durationMs: number): Promise<void> {
  await stopLiveShare(); // max. EIN aktiver Share app-weit (Muster iOS)

  const pos = await getPosition();
  const expiresAt = Date.now() + durationMs;
  const saved = await useChatStore.getState().sendLocation(conversationId, {
    lat: pos.lat,
    lng: pos.lng,
    accuracy: pos.accuracy,
    live: true,
    expiresAt,
    label: null,
  });
  if (!saved) throw new Error("send failed");

  const myId = useAuthStore.getState().user?.id ?? "";
  const conv = useChatStore.getState().conversations.find((c) => c.id === conversationId);
  const recipientIds = (conv?.participants ?? []).map((p) => p.id).filter((id) => id !== myId);

  const share: ActiveShare = {
    conversationId,
    messageId: saved.id,
    myId,
    recipientIds,
    lastPos: pos,
    lastTickAt: 0,
    watchId: null,
    heartbeat: setInterval(() => {
      // Heartbeat: auch ohne Bewegung alle ≥10 s ein Tick (§3.5).
      if (active && Date.now() - active.lastTickAt >= 10_000) void emitTick(active, false);
    }, 15_000),
    expiryTimer: setTimeout(() => {
      void stopLiveShare(); // Ablauf: finaler stopped-Tick + Ortung aus (§3.5)
    }, durationMs),
  };
  active = share;

  useLiveLocationStore.getState().setMyShare({ messageId: saved.id, conversationId, expiresAt });
  // Eigene Bubble auf dieselbe Live-Schiene setzen (Pin bewegt sich auch bei mir).
  useLiveLocationStore
    .getState()
    .applyTick(saved.id, myId, { ...pos, ts: Date.now() }, false);

  share.watchId = navigator.geolocation.watchPosition(
    (p) => {
      if (active !== share) return;
      share.lastPos = {
        lat: p.coords.latitude,
        lng: p.coords.longitude,
        accuracy: Number.isFinite(p.coords.accuracy) ? p.coords.accuracy : null,
      };
      // Bewegungs-Ticks nie schneller als 1 Tick / 5 s (Rate-Limit-Budget §3.3).
      if (Date.now() - share.lastTickAt >= 5_000) void emitTick(share, false);
    },
    () => {
      /* Fehler beim Watch: Heartbeat sendet die letzte bekannte Position weiter */
    },
    { enableHighAccuracy: true, maximumAge: 5_000 },
  );
}

/** Live-Share beenden (manuell oder Ablauf): finaler Tick `stopped:true` mit letzter
 *  bekannter Position, Ortung einstellen, eigene Bubble einfrieren (§3.5). */
export async function stopLiveShare(): Promise<void> {
  const share = active;
  if (!share) return;
  active = null;
  clearInterval(share.heartbeat);
  clearTimeout(share.expiryTimer);
  if (share.watchId !== null) navigator.geolocation.clearWatch(share.watchId);

  await emitTick(share, true);
  useLiveLocationStore.getState().markStopped(share.messageId);
  useLiveLocationStore.getState().setMyShare(null);
}

/** Teardown (Logout/Shell-Unmount): Ortung stoppen ohne auf den finalen Tick zu warten. */
export function teardownLiveShare(): void {
  void stopLiveShare();
}

/** Tick per-Recipient verschlüsseln (frische 12-B-Nonce pro Tick pro Recipient, §3.4)
 *  und über `location:live` emitten (§3.2). Encrypt-Fehler → Tick auslassen, NIE Klartext. */
async function emitTick(share: ActiveShare, stopped: boolean): Promise<void> {
  share.lastTickAt = Date.now();
  const tick: LocationTick = {
    lat: share.lastPos.lat,
    lng: share.lastPos.lng,
    accuracy: share.lastPos.accuracy,
    ts: Date.now(),
  };
  const priv = useAuthStore.getState().identityPriv;
  if (priv && share.recipientIds.length > 0) {
    try {
      const payloads = await encryptForRecipients(
        locationTickJSON(tick),
        share.recipientIds,
        priv,
      );
      emit("location:live", {
        conversationId: share.conversationId,
        messageId: share.messageId,
        recipients: payloads.map((p) => ({ userId: p.userId, payload: p.content })),
        stopped,
      });
    } catch {
      if (!stopped) return; // Bewegungs-Tick auslassen; Stop friert lokal trotzdem ein
    }
  }
  // Eigene Bubble mitbewegen (bzw. final einfrieren).
  useLiveLocationStore.getState().applyTick(share.messageId, share.myId, tick, stopped);
}
