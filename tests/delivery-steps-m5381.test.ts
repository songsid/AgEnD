/** M-5381: the times of a person's message through its delivery — one log line, whatever happened to it, and never a word of the message. */
import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { DeliveryStepLog, MAX_DELIVERIES_TIMED } from "../src/delivery-steps.js";
import { CONSUMED_WATCH, ConsumedWatch, entryTime } from "../src/delivery-consumed-watch.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
    expect(r.read()[0]).toMatchObject({ turn: "0", ready: "2010", pasted: "2030", pastes: "2" }); expect(r.read()[0]).not.toHaveProperty("recorded");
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
    expect(r.lines[0]).not.toMatch(/secret|\n/); expect(r.read()[0]).toMatchObject({ agent: "hub_分析", source: "other", outcome: "failed:write:other" });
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
  it("the last entry that holds the marker, and nothing where there is no time to read", () => {
    const queued = line({ type: "queue-operation", operation: "enqueue", content: `${marker} hi`, timestamp: "2026-12-24T01:00:01.000Z" }), took = line({ type: "user", message: { content: `${marker} hi` }, timestamp: "2026-12-24T01:00:09.500Z" });
    expect(entryTime(queued + took + line({ type: "assistant", timestamp: "2026-12-24T01:00:11.000Z" }), marker)).toBe(Date.parse("2026-12-24T01:00:09.500Z"));
    expect([entryTime(line({ type: "user" }), marker), entryTime(`${marker} not json\n`, marker), entryTime(line({ m: marker, timestamp: "soon" }), marker)]).toEqual([null, null, null]);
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
