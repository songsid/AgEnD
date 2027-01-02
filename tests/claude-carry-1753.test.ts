/**
 * #1753: a Claude Code credential-profile switch takes the conversation along — the session's transcript and its folder
 * copied (never moved) into the new profile's `projects/<cwd key>/`, dated the newest there so the relaunch's
 * `--continue` picks it; the old profile's original untouched, so switching back still works. Anything that cannot be
 * done leaves the target as it was and falls back to the fresh start with a handover, saying why.
 *
 * Real files in scratch dirs; the restart and the handler with their own collaborators faked at the edges.
 */
import { emptyRecord, noteLaunch, placeOf, readConversationRecord, writeConversationRecord } from "../src/claude-conversation.js";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { carryBackupName, carryClaudeConversation, lastTurnAt } from "../src/backend/claude-carry.js";
import { claudeProjectKey } from "../src/backend/claude-code.js";
import { credentialSwitchCarriesConversation } from "../src/backend/credential-profile.js";
import { outboundHandlers, type OutboundContext } from "../src/outbound-handlers.js";

const SID = "38875b68-1cbc-4cb3-942c-9fe07036a6db";
const OTHER = "fa5ebaad-2e25-4b3d-ab10-0072a8da21aa";
const dirs: string[] = [];
function tempDir(): string { const d = mkdtempSync(join(tmpdir(), "agend-1753-")); dirs.push(d); return d; }
afterEach(() => {
  for (const d of dirs.splice(0)) { try { chmodSync(d, 0o755); } catch { /* gone */ } rmSync(d, { recursive: true, force: true }); }
  vi.restoreAllMocks();
});

/** Two config dirs and a working directory; the old one holds the session (transcript, folder, file history). */
function world(opts: { transcript?: string } = {}) {
  const root = tempDir();
  const work = join(root, "work"); mkdirSync(work);
  const from = join(root, "default"), to = join(root, "profiles", "team");
  const key = claudeProjectKey(work);
  const fromProj = join(from, "projects", key), toProj = join(to, "projects", key);
  mkdirSync(join(fromProj, SID, "tool-results"), { recursive: true });
  writeFileSync(join(fromProj, `${SID}.jsonl`), opts.transcript ?? lines(3));
  writeFileSync(join(fromProj, SID, "tool-results", "r1.txt"), "tool output");
  mkdirSync(join(from, "file-history", SID), { recursive: true });
  writeFileSync(join(from, "file-history", SID, "snap@v1"), "before");
  return { root, work, from, to, fromProj, toProj, key };
}
const lines = (n: number, from = 0) => Array.from({ length: n }, (_, i) => JSON.stringify({ type: "user", sessionId: SID, uuid: `u${from + i}`, message: { role: "user", content: "x".repeat(100) } }) + "\n").join("");
const carry = (w: ReturnType<typeof world>, extra: Record<string, unknown> = {}) =>
  carryClaudeConversation({ sessionId: SID, workingDirectory: w.work, fromConfigDir: w.from, toConfigDir: w.to, freeBytes: async () => 1e12, ...extra });
const hidden = (dir: string) => (existsSync(dir) ? readdirSync(dir).filter((n) => n.startsWith(".")) : []);

describe("the copy: the same bytes, the newest transcript there, the original untouched", () => {
  it("copies the transcript, its folder and its file history; dates it past every other transcript; the original keeps its bytes and its date", async () => {
    const w = world();
    mkdirSync(w.toProj, { recursive: true });
    writeFileSync(join(w.toProj, `${OTHER}.jsonl`), lines(1));
    const ahead = Date.now() / 1000 + 3600;   // another transcript dated an hour ahead of this clock
    utimesSync(join(w.toProj, `${OTHER}.jsonl`), ahead, ahead);
    const original = join(w.fromProj, `${SID}.jsonl`);
    const before = [readFileSync(original, "utf8"), statSync(original).mtimeMs];

    const r = await carry(w);

    const copy = join(w.toProj, `${SID}.jsonl`);
    expect([r.carried, readFileSync(copy, "utf8") === before[0], statSync(copy).mtimeMs > statSync(join(w.toProj, `${OTHER}.jsonl`)).mtimeMs,
      readFileSync(join(w.toProj, SID, "tool-results", "r1.txt"), "utf8"), readFileSync(join(w.to, "file-history", SID, "snap@v1"), "utf8"),
      [readFileSync(original, "utf8"), statSync(original).mtimeMs], existsSync(join(w.toProj, `${OTHER}.jsonl`)), hidden(w.toProj)])
      .toEqual([true, true, true, "tool output", "before", before, true, []]);
  });

  it("switching back (A → B → A): an older copy of the same conversation is replaced by the grown one; other sessions stay", async () => {
    const w = world({ transcript: lines(5) });
    mkdirSync(join(w.toProj, SID), { recursive: true });
    writeFileSync(join(w.toProj, `${SID}.jsonl`), lines(3));               // what this profile had before it was left
    writeFileSync(join(w.toProj, SID, "own.txt"), "kept");
    writeFileSync(join(w.toProj, `${OTHER}.jsonl`), lines(1, 50));

    const r = await carry(w);

    expect([r.carried && r.replacedOlderCopy, readFileSync(join(w.toProj, `${SID}.jsonl`), "utf8") === lines(5),
      readFileSync(join(w.toProj, SID, "own.txt"), "utf8"), readFileSync(join(w.toProj, SID, "tool-results", "r1.txt"), "utf8"),
      readFileSync(join(w.toProj, `${OTHER}.jsonl`), "utf8") === lines(1, 50)]).toEqual([true, true, "kept", "tool output", true]);
  });
});

describe("what cannot be carried leaves the target as it was, and says why", () => {
  it("no session id, a malformed one, no transcript in the old profile, the same config dir", async () => {
    const w = world();
    const reasons = [
      await carry(w, { sessionId: null }), await carry(w, { sessionId: "../../etc/passwd" }),
      await carry(w, { sessionId: OTHER }), await carry(w, { toConfigDir: w.from }),
    ].map((r) => (r.carried ? "carried" : r.reason));
    expect([reasons, existsSync(w.toProj) ? readdirSync(w.toProj) : []]).toEqual([
      ["no session id to carry", "no session id to carry", "the session's transcript is not in the old profile", "same config dir"], []]);
  });

  it("a different version already in the new profile (longer, or not a prefix): untouched", async () => {
    const out = [];
    for (const theirs of [lines(9), lines(2, 7)]) {
      const w = world({ transcript: lines(3) });
      mkdirSync(w.toProj, { recursive: true });
      writeFileSync(join(w.toProj, `${SID}.jsonl`), theirs);
      const r = await carry(w);
      out.push([r.carried ? "carried" : r.reason, readFileSync(join(w.toProj, `${SID}.jsonl`), "utf8") === theirs]);
    }
    // M-3629: these lines carry no timestamp, so which is newer can't be told: refused, as before.
    const unknown = "the new profile already holds a different version of this conversation, and which is newer can't be told";
    expect(out).toEqual([[unknown, true], [unknown, true]]);
  });

  it("a version that starts the same but ends differently (past the first 64 KiB): untouched", async () => {
    const ours = lines(1000);                                    // ~120 KB
    const theirs = ours.slice(0, 79_900) + ours.slice(79_900, 80_000).replace(/x/g, "y");   // same start, other end
    const w = world({ transcript: ours });
    mkdirSync(w.toProj, { recursive: true });
    writeFileSync(join(w.toProj, `${SID}.jsonl`), theirs);
    const r = await carry(w);
    expect([theirs.slice(0, 65_536) === ours.slice(0, 65_536), theirs !== ours.slice(0, theirs.length), r.carried,
      readFileSync(join(w.toProj, `${SID}.jsonl`), "utf8") === theirs]).toEqual([true, true, false, true]);
  });

  it("not enough free space: nothing written", async () => {
    const w = world();
    const r = await carry(w, { freeBytes: async () => 1024 });
    expect([r.carried, !r.carried && r.reason.startsWith("not enough free space"), existsSync(join(w.toProj, `${SID}.jsonl`)), hidden(w.toProj)])
      .toEqual([false, true, false, []]);
  });

  it("a copy that fails half way: no transcript appears, no temporary file is left", async () => {
    const w = world();
    chmodSync(join(w.fromProj, SID, "tool-results"), 0o000);   // the folder cannot be read
    const r = await carry(w);
    chmodSync(join(w.fromProj, SID, "tool-results"), 0o755);
    expect([r.carried, !r.carried && r.reason.startsWith("copy failed"), existsSync(join(w.toProj, `${SID}.jsonl`)), hidden(w.toProj)])
      .toEqual([false, true, false, []]);
  });
});

describe("which backends carry", () => {
  it("claude-code does; kiro and codex keep their own handling", () => {
    expect(["claude-code", "kiro-cli", "codex", "opencode"].map(credentialSwitchCarriesConversation)).toEqual([true, false, false, false]);
  });
});

// ── The restart: between the old CLI's stop and the new one's start ─────────

/**
 * M-5961: the start itself takes the conversation along (prepareClaudeConversation), and the daemon's launch follows the record.
 * These rigs replace the start; this is what a real one does of it, and whether it resumed.
 */
async function startsWith(fm: any, dataDir: string, config: any): Promise<"start-resume" | "start-fresh"> {
  await fm.prepareClaudeConversation("worker", config);
  const dir = fm.getInstanceDir("worker"), place = placeOf(config.backend_options?.["claude-code"]?.credential_profile ?? null, config.working_directory);
  const noted = noteLaunch({ dataDir }, readConversationRecord(dir) ?? emptyRecord(), randomUUID(), place); writeConversationRecord(dir, noted.record);
  return noted.launch.began ? "start-fresh" : "start-resume";
}

describe("the restart carries between the stop and the start, or starts fresh", () => {
  let fleetModule: typeof import("../src/fleet-manager.js");
  // Each case still gets fresh modules; their cold import has its own setup budget.
  beforeEach(async () => {
    vi.resetModules();
    fleetModule = await import("../src/fleet-manager.js");
  }, 120_000);
  async function restart(opts: { carryable: boolean; extraLine?: boolean; namedSource?: boolean; toDefault?: boolean }) {
    const { FleetManager } = fleetModule;
    const w = world();
    const dataDir = tempDir();
    // Each fresh module installs its own process handler. This scratch manager never receives signals.
    const previous = new Set(process.listeners("SIGHUP"));
    const fm: any = new FleetManager(dataDir);
    for (const listener of process.listeners("SIGHUP")) {
      if (!previous.has(listener)) process.off("SIGHUP", listener);
    }
    fm.logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const instanceDir = join(dataDir, "instances", "worker");
    mkdirSync(instanceDir, { recursive: true });
    writeFileSync(join(instanceDir, "session-id"), opts.carryable ? SID : OTHER);
    fm.getInstanceDir = () => instanceDir;
    fm.lifecycle.daemons.set("worker", { getConfigSnapshot: () => ({ working_directory: w.work }) });
    const order: string[] = [];
    // The CLI writes its last line as it stops: the copy must come after it.
    fm.stopInstance = vi.fn(async () => { order.push("stop"); if (opts.extraLine) writeFileSync(join(w.fromProj, `${SID}.jsonl`), lines(4)); });
    const destination = opts.toDefault ? null : "team";
    const launched = { working_directory: w.work, backend_options: { "claude-code": { credential_profile: destination ?? undefined } } };
    fm.startAfterRestart = vi.fn(async () => { order.push(await startsWith(fm, dataDir, launched)); });
    if (opts.namedSource) writeConversationRecord(instanceDir, { ...emptyRecord(), own: { ...placeOf("previous", w.work), id: SID }, next: "resume" });
    // Keep both sides of the switch in scratch directories.
    const credentialProfileHome = (await import("../src/backend/credential-profile.js")).credentialProfileHome;
    const team = opts.toDefault ? w.to : credentialProfileHome(dataDir, "claude-code", "team");
    mkdirSync(team, { recursive: true });
    const old = credentialProfileHome(dataDir, "claude-code", "previous");
    const source = join(old, "projects", w.key, SID + ".jsonl");
    if (opts.namedSource) {
      mkdirSync(join(old, "projects", w.key), { recursive: true });
      writeFileSync(source, lines(3));
      utimesSync(source, 1, 1);
    }
    vi.stubEnv("CLAUDE_CONFIG_DIR", opts.toDefault ? team : w.from);
    const carryOpts = { carry: { backend: "claude-code", from: opts.namedSource ? "previous" : null, to: destination, result: null as any } };
    // The configuration the restart launches: the switch is saved before its restart (update_instance_config).
    try { await fm.doRestartWithSlot("worker", carryOpts, {}, launched, false); carryOpts.carry.result ??= fm.claudeCarryResult("worker", destination); }
    finally {
      vi.unstubAllEnvs();
      fm.lifecycle.daemons.delete("worker"); fm.stormWindow.shutdown(); fm.spawnGate.shutdown();
    }
    const copy = join(team, "projects", w.key, `${SID}.jsonl`);
    return { fm, w, copy, old, source, team, order, result: carryOpts.carry.result, copied: existsSync(copy) ? readFileSync(copy, "utf8") : null };
  }

  it("carried: copied after the stop (with the CLI's last line), the new CLI resumes", async () => {
    const r = await restart({ carryable: true, extraLine: true });
    expect([r.order, r.result?.carried, r.copied === lines(4)]).toEqual([["stop", "start-resume"], true, true]);
  });

  it("queues a named source for a default destination, never the reverse", async () => {
    const intoDefault = await restart({ carryable: true, namedSource: true, toDefault: true });
    expect(intoDefault.order).toEqual(["stop", "start-resume"]);
    expect(intoDefault.fm.pendingClaudeHolds.get("worker")).toMatchObject({
      profile: "previous", target: null, session: SID, placed: { path: intoDefault.copy },
    });
    const fromDefault = await restart({ carryable: true });
    expect(fromDefault.result?.carried).toBe(true);
    expect(fromDefault.fm.pendingClaudeHolds.size).toBe(0);
    expect(readFileSync(join(fromDefault.w.fromProj, SID + ".jsonl"), "utf8")).toBe(lines(3));
  });

  async function eligibleCopy() {
    const { fm, w, source, old, copy, team } = await restart({ carryable: true, namedSource: true });
    fm.fleetConfig = { instances: {} };
    writeFileSync(copy, lines(4));
    fm.cacheInstances = () => [{ name: "worker", backend: "claude-code", workingDirectory: w.work, claudeConfigDir: team }];
    const list = () => fm.accountTranscriptCopies({ action: "list" }, () => true);
    const result = await list();
    expect(result.rows).toMatchObject([{ agent: "worker", profile: "previous" }]);
    const clean = () => fm.accountTranscriptCopies({ action: "clean", id: result.rows[0].id }, () => true);
    return { fm, w, copy: source, old, list, clean };
  }

  it("never offers a copy when the default Claude directory points at its profile", async () => {
    const { copy, old, list, clean } = await eligibleCopy();
    vi.stubEnv("CLAUDE_CONFIG_DIR", old);
    try {
      expect((await list()).rows).toEqual([]);
      expect(await clean()).toBeNull();
      expect(existsSync(copy)).toBe(true);
    } finally { vi.unstubAllEnvs(); }
  });

  it("keeps a copy used by another configured agent in the same project, even when stopped", async () => {
    const { fm, w, copy, old, list, clean } = await eligibleCopy();
    const instances = fm.cacheInstances();
    fm.cacheInstances = () => [...instances, { name: "other", backend: "claude-code",
      workingDirectory: w.work, claudeConfigDir: old }];
    expect((await list()).rows).toEqual([]);
    expect(await clean()).toBeNull();
    expect(existsSync(copy)).toBe(true);
  });

  it("blocks list and clean while a switch is in flight and releases both afterwards", async () => {
    const { fm, w, copy, list, clean } = await eligibleCopy();
    let release!: () => void, entered!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    fm.cacheServiceFor = () => ({ withClaudeProfileSwitch: async () => {
      entered();
      await held;
      return { carried: false, reason: "synthetic stop" };
    } });
    const own = { ...placeOf("team", w.work), id: SID };
    const switching = fm.copyClaudeConversation("worker", own, { ...own, account: "other" }, w.work);
    try {
      await started;
      expect(await list()).toBeNull();
      expect(await clean()).toBeNull();
      // The profile check must also reject a copy independently of request cancellation.
      expect((await fm.copyStore().run({ action: "list" }, () => true)).rows).toEqual([]);
      expect(existsSync(copy)).toBe(true);
    } finally { release(); await switching; }
    expect((await list()).rows).toHaveLength(1);
    expect((await clean()).rows[0].until).toEqual(expect.any(Number));
  });

  it("records the actual switch source and excludes a daemon still using the old profile", async () => {
    const { fm, w, copy, list, clean } = await eligibleCopy();
    fm.lifecycle.daemons.set("worker", { getConfigSnapshot: () => ({ working_directory: w.work,
      backend_options: { "claude-code": { credential_profile: "previous" } } }) });
    try {
      expect((await list()).rows).toEqual([]);
      expect(await clean()).toBeNull();
      expect(existsSync(copy)).toBe(true);
    } finally { fm.lifecycle.daemons.delete("worker"); }
  });

  it("not carried (the session is not there): a fresh start, and the reason handed back", async () => {
    const r = await restart({ carryable: false });
    expect([r.order, r.result?.carried, r.result?.reason]).toEqual([["stop", "start-fresh"], false, "the agent had no conversation to go on with"]);
  });
});

describe("a switch whose restart joins one already in flight (Fable P3, #1758)", () => {
  let fleetModule: typeof import("../src/fleet-manager.js");
  // Each case still gets fresh modules; their cold import has its own setup budget.
  beforeEach(async () => {
    vi.resetModules();
    fleetModule = await import("../src/fleet-manager.js");
  }, 120_000);
  /** A real restartSingleInstance whose restart is held at the stop or at the start until the test lets it go on. */
  async function rig() {
    const { FleetManager } = fleetModule;
    const w = world();
    const dataDir = tempDir();
    const fm: any = new FleetManager(dataDir);
    fm.logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const instanceDir = join(dataDir, "instances", "worker");
    mkdirSync(instanceDir, { recursive: true });
    writeFileSync(join(instanceDir, "session-id"), SID);
    fm.getInstanceDir = () => instanceDir;
    // What the restart in flight launches (it reads the configuration when it begins): by default the switch's "team".
    const launches = (profile: string | null) => { fm.fleetConfig = { defaults: {}, instances: { worker: { working_directory: w.work, ...(profile ? { backend_options: { "claude-code": { credential_profile: profile } } } : {}) } } }; };
    launches("team");
    fm.lifecycle.daemons.set("worker", { getConfigSnapshot: () => ({ working_directory: w.work }) });
    const gate = (label: string) => { let open!: () => void; const p = new Promise<void>((r) => { open = r; }); return { label, p, open }; };
    const stop = gate("stop"), start = gate("start");
    const order: string[] = [];
    fm.stopInstance = vi.fn(async () => { order.push("stop"); await stop.p; });
    let room: string | null | undefined;
    const launched = () => room === undefined ? fm.fleetConfig.instances.worker : { working_directory: w.work, ...(room ? { backend_options: { "claude-code": { credential_profile: room } } } : {}) };
    fm.startAfterRestart = vi.fn(async () => { order.push(await startsWith(fm, dataDir, launched())); await start.p; });
    fm.doRestartSingleInstance = (name: string, opts: any, transition: any) => fm.doRestartWithSlot(name, opts, transition, fm.fleetConfig.instances[name], false);
    const team = (await import("../src/backend/credential-profile.js")).credentialProfileHome(dataDir, "claude-code", "team");
    mkdirSync(team, { recursive: true });
    const prevEnv = process.env.CLAUDE_CONFIG_DIR; process.env.CLAUDE_CONFIG_DIR = w.from;
    const done = () => {
      if (prevEnv === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = prevEnv;
      fm.lifecycle.daemons.delete("worker"); fm.stormWindow.shutdown(); fm.spawnGate.shutdown();
    };
    const copied = () => existsSync(join(team, "projects", w.key, `${SID}.jsonl`));
    const flush = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
    /** A ClassicBot room instead (not in fleet.yaml): its login is the room's, as the classic start reads it. */
    const classic = (profile: string | null) => {
      room = profile;
      fm.fleetConfig = { defaults: {}, instances: {} };
      fm.classicChannels = {
        getChannelIdByInstance: () => "room", getAdapterIdByInstance: () => "owner", getBackendByInstance: () => "claude-code",
        getCredentialProfileByInstance: () => (profile ? { state: "profile", name: profile } : { state: "shared" }),
        getPreTaskCommand: () => undefined, getModel: () => undefined, getAutoPauseAfter: () => undefined,
      };
      vi.useFakeTimers({ toFake: ["setTimeout"] }); // the classic branch waits 1 s for tmux between stop and start
    };
    return { fm, stop, start, order, done, copied, flush, launches, classic, gaps: () => fm.restartGaps.size };
  }
  const switchOpts = (to = "team") => ({ carry: { backend: "claude-code", from: null, to, result: null as any } });

  it("joined before the restart's stop is done: carried in that restart's gap — the new CLI resumes it", async () => {
    const r = await rig();
    try {
      const first = r.fm.restartSingleInstance("worker");               // e.g. an MCP revival, no switch
      await r.flush();
      const sw = switchOpts();
      const joined = r.fm.restartSingleInstance("worker", sw);
      r.stop.open(); r.start.open();
      await Promise.all([first, joined]);
      expect([r.order, sw.carry.result?.carried, r.copied(), r.gaps()]).toEqual([["stop", "start-resume"], true, true, 0]);
    } finally { r.done(); }
  });

  it("joined after the restart's stop → start gap, which launches this login already: it went along with that start, and the answer says so", async () => {
    const r = await rig();
    try {
      const first = r.fm.restartSingleInstance("worker");
      r.stop.open(); await r.flush();                                     // past the gap: the start is under way
      const sw = switchOpts();
      const joined = r.fm.restartSingleInstance("worker", sw);
      r.start.open();
      await Promise.all([first, joined]);
      expect([sw.carry.result?.carried, r.copied()]).toEqual([true, true]);
    } finally { r.done(); }
  });

  it("joined a restart that launches the OLD login (it read the configuration before the switch was saved): not carried, said so — no false \"carried\"; the old conversation resumes", async () => {
    const r = await rig();
    try {
      r.launches(null);
      const first = r.fm.restartSingleInstance("worker");
      await r.flush();
      const sw = switchOpts();
      const joined = r.fm.restartSingleInstance("worker", sw);
      r.stop.open(); r.start.open();
      await Promise.all([first, joined]);
      expect([sw.carry.result, r.copied(), r.order]).toEqual([{ carried: false, reason: 'the restart launched the default login, not profile "team"' }, false, ["stop", "start-resume"]]);
    } finally { r.done(); }
  });

  it("a restart that launches a third login: not carried to the one asked for, said so; the conversation goes along to the one it launches", async () => {
    const r = await rig();
    try {
      r.launches("other");
      const first = r.fm.restartSingleInstance("worker");
      await r.flush();
      const sw = switchOpts();
      const joined = r.fm.restartSingleInstance("worker", sw);
      r.stop.open(); r.start.open();
      await Promise.all([first, joined]);
      expect([sw.carry.result, r.copied(), r.order]).toEqual([{ carried: false, reason: 'the restart launched profile "other", not profile "team"' }, false, ["stop", "start-resume"]]);
    } finally { r.done(); }
  });

  it("a ClassicBot room's restart: carried when the room launches the switch's login, refused when it launches another", async () => {
    const out: unknown[] = [];
    for (const room of ["team", null]) {
      const r = await rig();
      try {
        r.classic(room);
        const sw = switchOpts();
        const run = r.fm.restartSingleInstance("worker", sw);
        r.stop.open(); r.start.open();
        await r.flush(); await vi.advanceTimersByTimeAsync(1_000); await r.flush();
        await run;
        out.push([sw.carry.result?.carried, sw.carry.result?.carried ? null : sw.carry.result?.reason, r.copied()]);
      } finally { vi.useRealTimers(); r.done(); }
    }
    expect(out).toEqual([[true, null, true], [false, 'the restart launched the default login, not profile "team"', false]]);
  });

  it("joined while the restart carries another switch: not carried, and said so; the first switch's carry runs", async () => {
    const r = await rig();
    try {
      const firstSw = switchOpts("team");
      const first = r.fm.restartSingleInstance("worker", firstSw);
      await r.flush();
      const second = switchOpts("other");
      const joined = r.fm.restartSingleInstance("worker", second);
      r.stop.open(); r.start.open();
      await Promise.all([first, joined]);
      expect([firstSw.carry.result?.carried, second.carry.result]).toEqual([true, { carried: false, reason: 'the restart launched profile "team", not profile "other"' }]);
    } finally { r.done(); }
  });
});

// ── The handler: what the switch asks for, and what it says ─────────────────

function harness(instance: Record<string, unknown>, restartResult: (opts: any) => void) {
  const dataDir = tempDir();
  const login = (p: string) => {
    const d = join(dataDir, "credential-profiles", "claude-code", p); mkdirSync(d, { recursive: true });
    writeFileSync(join(d, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "t" } }));
  };
  login("team");
  const delivered: Array<Record<string, unknown>> = [];
  const restartSingleInstance = vi.fn(async (_n: string, opts: any) => { restartResult(opts); });
  const ctx = {
    dataDir, fleetConfig: { defaults: {}, instances: { worker: instance } }, classicChannels: { getAll: () => [] },
    saveFleetConfig: vi.fn(), restartSingleInstance, lifecycle: { daemons: new Map(), isPaused: () => false, handoverChars: () => 42 },
    instanceIpcClients: new Map([["worker", { send: (m: Record<string, unknown>) => { delivered.push(m); } }]]),
    getInstanceStatus: () => "running", logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  } as unknown as OutboundContext;
  return { ctx, restartSingleInstance, delivered };
}
async function update(ctx: OutboundContext, config: unknown): Promise<Record<string, any> | null> {
  let result: Record<string, any> | null = null;
  let settled!: () => void;
  const done = new Promise<void>((r) => { settled = r; });
  await outboundHandlers.get("update_instance_config")!(ctx, { name: "worker", config } as never, (r) => { result = r as Record<string, any>; settled(); }, {} as never);
  await Promise.race([done, new Promise((r) => setTimeout(r, 6_000))]);
  return result;
}

describe("update_instance_config: a claude-code profile switch asks the restart to carry", () => {
  it("carried: no handover; the reply says it came along and that the next reply re-reads it", async () => {
    const h = harness({ working_directory: "/tmp/w", backend: "claude-code" }, (opts) => { opts.carry.result = { carried: true, sessionId: SID, bytes: 10, ms: 1, replacedOlderCopy: false }; });
    const r = await update(h.ctx, { backend_options: { "claude-code": { credential_profile: "team" } } });
    expect([h.restartSingleInstance.mock.calls[0]?.[1]?.carry && { ...h.restartSingleInstance.mock.calls[0][1].carry, result: undefined }, h.delivered.length,
      r?.conversation_carried_over, /does not by itself make the prompt cache cold.*may rebuild it.*scope, the model or the profile's settings differ, or the cache has expired/.test(String(r?.conversation_note)), "handover_chars" in (r ?? {})])
      .toEqual([{ backend: "claude-code", from: null, to: "team", result: undefined }, 0, true, true, false]);
  });

  it("not carried: the handover the start gave (S-1599), and the reason", async () => {
    const h = harness({ working_directory: "/tmp/w", backend: "claude-code" }, (opts) => { opts.carry.result = { carried: false, reason: "not enough free space" }; });
    const r = await update(h.ctx, { backend_options: { "claude-code": { credential_profile: "team" } } });
    expect([r?.conversation_carried_over, r?.carry_failed, r?.handover_chars]).toEqual([false, "not enough free space", 42]);
  });

  it("no profile change: nothing carried, resumes as usual; a backend switch: a fresh start, nothing carried", async () => {
    const same = harness({ working_directory: "/tmp/w", backend: "claude-code", backend_options: { "claude-code": { credential_profile: "team" } } }, () => {});
    await update(same.ctx, { backend_options: { "claude-code": { credential_profile: "team", future_option: "on" } } });
    const backend = harness({ working_directory: "/tmp/w", backend: "codex" }, () => {});
    await update(backend.ctx, { backend: "claude-code", backend_options: { "claude-code": { credential_profile: "team" } } });
    expect([same.restartSingleInstance.mock.calls[0]?.[1], backend.restartSingleInstance.mock.calls[0]?.[1]]).toEqual([undefined, { freshStart: true }]);
  }, 15_000);
});

// M-3629: each profile went on with the same conversation (a switch A → B, then B → A after more turns in both), so
// the target holds another history, not an older copy. Twice on 11-24 the switch then started fresh. Now the newer
// history by its last turn wins: the target's own, when older, is kept beside it (never lost) and the source carried.
describe("M-3629 another history in the new profile: the newer one by its last turn", () => {
  const T0 = Date.parse("2026-11-24T08:00:00Z");
  /** n lines, the i-th dated T0 + (from + i) minutes; `tag` makes the content differ between histories. */
  const turns = (n: number, from = 0, tag = "a") => Array.from({ length: n }, (_, i) =>
    JSON.stringify({ type: "user", sessionId: SID, uuid: `${tag}${from + i}`, timestamp: new Date(T0 + (from + i) * 60_000).toISOString(), message: tag.repeat(100) }) + "\n").join("");
  const NOW = Date.parse("2026-11-24T10:35:35Z");
  const setup = (ours: string, theirs: string) => {
    const w = world({ transcript: ours });
    mkdirSync(w.toProj, { recursive: true });
    writeFileSync(join(w.toProj, `${SID}.jsonl`), theirs);
    return w;
  };

  it("the source's last turn is later: the target's own history is kept beside it, byte for byte, and the source carried", async () => {
    const ours = turns(3, 0, "a") + turns(4, 10, "b"), theirs = turns(3, 0, "a") + turns(2, 5, "c");   // ours ends at +13 min, theirs at +6
    const w = setup(ours, theirs);
    const r = await carry(w, { now: () => NOW });
    expect(r).toMatchObject({ carried: true, replacedOlderCopy: true, backedUp: carryBackupName(`${SID}.jsonl`, NOW) });
    expect(readFileSync(join(w.toProj, `${SID}.jsonl`), "utf8")).toBe(ours);
    expect(readFileSync(join(w.toProj, carryBackupName(`${SID}.jsonl`, NOW)), "utf8")).toBe(theirs);
    expect(readFileSync(join(w.fromProj, `${SID}.jsonl`), "utf8")).toBe(ours);                    // the original untouched
    expect(carryBackupName(`${SID}.jsonl`, NOW).endsWith(".jsonl")).toBe(false);                    // never read as a transcript
    expect(hidden(w.toProj)).toEqual([]);
  });

  it("the target's last turn is later, or the same: refused, the target untouched, nothing kept beside it", async () => {
    for (const [ours, theirs, why] of [
      [turns(3, 0, "a"), turns(3, 0, "a") + turns(2, 20, "c"), "the new profile already holds a version of this conversation at least as new"],
      [turns(2, 0, "a") + turns(1, 9, "b"), turns(2, 0, "a") + turns(1, 9, "c"), "the new profile already holds a version of this conversation at least as new"],
    ] as const) {
      const w = setup(ours, theirs);
      const r = await carry(w, { now: () => NOW });
      expect(r).toEqual({ carried: false, reason: why });
      expect(readFileSync(join(w.toProj, `${SID}.jsonl`), "utf8")).toBe(theirs);
      expect(readdirSync(w.toProj).filter((n) => n.includes("agend-backup"))).toEqual([]);
    }
  });

  it("a last turn that can't be read on either side: refused, as before", async () => {
    const w = setup(turns(3, 0, "a") + turns(2, 10, "b"), lines(4));
    expect(await carry(w, { now: () => NOW })).toEqual({ carried: false, reason: "the new profile already holds a different version of this conversation, and which is newer can't be told" });
  });

  it("#4408 review: the target's session folder is kept whole beside it too, never merged into; the source's takes its place", async () => {
    const ours = turns(3, 0, "a") + turns(4, 10, "b"), theirs = turns(3, 0, "a") + turns(2, 5, "c");
    const w = setup(ours, theirs);
    mkdirSync(join(w.toProj, SID, "tool-results"), { recursive: true });
    writeFileSync(join(w.toProj, SID, "tool-results", "r1.txt"), "THEIR output");          // conflicts with the source's r1.txt
    writeFileSync(join(w.toProj, SID, "tool-results", "only-theirs.txt"), "theirs only");
    const r = await carry(w, { now: () => NOW });
    const kept = carryBackupName(SID, NOW);
    expect(r).toMatchObject({ carried: true, backedUp: carryBackupName(`${SID}.jsonl`, NOW), backedUpFolder: kept });
    expect(readdirSync(join(w.toProj, SID, "tool-results")).sort()).toEqual(["r1.txt"]);        // exactly the source's folder
    expect(readFileSync(join(w.toProj, SID, "tool-results", "r1.txt"), "utf8")).toBe("tool output");
    expect(readFileSync(join(w.toProj, kept, "tool-results", "r1.txt"), "utf8")).toBe("THEIR output");   // theirs, untouched
    expect(readFileSync(join(w.toProj, kept, "tool-results", "only-theirs.txt"), "utf8")).toBe("theirs only");
    expect(hidden(w.toProj)).toEqual([]);
  });

  it("#4408 review: a turn written to the target while the carry stages its copy stops the carry; the target stays as it is", async () => {
    const ours = turns(3, 0, "a") + turns(4, 10, "b"), theirs = turns(3, 0, "a") + turns(2, 5, "c");
    const w = setup(ours, theirs);
    const late = turns(1, 30, "c");                                                            // a later turn in the new profile
    const r = await carry(w, { now: () => NOW, freeBytes: async () => {                     // runs between the decision and the copy
      writeFileSync(join(w.toProj, `${SID}.jsonl`), theirs + late); return 1e12; } });
    expect(r).toEqual({ carried: false, reason: "copy failed: the new profile's copy of this conversation changed during the carry" });
    expect(readFileSync(join(w.toProj, `${SID}.jsonl`), "utf8")).toBe(theirs + late);
    expect(readdirSync(w.toProj).filter((n) => n.includes("agend-backup"))).toEqual([]);
    expect(hidden(w.toProj)).toEqual([]);
  });

  describe("M-5980: what is moved aside", () => {
    const kept = (w: ReturnType<typeof setup>) => readdirSync(w.toProj).filter((n) => n.includes("agend-backup")).sort();
    it("a copy that differs only in its middle is another history: kept beside the new one, not overwritten", async () => {
      const pad = turns(2_000, 0, "a"), ours = pad + turns(1, 3_000, "x") + pad + turns(1, 4_000, "b"), theirs = pad + turns(1, 3_000, "y") + pad; expect(theirs.length).toBeGreaterThan(4 * 64 * 1024);
      const w = setup(ours, theirs); expect(await carry(w, { now: () => NOW })).toMatchObject({ carried: true, backedUp: carryBackupName(`${SID}.jsonl`, NOW) });
      expect(readFileSync(join(w.toProj, `${SID}.jsonl`), "utf8")).toBe(ours); expect(readFileSync(join(w.toProj, kept(w)[0]!), "utf8")).toBe(theirs);
    });
    it("a long one is compared in parts, to its last byte: an older copy is replaced, one changed byte in any part keeps it", async () => {
      const long = Buffer.from(turns(60_000, 0, "a")), older = long.subarray(0, long.lastIndexOf("\n", long.length - 2) + 1); expect(older.length).toBeGreaterThan(9 << 20);
      const same = setup(long.toString(), older.toString()); expect(await carry(same, { now: () => NOW })).toMatchObject({ carried: true, replacedOlderCopy: true }); expect(kept(same)).toEqual([]);
      for (const at of [10, (4 << 20) - 1, 4 << 20, (8 << 20) + 5, older.length - 40]) {
        const other = Buffer.from(older); other[at] = other[at] === 0x61 ? 0x62 : 0x61; const w = setup(long.toString(), ""); writeFileSync(join(w.toProj, `${SID}.jsonl`), other);
        await carry(w, { now: () => NOW, sourceIsOwn: true }); expect(kept(w), `byte ${at}`).toEqual([carryBackupName(`${SID}.jsonl`, NOW)]); expect(readFileSync(join(w.toProj, kept(w)[0]!)).equals(other)).toBe(true);
      }
    });
    it("Prism on #6287: a turn written while the copy is staged stops it on every path: over an older copy, over another version, and where there was none", async () => {
      const first = turns(3, 0, "a"), late = turns(1, 30, "c");
      for (const [what, theirs, ours] of [["an older copy", first, first + turns(4, 10, "b")], ["the same", first, first], ["another version", first + turns(2, 5, "c"), first + turns(4, 10, "b")], ["none", null, first]] as const) for (const sourceIsOwn of [true, false]) {
        const w = setup(ours, theirs ?? ""), at = join(w.toProj, `${SID}.jsonl`); if (theirs === null) rmSync(at); mkdirSync(join(w.toProj, SID)); writeFileSync(join(w.toProj, SID, "x"), "theirs");
        const r = await carry(w, { now: () => NOW, sourceIsOwn, freeBytes: async () => { writeFileSync(at, (theirs ?? "") + late); return 1e12; } });
        expect(r, what).toEqual({ carried: false, reason: "copy failed: the new profile's copy of this conversation changed during the carry" }); expect(readFileSync(at, "utf8"), what).toBe((theirs ?? "") + late);
        expect(kept(w), what).toEqual([]); expect(hidden(w.toProj), what).toEqual([]); expect(readdirSync(join(w.toProj, SID)), what).toEqual(["x"]);
      }
    });
    it("the newest three versions stay, each with its folder, one without a folder too; a folder is never kept without its version, nor another's name removed", async () => {
      const w = setup(turns(3, 0, "a"), turns(1, 90, "now")), at = (i: number) => NOW - (10 - i) * 60_000, file = (i: number) => carryBackupName(`${SID}.jsonl`, at(i)), folder = (i: number, later = 0) => carryBackupName(SID, at(i) + later);
      for (const i of [1, 2, 3, 4]) writeFileSync(join(w.toProj, file(i)), String(i));
      // 2 had no folder. 3's was named a little later than its transcript, as AgEnD 2.5.1 did; the one before 1 lost its transcript to 2.5.1's clean-up.
      for (const name of [folder(0), folder(1), folder(3, 7), folder(4)]) mkdirSync(join(w.toProj, name));
      const mine = [`${SID}.jsonl.agend-backup-mine`, `${SID}.agend-backup-2020`, `${file(1)}.txt`, `${SID}.jsonl.agend-backup-2020-13-45T00-00-00-000Z`]; for (const n of mine) writeFileSync(join(w.toProj, n), "mine");
      mkdirSync(join(w.toProj, SID)); expect(await carry(w, { now: () => NOW, sourceIsOwn: true })).toMatchObject({ carried: true, backedUp: carryBackupName(`${SID}.jsonl`, NOW), backedUpFolder: carryBackupName(SID, NOW) });
      expect(kept(w)).toEqual([...mine, file(3), file(4), carryBackupName(`${SID}.jsonl`, NOW), folder(3, 7), folder(4), carryBackupName(SID, NOW)].sort());
    });
    it("Fable on #6287: with the clock set back, the version just moved aside is the newest all the same: kept now, and at the next times", async () => {
      const w = setup(turns(3, 0, "a"), "1"), day = 86_400_000, back = NOW - 10 * day, read = (n: string) => readFileSync(join(w.toProj, n), "utf8"), versions = () => kept(w).filter((n) => n.includes(".jsonl."));
      for (const i of [1, 2, 3]) { writeFileSync(join(w.toProj, carryBackupName(`${SID}.jsonl`, NOW - (3 - i) * day)), `before ${i}`); mkdirSync(join(w.toProj, carryBackupName(SID, NOW - (3 - i) * day))); }
      for (const [i, left] of [[1, ["before 2", "before 3", "1"]], [2, ["before 3", "1", "2"]], [3, ["1", "2", "3"]], [4, ["2", "3", "4"]]] as const) {
        writeFileSync(join(w.toProj, `${SID}.jsonl`), String(i)); rmSync(join(w.toProj, SID), { recursive: true, force: true }); mkdirSync(join(w.toProj, SID)); writeFileSync(join(w.toProj, SID, "x"), String(i));
        const r = await carry(w, { now: () => back, sourceIsOwn: true }); if (!r.carried) throw Error(r.reason);
        expect(read(r.backedUp!), `time ${i}`).toBe(String(i)); expect(read(join(r.backedUpFolder!, "x"))).toBe(String(i)); expect(versions().map(read)).toEqual(left); expect(kept(w).filter((n) => !n.includes(".jsonl.")).map((n) => n.slice(SID.length))).toEqual(versions().map((n) => n.slice(`${SID}.jsonl`.length)));
      }
    });
    it("one version has one time, though the clock goes on meanwhile", async () => {
      const w = setup(turns(3, 0, "a"), turns(1, 90, "now")); mkdirSync(join(w.toProj, SID)); let clock = NOW; const r = await carry(w, { now: () => clock++, sourceIsOwn: true }); if (!r.carried) throw Error(r.reason);
      expect(r.backedUp!.slice(`${SID}.jsonl`.length)).toBe(r.backedUpFolder!.slice(SID.length));
    });
  });

  it("lastTurnAt: the last line with a timestamp, past a partial last line, from the file's end", async () => {
    const d = tempDir(), f = join(d, "t.jsonl");
    writeFileSync(f, turns(2, 0, "a") + '{"type":"user","timestamp":"2026-11-24T09:00:00.000Z"}\n{"type":"assist');
    expect(await lastTurnAt(f)).toBe(Date.parse("2026-11-24T09:00:00.000Z"));
    writeFileSync(f, lines(3));
    expect(await lastTurnAt(f)).toBeNull();
    writeFileSync(f, "");
    expect(await lastTurnAt(f)).toBeNull();
  });
});
