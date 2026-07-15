// Vollbild-Overlay für 1:1-Anrufe: eingehend (klingeln/annehmen/ablehnen), ausgehend,
// aktiver Call (Remote-Video groß, lokales PiP, Mute/Kamera/Auflegen), End-Status.
// Immer gemountet (MessengerShell) — rendert nur bei aktivem Call-Zustand.
import { useEffect, useRef, useState } from "react";
import { type EndReason, useCallStore } from "../../call/callStore";
import { useI18n } from "../../i18n";
import type { MessageKey } from "../../i18n/types";
import { useAuthStore } from "../../store/authStore";
import { useChatStore } from "../../store/chatStore";
import Avatar from "./Avatar";

const END_TEXT: Record<EndReason, MessageKey> = {
  completed: "call.ended_completed",
  declined: "call.ended_declined",
  busy: "call.ended_busy",
  missed: "call.ended_missed",
  missed_incoming: "call.ended_missed_incoming",
  failed: "call.ended_failed",
  unauthorized: "call.ended_unauthorized",
  unavailable: "call.ended_unavailable",
  media_denied: "call.ended_media_denied",
};

/** <video>, dessen srcObject an einen MediaStream gebunden ist. */
function StreamVideo({
  stream,
  muted,
  mirror,
  className,
  onClick,
}: {
  stream: MediaStream | null;
  muted?: boolean;
  mirror?: boolean;
  className: string;
  onClick?: () => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream;
  }, [stream]);
  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted={muted}
      onClick={onClick}
      className={`${className}${mirror ? " mirrored" : ""}${onClick ? " swappable" : ""}`}
    />
  );
}

function formatDuration(startedAt: number, now: number): string {
  const total = Math.max(0, Math.floor((now - startedAt) / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export default function CallOverlay() {
  const { t } = useI18n();
  const phase = useCallStore((s) => s.phase);
  const call = useCallStore((s) => s.call);
  const peerRinging = useCallStore((s) => s.peerRinging);
  const muted = useCallStore((s) => s.muted);
  const cameraOff = useCallStore((s) => s.cameraOff);
  const connectedAt = useCallStore((s) => s.connectedAt);
  const endReason = useCallStore((s) => s.endReason);
  const localStream = useCallStore((s) => s.localStream);
  const remoteStream = useCallStore((s) => s.remoteStream);
  const localHasVideo = useCallStore((s) => s.localHasVideo);
  const remoteHasVideo = useCallStore((s) => s.remoteHasVideo);
  const accept = useCallStore((s) => s.accept);
  const reject = useCallStore((s) => s.reject);
  const hangup = useCallStore((s) => s.hangup);
  const toggleMute = useCallStore((s) => s.toggleMute);
  const toggleCamera = useCallStore((s) => s.toggleCamera);
  const enableCamera = useCallStore((s) => s.enableCamera);
  const dismissEnded = useCallStore((s) => s.dismissEnded);

  const myId = useAuthStore((s) => s.user?.id ?? "");
  const conv = useChatStore((s) =>
    call ? s.conversations.find((c) => c.id === call.conversationId) : undefined,
  );

  // Call-Dauer-Ticker (nur CONNECTED).
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (phase !== "connected") return;
    const iv = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(iv);
  }, [phase]);

  // PiP-Swap (Parität iOS): Tap aufs kleine Bild tauscht groß/klein — nur wenn BEIDE
  // Seiten wirklich einen Video-Track führen (nach Audio→Video-Upgrade ggf. one-way, §16.3).
  const [swapped, setSwapped] = useState(false);
  const bothVideo =
    (phase === "connecting" || phase === "connected") &&
    localHasVideo &&
    remoteHasVideo &&
    remoteStream !== null &&
    localStream !== null;
  useEffect(() => {
    if (!bothVideo) setSwapped(false);
  }, [bothVideo]);

  if (phase === "idle" || !call) return null;

  const peer =
    conv?.participants.find((p) => p.id === call.peerId && p.id !== myId) ??
    conv?.participants.find((p) => p.id !== myId);
  const name = peer?.name ?? t("call.unknown");
  const avatarUrl = peer?.avatarUrl ?? null;
  const isVideo = call.media === "video";
  const active = phase === "connecting" || phase === "connected";
  // Remote-Video erst zeigen, wenn drüben wirklich ein Video-Track existiert —
  // sonst Avatar-Fallback (§13.3; nach one-way-Upgrade sendet nur eine Seite Video).
  const showRemoteVideo = active && isVideo && remoteHasVideo && remoteStream !== null;

  const statusText =
    phase === "incoming"
      ? t(isVideo ? "call.incoming_video" : "call.incoming_audio")
      : phase === "outgoing"
        ? t(peerRinging ? "call.ringing" : "call.calling")
        : phase === "connecting"
          ? t("call.connecting")
          : phase === "connected" && connectedAt
            ? formatDuration(connectedAt, now)
            : phase === "ended" && endReason
              ? t(END_TEXT[endReason])
              : "";

  return (
    <div className="call-overlay" onClick={phase === "ended" ? dismissEnded : undefined}>
      {/* Groß/klein tauschbar: getauscht zeigt groß das (gespiegelte, stumme) lokale Bild,
          das PiP den Remote-Stream (dessen Ton dann aus dem PiP-Element kommt). */}
      {showRemoteVideo && (
        <StreamVideo
          stream={swapped && bothVideo ? localStream : remoteStream}
          muted={swapped && bothVideo}
          mirror={swapped && bothVideo}
          className="call-remote-video"
        />
      )}
      {/* Kein sichtbares Remote-Video (Audio-Call ODER Video ohne Remote-Track):
          Remote-Stream unsichtbar weiter abspielen, damit der Ton nie abreißt. */}
      {active && !showRemoteVideo && remoteStream && (
        <StreamVideo stream={remoteStream} className="call-remote-audio" />
      )}
      {active && isVideo && localHasVideo && localStream && (
        <StreamVideo
          stream={swapped && bothVideo ? remoteStream : localStream}
          muted={!(swapped && bothVideo)}
          mirror={!(swapped && bothVideo)}
          className="call-local-video"
          onClick={bothVideo ? () => setSwapped((v) => !v) : undefined}
        />
      )}

      {!showRemoteVideo && (
        <div className="call-center">
          <Avatar name={name} url={avatarUrl} size={96} />
          <div className="call-name">{name}</div>
          <div className="call-status">{statusText}</div>
        </div>
      )}
      {showRemoteVideo && (
        <div className="call-topbar">
          <span className="call-name">{name}</span>
          <span className="call-status">{statusText}</span>
        </div>
      )}

      {phase === "incoming" && (
        <div className="call-controls">
          <button className="call-btn call-btn-accept" onClick={() => void accept()}>
            {t("call.accept")}
          </button>
          <button className="call-btn call-btn-hangup" onClick={reject}>
            {t("call.decline")}
          </button>
        </div>
      )}
      {phase === "outgoing" && (
        <div className="call-controls">
          <button className="call-btn call-btn-hangup" onClick={hangup}>
            {t("call.cancel")}
          </button>
        </div>
      )}
      {active && (
        <div className="call-controls">
          <button
            className={`call-btn call-btn-toggle${muted ? " active" : ""}`}
            onClick={toggleMute}
          >
            {t(muted ? "call.unmute" : "call.mute")}
          </button>
          {localHasVideo ? (
            <button
              className={`call-btn call-btn-toggle${cameraOff ? " active" : ""}`}
              onClick={toggleCamera}
            >
              {t(cameraOff ? "call.camera_on" : "call.camera_off")}
            </button>
          ) : (
            /* Audio-Call (bzw. one-way-Video ohne eigenen Track): Kamera dazuschalten
               → Audio→Video-Upgrade per Renegotiation (§16.1). */
            <button className="call-btn call-btn-toggle" onClick={() => void enableCamera()}>
              {t("call.camera_on")}
            </button>
          )}
          <button className="call-btn call-btn-hangup" onClick={hangup}>
            {t("call.hangup")}
          </button>
        </div>
      )}
    </div>
  );
}
