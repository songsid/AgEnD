/** M-5381: the times of a person's message through its delivery — one log line, whatever happened to it, and never a word of the message. */
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { CLI_IDS } from "../src/cli-registry.js";
import { DeliveryStepLog, MAX_DELIVERIES_TIMED, PHASES, PROOFS } from "../src/delivery-steps.js";
import { CONSUMED_WATCH, ConsumedWatch, entryTime } from "../src/delivery-consumed-watch.js";
import { transcriptDeltaMarkerKind } from "../src/delivery-reconciliation.js";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const WALL = Date.parse("2026-12-24T01:00:00.000Z"), key = { chatId: "c1", messageId: "m1" };
function rig(name = "atlas") {
  const emitter = new EventEmitter(), lines: string[] = [], clock = { ms: 0 };
  const log = new DeliveryStepLog(emitter, { agent: name, cli: () => "claude-code", log: (l) => { lines.push(l); }, mono: () => clock.ms, wall: () => WALL + clock.ms });
  /** The line as its parts, without the random id. */
  const read = () => lines.map((l) => { expect(l.startsWith("Delivery steps ")).toBe(true); expect(l).toMatch(/ id=[0-9a-f]{8}$/); return Object.fromEntries(l.split(" ").slice(2, -1).map((p) => p.split("="))); });
  return { emitter, log, lines, clock, read };
}

describe("M-5381: one line per delivery", () => {
  it("an idle agent: every step in order, from the dashboard to the second tick", () => {
    const r = rig(), t = r.log.begin(key, { source: "web", sentAt: new Date(WALL - 12).toISOString() })!;
    for (const [ms, fn] of [[3, () => t.mark("turn")], [850, () => t.mark("ready")], [870, () => t.pasted(false)], [1385, () => t.mark("enter")], [1386, () => r.emitter.emit("message_delivered", key)],
      [2100, () => r.emitter.emit("message_confirmed", key)]] as const) { r.clock.ms = ms; fn(); }
    expect(r.read()).toEqual([{ agent: "atlas", cli: "claude-code", source: "web", outcome: "confirmed", busy: "0", recorded: "-12", turn: "3", ready: "850", pasted: "870", enter: "1385", sent: "1386", confirmed: "2100", pastes: "1" }]);
    expect(r.log.size).toBe(0);
  });
  it("a busy agent: when the CLI took it and when AgEnD saw that are two numbers", () => {
    const r = rig(), t = r.log.begin(key, { source: "web" })!;
    t.mark("turn"); t.mark("ready"); r.clock.ms = 20; t.pasted(true); r.clock.ms = 500; t.mark("enter"); r.emitter.emit("message_delivered", key);
    r.clock.ms = 6400; r.log.taken(key, WALL + 4210); r.emitter.emit("message_confirmed", key);
    expect(r.read()[0]).toMatchObject({ busy: "1", sent: "500", taken: "4210", confirmed: "6400" });
  });
  it("a paste done again starts its steps again and is counted", () => {
    const r = rig(), t = r.log.begin(key, { source: "discord" })!;
    t.mark("turn"); r.clock.ms = 10; t.mark("ready"); t.pasted(false); r.clock.ms = 2010; t.mark("ready"); r.clock.ms = 2030; t.pasted(false); r.emitter.emit("message_confirmed", key);
    expect(r.read()[0]).toMatchObject({ turn: "0", ready: "2010", pasted: "2030", pastes: "2" });
    const again = r.log.begin(key, { source: "web" })!; r.clock.ms = 3_000; again.mark("ready"); again.pasted(true); r.emitter.emit("message_delivered", key); r.clock.ms = 9_000; again.mark("ready"); again.pasted(false); again.mark("enter"); r.emitter.emit("message_confirmed", key);
    expect(r.read()[1]).toMatchObject({ busy: "0", ready: "6970", enter: "6970", sent: "970", pastes: "2" });           // ✓ was shown once, after the first paste expect(r.read()[0]).not.toHaveProperty("recorded");
  });
  it("failed, cancelled, never taken and stopped: the steps reached, and why it ended", () => {
    const r = rig(), ends: Array<[() => void, string]> = [
      [() => r.emitter.emit("message_failed", { ...key, phase: "readiness", proof: "timeout-before-write" }), "failed:readiness:timeout-before-write"],
      [() => r.emitter.emit("human_messages_cancelled", { messages: [key] }), "cancelled"],
      [() => r.emitter.emit("human_messages_unsent", { messages: [key] }), "unsent"],
      [() => r.emitter.emit("human_handoffs_unsettled", { reason: "not-taken", messages: [key] }), "not-taken"],
      [() => r.log.stop(), "stopped"]];
    for (const [end, outcome] of ends) { r.log.begin(key, { source: "web" })!.mark("turn"); end(); expect(r.read().at(-1)).toMatchObject({ outcome, turn: "0", pastes: "0" }); expect(r.read().at(-1)).not.toHaveProperty("sent"); }
    expect(r.lines).toHaveLength(5);
    r.emitter.emit("message_confirmed", key); expect(r.lines).toHaveLength(5);      // ended: a late report adds nothing
  });
  it("sent again by the next CLI: timed anew and marked, without the old arrival time", () => {
    const r = rig(); r.log.begin(key, { source: "web", sentAt: new Date(WALL - 60_000).toISOString(), again: true }); r.log.stop();
    expect(r.read()[0]).toMatchObject({ again: "1" }); expect(r.read()[0]).not.toHaveProperty("recorded");
  });
  it("keeps a bounded number, the oldest ending first", () => {
    const r = rig(); for (let i = 0; i <= MAX_DELIVERIES_TIMED; i++) r.log.begin({ chatId: "c", messageId: `m${i}` }, { source: "web" });
    expect(r.log.size).toBe(MAX_DELIVERIES_TIMED); expect(r.read().map((l) => l.outcome)).toEqual(["untracked"]);
  });
  it("writes nothing that came from outside: no ids, and a reason that is not AgEnD's own word is 'other'", () => {
    const r = rig("hub 分析"); r.log.begin({ chatId: "chat-secret", messageId: "msg-secret" }, { source: "we b\nx=1" });
    r.emitter.emit("message_failed", { chatId: "chat-secret", messageId: "msg-secret", phase: "write", proof: "could not open /home/a/secret file" });
    expect(r.lines[0]).not.toMatch(/secret|\n/); expect(r.read()[0]).toMatchObject({ agent: "hub_分析", source: "other", outcome: "failed:other:other" });
  });
  it("a single word that is spelled like one of AgEnD's own is still 'other'", () => {
    const r = rig(), fail = (phase: unknown, proof: unknown) => { r.log.begin(key, { source: "private-source" }); r.emitter.emit("message_failed", { ...key, phase, proof }); return r.read().at(-1)!; };
    expect(fail("paste", "private-file.txt")).toMatchObject({ source: "other", outcome: "failed:paste:other" }); expect(fail("project-x", "stale").outcome).toBe("failed:other:stale");
    expect(fail("not-written", "readiness:timeout-before-write").outcome).toBe("failed:readiness:timeout-before-write"); expect(fail("not-written", "readiness:a:b").outcome).toBe("failed:readiness:other"); expect(fail("not-written", "wake-failed").outcome).toBe("failed:not-written:wake-failed");
    r.log.begin(key, { source: "web" }); r.emitter.emit("human_handoffs_unsettled", { reason: "customer-name", messages: [key] }); expect(r.read().at(-1)!.outcome).toBe("other");
    const lines: string[] = [], odd = new DeliveryStepLog(new EventEmitter(), { agent: "a", cli: () => "my-tool", log: (l) => { lines.push(l); } }); odd.begin(key, { source: "web" }); odd.stop(); expect(lines[0]).toContain(" cli=other ");
  });
  it("one that left the queue unwritten and without a word is 'unsent'; one written, kept, already told or timed anew since is left alone, and it never throws", () => {
    const r = rig(), first = r.log.begin(key, { source: "web" })!; r.log.queueLeft(first, true); expect([r.read(), r.log.size]).toEqual([[], 1]);
    r.log.queueLeft(first, false); r.log.queueLeft(first, false); r.log.queueLeft(undefined, false); expect(r.read().map((l) => l.outcome)).toEqual(["unsent"]);
    const old = r.log.begin(key, { source: "web" })!; r.log.begin(key, { source: "web", again: true }); r.log.queueLeft(old, false); expect([r.read().at(-1)!.outcome, r.log.size]).toEqual(["replaced", 1]);
    const bad = new DeliveryStepLog(new EventEmitter(), { agent: "a", cli: () => "codex", log: () => { throw new Error("disk full"); } }), t = bad.begin(key, { source: "web" }); expect(() => bad.queueLeft(t, false)).not.toThrow(); expect(bad.size).toBe(0);
  });
  it("names every CLI AgEnD can run", () => {
    for (const id of CLI_IDS) { const lines: string[] = [], log = new DeliveryStepLog(new EventEmitter(), { agent: "a", cli: () => id, log: (l) => { lines.push(l); } }); log.begin(key, { source: "web" }); log.stop(); expect(lines[0]).toContain(` cli=${id} `); }
  });
  it("knows every phase and proof daemon.ts reports in so many words", () => {
    const src = readFileSync("src/daemon.ts", "utf8"), said = [...src.matchAll(/failDelivery\(verdict, status, "([a-z-]+)"(?:, "([a-z-]+)")?/g)]; expect(said.length).toBeGreaterThan(30);
    expect(said.map((m) => m[1]!).filter((p) => !PHASES.has(p))).toEqual([]); expect(said.flatMap((m) => (m[2] ? [m[2]] : [])).filter((p) => !PROOFS.has(p))).toEqual([]);
  });
  it("an error in the timing or the log reaches nobody", () => {
    const emitter = new EventEmitter(), bad = () => { throw new Error("no clock"); };
    const log = new DeliveryStepLog(emitter, { agent: "a", cli: () => "c", log: bad, mono: () => 1 }), t = log.begin(key, { source: "web" })!;
    expect(() => { t.mark("turn"); emitter.emit("message_delivered", key); emitter.emit("message_confirmed", key); emitter.emit("message_failed", undefined); emitter.emit("human_messages_cancelled", {}); log.stop(); }).not.toThrow();
    const late = vi.fn(bad), slow = new DeliveryStepLog(emitter, { agent: "a", cli: () => "c", log: () => {}, mono: late }); expect(slow.begin(key, { source: "web" })).toBeUndefined();
  });
});

describe("M-5381: when the CLI took it, from its own transcript", () => {
  const marker = "[agend-human-id:hmsg-1]", line = (o: object) => JSON.stringify(o) + "\n";
  const proves = (l: string) => transcriptDeltaMarkerKind(l, "claude-code", marker) === "user";
  const took = line({ type: "user", message: { role: "user", content: `${marker} hi` }, timestamp: "2026-12-24T01:00:09.500Z" }), AT = Date.parse("2026-12-24T01:00:09.500Z");
  it("the entry that proves it: not the note of queueing it before, nor the agent quoting the marker after", () => {
    const queued = line({ type: "queue-operation", operation: "enqueue", content: `${marker} hi`, timestamp: "2026-12-24T01:00:01.000Z" });
    const quote = line({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: `You sent ${marker} hi` }] }, timestamp: "2026-12-24T01:00:30.000Z" });
    expect(entryTime(queued + took + quote, marker, proves)).toBe(AT);
  });
  it("nothing where it can't be told: no proof, no time, not an entry, or two that prove it at different times", () => {
    expect([entryTime(line({ type: "assistant", text: marker, timestamp: "2026-12-24T01:00:30.000Z" }), marker, proves), entryTime(took.replace("2026-12-24T01:00:09.500Z", "soon"), marker, proves), entryTime(`${marker} not json\n`, marker, () => true),
      entryTime(took + took.replace("09.500Z", "10.500Z"), marker, proves)]).toEqual([null, null, null, null]); expect(entryTime(took + took, marker, proves)).toBe(AT);
  });
  it("a teller that throws takes nothing away: 'consumed' still comes, once, and the watch ends as proven", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m5381-")), path = join(dir, "t.jsonl"), consumed = vi.fn(), ended = vi.fn();
    try {
      writeFileSync(path, took); const watch = new ConsumedWatch({ deliveryId: "x", attemptNo: 0, backend: "claude-code", path, offset: 0, marker, current: () => true, takenAt: () => { throw new Error("no clock"); }, consumed }, ended);
      await watch.look(); await watch.look(); expect(consumed.mock.calls).toEqual([["turn", "transcript-consumed:user-entry"]]); expect(ended.mock.calls).toEqual([["consumed"]]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("the watch tells it just before it says 'consumed', which is as it was", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m5381-")), path = join(dir, "t.jsonl"), calls: unknown[][] = [];
    try {
      writeFileSync(path, line({ type: "user", message: { role: "user", content: `${marker} hi` }, timestamp: "2026-12-24T01:00:09.500Z" }));
      const watch = new ConsumedWatch({ deliveryId: "x", attemptNo: 0, backend: "claude-code", path, offset: 0, marker, current: () => true,
        takenAt: (ms) => { calls.push(["takenAt", ms]); }, consumed: (...a) => { calls.push(["consumed", ...a]); } }, () => {});
      await watch.look();
      expect(calls).toEqual([["takenAt", Date.parse("2026-12-24T01:00:09.500Z")], ["consumed", "turn", "transcript-consumed:user-entry"]]); expect(CONSUMED_WATCH.tickMs).toBe(5_000);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
