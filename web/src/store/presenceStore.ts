// Presence + Typing (§5.8). Online-Set + typing je Conversation. Nur RAM.
import { create } from "zustand";

interface PresenceState {
  online: Set<string>; // online userIds
  typing: Record<string, Set<string>>; // conversationId -> tippende userIds
  setOnline: (userId: string, isOnline: boolean) => void;
  setTyping: (conversationId: string, userId: string, isTyping: boolean) => void;
  reset: () => void;
}

export const usePresenceStore = create<PresenceState>((set) => ({
  online: new Set(),
  typing: {},

  setOnline: (userId, isOnline) =>
    set((s) => {
      const online = new Set(s.online);
      if (isOnline) online.add(userId);
      else online.delete(userId);
      return { online };
    }),

  setTyping: (conversationId, userId, isTyping) =>
    set((s) => {
      const current = new Set(s.typing[conversationId] ?? []);
      if (isTyping) current.add(userId);
      else current.delete(userId);
      return { typing: { ...s.typing, [conversationId]: current } };
    }),

  reset: () => set({ online: new Set(), typing: {} }),
}));
