import { describe, expect, it, vi } from "vitest";
import { SceneReplies } from "../src/scene-replies.js";

describe("scene replies", () => {
  it("matches requests once, by session, current admitted agent, and operation", async () => {
    const replies = new SceneReplies();
    const action = replies.open("session-a", "atlas", "action")!;
    expect(replies.receive("other-session", action.request, { kind: "action", ok: true }, () => true)).toBe(false);
    expect(replies.receive("session-a", action.request, { kind: "state", data: {} }, () => true)).toBe(false);
    expect(replies.receive("session-a", action.request, { kind: "action", ok: true }, () => false)).toBe(false);
    expect(replies.receive("session-a", action.request, { kind: "action", ok: false }, id => id === "atlas")).toBe(true);
    expect(await action.result).toEqual({ kind: "action", ok: false });
    expect(replies.receive("session-a", action.request, { kind: "action", ok: true }, () => true)).toBe(false);
  });

  it("expires and cancels outstanding work and bounds concurrency", async () => {
    vi.useFakeTimers();
    try {
      const replies = new SceneReplies(10, 2);
      const query = replies.open("session-a", "atlas", "state")!;
      const action = replies.open("session-a", "atlas", "action")!;
      expect(replies.open("session-a", "atlas", "state")).toBeNull();
      expect(replies.open("session-a", "other", "action")).toBeNull();
      const other = replies.open("session-b", "other", "action")!;
      replies.cancel((session, agent) => session === "session-a" && agent === "atlas");
      expect(await query.result).toBeNull();
      expect(await action.result).toBeNull();
      await vi.advanceTimersByTimeAsync(10);
      expect(await other.result).toBeNull();
      expect(replies.receive("session-b", other.request, { kind: "action", ok: true }, () => true)).toBe(false);
    } finally { vi.useRealTimers(); }
  });
});
