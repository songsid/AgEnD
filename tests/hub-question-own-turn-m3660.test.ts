/**
 * M-3660 (user 11-24): a Hub question is submitted only into an idle pane, as a turn of its own — Claude merges input
 * written into a running turn (its native queue) into that turn's work, so a question must never land inside a busy
 * agent's other task. While the Hub answer turn runs, other deliveries wait for it too. The daemon tells the fleet when
 * that turn starts (hub_question_input, just before the write) and ends (its idle edge after work, or the next write),
 * which is exactly the span of the agent's contact window.
 *
 * The real Daemon runs every gate of deliverMessage on replayed Claude frames; only the pane write and the probes that
 * need a live tmux are stubbed (as tests/delivery-wait-handoff-cancel-2770.test.ts). Nothing starts a CLI or tmux.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { ClaudeCodeBackend } from "../src/backend/claude-code.js";
import { createBackend } from "../src/backend/factory.js";
import { freezeHubRequestSnapshot } from "../src/request-hub-context.js";
import { Daemon, isHubQuestionMeta } from "../src/daemon.js";
import { FleetManager } from "../src/fleet-manager.js";
import { REQUEST_CONTEXT_POLICY_COPY } from "../src/request-context-policy.js";

const BUSY = readFileSync(join(__dirname, "fixtures", "claude-2.1.293-busy-empty.pane.txt"), "utf8");
const roots: string[] = [];
afterEach(() => { vi.useRealTimers(); for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });
const logger = { info() {}, warn() {}, error() {}, debug() {}, child() { return logger; } } as any;

function rig(opts: { backend?: "claude-code" | "grok"; root?: string } = {}) {
  let quiet = false;
  vi.useFakeTimers();
  const root = opts.root ?? mkdtempSync(join(tmpdir(), "agend-m3660-")); if (!opts.root) roots.push(root);
  const dir = join(root, "instances", "rep");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "window-id"), "@1");
  const control = {
    isIdle: () => quiet, getLastOutputAt: () => Date.now(), getObservationResetAt: () => 0, hasOutputSince: () => true,
    waitUntilIdle: vi.fn((_w: string, timeoutMs: number, abandoned?: () => boolean) => new Promise<boolean>(resolve => {
      if (quiet) { resolve(true); return; }
      const started = Date.now();
      const check = setInterval(() => {
        if (quiet) { clearInterval(check); resolve(true); return; }
        if (abandoned?.() || Date.now() - started >= timeoutMs) { clearInterval(check); resolve(false); }
      }, 200);
    })),
  };
  const d: any = new Daemon("rep", {
    working_directory: root, backend: "claude-code", log_level: "silent",
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
    context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
  } as any, dir, false, (opts.backend === "grok" ? createBackend("grok", dir) : new ClaudeCodeBackend(dir)) as any, control as any, logger);
  d.processStatus = "running";
  d.tmux = { capturePane: vi.fn(async () => (quiet ? BUSY.replace(/^✻.*$/m, "") : BUSY)), getWindowId: () => "@1", isWindowAlive: async () => true };
  vi.spyOn(d, "wake").mockResolvedValue(undefined);
  vi.spyOn(d, "waitForSpawnToSettle").mockResolvedValue(true);
  vi.spyOn(d, "needsStartupInputProof").mockReturnValue(false);
  vi.spyOn(d, "probeBlockingDialog").mockResolvedValue({ state: "clear" });
  vi.spyOn(d, "probeInputTransient").mockResolvedValue({ state: "clear" });
  vi.spyOn(d, "waitForInputTransientToClear").mockResolvedValue(true);
  vi.spyOn(d, "clearRestoredInputDraft").mockResolvedValue("clear");
  // Busy until told otherwise; idle once quiet (the pane's own readiness gate, as the live pane's silence).
  vi.spyOn(d, "paneReadinessForDelivery").mockImplementation(async () => (quiet ? "ready" : "busy"));
  const events: string[] = [];
  vi.spyOn(d, "broadcastFleetMessage").mockImplementation((msg: any) => {
    if (msg.type === "hub_question_input" || msg.type === "hub_question_turn_ended") events.push(`${msg.type}:${msg.correlationId}${msg.contactLimit === false ? ":off" : ""}`);
  });
  vi.spyOn(d, "writeMessageToPane").mockImplementation(async (...args: unknown[]) => {
    (args[10] as (() => void) | undefined)?.();   // beforePaste: called right before the paste, as the real write does
    events.push(`write:${/Hub question/.test(String(args[0])) ? "hub" : "other"}:${args[2] ? "handoff" : "idle"}`);
    return true;
  });
  const hub = (cid: string) => ({ user: "instance:agend-hub", user_id: "instance:agend-hub", chat_id: "", thread_id: "", message_id: `hubmsg-${cid.slice(4)}`,
    ts: new Date().toISOString(), from_instance: "agend-hub", from_display: "Hub", correlation_id: cid, request_kind: "query", requires_reply: "true" });
  const human = (id: string) => ({ user: "owner", user_id: "1", chat_id: "chat", thread_id: "topic", message_id: id, ts: new Date().toISOString(), text: "" });
  const failures: string[] = [];
  vi.spyOn(d, "reportCrossInstanceDeliveryFailure").mockImplementation((meta: any) => { failures.push(meta.correlation_id ?? meta.message_id); });
  /** A turn that really worked: the working edge, transcript activity (Claude's evidence), then the idle edge. */
  const work = () => { d.noteTurnEdge("working"); d.hubRoomTranscriptActivity++; d.noteTurnEdge("idle"); };
  return { d, events, hub, human, failures, work, root, setQuiet: (v: boolean) => { quiet = v; } };
}

describe("isHubQuestionMeta", () => {
  it("is a query from agend-hub on a hub-… correlation id; never a room notification or another sender", () => {
    const base = { from_instance: "agend-hub", request_kind: "query", correlation_id: `hub-${randomUUID()}` };
    expect(isHubQuestionMeta(base)).toBe(true);
    expect(isHubQuestionMeta({ ...base, correlation_id: `hub-room-${randomUUID()}` })).toBe(true);
    expect(isHubQuestionMeta({ ...base, request_kind: "notification", correlation_id: "hub-room-post-answer-1" })).toBe(false);
    expect(isHubQuestionMeta({ ...base, from_instance: "agend-leader" })).toBe(false);
    expect(isHubQuestionMeta({ ...base, correlation_id: "cid-123" })).toBe(false);
  });
});

describe("a Hub question is a turn of its own (M-3660)", () => {
  it("restores the saved-policy restriction for the same Hub turn until the idle edge", async () => {
    const { d, root, hub, setQuiet } = rig();
    const cid = `hub-${randomUUID()}`;
    setQuiet(true);
    d.pushChannelMessage("Hub question", { ...hub(cid), hub_sharing_policy: "answer-only" });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(d.hubAnswerTurn).toMatchObject({ correlationId: cid, answerOnly: true });
    const resumed = rig({ root });
    expect(resumed.d.hubAnswerTurn).toMatchObject({ correlationId: cid, answerOnly: true, restored: true });
    resumed.d.noteTurnEdge("idle");
    expect(resumed.d.hubAnswerTurn).toBeNull();
  });

  it("admits a saved-policy direct reaction only on the exact active question", async () => {
    const { d, hub, setQuiet } = rig();
    const cid = `hub-${randomUUID()}`;
    setQuiet(true);
    d.pushChannelMessage("Hub question", { ...hub(cid), hub_sharing_policy: "answer-only" });
    await vi.advanceTimersByTimeAsync(3_000);
    const dispatch = vi.fn(() => true);
    const peer = { current: () => true, send: vi.fn(() => true), dispatch };
    for (const [i, id] of ["web-1", `hub-room-${randomUUID()}`, `hub-${randomUUID()}`, cid].entries()) {
      d.handleTrackedToolCall({ tool: "react", args: { message_id: id, emoji: "👍" }, requestId: i + 1 }, undefined, peer);
      expect(dispatch).toHaveBeenCalledTimes(id === cid ? 1 : 0);
    }
  });

  it("admits a deferred note during a saved-policy direct question without opening owner chat", async () => {
    const { d, hub, setQuiet } = rig();
    const cid = `hub-${randomUUID()}`;
    setQuiet(true);
    d.pushChannelMessage("Hub question", { ...hub(cid), hub_sharing_policy: "answer-only" });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(d.hubAnswerTurn).toMatchObject({ correlationId: cid, answerOnly: true });
    const dispatch = vi.fn(() => true);
    const peer = { current: () => true, send: vi.fn(() => true), dispatch };
    d.handleTrackedToolCall({ tool: "reply", args: { text: "early" }, requestId: 1 }, undefined, peer);
    expect(dispatch).not.toHaveBeenCalled();
    d.handleTrackedToolCall({ tool: "hub_owner_note", args: { text: "summary" }, requestId: 2 }, undefined, peer);
    expect(dispatch).toHaveBeenCalledWith("hub_owner_note", { text: "summary" }, expect.any(Function));
  });

  it("checks tool calls before dispatch for live, restored and unreadable answer turns", async () => {
    // A room question's correlation id, so the react below targets this turn's own question (Prism P3).
    const first = rig(), cid = `hub-room-${randomUUID()}`;
    first.setQuiet(true);
    first.d.pushChannelMessage("Hub question", { ...first.hub(cid), hub_sharing_policy: "answer-only" });
    await vi.advanceTimersByTimeAsync(3_000);
    const exact = { target_instance: "agend-hub", correlation_id: cid };
    function call(d: typeof first.d, tool: string, args: Record<string, string>) {
      const send = vi.fn(() => true);
      const dispatch = vi.fn((_tool, _args, respond) => { respond("accepted"); return true; });
      d.handleTrackedToolCall({ tool, args, requestId: 1 }, undefined, { current: () => true, send, dispatch });
      return { send, dispatch };
    }
    for (const daemon of [first.d, rig({ root: first.root }).d]) {
      for (const denied of [call(daemon, "send_to_instance", exact),
        call(daemon, "report_result", { ...exact, correlation_id: "hub-other" })]) {
        expect(denied.dispatch).not.toHaveBeenCalled();
        expect(denied.send).toHaveBeenCalledWith(expect.objectContaining({ error: expect.any(String) }));
      }
      // M-4370: under a sharing policy the turn answers only with report_result: even a react on the Hub room question is
      // refused (the prompt and owed-answer warning say so), and a reply gets the Hub-turn sentence.
      const react = call(daemon, "react", { message_id: cid, emoji: "👍" });
      expect(react.dispatch).not.toHaveBeenCalled();
      expect(react.send).toHaveBeenCalledWith(expect.objectContaining({ error: REQUEST_CONTEXT_POLICY_COPY.en.settings }));
      const reply = call(daemon, "reply", { text: "to my owner" });
      expect(reply.dispatch).not.toHaveBeenCalled();
      expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({ error: REQUEST_CONTEXT_POLICY_COPY.en.hubturn }));
      const allowed = call(daemon, "report_result", exact);
      expect(allowed.dispatch).toHaveBeenCalledOnce();
      expect(allowed.send).toHaveBeenCalledWith(expect.objectContaining({ result: "accepted", error: undefined }));
    }
    writeFileSync(join(first.root, "instances", "rep", "hub-answer-turn.json"), "{");
    const unknown = call(rig({ root: first.root }).d, "report_result", exact);
    expect(unknown.dispatch).not.toHaveBeenCalled();
    expect(unknown.send).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining("could not be verified") }));
  });

  it("into a busy Claude pane it is never handed to the native queue: it waits for idle, then the turn's window opens just before its write", async () => {
    const { d, events, hub, human, setQuiet } = rig();
    // Baseline: an ordinary message into the same busy pane is handed into the running turn at once.
    d.pushChannelMessage("an owner's message", human("m-1"));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(events).toEqual(["write:other:handoff"]);
    events.length = 0;
    const cid = `hub-${randomUUID()}`;
    d.pushChannelMessage("A Hub question", hub(cid));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(events).toEqual([]);                               // the busy turn is not the Hub's: nothing written, no window
    setQuiet(true);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(events).toEqual([`hub_question_input:${cid}`, "write:hub:idle"]);
  });

  it.each(["current", "revoked", "replaced"])("waits for the input's durable window and checks its owner again (%s)", async mode => {
    const { d, events, hub, failures, setQuiet } = rig();
    const cid = `hub-${randomUUID()}`;
    const text = "A Hub question";
    let ready!: (permit: () => boolean) => void;
    const pending = new Promise<() => boolean>(resolve => { ready = resolve; });
    const admit = vi.fn(() => pending);
    d.registerHubContactAdmission(cid, text, admit);
    setQuiet(true);
    d.handleFleetMessage({ type: "fleet_inbound", content: text, meta: hub(cid), hub_contact_input: true }, () => {});
    await vi.advanceTimersByTimeAsync(1_000);
    expect(admit).toHaveBeenCalledOnce();
    expect(events).toEqual([]);
    if (mode === "replaced") d.launchFenceEpoch++;
    ready(() => mode !== "revoked");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(events).toEqual(mode === "current" ? [`hub_question_input:${cid}`, "write:hub:idle"] : []);
    expect(failures).toEqual(mode === "current" ? [] : [cid]);
  });

  it("refuses to paste if the contact window cannot be made durable", async () => {
    const { d, events, hub, setQuiet } = rig();
    const cid = `hub-${randomUUID()}`, text = "A Hub question";
    d.registerHubContactAdmission(cid, text, async () => { throw Error("injected fsync failure"); });
    setQuiet(true);
    d.handleFleetMessage({ type: "fleet_inbound", content: text, meta: hub(cid), hub_contact_input: true }, () => {});
    await vi.advanceTimersByTimeAsync(1_000);
    expect(events).toEqual([]);
    expect(d.reportCrossInstanceDeliveryFailure).toHaveBeenCalledWith(expect.objectContaining({ correlation_id: cid }),
      expect.objectContaining({ phase: "hub-contact", proof: "persistence-unconfirmed" }));
  });

  it("rechecks the admitted window after the last pane probe", async () => {
    const { d, events, hub, setQuiet } = rig();
    const cid = `hub-${randomUUID()}`, text = "A Hub question";
    let current = true;
    d.registerHubContactAdmission(cid, text, async () => () => current);
    d.clearRestoredInputDraft.mockImplementation(async () => {
      await Promise.resolve(); current = false; return "clear";
    });
    const write = d.writeMessageToPane.getMockImplementation();
    d.writeMessageToPane.mockImplementation(async (...args: unknown[]) => {
      if (!(args[8] as () => boolean)()) return false;
      return write(...args);
    });
    setQuiet(true);
    d.handleFleetMessage({ type: "fleet_inbound", content: text, meta: hub(cid), hub_contact_input: true }, () => {});
    await vi.advanceTimersByTimeAsync(1_000);
    expect(d.clearRestoredInputDraft).toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("refuses a different body with the same contact correlation", async () => {
    const { d, events, hub, setQuiet } = rig();
    const cid = `hub-${randomUUID()}`, admit = vi.fn(async () => () => true);
    d.registerHubContactAdmission(cid, "A Hub question", admit);
    setQuiet(true);
    d.handleFleetMessage({ type: "fleet_inbound", content: "A different Hub question", meta: hub(cid), hub_contact_input: true }, () => {});
    await vi.advanceTimersByTimeAsync(1_000);
    expect(admit).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    expect(d.reportCrossInstanceDeliveryFailure).toHaveBeenCalledWith(expect.objectContaining({ correlation_id: cid }),
      expect.objectContaining({ phase: "hub-contact", proof: "unowned-input" }));
  });

  it.each(["clearPendingDeliveries", "fenceDeliveryWritesForStop", "freezeRuntimeMonitors"] as const)
    ("retires unclaimed window admissions on %s", method => {
      const { d } = rig();
      const cid = `hub-${randomUUID()}`;
      d.registerHubContactAdmission(cid, "A Hub question", async () => () => true);
      expect(d.hubContactAdmissions.has(cid)).toBe(true);
      d[method]();
      expect(d.hubContactAdmissions.has(cid)).toBe(false);
    });

  it("while the Hub answer turn runs, other deliveries wait for it; the next write ends that turn first", async () => {
    const { d, events, hub, human, setQuiet } = rig();
    setQuiet(true);
    const cid = `hub-${randomUUID()}`;
    d.pushChannelMessage("A Hub question", hub(cid));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(events).toEqual([`hub_question_input:${cid}`, "write:hub:idle"]);
    setQuiet(false); d.noteTurnEdge("working");               // the agent works on its answer
    d.pushChannelMessage("an owner's message", human("m-2"));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(events).toHaveLength(2);                           // not handed into the Hub turn
    setQuiet(true);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(events.slice(2)).toEqual([`hub_question_turn_ended:${cid}`, "write:other:idle"]);
  });

  it("the turn's idle edge after work ends it; an idle edge before any work (the previous turn settling) does not", async () => {
    const { d, events, hub, setQuiet, work } = rig();
    setQuiet(true);
    const cid = `hub-${randomUUID()}`;
    d.noteTurnEdge("idle");                                   // the previous turn's idle edge, still settling
    d.pushChannelMessage("A Hub question", hub(cid));
    await vi.advanceTimersByTimeAsync(10_000);                // that settle fires after the write
    expect(events).toEqual([`hub_question_input:${cid}`, "write:hub:idle"]);
    work();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(events.slice(2)).toEqual([`hub_question_turn_ended:${cid}`]);
  });

  it("a compaction flicker mid-turn (working → idle with no transcript work) does not end it; the next real work does", async () => {
    const { d, events, hub, setQuiet, work } = rig();
    setQuiet(true);
    const cid = `hub-${randomUUID()}`;
    d.pushChannelMessage("A Hub question", hub(cid));
    await vi.advanceTimersByTimeAsync(3_000);
    d.noteTurnEdge("working"); d.noteTurnEdge("idle");        // a compaction spinner: no tool call, no text
    await vi.advanceTimersByTimeAsync(10_000);
    expect(events).toEqual([`hub_question_input:${cid}`, "write:hub:idle"]);
    d.noteTurnEdge("idle");                                   // re-armed: an idle edge alone ends nothing
    await vi.advanceTimersByTimeAsync(10_000);
    expect(events).toHaveLength(2);
    work();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(events.slice(2)).toEqual([`hub_question_turn_ended:${cid}`]);
  });

  it("a daemon restarted mid-turn takes the turn up again: deliveries still wait behind it, and its end is announced", async () => {
    const first = rig();
    first.setQuiet(true);
    const cid = `hub-${randomUUID()}`;
    first.d.pushChannelMessage("A Hub question", first.hub(cid));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(first.events).toEqual([`hub_question_input:${cid}`, "write:hub:idle"]);
    const next = rig({ root: first.root });                   // a new daemon on the same instance directory
    expect(next.d.hubAnswerTurnStateMessage()).toEqual({ type: "hub_question_turn_state", correlationId: cid, contactLimit: true });
    next.d.pushChannelMessage("an owner's message", next.human("m-3"));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(next.events).toEqual([]);                          // the pane is still busy with the Hub turn: no hand-off into it
    next.d.noteTurnEdge("working"); next.d.noteTurnEdge("idle");   // restored: its first idle edge ends it (no transcript proof needed)
    await vi.advanceTimersByTimeAsync(10_000);
    expect(next.events).toEqual([`hub_question_turn_ended:${cid}`]);   // ended by the edge itself, before any write
    next.setQuiet(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(next.events).toEqual([`hub_question_turn_ended:${cid}`, "write:other:idle"]);
    expect(next.d.hubAnswerTurnStateMessage()).toEqual({ type: "hub_question_turn_state", correlationId: null });
  });

  it("Lumen R2-A: a turn taken up from the record ends at once on an idle pane, and at a launch that starts a new CLI (not on a reattach)", async () => {
    const first = rig();
    first.setQuiet(true);
    const cid = `hub-${randomUUID()}`;
    first.d.pushChannelMessage("A Hub question", first.hub(cid));
    await vi.advanceTimersByTimeAsync(3_000);
    const idle = rig({ root: first.root });                   // the daemon came back; its pane is idle
    idle.d.noteTurnEdge("idle");                              // no working edge, no settle wait
    expect(idle.events).toEqual([`hub_question_turn_ended:${cid}`]);
    const cid2 = `hub-${randomUUID()}`;
    first.d.hubAnswerTurnBegins(cid2);                        // a record again (another turn of the first daemon)
    const reattached = rig({ root: first.root });
    reattached.d.settleHubAnswerTurnAtLaunch(true);           // a native reattach: the pane may still be answering
    expect(reattached.events).toEqual([]);
    expect(reattached.d.hubAnswerTurnStateMessage()).toMatchObject({ correlationId: cid2 });
    const relaunched = rig({ root: first.root });
    relaunched.d.settleHubAnswerTurnAtLaunch(false);          // a new CLI: the old turn is over
    expect(relaunched.events).toEqual([`hub_question_turn_ended:${cid2}`]);
    expect(relaunched.d.hubAnswerTurnStateMessage()).toEqual({ type: "hub_question_turn_state", correlationId: null });
  });

  it("a fleet (re)connecting asks for sessions and is told the current Hub turn, or none", async () => {
    const { d, hub, setQuiet } = rig();
    const told: any[] = [];
    d.handleFleetMessage({ type: "query_sessions" }, (reply: any) => told.push(reply));
    expect(told).toContainEqual({ type: "hub_question_turn_state", correlationId: null });
    setQuiet(true);
    const cid = `hub-${randomUUID()}`;
    d.pushChannelMessage("A Hub question", hub(cid));
    await vi.advanceTimersByTimeAsync(3_000);
    told.length = 0;
    d.handleFleetMessage({ type: "query_sessions" }, (reply: any) => told.push(reply));
    expect(told).toContainEqual({ type: "hub_question_turn_state", correlationId: cid, contactLimit: true });
  });

  it("Prism P2-2: an unreadable turn record is unknown, never 'none' — deliveries wait, the fleet is told unknown, and the next idle edge resolves it", async () => {
    const { d, events, human, setQuiet, root } = rig();
    writeFileSync(join(root, "instances", "rep", "hub-answer-turn.json"), "{ not json");
    expect(d.hubAnswerTurnStateMessage()).toEqual({ type: "hub_question_turn_state", correlationId: null, unknown: true });
    const states: any[] = [];
    (d.broadcastFleetMessage as any).mockImplementation((msg: any) => { if (msg.type === "hub_question_turn_state") states.push(msg); });
    d.pushChannelMessage("an owner's message", human("m-4"));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(events).toEqual([]);                               // a turn may be running: nothing is handed into it
    d.noteTurnEdge("idle");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(states).toEqual([{ type: "hub_question_turn_state", correlationId: null }]);   // resolved: the fleet hears "none"
    setQuiet(true);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(events).toEqual(["write:other:idle"]);
  });

  it("Prism P2-2: a turn that cannot be recorded is not begun — the Hub question is not written and its delivery fails (reported)", async () => {
    const { d, events, hub, failures, setQuiet, root } = rig();
    mkdirSync(join(root, "instances", "rep", "hub-answer-turn.json"));   // the record's path cannot be written
    expect(d.hubAnswerTurnStateMessage()).toMatchObject({ unknown: true });   // nor read (EISDIR): unknown, not "none"
    setQuiet(true);
    const cid = `hub-${randomUUID()}`;
    d.pushChannelMessage("A Hub question", hub(cid));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(events).toEqual([]);                               // no hub_question_input, no write
    expect(failures).toEqual([cid]);
  });

  it("the share's opt-out travels in the delivery meta to the daemon's hub_question_input", async () => {
    const { d, events, hub, setQuiet } = rig();
    setQuiet(true);
    const cid = `hub-${randomUUID()}`;
    d.pushChannelMessage("A Hub question", { ...hub(cid), hub_contact_limit: "off" });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(events).toEqual([`hub_question_input:${cid}:off`, "write:hub:idle"]);
  });

  it("a non-Claude backend (grok: no transcript evidence needed) reports working through the pane state, and its turn ends on idle", async () => {
    const { d, events, hub, setQuiet } = rig({ backend: "grok" });
    setQuiet(true);
    const cid = `hub-${randomUUID()}`;
    d.pushChannelMessage("A Hub question", hub(cid));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(events).toEqual([`hub_question_input:${cid}`, "write:hub:idle"]);
    d.noteTurnEdge("working"); d.noteTurnEdge("idle");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(events.slice(2)).toEqual([`hub_question_turn_ended:${cid}`]);
  });

  it("an owner's turn that outlasts the 30-minute idle wait: the question is never written and its failure is reported (the asker gets a status line, the owner a Needs-you item)", async () => {
    const { d, events, hub, failures } = rig();
    const cid = `hub-${randomUUID()}`;
    d.pushChannelMessage("A Hub question", hub(cid));
    await vi.advanceTimersByTimeAsync(31 * 60_000);
    expect(events).toEqual([]);                               // no write, no window
    expect(failures).toEqual([cid]);                          // → the fleet's hubDeliveryFailed → held as uncertain
  });
});


describe("M-4279 a Hub answer turn that launched async subagents", () => {
  const launch = (d: any, call: string) => d.noteHubBackground("started", call);
  const finish = (d: any, call: string) => d.noteHubBackground("ended", call);
  const ask = async (r: ReturnType<typeof rig>) => {
    r.setQuiet(true);
    const cid = `hub-${randomUUID()}`;
    r.d.pushChannelMessage("A Hub question", r.hub(cid));
    await vi.advanceTimersByTimeAsync(3_000);
    return cid;
  };
  const msgs = (spy: any) => spy.mock.calls.map((c: any[]) => c[0]).filter((m: any) => /^hub_question_(turn_ended|background_ended)$/.test(m.type));

  it("its turn's end keeps the question open; the next input does not close it; the first turn that works after the subagent finished does", async () => {
    const r = rig(), { d, work, human } = r;
    const cid = await ask(r);
    d.noteTurnEdge("working"); d.hubRoomTranscriptActivity++;
    launch(d, "toolu_a");
    d.noteTurnEdge("idle");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(msgs(d.broadcastFleetMessage)).toEqual([{ type: "hub_question_turn_ended", correlationId: cid, background: true }]);
    d.pushChannelMessage("an owner's message", human("m-2"));       // the 12/9 case: the next delivery into the idle pane
    await vi.advanceTimersByTimeAsync(3_000);
    work(); await vi.advanceTimersByTimeAsync(10_000);              // a turn that ends while the subagent still runs
    expect(msgs(d.broadcastFleetMessage)).toHaveLength(1);
    finish(d, "toolu_a");                                            // its notification arrives
    await vi.advanceTimersByTimeAsync(1_000);
    work(); await vi.advanceTimersByTimeAsync(10_000);               // the follow-up turn ends with no answer
    expect(msgs(d.broadcastFleetMessage).slice(1)).toEqual([{ type: "hub_question_background_ended", correlationId: cid }]);
  });

  it("a turn without background work ends the question as before; a subagent that finished inside the turn changes nothing", async () => {
    const r = rig(), { d } = r;
    const cid = await ask(r);
    d.noteTurnEdge("working"); d.hubRoomTranscriptActivity++;
    launch(d, "toolu_b"); finish(d, "toolu_b");
    d.noteTurnEdge("idle");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(msgs(d.broadcastFleetMessage)).toEqual([{ type: "hub_question_turn_ended", correlationId: cid }]);
    expect(d.hubBackground).toBeNull();
  });

  it("a subagent whose notification lands inside the idle settle wait still keeps the question open for the turn it starts", async () => {
    const r = rig(), { d, work } = r;
    const cid = await ask(r);
    d.noteTurnEdge("working"); d.hubRoomTranscriptActivity++; launch(d, "toolu_f");
    d.noteTurnEdge("idle");
    await vi.advanceTimersByTimeAsync(200);
    finish(d, "toolu_f");                                           // before the settle timer fires
    await vi.advanceTimersByTimeAsync(10_000);
    expect(msgs(d.broadcastFleetMessage)).toEqual([{ type: "hub_question_turn_ended", correlationId: cid, background: true }]);
    work(); await vi.advanceTimersByTimeAsync(10_000);
    expect(msgs(d.broadcastFleetMessage).slice(1)).toEqual([{ type: "hub_question_background_ended", correlationId: cid }]);
  });

  it("a later turn whose settle wait the notification lands in settles nothing (that notification starts the turn that may answer)", async () => {
    const r = rig(), { d, work } = r;
    const cid = await ask(r);
    d.noteTurnEdge("working"); d.hubRoomTranscriptActivity++; launch(d, "toolu_g"); d.noteTurnEdge("idle");
    await vi.advanceTimersByTimeAsync(10_000);
    d.noteTurnEdge("working"); d.hubRoomTranscriptActivity++; d.noteTurnEdge("idle");   // some other turn goes idle
    await vi.advanceTimersByTimeAsync(200);
    finish(d, "toolu_g");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(msgs(d.broadcastFleetMessage)).toHaveLength(1);
    work(); await vi.advanceTimersByTimeAsync(10_000);
    expect(msgs(d.broadcastFleetMessage).slice(1)).toEqual([{ type: "hub_question_background_ended", correlationId: cid }]);
  });

  it("the next Hub question written supersedes the wait", async () => {
    const r = rig(), { d } = r;
    const cid = await ask(r);
    d.noteTurnEdge("working"); d.hubRoomTranscriptActivity++; launch(d, "toolu_h"); d.noteTurnEdge("idle");
    await vi.advanceTimersByTimeAsync(10_000);
    await ask(r);
    expect(msgs(d.broadcastFleetMessage).slice(1)).toEqual([{ type: "hub_question_background_ended", correlationId: cid }]);
  });

  it("a launch outside any Hub question is ignored; the wait ends at the cap, at a new CLI, or at the next Hub question", async () => {
    const r = rig(), { d } = r;
    launch(d, "toolu_x");
    expect(d.hubBackground).toBeNull();
    const cid = await ask(r);
    d.noteTurnEdge("working"); d.hubRoomTranscriptActivity++; launch(d, "toolu_c"); d.noteTurnEdge("idle");
    await vi.advanceTimersByTimeAsync(10_000);
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(msgs(d.broadcastFleetMessage).slice(1)).toEqual([{ type: "hub_question_background_ended", correlationId: cid }]);
    const cid2 = await ask(r);
    d.noteTurnEdge("working"); d.hubRoomTranscriptActivity++; launch(d, "toolu_d"); d.noteTurnEdge("idle");
    await vi.advanceTimersByTimeAsync(10_000);
    d.settleHubAnswerTurnAtLaunch(false);
    expect(msgs(d.broadcastFleetMessage).slice(-1)).toEqual([{ type: "hub_question_background_ended", correlationId: cid2 }]);
  });

  it("the fleet's reconnect state names the question still waiting", async () => {
    const r = rig(), { d } = r;
    const cid = await ask(r);
    d.noteTurnEdge("working"); d.hubRoomTranscriptActivity++; launch(d, "toolu_e"); d.noteTurnEdge("idle");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(d.hubAnswerTurnStateMessage()).toMatchObject({ type: "hub_question_turn_state", correlationId: null, background: cid });
  });
});

it("M3935 an API error with no text ends the first Hub turn at idle and releases a second Hub input",async()=>{
 const {d,events,hub,setQuiet}=rig();setQuiet(true);
 const first=`hub-${randomUUID()}`,second=`hub-${randomUUID()}`;
 d.pushChannelMessage("Hub question first",hub(first));await vi.advanceTimersByTimeAsync(3000);setQuiet(false);
 d.pushChannelMessage("Hub question second",hub(second));await vi.advanceTimersByTimeAsync(3000);
 expect(events.filter(x=>x.startsWith("write:"))).toHaveLength(1);
 d.noteTurnEdge("working");d.noteHubAnswerFailure?.();d.noteTurnEdge("idle");setQuiet(true);
 await vi.advanceTimersByTimeAsync(8000);
 expect(events).toContain(`hub_question_turn_ended:${first}`);
 expect(events).toContain(`hub_question_input:${second}`);
 expect(events.filter(x=>x.startsWith("write:"))).toHaveLength(2);
 expect(events.indexOf(`hub_question_turn_ended:${first}`)).toBeLessThan(events.indexOf(`hub_question_input:${second}`));
});


it("M3935 explicit cancel records Hub failure evidence even without transcript output",()=>{
 const {d}=rig();const cid=`hub-${randomUUID()}`;d.hubAnswerTurnBegins(cid);
 d.clearPendingDeliveries();expect(d.hubAnswerTurnState.failed).toBe(true);
});


it("M3935 an earlier transcript error cannot finish the next question",()=>{
 const {d}=rig();d.hubAnswerTurnBegins(`hub-${randomUUID()}`);
 d.noteHubAnswerFailure(d.hubAnswerTurnState.startedAt-1);
 expect(d.hubAnswerTurnState.failed).not.toBe(true);
 d.noteHubAnswerFailure(d.hubAnswerTurnState.startedAt);
 expect(d.hubAnswerTurnState.failed).toBe(true);
});


describe("M3938 real recovery delivery preserves its exact Hub turn", () => {
  function recoveryRig() {
    const r = rig(); r.setQuiet(true);
    const cid = `hub-${randomUUID()}`, id = randomUUID(), body = "Compile November into a sheet.";
    const accepted = freezeHubRequestSnapshot({ version: 1, kind: "direct", messageId: randomUUID(), roomId: randomUUID(),
      exposureId: "12345678-1234-4234-8234-123456789012", actor: { kind: "person", platform: "hub", hubId: randomUUID(), id: "directory/person" },
      destination: { agent: "rep", exposureId: "12345678-1234-4234-8234-123456789012", incarnation: "a".repeat(64) }, questionSha256: "b".repeat(64) });
    // Register only through the accepted owner; no payload metadata can create this route.
    r.d.registerHubReplyInput(id, accepted, cid, body, body);
    const route = r.d.hubReplyInputs.capture(id, body, r.hub(cid));
    r.d.turnReplyGuard.arm(r.d.hubReplyInputs.target(route));
    r.d.hubAnswerTurnBegins(cid); r.events.length = 0;
    return { ...r, cid };
  }
  it("M3938 the real reminder write keeps the original marker and obligation open", async () => {
    const r = recoveryRig(), generation = r.d.turnReplyGuard.snapshot().generation;
    r.d.startReplyRecovery(r.d.turnReplyGuard.snapshot(), "malformed_call");
    await vi.advanceTimersByTimeAsync(3_000); await r.d.pasteLock;
    expect(r.events).toEqual(["write:hub:idle"]);
    expect(r.d.hubAnswerTurnStateMessage()).toMatchObject({ correlationId: r.cid });
    expect(r.d.turnReplyGuard.snapshot()).toMatchObject({ generation, phase: "recovering", completionDelivered: false });
    expect(r.d.writeMessageToPane.mock.calls[0][0]).toContain(r.cid);
  });
  it("M3938 a recovery invalidated during an awaited pane probe never writes", async () => {
    const r = recoveryRig();
    r.d.paneReadinessForDelivery.mockImplementation(async () => { r.d.turnReplyGuard.complete(r.d.turnReplyGuard.snapshot().generation); return "ready"; });
    r.d.startReplyRecovery(r.d.turnReplyGuard.snapshot(), "malformed_call");
    await vi.advanceTimersByTimeAsync(3_000); await r.d.pasteLock;
    expect(r.d.writeMessageToPane).not.toHaveBeenCalled();
  });
});

it.each(["success", "failure", "cancel"])("M-4584: the daemon releases one owner note on %s", async outcome => {
  const { d, root, work } = rig();
  const fm: any = new FleetManager(root);
  try {
    fm.fleetConfig = { instances: { rep: { backend: "claude-code" } }, defaults: {} };
    fm.daemons.set("rep", d);
    d.broadcastFleetMessage.mockImplementation((msg: any) => fm.hubTurnSignal("rep", msg));
    const cid = "hub-" + randomUUID();
    d.hubAnswerTurnBegins(cid, false);
    expect(fm.queueHubOwnerNote("rep", d.bootId, cid, "summary")).toEqual({ queued: true, replaced: false });
    expect(fm.webChatHistory.list("rep")).toEqual([]);
    if (outcome === "success") work();
    else {
      d.noteTurnEdge("working");
      if (outcome === "cancel") d.clearPendingDeliveries();
      else d.noteHubAnswerFailure();
      expect(fm.webChatHistory.list("rep")).toEqual([]);
      d.noteTurnEdge("idle");
    }
    await vi.advanceTimersByTimeAsync(8000);
    expect(fm.webChatHistory.list("rep")).toEqual([expect.objectContaining({ role: "agent", text: "Note after a Hub question\nsummary" })]);
  } finally { fm.stormWindow.shutdown(); }
});
