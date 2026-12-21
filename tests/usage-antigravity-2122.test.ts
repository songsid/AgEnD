/**
 * #2122 §10 step 6 & M-4938: Antigravity's usage, measured — each generation's usage in agy's conversation databases
 * (a protobuf in SQLite, tokscale's field map), by the workspace the conversation records. The databases are built here
 * with the same tables and field numbers agy 1.4.6 and 1.6.1 wrote on the host.
 */
import Database from "better-sqlite3";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { antigravityGeneration, antigravityUsageSupported, scanAntigravityUsage, type AntigravityScanInput } from "../src/antigravity-usage-scan.js";
import { runAntigravityUsageScan } from "../src/kiro-usage-run.js";
import { CacheService, type CacheInstance } from "../src/cache-service.js";
import { buildUsageReport } from "../src/usage-report.js";

const NOW = Date.UTC(2026, 9, 18, 12), T = (h: number) => Date.UTC(2026, 9, 17, h);
const dirs: string[] = [];
const services: CacheService[] = [];
const tmp = () => { const d = realpathSync(mkdtempSync(join(tmpdir(), "agend-agy-usage-"))); dirs.push(d); return d; };
const service = (options: ConstructorParameters<typeof CacheService>[0]) => {
  const svc = new CacheService(options); services.push(svc); return svc;
};
async function cleanup() {
  // Reports start a catch-up without awaiting it. Fence timers/new scans and join its writes before removing storage.
  for (const svc of services.splice(0)) await svc.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
}
afterEach(cleanup);

// ── A protobuf writer for the fixtures: [field, value] pairs; a number is a varint, a string or nested list a message.
type PB = Array<[number, number | string | PB]>;
const varint = (n: number): number[] => { const out: number[] = []; do { let b = n % 128; n = Math.floor(n / 128); if (n) b |= 0x80; out.push(b); } while (n); return out; };
const pb = (fields: PB): Buffer => Buffer.from(fields.flatMap(([n, v]) => {
  if (typeof v === "number") return [...varint(n * 8), ...varint(v)];
  const body = typeof v === "string" ? Buffer.from(v) : pb(v);
  return [...varint(n * 8 + 2), ...varint(body.length), ...body];
}));
const ts = (ms: number): PB => [[1, Math.floor(ms / 1000)], [2, (ms % 1000) * 1e6]];
const gen = (o: { modelEnum?: number; input?: number; totalOut?: number; write?: number; read?: number; think?: number; out?: number; id?: string; model?: string; label?: string; at?: number }): Buffer => pb([[1, [
  [4, [
    [1, o.modelEnum ?? 1532],
    ...(o.input !== undefined ? [[2, o.input] as [number, number]] : [[2, 500] as [number, number]]),
    ...(o.totalOut !== undefined ? [[3, o.totalOut] as [number, number]] : []),
    ...(o.write !== undefined ? [[4, o.write] as [number, number]] : []),
    ...(o.read ? [[5, o.read] as [number, number]] : []),
    ...(o.think !== undefined ? [[9, o.think] as [number, number]] : [[9, 40] as [number, number]]),
    ...(o.out !== undefined ? [[10, o.out] as [number, number]] : []),
    ...(o.id ? [[11, o.id] as [number, string]] : []),
  ]],
  ...(o.at ? [[9, [[4, ts(o.at)]]] as [number, PB]] : []),
  ...(o.model ? [[19, o.model] as [number, string]] : []), ...(o.label ? [[21, o.label] as [number, string]] : []),
]]]);

function conversations() {
  const root = tmp(), dir = join(root, "conversations"), cwd = join(root, "agy-work"), other = join(root, "other");
  mkdirSync(dir); mkdirSync(cwd); mkdirSync(other);
  const make = (name: string, ws: string, created: number, gens: Array<[number, Buffer]>, steps: Buffer[] = []) => {
    const db = new Database(join(dir, `${name}.db`));
    db.exec("CREATE TABLE trajectory_metadata_blob (data BLOB); CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB); CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB)");
    db.prepare("INSERT INTO trajectory_metadata_blob VALUES (?)").run(pb([[1, [[1, pathToFileURL(ws).href]]], [2, ts(created)]]));
    for (const [i, g] of gens) db.prepare("INSERT OR REPLACE INTO gen_metadata VALUES (?, ?)").run(i, g);
    steps.forEach((s, i) => db.prepare("INSERT INTO steps VALUES (?, 15, ?)").run(i, s));
    db.close();
    return join(dir, `${name}.db`);
  };
  return { root, dir, cwd, other, make };
}
const input = (c: ReturnType<typeof conversations>, cursors: AntigravityScanInput["instances"][number]["cursors"] = {}, index: AntigravityScanInput["index"] = {}): AntigravityScanInput =>
  ({ dir: c.dir, cutoff: NOW - 31 * 86_400_000, index, instances: [{ name: "agy", cwds: [c.cwd], cursors }] });

describe("a generation", () => {
  const at = { steps: new Map<string, number>(), byIdx: new Map<number, number>(), fallback: T(1) };
  it("excludes #1 model enum from input, splits #9 thinking / #10 response output, and records #4 cache write", () => {
    expect(antigravityGeneration(0, gen({ modelEnum: 1532, input: 10_730, totalOut: 1780, read: 498_174, think: 418, out: 1362, id: "r1", model: "gemini-4-neon", at: T(9) }), at))
      .toMatchObject({ t: T(9), model: "gemini-4-neon", uncached: 10_730, read: 498_174, output: 1780, reasoning: 418, prompt: 508_904, write: null });
    expect(antigravityGeneration(1, gen({ modelEnum: 1402, input: 23_654, totalOut: 233, think: 0, out: 233, id: "r2", model: "claude-opus-5-5-high", at: T(9) }), at))
      .toMatchObject({ t: T(9), model: "claude-opus-5-5-high", uncached: 23_654, read: 0, output: 233, reasoning: 0, prompt: 23_654, write: null });
    expect(antigravityGeneration(2, gen({ input: 500, read: 16_000, write: 125, think: 40, out: 300, id: "r3", model: "claude-sonnet-4-6", at: T(9) }), at))
      .toMatchObject({ uncached: 500, read: 16_000, write: 125, prompt: 16_625, output: 340, reasoning: 40 });
  });
  it("falls back to #3 total output - #9 thinking when #10 is absent; ignores routing label; reads step timestamps", () => {
    const steps = { ...at, steps: new Map([["r2", T(10)]]), byIdx: new Map([[7, T(11)]]) };
    expect(antigravityGeneration(0, gen({ id: "r2", model: "gemini-default" }), steps)).toMatchObject({ t: T(10), model: "", output: 40, reasoning: 40 });
    expect(antigravityGeneration(1, gen({ input: 100, totalOut: 500, think: 120, id: "r3", model: "gemini-4-neon" }), steps))
      .toMatchObject({ uncached: 100, output: 500, reasoning: 120 });
    expect(antigravityGeneration(7, gen({}), steps)).toMatchObject({ t: T(11) });
    expect(antigravityGeneration(8, gen({}), steps)).toMatchObject({ t: T(1) });
  });
  it("ignores a row carrying only the #1 model enum and zero token fields", () => {
    expect(antigravityGeneration(0, gen({ modelEnum: 1532, input: 0, think: 0 }), at)).toBeNull();
  });
});

describe("the scan", () => {
  it("its workspace's conversations only; each responseId once; a row without a model takes its label's", () => {
    const c = conversations();
    c.make("a", c.cwd, T(8), [[0, gen({ id: "r1", model: "claude-sonnet-4-6", label: "Claude Sonnet 4.6", at: T(9) })], [1, gen({ id: "r1", at: T(9) })],
      [2, gen({ id: "r2", label: "Claude Sonnet 4.6", at: T(10) })]]);
    c.make("b", c.other, T(8), [[0, gen({ id: "x", model: "gemini-3-flash-a", at: T(9) })]]);
    const r = scanAntigravityUsage(input(c)).instances[0]!;
    expect([r.failed, r.live.length, r.updates[0]!.turns.map(t => [t.t, t.model])]).toEqual([false, 1, [[T(9), "claude-sonnet-4-6"], [T(10), "claude-sonnet-4-6"]]]);
  });
  it("falls back to verified #21 display labels when no sibling row has #19, without overriding ambiguous labels", () => {
    const c = conversations();
    c.make("a", c.cwd, T(8), [
      [0, gen({ id: "r1", model: "gemini-default", label: "Gemini 3.5 Flash (Medium)", at: T(9) })],
      [1, gen({ id: "r2", label: "Gemini 3.5 Flash (High)", at: T(10) })],
      [2, gen({ id: "r3", label: "toString", at: T(11) })],
    ]);
    expect(scanAntigravityUsage(input(c)).instances[0]!.updates[0]!.turns.map(t => t.model))
      .toEqual(["gemini-3.5-flash-medium", "gemini-3.5-flash-high", "unknown"]);
  });
  it("a label two models share is ambiguous: a row without #19 stays unknown (Prism #2609)", () => {
    const c = conversations();
    c.make("a", c.cwd, T(8), [[0, gen({ id: "r1", model: "claude-sonnet-4-5", label: "Sonnet", at: T(9) })], [1, gen({ id: "r2", model: "claude-sonnet-4-6", label: "Sonnet", at: T(9) })],
      [2, gen({ id: "r3", label: "Sonnet", at: T(10) })]]);
    expect(scanAntigravityUsage(input(c)).instances[0]!.updates[0]!.turns.map(t => t.model)).toEqual(["claude-sonnet-4-5", "claude-sonnet-4-6", "unknown"]);
  });
  it("a step without a generation index (#20 with no #3) dates nothing; an explicit index 0 does (Prism #2609)", () => {
    const c = conversations();
    const step = (at: number, idx: number | null) => pb([[1, ts(at)], [20, idx === null ? [[1, 5]] : [[1, 5], [3, idx]]]]);
    c.make("a", c.cwd, T(8), [[0, gen({ id: "r1", model: "m" })]], [step(T(10), null)]);
    expect(scanAntigravityUsage(input(c)).instances[0]!.updates[0]!.turns.map(t => t.t)).toEqual([T(8)]);
    const d = conversations();
    d.make("a", d.cwd, T(8), [[0, gen({ id: "r1", model: "m" })]], [step(T(10), 0)]);
    expect(scanAntigravityUsage(input(d)).instances[0]!.updates[0]!.turns.map(t => t.t)).toEqual([T(10)]);
  });
  it("incremental: unchanged is not opened again; new generations after the last index only", () => {
    const c = conversations();
    const path = c.make("a", c.cwd, T(8), [[0, gen({ id: "r1", model: "m", at: T(9) })]]);
    const first = scanAntigravityUsage(input(c));
    const u = first.instances[0]!.updates[0]!;
    expect(scanAntigravityUsage(input(c, { [u.key]: { sig: u.sig, after: u.after } }, first.index)).instances[0]!.updates).toEqual([]);
    const db = new Database(path); db.prepare("INSERT INTO gen_metadata VALUES (?, ?)").run(1, gen({ id: "r2", model: "m", at: T(10) })); db.close();
    expect(scanAntigravityUsage(input(c, { [u.key]: { sig: u.sig, after: u.after } }, first.index)).instances[0]!.updates[0]!.turns.map(t => t.t)).toEqual([T(10)]);
  });
  it("ignores symlinked .db and .db-wal entries inside a conversations directory without following them", () => {
    const c = conversations();
    const outside = join(c.root, "outside.db");
    const db = new Database(outside);
    db.exec("CREATE TABLE trajectory_metadata_blob (data BLOB); CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB); CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB)");
    db.prepare("INSERT INTO trajectory_metadata_blob VALUES (?)").run(pb([[1, [[1, pathToFileURL(c.cwd).href]]], [2, ts(T(8))]]));
    db.prepare("INSERT INTO gen_metadata VALUES (?, ?)").run(0, gen({ id: "escaped", model: "gemini-4-neon", out: 999, at: T(9) }));
    db.close();
    symlinkSync(outside, join(c.dir, "linked.db"));
    const regular = c.make("wal-linked", c.cwd, T(8), [[0, gen({ id: "wal-escaped", model: "gemini-4-neon", out: 123, at: T(9) })]]);
    const outsideWal = join(c.root, "outside-wal");
    writeFileSync(outsideWal, "");
    symlinkSync(outsideWal, `${regular}-wal`);
    const r = scanAntigravityUsage(input(c)).instances[0]!;
    expect([r.failed, r.live, r.updates]).toEqual([false, [], []]);
  });
  it("a database that can't be read fails every instance's scan (whose it is is unknown); none at all is nothing", async () => {
    const c = conversations();
    writeFileSync(join(c.dir, "broken.db"), "not sqlite");
    expect(scanAntigravityUsage(input(c)).instances[0]!.failed).toBe(true);
    expect(scanAntigravityUsage({ ...input(c), dir: join(c.root, "none") }).instances[0]!.failed).toBe(false);
    const previous = input(c, { ["agy:" + join(c.dir, "old.db")]: { sig: "old", after: 1 } });
    expect(scanAntigravityUsage({ ...previous, dir: join(c.root, "none") }).instances[0]!.failed).toBe(true);
    rmSync(join(c.dir, "broken.db"));
    c.make("a", c.cwd, T(8), [[0, gen({ id: "r1", model: "m", at: T(9) })]]);
    expect((await runAntigravityUsageScan(input(c), 60_000)).instances).toEqual(scanAntigravityUsage(input(c)).instances);
  }, 90_000);
});

describe("the version gate (design §10.4: the field map is reverse-engineered)", () => {
  it("the checked lines (1.4.x–1.6.x) are read; another version, or none recorded yet, is not", () => {
    expect(["1.4.6", "1.4.7", "agy 1.4.12", "1.5.0", "1.6.1", "agy 1.6.9"].map(antigravityUsageSupported)).toEqual([true, true, true, true, true, true]);
    expect(["1.7.0", "1.3.9", "2.0.0", "", null, undefined].map(antigravityUsageSupported)).toEqual([false, false, false, false, false, false]);
  });
  it("an unchecked version: not read, listed as not measured, nothing covered — its history kept", async () => {
    const c = conversations();
    c.make("a", c.cwd, T(8), [[0, gen({ id: "r1", model: "claude-sonnet-4-6", at: T(9) })]]);
    for (const version of ["1.7.0", null]) {
      let scans = 0;
      const inst: CacheInstance = { name: "agy", backend: "antigravity", workingDirectory: c.cwd, ledgerPath: join(c.root, `agy-${version}`, "cache-ledger.json"), profile: "default" };
      const svc = service({ instances: () => [inst], claudeProjectsDir: () => join(c.root, "c"), claudeKey: (d) => d, codexSessionsDir: () => join(c.root, "x"),
        listRollouts: () => [], metaPath: join(c.root, "m.json"), now: () => NOW, zone: () => "UTC", antigravityDir: () => c.dir, antigravityVersion: () => version,
        antigravityScan: async (i) => { scans++; return scanAntigravityUsage(i); } });
      await svc.kick();
      const d = (await svc.usageData()).instances[0]!;
      expect([scans, d.status, d.days.coverage, Object.keys(d.ledger.hours)]).toEqual([0, "unsupported", [], []]);
    }
  });
});

describe("in the usage report", () => {
  it.each(["swap", "restore", "backend switch"])("M-4423 preserves consumed generations on %s across restarts", async scenario => {
    const home = conversations(), work = conversations();
    const generation = (id: string, out: number) => gen({ id, model: "gemini-3-flash", out, at: T(9) });
    const path = home.make("same", home.cwd, T(8), [[0, generation("home", 10)]]);
    work.make("same", home.cwd, T(8), [[0, generation("work", 20)]]);
    const agents = ["a", "b"].map((name, i) => ({ name, backend: "antigravity", workingDirectory: home.cwd,
      ledgerPath: join(home.root, name, "cache-ledger.json"), profile: i ? "work" : "default" }));
    const start = () => service({ instances: () => agents, claudeProjectsDir: () => home.root, claudeKey: d => d,
      codexSessionsDir: () => home.root, listRollouts: () => [], metaPath: join(home.root, "m.json"),
      now: () => NOW, zone: () => "UTC", antigravityDir: p => p === "default" ? home.dir : work.dir,
      antigravityVersion: () => "1.4.7", antigravityScan: async i => scanAntigravityUsage(i) });
    const totals = async (svc: CacheService) => {
      await svc.pass();
      const data = await svc.usageData();
      await svc.stop();
      const report = buildUsageReport({ now: NOW, zone: "UTC", range: { kind: "7d" }, group: "instance", messages: [], scanning: data.scanning,
        instances: data.instances.map(d => ({ name: d.inst.name, backend: d.inst.backend, team: null, status: d.status, ledger: d.ledger, days: d.days })) });
      return Object.fromEntries(report.rows.map(r => [r.key, r.output]));
    };
    expect(await totals(start())).toEqual({ a: 10, b: 20 });
    if (scenario === "swap") {
      agents[0]!.profile = "work";
      agents[1]!.profile = "default";
    } else if (scenario === "backend switch") {
      agents[0]!.backend = "grok";
      const switched = start();
      await switched.pass();
      await switched.stop();
      agents[0]!.backend = "antigravity";
    } else {
      renameSync(home.dir, home.dir + "-away");
      const missing = start();
      await missing.pass();
      await missing.stop();
      renameSync(home.dir + "-away", home.dir);
    }
    expect(await totals(start())).toEqual({ a: 10, b: 20 });
    const db = new Database(path);
    db.prepare("INSERT INTO gen_metadata VALUES (?, ?)").run(1, generation("new", 7));
    db.close();
    const expected = scenario === "swap" ? { a: 10, b: 27 } : { a: 17, b: 20 };
    expect(await totals(start())).toEqual(expected);
    expect(await totals(start())).toEqual(expected);
  });

  it("M-4423 scopes cursors to configured accounts, including a switch back and a missing folder", async () => {
    const home = conversations(), work = conversations();
    home.make("same", home.cwd, T(8), [[0, gen({ id: "home", model: "gemini-3-flash", out: 10, at: T(9) })]]);
    work.make("same", home.cwd, T(8), [[0, gen({ id: "work", model: "gemini-3-flash", out: 20, at: T(9) })]]);
    const inst = { name: "agy", backend: "antigravity", workingDirectory: home.cwd, ledgerPath: join(home.root, "agy", "cache-ledger.json"), profile: "default" };
    const scans: AntigravityScanInput[] = [];
    const svc = service({ instances: () => [{ ...inst }], claudeProjectsDir: () => home.root, claudeKey: d => d, codexSessionsDir: () => home.root,
      listRollouts: () => [], metaPath: join(home.root, "m.json"), now: () => NOW, zone: () => "UTC",
      antigravityDir: profile => profile === "default" ? home.dir : profile === "work" ? work.dir : join(home.root, "missing"),
      antigravityVersion: () => "1.4.7", antigravityScan: async i => { scans.push(i); return scanAntigravityUsage(i); } });
    for (const profile of ["default", "work", "work", "missing", "default"]) {
      inst.profile = profile;
      await svc.pass();
    }
    expect(scans.map(i => i.dir)).toEqual([home.dir, work.dir, work.dir, home.dir]);
    expect(Object.keys(scans[2]!.index)).toEqual([join(work.dir, "same.db")]);
    for (const i of scans.slice(2)) expect(Object.keys(i.instances[0]!.cursors)).toEqual(["agy:" + join(i.dir, "same.db")]);
    const data = await svc.usageData();
    const report = buildUsageReport({ now: NOW, zone: "UTC", range: { kind: "7d" }, group: "profile", messages: [], scanning: data.scanning,
      instances: data.instances.map(d => ({ name: d.inst.name, backend: d.inst.backend, team: null, status: d.status, ledger: d.ledger, days: d.days })) });
    expect(Object.fromEntries(report.rows.map(r => [r.key, [r.requests, r.output]]))).toEqual({ default: [1, 10], work: [1, 20] });
  });
  it("measured per instance with reasoning on agy 1.6.1; Claude at list price, Gemini not priced; out of the cache analysis", async () => {
    const c = conversations();
    c.make("a", c.cwd, T(8), [
      [0, gen({ id: "r1", model: "claude-sonnet-4-6", input: 500, out: 300, think: 40, write: 125, at: T(9) })],
      [1, gen({ id: "r2", model: "gemini-4-neon", input: 1000, read: 40_000, out: 1362, think: 418, totalOut: 1780, at: T(10) })],
    ]);
    const inst: CacheInstance = { name: "agy", backend: "antigravity", workingDirectory: c.cwd, ledgerPath: join(c.root, "agy", "cache-ledger.json"), profile: "default" };
    const svc = service({ instances: () => [inst], claudeProjectsDir: () => join(c.root, "c"), claudeKey: (d) => d, codexSessionsDir: () => join(c.root, "x"),
      listRollouts: () => [], metaPath: join(c.root, "m.json"), now: () => NOW, zone: () => "UTC", antigravityDir: () => c.dir, antigravityVersion: () => "1.6.1", antigravityScan: async (i) => scanAntigravityUsage(i) });
    await svc.pass(); await svc.pass();
    const data = await svc.usageData();
    const r = buildUsageReport({ now: NOW, zone: "UTC", range: { kind: "7d" }, group: "model", messages: [], scanning: data.scanning,
      instances: data.instances.map(d => ({ name: d.inst.name, backend: d.inst.backend, team: null, status: d.status, ledger: d.ledger, days: d.days })) });
    expect(r.notMeasured).toEqual([]);
    const by = Object.fromEntries(r.rows.map(x => [x.key, x]));
    expect(by["claude-sonnet-4-6"]).toMatchObject({ requests: 1, input: 500, output: 300, reasoning: 40, cacheWrite: 125, reasoningReported: true, priced: "all" });
    expect(by["gemini-4-neon"]).toMatchObject({ requests: 1, input: 1000, cacheRead: 40_000, output: 1362, reasoning: 418, amount: null, flags: ["not_priced"] });
    expect((await svc.report("7d")).instances[0]).toMatchObject({ status: "unsupported" });
  });

  it("M-4938 measures default and named profiles per instance and model on agy 1.6.1 without notMeasured", async () => {
    const def = conversations(), han = conversations();
    def.make("s1", def.cwd, T(8), [
      [0, gen({ modelEnum: 1532, id: "d1", model: "gemini-4-neon", input: 10_730, read: 498_174, think: 418, out: 1362, totalOut: 1780, at: T(9) })],
    ]);
    han.make("s2", han.cwd, T(8), [
      [0, gen({ modelEnum: 1402, id: "h1", model: "claude-opus-5-5-high", input: 23_654, read: 0, think: 0, out: 233, totalOut: 233, at: T(9) })],
      [1, gen({ modelEnum: 1532, id: "h2", model: "gemini-4-neon", input: 2000, read: 50_000, think: 100, out: 400, totalOut: 500, at: T(10) })],
    ]);
    const insts: CacheInstance[] = [
      { name: "agy-default", backend: "antigravity", workingDirectory: def.cwd, ledgerPath: join(def.root, "d-ledger", "cache-ledger.json"), profile: "default" },
      { name: "agy-han", backend: "antigravity", workingDirectory: han.cwd, ledgerPath: join(han.root, "h-ledger", "cache-ledger.json"), profile: "Han" },
    ];
    const svc = service({
      instances: () => insts, claudeProjectsDir: () => def.root, claudeKey: d => d, codexSessionsDir: () => def.root,
      listRollouts: () => [], metaPath: join(def.root, "m.json"), now: () => NOW, zone: () => "UTC",
      antigravityDir: p => p === "default" ? def.dir : han.dir,
      antigravityVersion: () => "1.6.1",
      antigravityScan: async i => scanAntigravityUsage(i),
    });
    await svc.pass();
    const data = await svc.usageData();
    const mapped = data.instances.map(d => ({ name: d.inst.name, backend: d.inst.backend, team: null, status: d.status, ledger: d.ledger, days: d.days }));
    const byInst = buildUsageReport({ now: NOW, zone: "UTC", range: { kind: "7d" }, group: "instance", messages: [], scanning: data.scanning, instances: mapped });
    expect(byInst.notMeasured).toEqual([]);
    expect(Object.fromEntries(byInst.rows.map(r => [r.key, { input: r.input, cacheRead: r.cacheRead, output: r.output, reasoning: r.reasoning, requests: r.requests }]))).toEqual({
      "agy-default": { input: 10_730, cacheRead: 498_174, output: 1362, reasoning: 418, requests: 1 },
      "agy-han": { input: 25_654, cacheRead: 50_000, output: 633, reasoning: 100, requests: 2 },
    });
    const byModel = buildUsageReport({ now: NOW, zone: "UTC", range: { kind: "7d" }, group: "model", messages: [], scanning: data.scanning, instances: mapped });
    const opus = byModel.rows.find(r => r.key === "claude-opus-5-5-high")!;
    expect(opus.priced).toBe("all");
    expect(opus.amount).toBeCloseTo((23_654 * 4 + 233 * 20) / 1e6, 10);
    expect(byInst.rows.find(r => r.key === "agy-han")!.unpriced).toEqual(["gemini-4-neon"]);
    expect(Object.fromEntries(byModel.rows.map(r => [r.key, { input: r.input, output: r.output, reasoning: r.reasoning, requests: r.requests }]))).toEqual({
      "gemini-4-neon": { input: 12_730, output: 1762, reasoning: 518, requests: 2 },
      "claude-opus-5-5-high": { input: 23_654, output: 233, reasoning: 0, requests: 1 },
    });
  });

  it("teardown retains storage until a report's background catch-up and writes have drained", async () => {
    const c = conversations();
    c.make("a", c.cwd, T(8), [[0, gen({ id: "r1", model: "m", at: T(9) })]]);
    let release!: () => void, entered!: () => void, scanned = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const scanning = new Promise<void>(resolve => { entered = resolve; });
    const inst: CacheInstance = { name: "agy", backend: "antigravity", workingDirectory: c.cwd, ledgerPath: join(c.root, "agy", "cache-ledger.json") };
    const svc = service({ instances: () => [inst], claudeProjectsDir: () => join(c.root, "c"), claudeKey: d => d, codexSessionsDir: () => join(c.root, "x"),
      listRollouts: () => [], metaPath: join(c.root, "m.json"), now: () => NOW, zone: () => "UTC", antigravityDir: () => c.dir, antigravityVersion: () => "1.4.7",
      antigravityScan: async i => { entered(); await gate; const out = scanAntigravityUsage(i); scanned = true; return out; } });
    await svc.report("7d");
    await scanning;
    const drained = cleanup();
    try {
      expect(scanned).toBe(false);
      expect(svc.scanning().active).toBe(true);
      expect(existsSync(c.root)).toBe(true);
    } finally {
      release();
      await drained;
      await svc.stop();
    }
    expect(scanned).toBe(true);
    expect(svc.scanning().active).toBe(false);
    expect(existsSync(c.root)).toBe(false);
  });

  it("#5669: conversation spanning default → Han splits turns across both accounts and pre-migration turns are never counted twice", async () => {
    const { ANTIGRAVITY_PROFILE_TIMELINE_FILE, recordProfileLaunch, seedProfileTimeline } = await import("../src/usage/profile-timeline.js");
    const legacy = conversations();
    const agentRoot = join(legacy.root, "instances", "dev");
    const perAgentConv = join(agentRoot, "agy-home", "conversations");
    mkdirSync(perAgentConv, { recursive: true });
    const timelinePath = join(agentRoot, ANTIGRAVITY_PROFILE_TIMELINE_FILE);
    const ledgerPath = join(agentRoot, "cache-ledger.json");

    // Phase 1 (pre-migration): agent ran on "default" in the legacy shared account folder (2 turns at T(8), T(9)).
    const convId = "33333333-3333-4333-8333-333333333333";
    legacy.make(convId, legacy.cwd, T(8), [
      [0, gen({ id: "r0", model: "gemini-4-neon", input: 1_000, think: 100, out: 200, at: T(8) })],
      [1, gen({ id: "r1", model: "gemini-4-neon", input: 2_000, think: 150, out: 300, at: T(9) })],
    ]);
    let inst: CacheInstance = {
      name: "dev", backend: "antigravity", workingDirectory: legacy.cwd, ledgerPath,
      profile: "default",
    };
    const svc = service({
      instances: () => [inst],
      claudeProjectsDir: () => join(legacy.root, "c"),
      claudeKey: d => d,
      codexSessionsDir: () => join(legacy.root, "x"),
      listRollouts: () => [],
      metaPath: join(legacy.root, "m.json"),
      now: () => NOW,
      zone: () => "UTC",
      antigravityDir: () => legacy.dir,
      antigravityVersion: () => "1.6.1",
      antigravityScan: async i => scanAntigravityUsage(i),
    });
    await svc.pass();

    // Phase 2 (migrated + switched default → Han at T(10)): copy DB to per-agent dir and append 2 turns at T(11), T(12).
    await seedProfileTimeline(timelinePath, "default", 0);
    await recordProfileLaunch(timelinePath, "Han", T(10));
    const migratedPath = join(perAgentConv, `${convId}.db`);
    const db = new Database(migratedPath);
    db.exec("CREATE TABLE trajectory_metadata_blob (data BLOB); CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB); CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB)");
    db.prepare("INSERT INTO trajectory_metadata_blob VALUES (?)").run(pb([[1, [[1, pathToFileURL(legacy.cwd).href]]], [2, ts(T(8))]]));
    db.prepare("INSERT INTO gen_metadata VALUES (?, ?)").run(0, gen({ id: "r0", model: "gemini-4-neon", input: 1_000, think: 100, out: 200, at: T(8) }));
    db.prepare("INSERT INTO gen_metadata VALUES (?, ?)").run(1, gen({ id: "r1", model: "gemini-4-neon", input: 2_000, think: 150, out: 300, at: T(9) }));
    db.prepare("INSERT INTO gen_metadata VALUES (?, ?)").run(2, gen({ id: "r2", model: "gemini-4-neon", input: 3_000, think: 200, out: 400, at: T(11) }));
    db.prepare("INSERT INTO gen_metadata VALUES (?, ?)").run(3, gen({ id: "r3", model: "gemini-4-neon", input: 4_000, think: 250, out: 500, at: T(12) }));
    db.close();

    inst = {
      name: "dev", backend: "antigravity", workingDirectory: legacy.cwd, ledgerPath,
      profile: "Han",
      antigravityConversationsDir: perAgentConv,
      profileTimelinePath: timelinePath,
    };
    await svc.pass();

    const data = await svc.usageData();
    const mapped = data.instances.map(d => ({ name: d.inst.name, backend: d.inst.backend, team: null, status: d.status, ledger: d.ledger, days: d.days }));
    const byProfile = buildUsageReport({ now: NOW, zone: "UTC", range: { kind: "7d" }, group: "profile", messages: [], scanning: data.scanning, instances: mapped });
    expect(byProfile.notMeasured).toEqual([]);
    const rows = Object.fromEntries(byProfile.rows.map(r => [r.key, { input: r.input, output: r.output, reasoning: r.reasoning, requests: r.requests }]));
    // Pre-migration turns (0, 1) stay in "default" (NOT counted twice); post-switch turns (2, 3) land in "Han".
    expect(rows).toEqual({
      default: { input: 3_000, output: 500, reasoning: 250, requests: 2 },
      Han: { input: 7_000, output: 900, reasoning: 450, requests: 2 },
    });
  });

  it("#5669: a single per-agent conversation scanned after a default → Han switch splits earlier and later turns by profile timeline", async () => {
    const { ANTIGRAVITY_PROFILE_TIMELINE_FILE, recordProfileLaunch, seedProfileTimeline } = await import("../src/usage/profile-timeline.js");
    const base = conversations();
    const agentRoot = join(base.root, "instances", "single-pass");
    const perAgentConv = join(agentRoot, "agy-home", "conversations");
    mkdirSync(perAgentConv, { recursive: true });
    const timelinePath = join(agentRoot, ANTIGRAVITY_PROFILE_TIMELINE_FILE);
    await seedProfileTimeline(timelinePath, "default", 0);
    await recordProfileLaunch(timelinePath, "Han", T(10));

    const db = new Database(join(perAgentConv, "44444444-4444-4444-8444-444444444444.db"));
    db.exec("CREATE TABLE trajectory_metadata_blob (data BLOB); CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB); CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB)");
    db.prepare("INSERT INTO trajectory_metadata_blob VALUES (?)").run(pb([[1, [[1, pathToFileURL(base.cwd).href]]], [2, ts(T(8))]]));
    db.prepare("INSERT INTO gen_metadata VALUES (?, ?)").run(0, gen({ id: "a0", model: "gemini-4-neon", input: 1_500, think: 50, out: 100, at: T(9) }));
    db.prepare("INSERT INTO gen_metadata VALUES (?, ?)").run(1, gen({ id: "a1", model: "gemini-4-neon", input: 2_500, think: 75, out: 150, at: T(11) }));
    db.close();

    const inst: CacheInstance = {
      name: "sp", backend: "antigravity", workingDirectory: base.cwd,
      ledgerPath: join(agentRoot, "cache-ledger.json"),
      profile: "Han", antigravityConversationsDir: perAgentConv, profileTimelinePath: timelinePath,
    };
    const svc = service({
      instances: () => [inst], claudeProjectsDir: () => join(base.root, "c"), claudeKey: d => d,
      codexSessionsDir: () => join(base.root, "x"), listRollouts: () => [], metaPath: join(base.root, "m.json"),
      now: () => NOW, zone: () => "UTC", antigravityDir: () => base.dir, antigravityVersion: () => "1.6.1",
      antigravityScan: async i => scanAntigravityUsage(i),
    });
    await svc.pass();
    const data = await svc.usageData();
    const mapped = data.instances.map(d => ({ name: d.inst.name, backend: d.inst.backend, team: null, status: d.status, ledger: d.ledger, days: d.days }));
    const byProfile = buildUsageReport({ now: NOW, zone: "UTC", range: { kind: "7d" }, group: "profile", messages: [], scanning: data.scanning, instances: mapped });
    expect(Object.fromEntries(byProfile.rows.map(r => [r.key, { input: r.input, requests: r.requests }]))).toEqual({
      default: { input: 1_500, requests: 1 },
      Han: { input: 2_500, requests: 1 },
    });
  });

  it("#5669: two Antigravity agents sharing a workspace with separate per-agent folders are both measured independently", async () => {
    const base = conversations();
    const conv1 = join(base.root, "inst1", "agy-home", "conversations");
    const conv2 = join(base.root, "inst2", "agy-home", "conversations");
    mkdirSync(conv1, { recursive: true });
    mkdirSync(conv2, { recursive: true });
    const makeIn = (dir: string, id: string, inputTokens: number) => {
      const db = new Database(join(dir, `${id}.db`));
      db.exec("CREATE TABLE trajectory_metadata_blob (data BLOB); CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB); CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB)");
      db.prepare("INSERT INTO trajectory_metadata_blob VALUES (?)").run(pb([[1, [[1, pathToFileURL(base.cwd).href]]], [2, ts(T(8))]]));
      db.prepare("INSERT INTO gen_metadata VALUES (?, ?)").run(0, gen({ id: `r-${id}`, model: "gemini-4-neon", input: inputTokens, think: 10, out: 20, at: T(9) }));
      db.close();
    };
    makeIn(conv1, "a1", 1_111);
    makeIn(conv2, "a2", 2_222);

    const insts: CacheInstance[] = [
      { name: "agy-1", backend: "antigravity", workingDirectory: base.cwd, ledgerPath: join(base.root, "inst1", "cache-ledger.json"), profile: "Han", antigravityConversationsDir: conv1 },
      { name: "agy-2", backend: "antigravity", workingDirectory: base.cwd, ledgerPath: join(base.root, "inst2", "cache-ledger.json"), profile: "Han", antigravityConversationsDir: conv2 },
    ];
    const svc = service({
      instances: () => insts,
      claudeProjectsDir: () => join(base.root, "c"),
      claudeKey: d => d,
      codexSessionsDir: () => join(base.root, "x"),
      listRollouts: () => [],
      metaPath: join(base.root, "m.json"),
      now: () => NOW,
      zone: () => "UTC",
      antigravityDir: () => base.dir,
      antigravityVersion: () => "1.6.1",
      antigravityScan: async i => scanAntigravityUsage(i),
    });
    await svc.pass();
    const data = await svc.usageData();
    const mapped = data.instances.map(d => ({ name: d.inst.name, backend: d.inst.backend, team: null, status: d.status, ledger: d.ledger, days: d.days }));
    const byInst = buildUsageReport({ now: NOW, zone: "UTC", range: { kind: "7d" }, group: "instance", messages: [], scanning: data.scanning, instances: mapped });
    expect(byInst.notMeasured).toEqual([]);
    expect(Object.fromEntries(byInst.rows.map(r => [r.key, r.input]))).toEqual({ "agy-1": 1_111, "agy-2": 2_222 });
  });
});
