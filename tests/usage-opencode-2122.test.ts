/**
 * #2122 §10 step 5: OpenCode's usage, measured — finished assistant messages' `tokens` in opencode.db (both its message
 * tables, each id once), by the session's directory; reasoning apart from output (as OpenCode records it); the provider's
 * `cost` only where the price table lacks the model. The tables are built in the shapes opencode wrote on the host.
 */
import Database from "better-sqlite3";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { opencodeTurn, scanOpencodeUsage } from "../src/opencode-usage-scan.js";
import { runOpencodeUsageScan } from "../src/kiro-usage-run.js";
import { CacheService, type CacheInstance } from "../src/cache-service.js";
import { ratesFor } from "../src/cache-prices.js";
import { buildUsageReport } from "../src/usage-report.js";

const NOW = Date.UTC(2026, 9, 18, 12), T = (h: number) => Date.UTC(2026, 9, 17, h);
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "agend-oc-usage-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const msg = (t: number, o: { model?: string; provider?: string; cost?: number; done?: boolean; tokens?: object } = {}) => ({ agent: "build", role: "assistant",
  model: { providerID: o.provider ?? "github-copilot", id: o.model ?? "gpt-5.5" }, cost: o.cost ?? 0,
  tokens: o.tokens ?? { input: 247, output: 414, reasoning: 365, cache: { read: 11_392, write: 0 } },
  time: { created: t, ...(o.done === false ? {} : { completed: t + 5000 }) } });

function store() {
  const root = tmp(), dbPath = join(root, "opencode.db"), cwd = join(root, "work"), other = join(root, "other");
  mkdirSync(cwd); mkdirSync(other);
  const db = new Database(dbPath);
  db.exec(`CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT);
    CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);`);
  for (const t of ["session", "session_v2"]) { db.prepare(`INSERT INTO ${t} VALUES (?, ?)`).run("s1", cwd); db.prepare(`INSERT INTO ${t} VALUES (?, ?)`).run("s2", other); }
  const v1 = (id: string, session: string, data: object, u: number) => db.prepare("INSERT OR REPLACE INTO message VALUES (?, ?, ?, ?, ?)").run(id, session, u, u, JSON.stringify(data));
  const v2 = (id: string, session: string, data: object, u: number) => db.prepare("INSERT OR REPLACE INTO session_message VALUES (?, ?, 'assistant', 0, ?, ?, ?)").run(id, session, u, u, JSON.stringify(data));
  return { root, dbPath, cwd, other, db, v1, v2 };
}

describe("an assistant message", () => {
  it("input uncached, cache read and write apart, output + reasoning as output with reasoning its part, the provider's cost", () => {
    expect(opencodeTurn(msg(T(9), { cost: 0.0123 }))).toEqual({ t: T(9), model: "gpt-5.5", prompt: 11_639, uncached: 247, read: 11_392, write5m: 0, write1h: 0, write: 0,
      output: 779, reasoning: 365, cost: 0.0123 });
  });
  it("not finished, not an assistant's, or no tokens at all: not a turn; older rows name the model `modelID`", () => {
    expect(opencodeTurn(msg(T(9), { done: false }))).toBeNull();
    expect(opencodeTurn({ ...msg(T(9)), role: "user" })).toBeNull();
    expect(opencodeTurn(msg(T(9), { tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } }))).toBeNull();
    expect(opencodeTurn({ ...msg(T(9)), model: undefined, modelID: "GLM-5.2" })).toMatchObject({ model: "GLM-5.2" });
  });
});

describe("the scan", () => {
  const input = (s: ReturnType<typeof store>, cursor: { after: number; ids: string[] } | null = null) =>
    ({ dbPath: s.dbPath, cutoff: NOW - 31 * 86_400_000, instances: [{ name: "w", cwds: [s.cwd], cursor }] });
  it("both tables, each id once; only its directory's sessions", () => {
    const s = store();
    s.v1("m1", "s1", msg(T(9)), T(9)); s.v2("m1", "s1", msg(T(9)), T(12));        // copied to the newer table later
    s.v2("m2", "s1", msg(T(10)), T(10)); s.v2("m3", "s2", msg(T(10)), T(10));
    const r = scanOpencodeUsage(input(s)).instances[0]!;
    expect([r.failed, r.turns.map(t => t.t)]).toEqual([false, [T(9), T(10)]]);
    expect(scanOpencodeUsage(input(s, r.cursor)).instances[0]!.turns).toEqual([]);
  });
  it("a message still streaming is counted once it is finished, whole", () => {
    const s = store();
    s.v2("m1", "s1", msg(T(9), { done: false, tokens: { input: 10, output: 0, reasoning: 0, cache: { read: 0, write: 0 } } }), T(9));
    const first = scanOpencodeUsage(input(s)).instances[0]!;
    expect(first.turns).toEqual([]);
    s.v2("m1", "s1", msg(T(9)), T(9) + 6000);
    expect(scanOpencodeUsage(input(s, first.cursor)).instances[0]!.turns).toEqual([expect.objectContaining({ uncached: 247, output: 779 })]);
  });
  it("no database: nothing, not a failure; one that is there and unreadable: a failure", async () => {
    const s = store();
    expect(scanOpencodeUsage({ ...input(s), dbPath: join(s.root, "none", "opencode.db") }).instances[0]!.failed).toBe(false);
    const bad = join(s.root, "bad.db"); writeFileSync(bad, "not sqlite at all");
    expect(scanOpencodeUsage({ ...input(s), dbPath: bad }).instances[0]!.failed).toBe(true);
    expect(scanOpencodeUsage({ ...input(s), dbPath: s.root }).instances[0]!.failed).toBe(true);       // a directory: cannot be opened
    expect((await runOpencodeUsageScan(input(s), 60_000)).instances).toEqual(scanOpencodeUsage(input(s)).instances);
  }, 90_000);
});

describe("in the usage report", () => {
  it("measured with reasoning; a priced model at list price, an unpriced one at the provider's cost (said so), else not priced", async () => {
    const s = store();
    s.v2("m1", "s1", msg(T(9), { model: "claude-opus-4.6", provider: "github-copilot" }), T(9));
    s.v2("m2", "s1", msg(T(10), { model: "GLM-5.2", provider: "custom", cost: 0.05 }), T(10));
    s.v2("m3", "s1", msg(T(11), { model: "big-pickle", provider: "opencode" }), T(11));
    const inst: CacheInstance = { name: "oc", backend: "opencode", workingDirectory: s.cwd, ledgerPath: join(s.root, "oc", "cache-ledger.json"), profile: "default" };
    const svc = new CacheService({ instances: () => [inst], claudeProjectsDir: () => join(s.root, "c"), claudeKey: (d) => d, codexSessionsDir: () => join(s.root, "x"),
      listRollouts: () => [], metaPath: join(s.root, "m.json"), now: () => NOW, zone: () => "UTC", opencodeDbPath: () => s.dbPath, opencodeScan: async (i) => scanOpencodeUsage(i) });
    await svc.pass(); await svc.pass();
    const data = await svc.usageData();
    const r = buildUsageReport({ now: NOW, zone: "UTC", range: { kind: "7d" }, group: "model", messages: [], scanning: data.scanning,
      instances: data.instances.map(d => ({ name: d.inst.name, backend: d.inst.backend, team: null, status: d.status, ledger: d.ledger, days: d.days })) });
    const by = Object.fromEntries(r.rows.map(x => [x.key, x]));
    expect(by["claude-opus-4.6"]).toMatchObject({ requests: 1, output: 414, reasoning: 365, reasoningReported: true, priced: "all", flags: [] });
    expect(by["GLM-5.2"]).toMatchObject({ amount: 0.05, flags: ["cost_reported"] });
    expect(by["big-pickle"]).toMatchObject({ amount: null, flags: ["not_priced"] });
    expect((await svc.report("7d")).instances[0]).toMatchObject({ status: "unsupported" });
  });
});

describe("OpenCode 2 Fleet Usage (M-4530)", () => {
  function service(s: ReturnType<typeof store>, shared = false, now = NOW) {
    const instances = [s.cwd, shared ? s.cwd : s.other].map((workingDirectory, index) => ({
      name: "agent-" + index, backend: shared && index === 1 ? "opencode" : "opencode2",
      workingDirectory, ledgerPath: join(s.root, "agent-" + index, "cache-ledger.json"),
    }));
    return new CacheService({ instances: () => instances, claudeProjectsDir: () => join(s.root, "c"), claudeKey: d => d,
      codexSessionsDir: () => join(s.root, "x"), listRollouts: () => [], metaPath: join(s.root, "m.json"),
      now: () => now, zone: () => "UTC", opencodeDbPath: () => s.dbPath, opencodeScan: async i => scanOpencodeUsage(i) });
  }

  async function snapshot(svc: CacheService, now = NOW) {
    await svc.pass();
    await svc.stop();
    const data = await svc.usageData();
    return (kind: "today" | "7d" | "month") => buildUsageReport({
      now, zone: "UTC", range: { kind }, group: "instance", messages: [], scanning: data.scanning,
      instances: data.instances.map(d => ({ name: d.inst.name, backend: d.inst.backend, team: null,
        status: d.status, with: d.with, ledger: d.ledger, days: d.days })),
    });
  }

  it("keeps worktrees separate across restarts and counts only finished steps in each time range", async () => {
    const s = store();
    try {
      s.db.pragma("journal_mode = WAL");
      const today = NOW - 60_000;
      s.v2("a", "s1", msg(today), today);
      s.v2("b", "s2", msg(today, { model: "another" }), today);
      s.v2("yesterday", "s1", msg(T(10)), T(10));
      s.v2("older", "s2", msg(T(-200)), T(-200));
      s.v2("pending", "s1", msg(today, { done: false }), today);
      const version = s.db.pragma("data_version", { simple: true });
      for (let pass = 0; pass < 2; pass++) {
        const report = await snapshot(service(s));
        expect(report("today").notMeasured).toEqual([]);
        const rows = report("today").rows;
        expect(rows).toHaveLength(2);
        expect(rows.find(r => r.key === "agent-0")).toMatchObject({
          requests: 1, backends: ["opencode2"], models: ["gpt-5.5"], input: 247, output: 414, reasoning: 365,
          cacheRead: 11392, cacheWrite: 0, reasoningReported: true, estimated: false, amount: null, flags: ["not_priced"],
        });
        expect(rows.find(r => r.key === "agent-1")?.models).toEqual(["another"]);
        expect(report("7d").totals.requests).toBe(3);
        expect(report("month").totals.requests).toBe(4);
      }
      expect(s.db.pragma("data_version", { simple: true })).toBe(version);
    } finally { s.db.close(); }
  });

  it("reads a finished 2.5.1 assistant step by directory, excluding history copied into a fork", async () => {
    const s = store();
    try {
      // Sanitized OpenCode 2.5.1 session_message.data. No content, session or account identifiers.
      const step = {
        time: { created: 1797260238608, firstToken: 1797260242784, streamed: 1797260243552, completed: 1797260243681 },
        model: { id: "gemini-4-neon", providerID: "google-ai-plan", variant: "default" },
        tokens: { input: 2336, output: 51, reasoning: 20, cache: { read: 80612, write: 0 } }, cost: 0,
      };
      s.db.exec(`ALTER TABLE session_v2 ADD COLUMN project_id TEXT DEFAULT 'same';
        ALTER TABLE session_v2 ADD COLUMN fork_session_id TEXT;
        ALTER TABLE session_v2 ADD COLUMN time_created INTEGER;
        UPDATE session_v2 SET fork_session_id = 's1', time_created = ${step.time.created + 1} WHERE id = 's2'`);
      s.v2("original", "s1", step, step.time.completed);
      s.v2("copy", "s2", step, step.time.completed);
      s.db.prepare("UPDATE session_message SET time_created = ?").run(step.time.created);
      const now = step.time.completed + 1000;
      const report = (await snapshot(service(s, false, now), now))("today");
      expect(report.rows).toHaveLength(1);
      expect(report.rows[0]).toMatchObject({ key: "agent-0", models: ["gemini-4-neon"], backends: ["opencode2"],
        input: 2336, output: 51, reasoning: 20, cacheRead: 80612, cacheWrite: 0, requests: 1, total: 83019,
        amount: null, flags: ["not_priced"] });
    } finally { s.db.close(); }
  });

  it("buckets a step at completion and keeps a reported charge distinct from unpriced usage", async () => {
    const s = store();
    try {
      const start = T(24) - 1000;
      s.v2("cross", "s1", msg(start, { cost: 0.015, tokens: {
        input: 2, output: 5, reasoning: 4, cache: { read: 3, write: 7 },
      } }), start + 5000);
      const report = (await snapshot(service(s)))("today");
      expect(report.rows[0]).toMatchObject({ requests: 1, cacheWrite: 7, total: 21, amount: 0.015, flags: ["cost_reported"] });
    } finally { s.db.close(); }
  });

  it("uses only reported charges for a listed OpenCode 2 model, even on a subscription", async () => {
    const s = store();
    try {
      const model = "claude-opus-4-6";
      expect(ratesFor(model)).not.toBeNull();
      s.v2("subscription", "s1", msg(T(9), { model, cost: 0 }), T(9));
      s.v2("metered", "s2", msg(T(9), { model, provider: "custom", cost: 0.05 }), T(9));
      const report = (await snapshot(service(s)))("7d");
      for (const [instance, amount, flag] of [["agent-0", null, "not_priced"], ["agent-1", 0.05, "cost_reported"]] as const) {
        const expected = { amount, flags: [flag], requests: 1 };
        expect(report.rows.find(row => row.key === instance)).toMatchObject(expected);
        expect(report.daily.find(row => row.instance === instance)).toMatchObject(expected);
      }
    } finally { s.db.close(); }
  });

  it.each([0, 0.05])("keeps the daily amount and both flags when the first hour costs %s", async first => {
    const s = store();
    try {
      s.v2("early", "s1", msg(T(9), { cost: first }), T(9));
      s.v2("late", "s1", msg(T(10), { cost: first ? 0 : 0.05 }), T(10));
      const report = (await snapshot(service(s)))("7d");
      const expected = { amount: 0.05, requests: 2, flags: ["cost_reported", "not_priced"] };
      expect(report.rows[0]).toMatchObject({ ...expected, priced: "partial" });
      expect(report.daily).toHaveLength(1);
      expect(report.daily[0]).toMatchObject(expected);
    } finally { s.db.close(); }
  });

  it("does not double count a directory shared with the original OpenCode reader", async () => {
    const s = store();
    try {
      s.v2("a", "s1", msg(T(10)), T(10));
      const report = (await snapshot(service(s, true)))("7d");
      expect(report.shared.map(r => r.name)).toEqual(["agent-0", "agent-1"]);
      expect(report.totals.requests).toBe(0);
    } finally { s.db.close(); }
  });
});
