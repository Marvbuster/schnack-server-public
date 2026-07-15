// WebRTC-Peer-Aufbau: native RTCPeerConnection + getUserMedia (keine Dependency).
// Die iceServers-Liste kommt 1:1 aus GET /api/calls/ice-servers (§4.1).
import type { IceServerDTO } from "../api/calls";

export type MediaKind = "audio" | "video";

const VIDEO_CONSTRAINTS: MediaTrackConstraints = {
  width: { ideal: 1280 },
  height: { ideal: 720 },
  facingMode: "user",
};

/** Lokale Medien: Mikro immer, Kamera nur bei Video-Call. Wirft bei Permission-Denied. */
export async function getLocalMedia(media: MediaKind): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: true,
    video: media === "video" ? VIDEO_CONSTRAINTS : false,
  });
}

/** Nur Kamera (Audio→Video-Upgrade mitten im Call, §16.1). Wirft bei Permission-Denied. */
export async function getCameraStream(): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({ video: VIDEO_CONSTRAINTS });
}

export interface PeerCallbacks {
  onIceCandidate: (c: RTCIceCandidate) => void;
  onTrack: (stream: MediaStream) => void;
  onIceState: (state: RTCIceConnectionState) => void;
}

/** Erzeugt die PeerConnection, hängt die lokalen Tracks an und verdrahtet die Callbacks. */
export function createPeer(
  iceServers: IceServerDTO[],
  local: MediaStream,
  cb: PeerCallbacks,
): RTCPeerConnection {
  const pc = new RTCPeerConnection({ iceServers: iceServers as RTCIceServer[] });
  for (const track of local.getTracks()) pc.addTrack(track, local);
  pc.onicecandidate = (e) => {
    // End-of-candidates (null) wird NICHT signalisiert — Trickle endet einfach (§6.2).
    if (e.candidate && e.candidate.candidate) cb.onIceCandidate(e.candidate);
  };
  pc.ontrack = (e) => {
    cb.onTrack(e.streams[0] ?? new MediaStream([e.track]));
  };
  pc.oniceconnectionstatechange = () => cb.onIceState(pc.iceConnectionState);
  return pc;
}
