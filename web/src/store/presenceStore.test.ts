import { beforeEach, describe, expect, it } from "vitest";
import { usePresenceStore } from "./presenceStore";

beforeEach(() => usePresenceStore.getState().reset());

describe("presenceStore", () => {
  it("verwaltet Online-Set", () => {
    usePresenceStore.getState().setOnline("u1", true);
    expect(usePresenceStore.getState().online.has("u1")).toBe(true);
    usePresenceStore.getState().setOnline("u1", false);
    expect(usePresenceStore.getState().online.has("u1")).toBe(false);
  });

  it("verwaltet Typing je Conversation", () => {
    const s = usePresenceStore.getState();
    s.setTyping("c1", "u1", true);
    s.setTyping("c1", "u2", true);
    expect(Array.from(usePresenceStore.getState().typing["c1"]!).sort()).toEqual(["u1", "u2"]);
    s.setTyping("c1", "u1", false);
    expect(Array.from(usePresenceStore.getState().typing["c1"]!)).toEqual(["u2"]);
  });

  it("reset leert alles", () => {
    usePresenceStore.getState().setOnline("u1", true);
    usePresenceStore.getState().reset();
    expect(usePresenceStore.getState().online.size).toBe(0);
    expect(Object.keys(usePresenceStore.getState().typing)).toHaveLength(0);
  });
});
