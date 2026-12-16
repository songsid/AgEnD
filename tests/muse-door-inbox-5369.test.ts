import { randomUUID } from "node:crypto";
import { chmodSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MuseDoorInbox } from "../src/muse-door-inbox.js";
import { classify, preserveOnRestore } from "../src/update-snapshot-scope.js";
import type { WebChatMessage } from "../src/web-chat-history.js";

const token = randomUUID(), other = randomUUID(), owned = new Set(["A", "B"]);
const reply = (id: number, instance = "A"): WebChatMessage => ({
  boot: "abcd12345678", id, instance, role: "agent", ts: "today", text: "private-text", sender: "private-sender",
  anchor: "private-anchor", messageId: "private-message-id",
});
let dir: string, file: string, inbox: MuseDoorInbox, now: number;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "assistant-log-"));
  file = join(dir, "assistant-inbox", "events.sqlite");
  now = Date.now();
  inbox = new MuseDoorInbox(dir, () => now);
});
afterEach(() => { inbox.close(); rmSync(dir, { recursive: true, force: true }); });

describe("personal assistant reply inbox", () => {
  it.each(["directory", "file", "link"])("refuses unsafe journal %s on reopen", mode => {
    if (mode === "directory") chmodSync(join(dir, "assistant-inbox"), 0o750);
    if (mode === "file") chmodSync(file, 0o640);
    if (mode === "link") linkSync(file, join(dir, "second"));
    expect(() => new MuseDoorInbox(dir)).toThrow("inbox-unavailable");
  });

  it("does not record to a selection that lost another member", () => {
    const initial = inbox.select(token, ["A", "B"], owned);
    expect(inbox.record("fleet", reply(1), new Set(["A"]))).toEqual([]);
    expect(inbox.replay(token, initial, owned)).toMatchObject({ high: 0, events: [] });
  });

  it("starts empty, deduplicates, and resumes independently from each durable checkpoint after reopen", () => {
    expect(inbox.record("fleet", reply(1), owned)).toEqual([]);
    const initial = inbox.select(token, ["B", "A"], owned);
    expect(inbox.record("fleet", reply(2), owned)).toEqual([token]);
    expect(inbox.record("fleet", reply(2), owned)).toEqual([]);
    const b = inbox.select(other, ["B"], owned);
    expect(inbox.record("fleet", reply(3, "B"), owned).sort()).toEqual([token, other].sort());
    inbox.close();
    for (const s of ["private-text", "private-sender", "private-anchor", "private-message-id"])
      expect(readFileSync(file).includes(Buffer.from(s))).toBe(false);
    inbox = new MuseDoorInbox(dir);
    expect(inbox.select(token, ["A", "B"], owned)).toEqual({ epoch: initial.epoch, after: 2 });
    expect(inbox.replay(token, initial, owned)).toEqual({ type: "page", epoch: initial.epoch, oldest: 1, high: 2,
      events: [{ seq: 1, kind: "reply", agent: "A" }, { seq: 2, kind: "reply", agent: "B" }] });
    expect(inbox.replay(token, { ...initial, after: 1 }, owned)).toMatchObject({ events: [{ seq: 2 }] });
    expect(inbox.replay(other, b, owned)).toMatchObject({ events: [{ seq: 1, agent: "B" }] });
    expect(inbox.replay(other, initial, owned)).toMatchObject({ type: "gap" });
  });

  it("rejects unowned selections and excludes non-Fleet and non-reply events even with a selected name", () => {
    for (const names of [[], ["A", "A"], ["A", "foreign"], [""]])
      expect(() => inbox.select(token, names, owned)).toThrow("invalid-subscription");
    expect(() => inbox.select("bearer", ["A"], owned)).toThrow();
    const pos = inbox.select(token, ["A"], owned);
    for (const kind of ["hub", "cross-instance", "test-room"] as const)
      expect(inbox.record(kind, reply(1), owned)).toEqual([]);
    for (const override of [{ instance: "B" }, { role: "user" }, { role: "status" }, { from: "person" },
      { crossInstance: true }, { character: "actor" }, { secretRequest: {} }, { contactTicket: {} }])
      expect(inbox.record("fleet", { ...reply(1), ...override } as WebChatMessage, owned)).toEqual([]);
    expect(inbox.record("fleet", reply(1), new Set())).toEqual([]);
    expect(inbox.replay(token, pos, owned)).toMatchObject({ high: 0, events: [] });
  });

  it("rotates on selection change, blocks stale authority and forgets revoked and removed feeds", () => {
    const old = inbox.select(token, ["A"], owned);
    inbox.record("fleet", reply(1), owned);
    const current = inbox.select(token, ["B"], owned);
    expect(current.epoch).not.toBe(old.epoch);
    expect(inbox.replay(token, old, owned)).toEqual({ type: "gap", epoch: current.epoch, oldest: 1, high: 0 });
    inbox.record("fleet", reply(2, "B"), owned);
    expect(() => inbox.replay(token, current, new Set(["A"]))).toThrow();
    const b = inbox.select(other, ["A"], owned);
    inbox.prune(new Set([token]), new Set(["A"]));
    expect(() => inbox.replay(other, b, owned)).toThrow();
    expect(() => inbox.replay(token, current, owned)).toThrow();
    expect(inbox.select(token, ["B"], owned)).toMatchObject({ after: 0, epoch: expect.not.stringMatching(current.epoch) });
  });

  it("retains 1000 entries, pages 32 in order and explicitly reports expired and future positions", () => {
    const start = inbox.select(token, ["A"], owned);
    // Seed the full log in one commit rather than fsyncing 1000 times on a CI runner.
    const seed = new DatabaseSync(file);
    try {
      seed.prepare(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<1000)
        INSERT INTO notice SELECT ?, i, 'A', 'seed-' || i, ? FROM n`).run(token, now);
      seed.exec("UPDATE feed SET high=1000");
    } finally { seed.close(); }
    expect(inbox.replay(token, start, owned)).toMatchObject({ type: "page", oldest: 1, high: 1000 });
    inbox.record("fleet", reply(1001), owned);
    expect(inbox.replay(token, start, owned)).toEqual({ type: "gap", epoch: start.epoch, oldest: 2, high: 1001 });
    const first = inbox.replay(token, { ...start, after: 1 }, owned);
    if (first.type !== "page") throw Error("expected page");
    expect(first.events.map(e => e.seq)).toEqual(Array.from({ length: 32 }, (_, i) => i + 2));
    expect(inbox.replay(token, { ...start, after: 1002 }, owned)).toMatchObject({ type: "gap" });
    expect(() => inbox.replay(token, { ...start, after: -1 }, owned)).toThrow();
  });

  it("expires even the final row after seven days without reusing the sequence", () => {
    const pos = inbox.select(token, ["A"], owned);
    inbox.record("fleet", reply(1), owned);
    now += 7 * 86400_000 - 1;
    expect(inbox.replay(token, pos, owned)).toMatchObject({ events: [{ seq: 1 }] });
    now++;
    expect(inbox.replay(token, pos, owned)).toMatchObject({ type: "gap", oldest: 2, high: 1 });
    inbox.record("fleet", reply(2), owned);
    expect(inbox.replay(token, { ...pos, after: 1 }, owned)).toMatchObject({ events: [{ seq: 2 }] });
  });

  it("rolls back the entire fan-out before returning any wake on a write fault", () => {
    const a = inbox.select(token, ["A"], owned), b = inbox.select(other, ["A"], owned);
    const fault = new DatabaseSync(file);
    try {
      fault.exec("CREATE TRIGGER fail BEFORE UPDATE OF high ON feed WHEN (SELECT count(*) FROM notice)=2 BEGIN SELECT RAISE(ABORT,'fault'); END");
      expect(() => inbox.record("fleet", reply(1), owned)).toThrow("fault");
      expect(inbox.replay(token, a, owned)).toMatchObject({ high: 0, events: [] });
      expect(inbox.replay(other, b, owned)).toMatchObject({ high: 0, events: [] });
      fault.exec("DROP TRIGGER fail");
      expect(inbox.record("fleet", reply(1), owned)).toHaveLength(2);
      expect(inbox.replay(token, a, owned)).toMatchObject({ events: [{ seq: 1 }] });
    } finally { fault.close(); }
  });

  it("does not rewind sequences on restore or follow a substituted store", () => {
    for (const rel of ["assistant-inbox", "assistant-inbox/events.sqlite", "assistant-inbox/events.sqlite-journal"]) {
      expect(classify(rel)).toMatchObject({ included: false, kind: "user-state" });
      expect(preserveOnRestore(rel)).toBe(true);
    }
    expect(preserveOnRestore("assistant-inbox-other")).toBe(false);
    const nested = mkdtempSync(join(dir, "second-"));
    symlinkSync(join(dir, "assistant-inbox"), join(nested, "assistant-inbox"), "dir");
    expect(() => new MuseDoorInbox(nested)).toThrow("inbox-unavailable");
  });
});
