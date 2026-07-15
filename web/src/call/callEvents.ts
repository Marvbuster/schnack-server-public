// Eingehende call:*-Socket-Events (Server-Relay, video-calls.md §3.3) + Registrierung.
// Logik-Regeln: unbekannte/fremde callId kommentarlos ignorieren, fromUserId-Check,
// Glare §5.3, Busy §3.5, Decrypt-Refetch §6.4, Multi-Device answered-elsewhere §3.4.
// Nutzt die in callStore.ts exportierten Internals (einseitiger Import, kein Zyklus).
import { emit, on } from "../socket/socketClient";
import { useAuthStore } from "../store/authStore";
import {
  addRemoteIce,
  clearAllTimers,
  clearTimer,
  ctx,
  endCall,
  type EndReason,
  failCall,
  flushOutgoingIce,
  flushPendingRemoteIce,
  ICE_TIMEOUT_MS,
  isCurrent,
  markVideoUpgrade,
  RING_TIMEOUT_MS,
  teardownPeer,
  useCallStore,
} from "./callStore";
import {
  myIdentityPubB64,
  openSignal,
  openSignalFrom,
  type SdpPlain,
  sealSignal,
} from "./signalCrypto";

interface OfferEvent {
  callId?: unknown;
  conversationId?: unknown;
  fromUserId?: unknown;
  media?: unknown;
  payload?: unknown;
  senderIdentityKey?: unknown;
}

async function onOffer(p: unknown): Promise<void> {
  const d = (p ?? {}) as OfferEvent;
  if (
    typeof d.callId !== "string" ||
    typeof d.conversationId !== "string" ||
    typeof d.fromUserId !== "string" ||
    (d.media !== "audio" && d.media !== "video") ||
    typeof d.payload !== "string" ||
    typeof d.senderIdentityKey !== "string"
  ) {
    return;
  }
  const { user, identityPriv } = useAuthStore.getState();
  const myId = user?.id ?? "";
  if (!identityPriv || !myId || d.fromUserId === myId) return;

  const s = useCallStore.getState();
  if (s.call?.callId === d.callId) return; // Duplikat

  // Glare (§5.3, Perfect Negotiation): beidseitiger Anruf desselben Paars.
  if (s.phase === "outgoing" && s.call && s.call.peerId === d.fromUserId) {
    if (myId < d.fromUserId) return; // impolite (lexikografisch kleinere userId): Offer ignorieren
    // polite: eigenen Call verwerfen und das eingehende Offer normal behandeln.
    emit("call:cancel", { callId: s.call.callId });
    clearAllTimers();
    teardownPeer();
    useCallStore.setState({
      phase: "idle",
      call: null,
      peerRinging: false,
      connectedAt: null,
      localStream: null,
      remoteStream: null,
      localHasVideo: false,
      remoteHasVideo: false,
    });
  } else if (s.phase !== "idle" && s.phase !== "ended") {
    // Busy ist Client-Verantwortung (§3.5): lokal in aktivem Call → reject busy.
    emit("call:reject", { callId: d.callId, reason: "busy" });
    return;
  }

  // §6.4: Decrypt (mit einmaligem Bundle-Refetch); Fehlschlag → gar nicht erst klingeln.
  const res = await openSignalFrom<SdpPlain>(d.payload, d.senderIdentityKey, d.fromUserId, identityPriv);
  if (!res || typeof res.plain.sdp !== "string") return;

  // Re-Check nach dem await: zwischenzeitlich anderer Call gestartet? → busy.
  const s2 = useCallStore.getState();
  if (s2.call?.callId === d.callId) return;
  if (s2.phase !== "idle" && s2.phase !== "ended") {
    emit("call:reject", { callId: d.callId, reason: "busy" });
    return;
  }
  if (s2.phase === "ended") clearTimer("endedTimer");

  ctx.sessionKey = res.sessionKey;
  ctx.myPub = myIdentityPubB64(identityPriv);
  ctx.remoteOfferSdp = res.plain.sdp;
  ctx.pendingRemoteIce = [];
  useCallStore.setState({
    phase: "incoming",
    call: {
      callId: d.callId,
      conversationId: d.conversationId,
      peerId: d.fromUserId,
      media: d.media,
      direction: "incoming",
    },
    peerRinging: false,
    muted: false,
    cameraOff: false,
    connectedAt: null,
    endReason: null,
    localStream: null,
    remoteStream: null,
    localHasVideo: false,
    remoteHasVideo: false,
  });
  emit("call:ringing", { callId: d.callId });
  // Lokaler Ring-Timeout 45s (§5.2): Klingeln stoppen, „Verpasster Anruf".
  ctx.ringTimer = setTimeout(() => endCall("missed_incoming"), RING_TIMEOUT_MS);
}

async function onAnswer(p: unknown): Promise<void> {
  const d = (p ?? {}) as { callId?: unknown; fromUserId?: unknown; payload?: unknown; senderIdentityKey?: unknown };
  const s = useCallStore.getState();
  if (
    typeof d.callId !== "string" ||
    typeof d.payload !== "string" ||
    !s.call ||
    s.call.callId !== d.callId ||
    s.phase !== "outgoing" ||
    d.fromUserId !== s.call.peerId ||
    !ctx.pc
  ) {
    return;
  }
  const { identityPriv } = useAuthStore.getState();
  if (!identityPriv) return;

  // Decrypt: bestehender Session-Key, sonst §6.4-Pfad (senderIdentityKey + Refetch).
  let plain: SdpPlain | null = null;
  if (ctx.sessionKey) {
    try {
      plain = await openSignal<SdpPlain>(d.payload, ctx.sessionKey);
    } catch {
      /* → Fallback unten */
    }
  }
  if (!plain) {
    const res = await openSignalFrom<SdpPlain>(
      d.payload,
      typeof d.senderIdentityKey === "string" ? d.senderIdentityKey : null,
      s.call.peerId,
      identityPriv,
    );
    if (res) {
      plain = res.plain;
      ctx.sessionKey = res.sessionKey;
    }
  }
  if (!isCurrent(d.callId) || !ctx.pc) return;
  if (!plain || typeof plain.sdp !== "string") {
    // §6.4: nach Answer nicht entschlüsselbar → mit Fehler beenden.
    failCall(d.callId);
    return;
  }

  clearTimer("ringTimer");
  useCallStore.setState({ phase: "connecting" });
  flushOutgoingIce(d.callId);
  try {
    await ctx.pc.setRemoteDescription({ type: "answer", sdp: plain.sdp });
    ctx.remoteDescSet = true;
    await flushPendingRemoteIce();
  } catch {
    if (isCurrent(d.callId)) failCall(d.callId);
    return;
  }
  // ICE-Connectivity-Timeout 15s ab Answer empfangen (§5.2).
  if (isCurrent(d.callId) && useCallStore.getState().phase === "connecting") {
    ctx.iceTimer = setTimeout(() => failCall(d.callId as string), ICE_TIMEOUT_MS);
  }
}

function onRinging(p: unknown): void {
  const d = (p ?? {}) as { callId?: unknown; fromUserId?: unknown };
  const s = useCallStore.getState();
  if (!s.call || s.call.callId !== d.callId || s.phase !== "outgoing") return;
  if (d.fromUserId !== s.call.peerId) return;
  useCallStore.setState({ peerRinging: true });
  // Server hat das Offer autorisiert & relayed → gepufferte Kandidaten raus.
  flushOutgoingIce(s.call.callId);
}

async function onIce(p: unknown): Promise<void> {
  const d = (p ?? {}) as { callId?: unknown; fromUserId?: unknown; payload?: unknown };
  const s = useCallStore.getState();
  if (!s.call || s.call.callId !== d.callId || typeof d.payload !== "string") return;
  if (d.fromUserId !== s.call.peerId) return; // fromUserId-Check (§3.3)
  if (!ctx.pc || !ctx.remoteDescSet) {
    ctx.pendingRemoteIce.push(d.payload); // vor Remote-Description puffern
    return;
  }
  await addRemoteIce(d.payload);
}

function onReject(p: unknown): void {
  const d = (p ?? {}) as { callId?: unknown; fromUserId?: unknown; reason?: unknown };
  const s = useCallStore.getState();
  if (!s.call || s.call.callId !== d.callId || s.phase !== "outgoing") return;
  if (d.fromUserId !== s.call.peerId) return;
  const reason: EndReason =
    d.reason === "busy" ? "busy" : d.reason === "unauthorized" ? "unauthorized" : "declined";
  endCall(reason);
}

function onCancel(p: unknown): void {
  const d = (p ?? {}) as { callId?: unknown; fromUserId?: unknown; reason?: unknown };
  const s = useCallStore.getState();
  if (!s.call || s.call.callId !== d.callId) return;
  const myId = useAuthStore.getState().user?.id ?? "";
  if (d.reason === "answered-elsewhere") {
    // Eigenes anderes Gerät hat übernommen/abgelehnt → still beenden, KEIN Missed (§3.4.3).
    if (d.fromUserId !== myId) return;
    endCall(null);
    return;
  }
  if (d.fromUserId !== s.call.peerId) return;
  // INCOMING; oder CONNECTING beim Callee (Race: Caller-Cancel überholt unsere Answer).
  if (s.phase !== "incoming" && !(s.phase === "connecting" && s.call.direction === "incoming"))
    return;
  endCall("missed_incoming"); // Caller hat vor Annahme aufgelegt / Ring-Timeout
}

/**
 * Audio→Video-Upgrade (§16): Renegotiation-SDP der Gegenseite. kind="offer" →
 * setRemoteDescription + Answer zurück (beide Seiten wechseln ins Video-Layout, §16.3);
 * kind="answer" → setRemoteDescription. Glare per Perfect Negotiation (§16.4): der Peer
 * mit lexikografisch KLEINERER userId ist impolite und ignoriert das eingehende Offer,
 * der polite Peer rollt sein pending Offer zurück. Fehler → ignorieren, Audio läuft weiter.
 */
async function onRenegotiate(p: unknown): Promise<void> {
  const d = (p ?? {}) as { callId?: unknown; fromUserId?: unknown; kind?: unknown; payload?: unknown };
  const s = useCallStore.getState();
  if (
    typeof d.callId !== "string" ||
    typeof d.payload !== "string" ||
    (d.kind !== "offer" && d.kind !== "answer") ||
    !s.call ||
    s.call.callId !== d.callId ||
    d.fromUserId !== s.call.peerId || // fromUserId-Check (§3.3)
    (s.phase !== "connecting" && s.phase !== "connected") ||
    !ctx.pc
  ) {
    return;
  }
  const { user, identityPriv } = useAuthStore.getState();
  if (!user || !identityPriv) return;

  // Decrypt: Session-Key des Calls; Fehlschlag → §6.4-Refetch-on-Fail (Event hat KEIN
  // senderIdentityKey-Feld); danach ignorieren — Call läuft als Audio weiter (§16.2).
  let plain: SdpPlain | null = null;
  if (ctx.sessionKey) {
    try {
      plain = await openSignal<SdpPlain>(d.payload, ctx.sessionKey);
    } catch {
      /* → Bundle-Refetch unten */
    }
  }
  if (!plain) {
    const res = await openSignalFrom<SdpPlain>(d.payload, null, s.call.peerId, identityPriv);
    if (res) {
      plain = res.plain;
      ctx.sessionKey = res.sessionKey;
    }
  }
  if (!plain || typeof plain.sdp !== "string") return;
  if (!isCurrent(d.callId) || !ctx.pc) return;

  const pc = ctx.pc;
  if (d.kind === "offer") {
    const polite = user.id > s.call.peerId; // kleinere userId = impolite (§16.4)
    const collision = ctx.makingOffer || pc.signalingState !== "stable";
    if (collision && !polite) return; // impolite: eigenes Offer gewinnt
    try {
      // Rollback NUR bei echtem lokalem Offer im signalingState — sonst (makingOffer=true,
      // createOffer noch in-flight, State noch "stable") wirft rollback InvalidStateError,
      // das Remote-Offer würde nie applied und beide Peers blieben im Upgrade hängen (§16.4).
      if (pc.signalingState !== "stable") await pc.setLocalDescription({ type: "rollback" }); // polite: nachgeben
      await pc.setRemoteDescription({ type: "offer", sdp: plain.sdp });
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      if (!isCurrent(d.callId) || !ctx.sessionKey) return;
      const payload = await sealSignal({ sdp: answer.sdp ?? "" }, ctx.sessionKey);
      if (!isCurrent(d.callId)) return;
      emit("call:renegotiate", { callId: d.callId, kind: "answer", payload });
      markVideoUpgrade();
    } catch {
      /* Renegotiation-Fehler → kein Teardown, Audio bleibt (§16.2) */
    }
  } else {
    if (pc.signalingState !== "have-local-offer") return; // stale/verwaiste Answer
    try {
      await pc.setRemoteDescription({ type: "answer", sdp: plain.sdp });
      markVideoUpgrade();
    } catch {
      /* dito: ignorieren */
    }
  }
}

function onHangup(p: unknown): void {
  const d = (p ?? {}) as { callId?: unknown; fromUserId?: unknown; reason?: unknown };
  const s = useCallStore.getState();
  if (!s.call || s.call.callId !== d.callId) return;
  if (d.fromUserId !== s.call.peerId) return;
  endCall(d.reason === "failed" ? "failed" : "completed");
}

/**
 * Registriert die call:*-Handler (Handler-Registry überlebt Reconnects, wie events.ts).
 * Rückgabe = Teardown; beendet einen laufenden Call sauber (Logout/Unmount).
 */
export function registerCallEvents(): () => void {
  const offs = [
    on("call:offer", (p) => void onOffer(p)),
    on("call:ringing", onRinging),
    on("call:answer", (p) => void onAnswer(p)),
    on("call:ice", (p) => void onIce(p)),
    on("call:renegotiate", (p) => void onRenegotiate(p)),
    on("call:reject", onReject),
    on("call:cancel", onCancel),
    on("call:hangup", onHangup),
  ];
  return () => {
    for (const off of offs) off();
    const s = useCallStore.getState();
    if (s.call) {
      if (s.phase === "outgoing") emit("call:cancel", { callId: s.call.callId });
      else if (s.phase === "incoming") emit("call:reject", { callId: s.call.callId, reason: "declined" });
      else if (s.phase === "connecting" || s.phase === "connected")
        emit("call:hangup", { callId: s.call.callId });
    }
    endCall(null);
    useCallStore.setState({ available: null });
  };
}
