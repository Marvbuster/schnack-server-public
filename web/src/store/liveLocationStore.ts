// Live-Standort-Store (specs/location-sharing.md §3): letzter Tick je Start-Nachricht
// (messageId → Position/stopped) + eigener aktiver Share. Ticks sind ephemär — reiner
// RAM-Zustand, nichts wird persistiert. Out-of-Order-Schutz über `ts` (§3.4).
import { create } from "zustand";
import type { LocationTick } from "./chatHelpers";

/** Letzter bekannter Live-Zustand einer Start-Nachricht. */
export interface LiveEntry {
  fromUserId: string; // nur Ticks des Original-Senders bewegen den Pin (§3.5)
  lat: number;
  lng: number;
  accuracy: number | null;
  ts: number; // epochMillis des Ticks (Sender-Uhr)
  stopped: boolean; // true = eingefroren (finaler Tick kam an)
}

/** Eigener aktiver Live-Share (app-weit max. EINER, wie iOS ChatLocationService). */
export interface MyLiveShare {
  messageId: string;
  conversationId: string;
  expiresAt: number; // epochMillis
}

interface LiveLocationState {
  entries: Record<string, LiveEntry>;
  myShare: MyLiveShare | null;

  /**
   * Wendet einen (entschlüsselten) Tick an. `tick == null` = Payload nicht lesbar —
   * dann wird höchstens `stopped` auf einen VORHANDENEN Eintrag desselben Senders
   * übernommen. Ticks fremder Sender zu bekannter messageId → ignorieren (§3.5);
   * ältere `ts` als der zuletzt gerenderte → Position verwerfen (Out-of-Order).
   */
  applyTick: (
    messageId: string,
    fromUserId: string,
    tick: LocationTick | null,
    stopped: boolean,
  ) => void;

  /** Friert eine Bubble lokal ein (eigener Stop; Backstop macht die Bubble selbst). */
  markStopped: (messageId: string) => void;

  setMyShare: (share: MyLiveShare | null) => void;
  reset: () => void;
}

export const useLiveLocationStore = create<LiveLocationState>((set) => ({
  entries: {},
  myShare: null,

  applyTick: (messageId, fromUserId, tick, stopped) =>
    set((s) => {
      const prev = s.entries[messageId];
      // First-writer-wins: fremde fromUserId zu bekannter messageId → kommentarlos ignorieren.
      if (prev && prev.fromUserId !== fromUserId) return {};
      if (!tick) {
        if (!prev || !stopped || prev.stopped) return {};
        return { entries: { ...s.entries, [messageId]: { ...prev, stopped: true } } };
      }
      if (prev && tick.ts < prev.ts) {
        // Out-of-Order: Position verwerfen, ein stopped-Flag aber übernehmen.
        if (!stopped || prev.stopped) return {};
        return { entries: { ...s.entries, [messageId]: { ...prev, stopped: true } } };
      }
      return {
        entries: {
          ...s.entries,
          [messageId]: {
            fromUserId,
            lat: tick.lat,
            lng: tick.lng,
            accuracy: tick.accuracy,
            ts: tick.ts,
            stopped: stopped || prev?.stopped === true,
          },
        },
      };
    }),

  markStopped: (messageId) =>
    set((s) => {
      const prev = s.entries[messageId];
      if (!prev || prev.stopped) return {};
      return { entries: { ...s.entries, [messageId]: { ...prev, stopped: true } } };
    }),

  setMyShare: (share) => set({ myShare: share }),

  reset: () => set({ entries: {}, myShare: null }),
}));
