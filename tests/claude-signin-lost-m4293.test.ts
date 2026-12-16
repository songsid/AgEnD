/**
 * M-4293: Claude Code 2.1.340 ends a Team login at its time limit. General received a delivery, and the pane showed
 * "∷ Login reached its time limit · Please run /login" with "Once fixed, resend your message" as the composer's
 * placeholder (fixture: the live pane, 120 columns, 12/9). The pane pattern fired as auth_error, the pause failed
 * ("General cannot be paused"), a ready prompt "recovered" it 5 s later, nothing showed in Needs you, and the message was
 * gone. Claude's own transcript record of it (captured the same minute, fields trimmed):
 * `{ type: "assistant", isApiErrorMessage: true, error: "authentication_failed", apiErrorParams: { login_expired: true },
 *    message: { model: "<synthetic>", content: [{ type: "text", text: "Login reached its time limit · Please run /login" }] } }`.
 *
 * Isolation: temp dirs; no tmux, no CLI, no network.
 */
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Daemon } from "../src/daemon.js";
import { TranscriptMonitor } from "../src/transcript-monitor.js";
import { QueuedHandoffStore } from "../src/queued-handoffs.js";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { deriveNeedsYou } from "../src/needs-you.js";
import { signInRedeliveryEnvelope } from "../src/human-delivery-receipts.js";
import { ClaudeCodeBackend } from "../src/backend/claude-code.js";
import { FleetManager } from "../src/fleet-manager.js";
import type { Logger } from "../src/logger.js";

const logger = pino({ level: "silent" }) as Logger;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); vi.useRealTimers(); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "agend-4293-")); dirs.push(d); return d; };

const TEXT = "Login reached its time limit · Please run /login";
const RECORD = (timestamp: string) => ({
  parentUuid: "p", isSidechain: false, type: "assistant", uuid: "u", timestamp,
  message: { id: "m", model: "<synthetic>", role: "assistant", stop_reason: "stop_sequence", type: "message", content: [{ type: "text", text: TEXT }] },
  apiErrorParams: { login_expired: true }, error: "authentication_failed", isApiErrorMessage: true, madeBy: "model",
  sessionId: "s", version: "2.1.340",
});
const PANE = readFileSync(join(__dirname, "fixtures", "claude-2.1.340-login-time-limit-m4293.pane.txt"), "utf8");
/** The model's own answer in the main conversation, and records that are not one. */
const ANSWER = { type: "assistant", isSidechain: false, message: { role: "assistant", model: "claude-opus-4-5", content: [{ type: "text", text: "Done." }] } };
const SIDECHAIN = { ...ANSWER, isSidechain: true };
const SUBAGENT = { ...ANSWER, agentId: "a-1" };
const SYNTHETIC = { ...ANSWER, message: { ...ANSWER.message, model: "<synthetic>" } };
const MARKER = "[agend-delivery-id:d-1]";
const WIRE = `${MARKER}\n[from:AgEnD Leader (agend-leader)] Please delete the two test instances.`;
const META = { delivery_id: "d-1", from_instance: "agend-leader", correlation_id: "c-1", chat_id: "", message_id: "x-1" };

/** A Claude Code daemon with a transcript file, wired to a monitor the way Daemon wires its own. */
function wired() {
  const dir = tmp();
  const daemon = new Daemon("general", { working_directory: dir, log_level: "silent", backend: "claude-code" } as any, dir, false, undefined, undefined, logger) as any;
  const transcript = join(tmp(), "session.jsonl");
  writeFileSync(transcript, `${JSON.stringify({ type: "user", message: { role: "user", content: WIRE } })}\n`);
  const monitor = new TranscriptMonitor(tmp(), logger) as any;
  monitor.currentPath = () => transcript;
  daemon.transcriptMonitor = monitor;
  monitor.on("api_error", (text: string, status: number | null, at: number | null, kind: string | null) => daemon.noteClaudeApiError(text, status, kind, at));
  monitor.on("assistant_text", () => daemon.noteClaudeOutput());
  monitor.on("model_answer", () => daemon.noteClaudeAnswer());
  const events: Record<string, any[]> = { signin_lost: [], signin_held: [], pty_error: [], message_failed: [], message_queued: [] };
  for (const name of Object.keys(events)) daemon.on(name, (e: any) => events[name]!.push(e));
  const store = new QueuedHandoffStore(dir);
  /** AgEnD submits a message to the idle CLI (the write-ahead step every idle submission runs). */
  const submit = (meta: Record<string, string> = META, wire = WIRE, content = "Please delete the two test instances.") =>
    daemon.noteIdleSubmission("claude-code", wire.split("\n")[0], wire, { content, meta: { ...meta } });
  return { daemon, dir, transcript, monitor, record: (e: unknown) => monitor.processEntry(e), events, store, submit };
}

describe("M-4293: the 2.1.340 notice and record", () => {
  it("the live pane (120 cols) is what the existing pane pattern reads as auth_error; the record carries its own kind", () => {
    const auth = new ClaudeCodeBackend("/tmp").getErrorPatterns().find(p => p.type === "auth_error" && p.pattern.test(PANE));
    expect(auth?.action).toBe("pause");
    const m = new TranscriptMonitor(tmp(), logger) as any;
    const errs: unknown[][] = [];
    m.on("api_error", (...a: unknown[]) => errs.push(a));
    m.processEntry(RECORD("2026-12-09T14:39:44.241Z"));
    expect(errs).toEqual([[TEXT, null, Date.parse("2026-12-09T14:39:44.241Z"), "authentication_failed"]]);
  });

  it("a narrow pane wraps the words apart; the record still holds the agent (it never reads the pane)", () => {
    const narrow = PANE.replace(TEXT, "Login reached its time limit · Please\n  run /login");
    expect(new ClaudeCodeBackend("/tmp").getErrorPatterns().some(p => p.type === "auth_error" && p.pattern.test(narrow))).toBe(false);
    const { daemon, record } = wired();
    record(RECORD(new Date().toISOString()));
    expect(daemon.claudeSignInLostIssue()).toEqual({ since: expect.any(Number) });
  });
});

describe("M-4293: Claude's record holds the agent until a new CLI or an answer", () => {
  it("holds deliveries (the auth reason), says so once, and a ready prompt no longer 'recovers' it", () => {
    const { daemon, record, events } = wired();
    record(RECORD(new Date().toISOString()));
    record(RECORD(new Date().toISOString()));
    expect(events.signin_lost).toEqual([{ name: "general", lost: true }]);
    expect(daemon.notAcceptingReason()).toBe("Its login is failing.");
    daemon.errorWaitingForRecovery = true; daemon.errorDetectedAt = Date.now() - 5_000; daemon.errorRecoveryDeadlineAt = Date.now() + 60_000;
    daemon.evaluateErrorPatterns(PANE, [], /❯/, Date.now());
    expect(daemon.errorWaitingForRecovery, "the recovery itself still runs").toBe(false);
    expect(daemon.authFailureUnresolved, "but the hold stays").toBe(true);
    expect(daemon.clearSuspectedAuthFailure(), "a credentials-file probe cannot clear it").toBe(false);
  });

  it("control: without the record, the same ready prompt clears the auth state (the old path is unchanged)", () => {
    const { daemon } = wired();
    daemon.authFailureUnresolved = true;
    daemon.errorWaitingForRecovery = true; daemon.errorDetectedAt = Date.now() - 5_000; daemon.errorRecoveryDeadlineAt = Date.now() + 60_000;
    daemon.evaluateErrorPatterns(PANE, [], /❯/, Date.now());
    expect(daemon.authFailureUnresolved).toBe(false);
  });

  it("a new CLI (the restart after a sign-in) ends it; so does an answer from the model in this CLI", () => {
    const a = wired();
    a.record(RECORD(new Date().toISOString()));
    a.daemon.spawnGeneration++;
    expect(a.daemon.claudeSignInLostIssue()).toBeNull();
    const b = wired();
    b.record(RECORD(new Date().toISOString()));
    b.record(ANSWER);
    expect(b.daemon.claudeSignInLostIssue()).toBeNull();
    expect(b.daemon.authFailureUnresolved).toBe(false);
    expect(b.events.signin_lost).toEqual([{ name: "general", lost: true }, { name: "general", lost: false }]);
  });

  it("Fable A: a sidechain's, a subagent's or a synthetic record is no answer: the hold and the kept message stay", () => {
    const { daemon, record, store, submit } = wired();
    submit();
    record(RECORD(new Date().toISOString()));
    const pushed: string[] = [];
    daemon.pushChannelMessage = (c: string) => { pushed.push(c); };
    for (const r of [SIDECHAIN, SUBAGENT, SYNTHETIC, { ...ANSWER, message: { ...ANSWER.message, content: [{ type: "text", text: "  " }] } }]) record(r);
    expect(daemon.claudeSignInLostIssue()).not.toBeNull();
    expect(pushed).toEqual([]);
    expect(store.list()).toHaveLength(1);
    record({ ...ANSWER, message: { ...ANSWER.message, content: [{ type: "tool_use", name: "Bash", input: {} }] } });
    expect(daemon.claudeSignInLostIssue(), "a main-chain tool call is an answer").toBeNull();
  });

  it("a record written before this CLI started (read on a resume) is history, not this CLI's sign-in", () => {
    const { daemon, record } = wired();
    daemon.lastSpawnAt = Date.now();
    record(RECORD(new Date(Date.now() - 60_000).toISOString()));
    expect(daemon.claudeSignInLostIssue()).toBeNull();
  });

  it("only Claude Code reads it", () => {
    const dir = tmp();
    const daemon = new Daemon("w", { working_directory: dir, log_level: "silent", backend: "codex" } as any, dir, false, undefined, undefined, logger) as any;
    daemon.noteClaudeApiError(TEXT, null, "authentication_failed", Date.now());
    expect(daemon.claudeSignInLostIssue()).toBeNull();
  });
});

describe("M-4293: the message it swallowed is kept for after the sign-in", () => {
  it("the unanswered submission becomes a record checkpointed at the end of the transcript now, as AgEnD wrote it", () => {
    const { daemon, record, events, store, transcript, submit } = wired();
    submit();
    record(RECORD(new Date().toISOString()));
    const [entry] = store.list();
    expect(entry).toMatchObject({ marker: MARKER, wire: WIRE, content: "Please delete the two test instances.", backend: "claude-code",
      path: transcript, offset: statSync(transcript).size, holder: daemon.handoffHolder(), redeliveries: 0, meta: META,
      signInHeldAt: expect.any(Number) });
    expect(events.signin_held).toEqual([{ name: "general", first: true, swallowed: true, fromInstance: "agend-leader", deliveryId: "d-1" }]);
  });

  it("the record belongs to the submission only from 5 s before it to 5 min after it", () => {
    for (const [offset, kept] of [[-6_000, false], [-4_000, true], [4 * 60_000, true], [6 * 60_000, false]] as const) {
      const { daemon, store, submit } = wired();
      submit();
      daemon.noteClaudeApiError(TEXT, null, "authentication_failed", daemon.lastIdleSubmission.at + offset);
      expect(store.list().length, `record at ${offset} ms`).toBe(kept ? 1 : 0);
    }
  });

  it("nothing is kept when output answered the submission first, or when no submission is outstanding", () => {
    const a = wired();
    a.submit();
    a.record(ANSWER);
    a.record(RECORD(new Date().toISOString()));
    expect(a.store.list()).toEqual([]);
    const b = wired();
    b.record(RECORD(new Date().toISOString()));
    expect(b.store.list()).toEqual([]);
  });

  it("a submission that never reached the pane is the outbox's, not a kept record", () => {
    const { daemon, record, store, submit } = wired();
    submit();
    record(RECORD(new Date().toISOString()));
    expect(store.list()).toHaveLength(1);
    const meta = daemon.lastIdleSubmission.meta;
    daemon.afterTrackedWrite(meta, { reached: false, trackHandoff: { content: "x", meta } }, false, daemon.deliveryEpoch);
    expect(store.list()).toEqual([]);
  });
});

describe("M-4293: while it holds, nothing is pasted into the ended login", () => {
  it("a queued delivery stays the outbox's (retried before any write); a person's message is kept and the person told", () => {
    const { daemon, record, events, store } = wired();
    record(RECORD(new Date().toISOString()));
    const durable: any = { reached: false, durableAttempt: { deliveryId: "d-2" }, trackHandoff: { content: "x", meta: { delivery_id: "d-2" } } };
    expect(daemon.refuseBlockedDelivery(durable, undefined, "[agend-delivery-id:d-2]\nx")).toBe(true);
    expect(durable).toMatchObject({ reached: false, phase: "pre-write", proof: "signin-lost" });
    expect(store.list()).toEqual([]);
    const human: any = { reached: false, trackHandoff: { content: "hi", meta: { chat_id: "c", message_id: "m-9", user: "han" } } };
    const status = { chatId: "c", messageId: "m-9" };
    expect(daemon.refuseBlockedDelivery(human, status, "[hid:hmsg-1]\n[user:han@dc#1] hi")).toBe(true);
    expect(human.reached).toBe(false);
    expect(store.list()).toEqual([expect.objectContaining({ marker: "[hid:hmsg-1]", content: "hi", signInHeldAt: expect.any(Number) })]);
    expect(events.signin_held).toEqual([{ name: "general", first: true, swallowed: false, status: { chatId: "c", messageId: "m-9" } }]);
    expect(events.message_failed).toEqual([]);
  });

  it("one it cannot keep (no leading marker) fails visibly (❌), never silently", () => {
    const { daemon, record, events } = wired();
    record(RECORD(new Date().toISOString()));
    const v: any = { reached: false, trackHandoff: { content: "hi", meta: {} } };
    expect(daemon.refuseBlockedDelivery(v, { chatId: "c", messageId: "m" }, "hi")).toBe(true);
    expect(events.message_failed).toEqual([expect.objectContaining({ chatId: "c", messageId: "m", proof: "signin-lost" })]);
  });
});

describe("M-4293: after the sign-in — sent again once, with its note; past 24 h, not delivered", () => {
  function heldBy(previous: ReturnType<typeof wired>) {
    previous.submit();
    previous.record(RECORD(new Date().toISOString()));
    // The next CLI (the restart after the sign-in) on the same instance folder.
    const next = previous.daemon;
    next.spawnGeneration++;
    const pushed: Array<[string, Record<string, string>]> = [];
    next.pushChannelMessage = (content: string, meta: Record<string, string>) => { pushed.push([content, meta]); };
    return { next, pushed };
  }

  it("the next CLI reads on from the checkpoint, finds it not taken, and sends it again with its first time", async () => {
    const w = wired();
    const { next, pushed } = heldBy(w);
    appendFileSync(w.transcript, `${JSON.stringify({ type: "system", subtype: "informational", content: "resumed" })}\n`);
    await next.reconcileQueuedHandoffs();
    const firstAt = w.store.list()[0]!.signInHeldAt!;
    expect(pushed).toEqual([["Please delete the two test instances.", expect.objectContaining({
      delivery_id: "d-1", from_instance: "agend-leader", handoff_redelivery: expect.any(String), handoff_redeliveries: "1",
      handoff_holder: next.handoffHolder(), signin_held_at: String(firstAt) })]]);
    expect(w.store.list()[0]).toMatchObject({ holder: next.handoffHolder(), redeliveries: 1 });
  });

  it("a person's message is sent again without its receipt binding (never a fresh receipt)", async () => {
    const w = wired();
    w.submit({ chat_id: "c", message_id: "m-1", human_receipt_id: "hmsg-1", human_owner_key: "k", human_daemon_owner: "o", human_wire_sha256: "s" },
      "[hid:hmsg-1]\n[user:han@dc#1] go", "go");
    w.record(RECORD(new Date().toISOString()));
    w.daemon.spawnGeneration++;
    const pushed: Array<Record<string, string>> = [];
    w.daemon.pushChannelMessage = (_c: string, meta: Record<string, string>) => { pushed.push(meta); };
    await w.daemon.reconcileQueuedHandoffs();
    expect(pushed).toHaveLength(1);
    expect(Object.keys(pushed[0]!)).not.toEqual(expect.arrayContaining(["human_receipt_id"]));
    for (const key of ["human_receipt_id", "human_owner_key", "human_daemon_owner", "human_wire_sha256"]) expect(pushed[0]).not.toHaveProperty(key);
  });

  it("past 24 hours it is not sent: its delivery is marked not delivered (Needs you), and the record goes", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-09T14:39:44Z"), toFake: ["Date"] });
    const w = wired();
    const { next, pushed } = heldBy(w);
    const notDelivered: unknown[][] = [];
    next.deliveryOutbox = { markNotDelivered: (...a: unknown[]) => { notDelivered.push(a); return true; } };
    vi.setSystemTime(Date.parse("2026-12-10T14:40:00Z"));
    await next.reconcileQueuedHandoffs();
    expect(pushed).toEqual([]);
    expect(notDelivered).toEqual([["d-1", "general", expect.stringContaining("24 hours"), { closeObligation: true }]]);
    expect(w.store.list()).toEqual([]);
  });

  it("signed in again within this same CLI (an answer came): what it kept is sent at once", () => {
    const w = wired();
    w.submit();
    w.record(RECORD(new Date().toISOString()));
    const pushed: string[] = [];
    w.daemon.pushChannelMessage = (content: string) => { pushed.push(content); };
    w.record(ANSWER);
    expect(pushed).toEqual(["Please delete the two test instances."]);
  });

  it("the note leads after the delivery marker, names the first time (UTC), and tells a person's message apart; never twice", () => {
    const at = Date.parse("2026-12-09T14:39:44.241Z");
    const agent = signInRedeliveryEnvelope(WIRE, at, false);
    expect(agent.startsWith(`${MARKER}\n[SENT AGAIN — this first arrived at 2026-12-09T14:39:44Z`)).toBe(true);
    expect(agent).not.toContain("receipt");
    expect(agent.endsWith(WIRE.slice(MARKER.length + 1))).toBe(true);
    const person = signInRedeliveryEnvelope("[hid:hmsg-1] [user:han@dc#1] go", at, true);
    expect(person).toMatch(/^\[hid:hmsg-1\]\n\[SENT AGAIN — [^\n]*not a fresh go-ahead\.\]\n\[user:han@dc#1\] go$/);
    expect(signInRedeliveryEnvelope(agent, at, false)).toBe(agent);
  });
});

describe("M-4293 (Fable 2): the 24-hour promise holds while nobody reconnects", () => {
  it("the hold arms a sweep; past 24 h this CLI's kept message is marked not delivered and the record goes; a stop disarms it", () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-09T14:39:44Z"), toFake: ["Date"] });
    const w = wired();
    w.submit();
    w.record(RECORD(new Date().toISOString()));
    expect(w.daemon.signInHeldSweep).not.toBeNull();
    const notDelivered: unknown[][] = [];
    w.daemon.deliveryOutbox = { markNotDelivered: (...a: unknown[]) => { notDelivered.push(a); return true; } };
    vi.setSystemTime(Date.parse("2026-12-10T14:00:00Z"));
    w.daemon.sweepSignInHeld();
    expect(notDelivered, "not yet 24 h").toEqual([]);
    vi.setSystemTime(Date.parse("2026-12-10T14:40:00Z"));
    w.daemon.sweepSignInHeld();
    expect(notDelivered).toEqual([["d-1", "general", "not delivered: the AI account was signed out, and it was not connected again within 24 hours", { closeObligation: true }]]);
    expect(w.store.list()).toEqual([]);
    w.daemon.freezeRuntimeMonitors();
    expect(w.daemon.signInHeldSweep).toBeNull();
  });

  it("after the sign-in, a kept message whose transcript cannot be read is marked not delivered — never sent, never silent", async () => {
    const w = wired();
    w.submit();
    w.record(RECORD(new Date().toISOString()));
    rmSync(w.transcript);
    w.daemon.spawnGeneration++;
    const pushed: unknown[] = [], notDelivered: unknown[][] = [];
    w.daemon.pushChannelMessage = (...a: unknown[]) => { pushed.push(a); };
    w.daemon.deliveryOutbox = { markNotDelivered: (...a: unknown[]) => { notDelivered.push(a); return true; } };
    await w.daemon.reconcileQueuedHandoffs();
    expect(pushed).toEqual([]);
    expect(notDelivered).toEqual([["d-1", "general", "not delivered: the AI account was signed out, and after it was connected again AgEnD couldn't tell whether the agent had already seen it, so it wasn't sent again to avoid a duplicate", { closeObligation: false }]]);
    expect(w.store.list()).toEqual([]);
  });

  it("sent again too often (still signed out each time): not delivered, with its own reason", async () => {
    const w = wired();
    w.submit();
    w.record(RECORD(new Date().toISOString()));
    const entry = w.store.list()[0]!;
    w.store.put({ ...entry, redeliveries: 3 });
    w.daemon.spawnGeneration++;
    const notDelivered: unknown[][] = [];
    w.daemon.pushChannelMessage = () => { throw new Error("not sent"); };
    w.daemon.deliveryOutbox = { markNotDelivered: (...a: unknown[]) => { notDelivered.push(a); return true; } };
    await w.daemon.reconcileQueuedHandoffs();
    expect(notDelivered).toEqual([["d-1", "general", "not delivered: it was sent again after each sign-in, but the AI account was still signed out each time", { closeObligation: true }]]);
  });
});

describe("M-4293 (Fable 1): the redelivered wire the daemon writes carries the note", () => {
  it("pushChannelMessage of a kept message writes its own wire with the note after the marker", async () => {
    const w = wired();
    w.submit();
    w.record(RECORD(new Date().toISOString()));
    w.daemon.spawnGeneration++;
    const written: string[] = [];
    w.daemon.deliverMessage = async (formatted: string) => { written.push(formatted); return false; };
    w.daemon.tmux = { getWindowId: () => "@w" };   // a pane to write to (the write itself is stubbed above)
    w.daemon.durableDeliveryAttempt = () => null;   // the outbox attempt bookkeeping is not what this pins
    const real = Daemon.prototype as any;
    w.daemon.pushChannelMessage = real.pushChannelMessage.bind(w.daemon);
    await w.daemon.reconcileQueuedHandoffs();
    await w.daemon.pasteLock;
    expect(written).toHaveLength(1);
    expect(written[0]).toMatch(/^\[agend-delivery-id:d-1\]\n\[SENT AGAIN — this first arrived at \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ while the AI account was signed out, so it was not handled then\. It is late\.\]\n\[from:AgEnD Leader/);
  });
});

describe("M-4293: Needs you offers Connect account where no pause landed", () => {
  const base = { prompts: [], deliveries: [], ownerOf: () => undefined } as any;
  it("General (not paused): AI account needs connecting, on the agent, with the login to connect", () => {
    const items = deriveNeedsYou({ ...base, instances: [{ name: "general", pauseReason: null, signIn: { backend: "claude-code", profile: "p1" },
      signInLost: { since: 5, detail: "claude-code profile `p1`" } }] });
    expect(items).toEqual([expect.objectContaining({ id: "signin-lost:general:5", type: "instance", instance: "general", reason: "backend_signin",
      detail: "claude-code profile `p1`", since: 5, signIn: { backend: "claude-code", profile: "p1" } })]);
  });
  it("an agent paused for it keeps its one item (Paused: AI account not connected)", () => {
    const items = deriveNeedsYou({ ...base, instances: [{ name: "w", pauseReason: "auth", pausedAt: 7, signIn: { backend: "claude-code" },
      signInLost: { since: 5, detail: "claude-code" } }] });
    expect(items.map((i: any) => i.reason)).toEqual(["auth_paused"]);
  });
});

describe("M-4293: senders learn it", () => {
  const fm = (lost: boolean) => {
    const notices: unknown[][] = [], reacts: unknown[][] = [], topic: unknown[][] = [];
    const self: any = {
      daemons: new Map([["general", { claudeSignInLostIssue: () => lost ? { since: 1 } : null }]]),
      backendNameForInstance: () => "claude-code", credentialProfileOf: () => "p1",
      ensureDeliveryOutbox: () => {}, deliveryOutbox: { admitSystemNotice: (...a: unknown[]) => notices.push(a) },
      reactMessageStatus: (...a: unknown[]) => reacts.push(a), notifyInstanceTopic: (...a: unknown[]) => topic.push(a),
      logger,
    };
    self.signInLabel = (FleetManager.prototype as any).signInLabel.bind(self);
    self.signInLostHold = (FleetManager.prototype as any).signInLostHold.bind(self);
    self.onSignInHeld = (FleetManager.prototype as any).onSignInHeld.bind(self);
    return { self, notices, reacts, topic };
  };
  it("at send time: the reason names the login, and says when it is delivered", () => {
    expect(fm(true).self.signInLostHold("general")).toBe(
      "Its AI account (claude-code profile `p1`) is signed out. Messages wait and are delivered after the account is connected again. After 24 hours they show as not delivered.");
    expect(fm(false).self.signInLostHold("general")).toBeNull();
  });
  it("swallowed: the sending agent gets one notice that waits for it; a person gets ⏳ and one topic line per episode", () => {
    const f = fm(true);
    f.self.onSignInHeld("general", { first: true, swallowed: true, fromInstance: "agend-leader", deliveryId: "d-1" });
    expect(f.notices).toEqual([["agend-leader", "signin-held:general:d-1", expect.stringMatching(/^Your message to general \(delivery d-1\) didn't reach the agent: its AI account \(claude-code profile `p1`\) was signed out/)]]);
    f.self.onSignInHeld("general", { first: true, swallowed: false, status: { chatId: "c", messageId: "m" } });
    f.self.onSignInHeld("general", { first: false, swallowed: false, status: { chatId: "c", messageId: "m2" } });
    expect(f.reacts).toEqual([["general", "c", "m", "queued", undefined], ["general", "c", "m2", "queued", undefined]]);
    expect(f.topic).toHaveLength(1);
  });
});

describe("M-4293: the outbox marks a swallowed delivery not delivered", () => {
  it("delivered → failed with the sender's notice; any other state or target is left alone", () => {
    const root = tmp();
    const outbox = new DeliveryOutbox(join(root, "delivery-outbox.db"), "manager-1");
    try {
      const admit = (op: string) => outbox.admit({ operationId: op, sourceKey: `mcp:leader:${op}:general:fleet_inbound`, sourceInstance: "leader",
        sourceDaemonBootId: "sb", targetInstance: "general", kind: "fleet_inbound", payload: { type: "fleet_inbound", content: "hello", meta: {} } }).delivery;
      const a = admit("op-a");
      const c = outbox.claimNext("manager-1", () => "boot", new Set())!;
      outbox.begin(a.deliveryId, "boot", c.attemptNo, { backend: "claude-code", backendVersion: null, windowId: "@w", transcriptPath: "/t", transcriptOffset: 0, transcriptSessionId: "/t", submissionMode: "idle_submit" });
      outbox.complete(a.deliveryId, "boot", c.attemptNo, "delivered", "proof");
      const queued = admit("op-b");
      expect(outbox.markNotDelivered(a.deliveryId, "someone-else", "x")).toBe(false);
      expect(outbox.markNotDelivered(queued.deliveryId, "general", "x")).toBe(false);
      expect(outbox.markNotDelivered(a.deliveryId, "general", "not delivered: signed out")).toBe(true);
      expect(outbox.get(a.deliveryId)).toMatchObject({ state: "failed", lastError: "not delivered: signed out" });
      expect(outbox.markNotDelivered(a.deliveryId, "general", "again")).toBe(false);
    } finally { outbox.close(); }
  });
});
