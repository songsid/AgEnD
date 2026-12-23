/**
 * #4657: which person's web message the agent's current turn answers. Only that message, still the pane's last input with
 * the reply guard armed on it, roots a Test Room lease; any later input — a schedule the agent created in that turn, a
 * task card, another agent, a Hub question, a steer, a raw paste — ends it (review 7376353133 §3: no deferral).
 */
import { describe, expect, it, vi } from "vitest";
import { SceneTurnTracker, isPersonWebInput } from "../src/scene-turns.js";

const web = (id = "wm-1") => ({ source: "web", message_id: id, user: "Alice", user_id: "u1" });
function personTurn(t: SceneTurnTracker, id = "wm-1", generation = 7) {
  t.noteInput(web(id));
  t.noteArmed(generation);
  return { generation, messageId: id };
}

describe("SceneTurnTracker", () => {
  it("a person's web message, armed: the current turn is that message", () => {
    const t = new SceneTurnTracker();
    const guard = personTurn(t);
    expect(t.current(guard)).toMatchObject({ messageId: "wm-1", generation: 7 });
  });
  it("a self-schedule delivered after it (the agent created it in the leased turn) ends it", () => {
    const t = new SceneTurnTracker();
    const guard = personTurn(t);
    t.noteInput({ source: "schedule", user: "scheduler", message_id: "sched-9" });
    expect(t.current(guard)).toBeNull();
  });
  it.each([
    ["another agent", { source: "web", from_instance: "kai", message_id: "x" }],
    ["a task card or fleet notice", { source: "agend-system", message_id: "x" }],
    ["a Hub question", { source: "hub", message_id: "x" }],
    ["another channel", { source: "discord", message_id: "x", chat_id: "1" }],
    ["a channel /raw paste (the daemon notes it with no meta)", null],
    ["a guest", { source: "web", web_guest: "1", message_id: "g" }],
  ])("%s after it ends it, and never roots one itself", (_n, meta) => {
    const t = new SceneTurnTracker();
    const guard = personTurn(t);
    t.noteInput(meta);
    t.noteArmed(8);
    expect(t.current(guard)).toBeNull();
    expect(t.current({ generation: 8, messageId: "x" })).toBeNull();
  });
  it("a raw paste (noted without meta) or a pane reset ends it", () => {
    for (const end of [(t: SceneTurnTracker) => t.noteInput(null), (t: SceneTurnTracker) => t.reset()]) {
      const t = new SceneTurnTracker();
      const guard = personTurn(t);
      end(t);
      expect(t.current(guard)).toBeNull();
    }
  });
  it("the turn ended (no guard), another generation, another message or a cancel: none", () => {
    const t = new SceneTurnTracker();
    personTurn(t);
    expect(t.current(null)).toBeNull();
    expect(t.current({ generation: 8, messageId: "wm-1" })).toBeNull();
    expect(t.current({ generation: 7, messageId: "wm-2" })).toBeNull();
    expect(t.current({ generation: 7, messageId: "wm-1", cancelledByUser: true })).toBeNull();
  });
  it("a web message that was never armed (the guard skipped it) roots nothing", () => {
    const t = new SceneTurnTracker();
    t.noteInput(web());
    expect(t.current({ generation: 1, messageId: "wm-1" })).toBeNull();
  });
  it("isPersonWebInput: only a person's own web message", () => {
    expect(isPersonWebInput(web())).toBe(true);
    expect(isPersonWebInput({ ...web(), from_instance: "a" })).toBe(false);
    expect(isPersonWebInput({ source: "web" })).toBe(false);
    expect(isPersonWebInput({ ...web(), user: "scheduler" })).toBe(false);
  });
});

describe("the daemon's channel /raw branch ends a scene turn (review: same as the IPC raw route)", () => {
  it("a /raw message from a channel notes null on the tracker, and the leased turn no longer roots a lease", async () => {
    const { Daemon } = await import("../src/daemon.js");
    const t = new SceneTurnTracker();
    const noop = () => undefined;
    const logger = { info: noop, warn: noop, debug: noop, error: noop };
    const d = Object.create(Daemon.prototype) as Record<string, any>;
    Object.defineProperty(d, "hubReplyInputs", { value: { capture: () => undefined } });   // a getter on the class
    Object.assign(d, {
      deliveryEpoch: 1, sceneTurns: t, logger, tmux: {}, pasteLock: Promise.resolve(), pasteQueueDepth: 0,
      autoPauseController: { recordActivity: noop }, pendingWork: { recordInbound: noop },
      recordRecentUserMessage: noop, updateLastChat: noop, deliverMessage: vi.fn(async () => undefined),
      noteWorkInput: noop,
    });
    const noteInput = vi.spyOn(t, "noteInput");
    const guard = { generation: 7, messageId: "wm-1" };
    t.noteInput(web()); t.noteArmed(guard.generation);
    expect(t.current(guard)).toMatchObject({ messageId: "wm-1" });

    d.pushChannelMessage("/raw ls -la", { source: "discord", user: "Alice", user_id: "u1", message_id: "dm-1", chat_id: "" });
    await d.pasteLock;

    expect(noteInput).toHaveBeenCalledWith(null);
    expect(d.deliverMessage).toHaveBeenCalledWith("ls -la", undefined, { deliveryEpoch: 1 });
    expect(t.current(guard)).toBeNull();
  });
});
