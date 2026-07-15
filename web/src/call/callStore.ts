// Call-Store: 1:1-WebRTC-Anrufe nach video-calls.md — Zustandsautomat §5.1,
// Timeouts §5.2 (Ring 45s / ICE 15s / Reconnect 15s), E2E-Signaling §6 (SDP/ICE
// per-recipient verschlüsselt im Feld `payload`). Die eingehenden call:*-Socket-Events
// verarbeitet callEvents.ts (importiert die hier exportierten Internals; kein Zyklus).
// Feld-Namen der Socket-Payloads sind case-sensitive plattform-identisch (§3.1).
import { create } from "zustand";
import { fetchIceServers } from "../api/calls";
import { emit } from "../socket/socketClient";
import { useAuthStore } from "../store/authStore";
import { createPeer, getCameraStream, getLocalMedia, type MediaKind } from "./peer";
import {
  type IcePlain,
  myIdentityPubB64,
  openSignal,
  sealSignal,
  sessionKeyForPeer,
} from "./signalCrypto";

export const RING_TIMEOUT_MS = 45_000;
export const ICE_TIMEOUT_MS = 15_000;
const ENDED_DISMISS_MS = 3_000;

export type CallPhase = "idle" | "outgoing" | "incoming" | "connecting" | "connected" | "ended";

/** Sprach-neutrale End-Sentinels — Lokalisierung erst zur Renderzeit (i18n-Regel). */
export type EndReason =
  | "completed"
  | "declined"
  | "busy"
  | "missed"
  | "missed_incoming"
  | "failed"
  | "unauthorized"
  | "unavailable"
  | "media_denied";

export interface ActiveCall {
  callId: string;
  conversationId: string;
  peerId: string;
  media: MediaKind;
  direction: "outgoing" | "incoming";
}

interface CallState {
  phase: CallPhase;
  call: ActiveCall | null;
  peerRinging: boolean; // OUTGOING: call:ringing empfangen
  muted: boolean;
  cameraOff: boolean;
  connectedAt: number | null;
  endReason: EndReason | null;
  available: boolean | null; // null = noch nicht geprüft; false = 503 → Buttons ausblenden
  localStream: MediaStream | null;
  remoteStream: MediaStream | null;
  localHasVideo: boolean; // lokaler Video-Track existiert (initial ODER per Upgrade §16)
  remoteHasVideo: boolean; // Remote-Stream führt einen Video-Track (Avatar-Fallback sonst)

  checkAvailability: () => Promise<void>;
  startCall: (conversationId: string, peerId: string, media: MediaKind) => Promise<void>;
  accept: () => Promise<void>;
  reject: () => void;
  hangup: () => void;
  toggleMute: () => void;
  toggleCamera: () => void;
  enableCamera: () => Promise<void>;
  dismissEnded: () => void;
}

// ---- Nicht-reaktiver Call-Kontext (PeerConnection, Keys, Timer, Queues) ----
type Timer = ReturnType<typeof setTimeout> | null;
export const ctx = {
  pc: null as RTCPeerConnection | null,
  localStream: null as MediaStream | null,
  sessionKey: null as Uint8Array | null,
  myPub: "",
  remoteOfferSdp: null as string | null, // INCOMING: entschlüsseltes SDP bis zum Accept
  remoteDescSet: false,
  pendingRemoteIce: [] as string[], // verschlüsselte ICE-Payloads vor Remote-Description
  holdOutgoingIce: false, // Caller: eigene Kandidaten bis ringing/answer puffern
  outgoingIce: [] as string[], // (Server droppt call:ice, solange das Offer noch autorisiert wird)
  makingOffer: false, // Perfect Negotiation (§16.4): eigenes Renegotiate-Offer in Arbeit
  ringTimer: null as Timer,
  iceTimer: null as Timer,
  reconnectTimer: null as Timer,
  endedTimer: null as Timer,
};

export function clearTimer(name: "ringTimer" | "iceTimer" | "reconnectTimer" | "endedTimer"): void {
  const t = ctx[name];
  if (t) clearTimeout(t);
  ctx[name] = null;
}

export function clearAllTimers(): void {
  clearTimer("ringTimer");
  clearTimer("iceTimer");
  clearTimer("reconnectTimer");
  clearTimer("endedTimer");
}

export function teardownPeer(): void {
  if (ctx.pc) {
    ctx.pc.onicecandidate = null;
    ctx.pc.ontrack = null;
    ctx.pc.oniceconnectionstatechange = null;
    ctx.pc.onnegotiationneeded = null;
    ctx.pc.close();
    ctx.pc = null;
  }
  ctx.makingOffer = false;
  ctx.localStream?.getTracks().forEach((t) => t.stop());
  ctx.localStream = null;
  ctx.sessionKey = null;
  ctx.remoteOfferSdp = null;
  ctx.remoteDescSet = false;
  ctx.pendingRemoteIce = [];
  ctx.holdOutgoingIce = false;
  ctx.outgoingIce = [];
}

/**
 * Call beenden. reason=null → still zurück zu IDLE (selbst aufgelegt / answered-elsewhere),
 * sonst kurzer ENDED-Status, der sich nach ENDED_DISMISS_MS selbst wegräumt.
 */
export function endCall(reason: EndReason | null): void {
  clearAllTimers();
  teardownPeer();
  if (reason === null) {
    useCallStore.setState({
      phase: "idle",
      call: null,
      peerRinging: false,
      connectedAt: null,
      endReason: null,
      localStream: null,
      remoteStream: null,
      localHasVideo: false,
      remoteHasVideo: false,
    });
    return;
  }
  useCallStore.setState({
    phase: "ended",
    peerRinging: false,
    connectedAt: null,
    endReason: reason,
    localStream: null,
    remoteStream: null,
    localHasVideo: false,
    remoteHasVideo: false,
  });
  ctx.endedTimer = setTimeout(() => useCallStore.getState().dismissEnded(), ENDED_DISMISS_MS);
}

/** ICE-Fail/-Timeout (§5.2): Teardown + call:hangup {reason:"failed"} → ENDED. */
export function failCall(callId: string): void {
  emit("call:hangup", { callId, reason: "failed" });
  endCall("failed");
}

export function isCurrent(callId: string): boolean {
  return useCallStore.getState().call?.callId === callId;
}

// ---- Trickle-ICE (senden) ----
async function sendLocalIce(callId: string, c: RTCIceCandidate): Promise<void> {
  if (!isCurrent(callId) || !ctx.sessionKey) return;
  const plain: IcePlain = {
    candidate: c.candidate,
    sdpMid: c.sdpMid,
    sdpMLineIndex: c.sdpMLineIndex,
  };
  // Frische Nonce pro Kandidat (§6.1) — macht sealSignal/sealWire.
  const payload = await sealSignal(plain, ctx.sessionKey);
  if (!isCurrent(callId)) return;
  if (ctx.holdOutgoingIce) ctx.outgoingIce.push(payload);
  else emit("call:ice", { callId, payload });
}

export function flushOutgoingIce(callId: string): void {
  ctx.holdOutgoingIce = false;
  for (const payload of ctx.outgoingIce.splice(0)) emit("call:ice", { callId, payload });
}

// ---- Trickle-ICE (empfangen) ----
export async function addRemoteIce(payloadB64: string): Promise<void> {
  if (!ctx.pc || !ctx.sessionKey) return;
  try {
    const c = await openSignal<IcePlain>(payloadB64, ctx.sessionKey);
    if (typeof c.candidate !== "string") return;
    await ctx.pc.addIceCandidate({
      candidate: c.candidate,
      sdpMid: c.sdpMid,
      sdpMLineIndex: c.sdpMLineIndex ?? undefined,
    });
  } catch {
    /* einzelnen kaputten Kandidaten defensiv ignorieren (§6.2) */
  }
}

export async function flushPendingRemoteIce(): Promise<void> {
  const queued = ctx.pendingRemoteIce.splice(0);
  for (const payload of queued) await addRemoteIce(payload);
}

// ---- ICE-Zustands-Maschine (§5.1/§5.2) ----
function handleIceState(callId: string, state: RTCIceConnectionState): void {
  const s = useCallStore.getState();
  if (s.call?.callId !== callId) return;
  if (state === "connected" || state === "completed") {
    clearTimer("iceTimer");
    clearTimer("reconnectTimer");
    if (s.phase === "connecting" || s.phase === "connected") {
      useCallStore.setState({ phase: "connected", connectedAt: s.connectedAt ?? Date.now() });
    }
  } else if (state === "disconnected") {
    // CONNECTED + disconnected: 15s-Reconnect-Fenster, dann FAILED (kein ICE-Restart in v1).
    if (s.phase === "connected" && !ctx.reconnectTimer) {
      ctx.reconnectTimer = setTimeout(() => failCall(callId), ICE_TIMEOUT_MS);
    }
  } else if (state === "failed") {
    if (s.phase === "connecting" || s.phase === "connected") failCall(callId);
  }
}

function peerCallbacks(callId: string) {
  return {
    onIceCandidate: (c: RTCIceCandidate) => {
      void sendLocalIce(callId, c);
    },
    onTrack: (stream: MediaStream) => {
      // remoteHasVideo mitführen: ontrack feuert auch für den per Renegotiation (§16)
      // nachgereichten Video-Track — bis dahin Avatar-Fallback (§13.3).
      if (isCurrent(callId))
        useCallStore.setState({
          remoteStream: stream,
          remoteHasVideo: stream.getVideoTracks().length > 0,
        });
    },
    onIceState: (state: RTCIceConnectionState) => handleIceState(callId, state),
  };
}

// ---- Audio→Video-Upgrade (Renegotiation, §16) ----

/**
 * Perfect-Negotiation-Sender (§16.1/§16.4): onnegotiationneeded → Offer bauen, E2E-sealen,
 * call:renegotiate {kind:"offer"} emitten. Bricht still ab, wenn zwischenzeitlich ein
 * Remote-Offer den signalingState verlassen hat (Glare — der Zyklus feuert später erneut).
 */
export async function sendRenegotiateOffer(callId: string): Promise<void> {
  const pc = ctx.pc;
  if (!pc || !ctx.sessionKey || !isCurrent(callId)) return;
  try {
    ctx.makingOffer = true;
    const offer = await pc.createOffer();
    if (!isCurrent(callId) || pc.signalingState !== "stable") return;
    await pc.setLocalDescription(offer);
    const payload = await sealSignal({ sdp: offer.sdp ?? "" }, ctx.sessionKey);
    if (isCurrent(callId)) emit("call:renegotiate", { callId, kind: "offer", payload });
  } catch {
    /* Renegotiation-Fehler → Call läuft als Audio weiter, kein Teardown (§16.2) */
  } finally {
    ctx.makingOffer = false;
  }
}

/** Beide Seiten wechseln mit der Renegotiation ins Video-Layout (§16.3). */
export function markVideoUpgrade(): void {
  const s = useCallStore.getState();
  if (s.call && s.call.media !== "video")
    useCallStore.setState({ call: { ...s.call, media: "video" } });
}

function isMediaDenied(e: unknown): boolean {
  return (
    e instanceof DOMException &&
    (e.name === "NotAllowedError" || e.name === "NotFoundError" || e.name === "NotReadableError")
  );
}

// ---- Store ----
export const useCallStore = create<CallState>((set, get) => ({
  phase: "idle",
  call: null,
  peerRinging: false,
  muted: false,
  cameraOff: false,
  connectedAt: null,
  endReason: null,
  available: null,
  localStream: null,
  remoteStream: null,
  localHasVideo: false,
  remoteHasVideo: false,

  /** Einmalige Feature-Probe: 503 = Server ohne coturn → Call-Buttons ausblenden (§4.1). */
  checkAvailability: async () => {
    if (get().available !== null) return;
    try {
      const res = await fetchIceServers();
      set({ available: res !== null });
    } catch {
      /* transient (Netz) → unbestimmt lassen, nächster Shell-Mount probiert erneut */
    }
  },

  /** Caller-Pfad: IDLE → OUTGOING (Offer senden, Ring-Timer 45s). */
  startCall: async (conversationId, peerId, media) => {
    if (get().phase !== "idle") return;
    const { user, identityPriv } = useAuthStore.getState();
    if (!user || !identityPriv || peerId === user.id) return;

    const callId = crypto.randomUUID(); // UUID v4, lowercase (§3.1)
    set({
      phase: "outgoing",
      call: { callId, conversationId, peerId, media, direction: "outgoing" },
      peerRinging: false,
      muted: false,
      cameraOff: false,
      connectedAt: null,
      endReason: null,
      remoteStream: null,
      localHasVideo: false,
      remoteHasVideo: false,
    });
    ctx.holdOutgoingIce = true; // bis ringing/answer: Server kennt die callId noch nicht

    try {
      // Credentials VOR jedem Call frisch (§4.1 ttl).
      const ice = await fetchIceServers();
      if (!ice) {
        set({ available: false });
        endCall("unavailable");
        return;
      }
      ctx.sessionKey = await sessionKeyForPeer(peerId, identityPriv);
      ctx.myPub = myIdentityPubB64(identityPriv);
      const local = await getLocalMedia(media);
      if (!isCurrent(callId)) {
        local.getTracks().forEach((t) => t.stop());
        return;
      }
      ctx.localStream = local;
      set({ localStream: local, localHasVideo: media === "video" });

      const pc = createPeer(ice.iceServers, local, peerCallbacks(callId));
      ctx.pc = pc;
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      if (!isCurrent(callId)) return;

      const payload = await sealSignal({ sdp: offer.sdp ?? "" }, ctx.sessionKey);
      if (!isCurrent(callId)) return;
      emit("call:offer", {
        callId,
        conversationId,
        toUserId: peerId,
        media,
        payload,
        senderIdentityKey: ctx.myPub,
      });
      // Ring-Timeout 45s (§5.2): cancel senden, „Nicht erreicht".
      ctx.ringTimer = setTimeout(() => {
        emit("call:cancel", { callId });
        endCall("missed");
      }, RING_TIMEOUT_MS);
    } catch (e) {
      if (!isCurrent(callId)) return;
      endCall(isMediaDenied(e) ? "media_denied" : "failed");
    }
  },

  /** Callee-Pfad: INCOMING → Answer senden → CONNECTING (ICE-Timer 15s). */
  accept: async () => {
    const s = get();
    if (s.phase !== "incoming" || !s.call || !ctx.sessionKey || ctx.remoteOfferSdp === null) return;
    const { callId, media } = s.call;
    clearTimer("ringTimer");
    set({ phase: "connecting" });

    try {
      const ice = await fetchIceServers();
      if (!ice) {
        emit("call:reject", { callId, reason: "declined" });
        endCall("unavailable");
        return;
      }
      const local = await getLocalMedia(media);
      if (!isCurrent(callId)) {
        local.getTracks().forEach((t) => t.stop());
        return;
      }
      ctx.localStream = local;
      set({ localStream: local, localHasVideo: media === "video" });

      const pc = createPeer(ice.iceServers, local, peerCallbacks(callId));
      ctx.pc = pc;
      await pc.setRemoteDescription({ type: "offer", sdp: ctx.remoteOfferSdp });
      ctx.remoteDescSet = true;
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      if (!isCurrent(callId)) return;

      const payload = await sealSignal({ sdp: answer.sdp ?? "" }, ctx.sessionKey);
      if (!isCurrent(callId)) return;
      emit("call:answer", { callId, payload, senderIdentityKey: ctx.myPub });
      await flushPendingRemoteIce();
      // ICE-Connectivity-Timeout 15s ab Answer gesendet (§5.2).
      ctx.iceTimer = setTimeout(() => failCall(callId), ICE_TIMEOUT_MS);
    } catch (e) {
      if (!isCurrent(callId)) return;
      emit("call:reject", { callId, reason: "declined" });
      endCall(isMediaDenied(e) ? "media_denied" : "failed");
    }
  },

  /** Callee lehnt ab → beendet den Call für ALLE eigenen Geräte (§3.4.5). */
  reject: () => {
    const s = get();
    if (s.phase !== "incoming" || !s.call) return;
    emit("call:reject", { callId: s.call.callId, reason: "declined" });
    endCall(null);
  },

  /** Auflegen: OUTGOING → cancel; CONNECTING/CONNECTED → hangup. Selbst beendet = still. */
  hangup: () => {
    const s = get();
    if (!s.call) return;
    if (s.phase === "outgoing") {
      emit("call:cancel", { callId: s.call.callId });
      endCall(null);
    } else if (s.phase === "connecting" || s.phase === "connected") {
      emit("call:hangup", { callId: s.call.callId });
      endCall(null);
    }
  },

  toggleMute: () => {
    const muted = !get().muted;
    ctx.localStream?.getAudioTracks().forEach((t) => {
      t.enabled = !muted;
    });
    set({ muted });
  },

  toggleCamera: () => {
    const cameraOff = !get().cameraOff;
    ctx.localStream?.getVideoTracks().forEach((t) => {
      t.enabled = !cameraOff;
    });
    set({ cameraOff });
  },

  /**
   * Audio→Video-Upgrade mitten im Call (§16.1): Kamera holen, Track auf die BESTEHENDE
   * PeerConnection (addTrack, kein ICE-Neustart) → onnegotiationneeded → call:renegotiate.
   * Existiert schon ein (per §16.4 nur disableter) Video-Track → re-enable ohne Renegotiation.
   * Kamera-Fehler/-Verweigerung → Call läuft unverändert als Audio weiter, kein Teardown.
   */
  enableCamera: async () => {
    const s = get();
    if (!s.call || (s.phase !== "connecting" && s.phase !== "connected")) return;
    const { callId } = s.call;
    const local = ctx.localStream;
    if (!ctx.pc || !local) return;

    const existing = local.getVideoTracks();
    if (existing.length > 0) {
      existing.forEach((t) => {
        t.enabled = true;
      });
      set({ cameraOff: false });
      return;
    }

    try {
      const cam = await getCameraStream();
      const track = cam.getVideoTracks()[0];
      if (!isCurrent(callId) || !ctx.pc || !track) {
        cam.getTracks().forEach((t) => t.stop());
        return;
      }
      // Perfect-Negotiation-Sender erst ab jetzt verdrahten — der initiale
      // Offer/Answer-Aufbau bleibt manuell (bestehender Flow unangetastet).
      ctx.pc.onnegotiationneeded = () => void sendRenegotiateOffer(callId);
      local.addTrack(track); // Teil von ctx.localStream → teardownPeer stoppt ihn mit
      ctx.pc.addTrack(track, local);
      const cur = get().call;
      if (!cur || cur.callId !== callId) return;
      set({
        call: { ...cur, media: "video" }, // Initiator wechselt sofort ins Video-Layout (§16.3)
        cameraOff: false,
        localHasVideo: true,
      });
    } catch {
      /* media_denied o. ä. → bewusst kein endCall: Audio-Call bleibt bestehen (§16) */
    }
  },

  dismissEnded: () => {
    if (get().phase !== "ended") return;
    clearTimer("endedTimer");
    set({ phase: "idle", call: null, endReason: null });
  },
}));

