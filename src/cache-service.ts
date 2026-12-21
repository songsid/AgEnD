/**
 * #1468: keeps each instance's cache ledger (cache-ledger.ts) up to date from its transcripts, off the fleet loop's
 * critical path, and answers the analysis (cache-analysis.ts) from the ledgers alone.
 *
 * - Which files: a Claude Code instance's `<claude config>/projects/<project key of its working directory>/*.jsonl`
 *   (the main conversation; subagents write elsewhere); a Codex instance's rollouts under the shared sessions
 *   directory whose `session_meta` names its working directory. Only files touched in the last KEEP_DAYS.
 * - How: passes of at most `passBytes` (scan-jsonl awaits every chunk), with a pause between passes, until every
 *   file is caught up; then again every `intervalMs` and when the panel asks. Where each file stopped is persisted
 *   with the ledger (`<instance dir>/cache-ledger.json`), so a restart resumes instead of re-reading.
 * - Never: a vendor API call, a child process, a synchronous read of a transcript.
 * A file that shrank or was replaced (another inode) is followed from its current end: its earlier turns are
 * already counted, and counting them twice would be worse than missing a rewrite. The inode is checked on the
 * descriptor actually read, not only on the listing. Two instances whose transcripts land in the same place (the same
 * working directory: one Claude project, one Codex cwd) cannot be told apart: neither is analysed, both say so.
 * Kiro (#2122 §10): its stores hold no token counts, so its turns are estimated (kiro-usage.ts) by a scan on a worker
 * thread (kiro-usage-run.ts) — for the usage report only; the cache analysis leaves Kiro out.
 */
import { lstat, mkdir, open, opendir, readdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { setImmediate as yieldToEventLoop } from "node:timers/promises";
import { basename, dirname, join, resolve } from "node:path";
import { scanJsonl } from "./cache-scan.js";
import { loadLedger } from "./cache-ledger-load.js";
import { addSpeed, addTurn, claudeLine, codexLine, codexRebuild, emptyLedger, grokLine, museLine, KEEP_DAYS, pruneLedger, type FileCursor, type Ledger, type TranscriptKind } from "./cache-ledger.js";
import { analyzeLedger, type InstanceAnalysis } from "./cache-analysis.js";
import { PRICES_CHECKED, PRICE_SOURCES } from "./cache-prices.js";
import { addCoverage, carryPruned, emptyDays, foldHours, pruneDays, readDays, readLifetime, writeDays, type UsageDays, type UsageLifetime } from "./usage-rollup.js";
import type { UsageHourRange } from "./usage-report.js";
import { officeLevels, type OfficeLevel } from "./office-levels.js";
import type { KiroScanInput, KiroScanOutput } from "./kiro-usage-scan.js";
import type { KiroHistoryInput, KiroHistoryOutput } from "./kiro-history-scan.js";
import { applyHistoryDays, applyHistoryLifetime, historyBefore, historyBinding, mergeHistoryRows, readHistoryJob, writeHistoryJob, type KiroHistoryJob } from "./kiro-history.js";
import { OPENCODE2_SPEC } from "./cli-spec-opencode2.js";
import type { OpencodeScanInput, OpencodeScanOutput } from "./opencode-usage-scan.js";
import { antigravityUsageSupported, type AntigravityScanInput, type AntigravityScanOutput } from "./antigravity-usage-scan.js";
import { profileAt, readProfileTimeline } from "./usage/profile-timeline.js";

/** An instance to analyse: a fleet.yaml instance, or a ClassicBot room (its workspace under the AgEnD home). */
export interface CacheInstance {
  name: string; backend: string; workingDirectory: string; ledgerPath: string;
  /** #1699: this instance's claude config dir (its credential profile's); absent = claudeProjectsDir()'s parent. */
  claudeConfigDir?: string;
  /**
   * #2122: the profile the hours read now are tagged with — the claude profile whose config dir is read ("default"
   * without one); "unrecorded" for codex (a rollout does not say which login wrote it).
   */
  profile?: string;
  /**
   * #3066 §1d / #5669: a Codex or Antigravity instance's launch timeline (usage/profile-timeline.ts): each turn is
   * tagged with the credential profile it ran under, by its time.
   */
  profileTimelinePath?: string;
  /** #5669: an Antigravity instance's private per-agent conversations directory (`<instanceDir>/agy-home/conversations`). */
  antigravityConversationsDir?: string;
  /** #2122: a Kiro instance's classic store — its credential profile's `data.sqlite3`; absent = `kiroDbPath()`. */
  kiroDbPath?: string;
}

export interface CacheServiceOptions {
  instances(): CacheInstance[];
  claudeProjectsDir(): string;
  claudeKey(workingDirectory: string): string;
  codexSessionsDir(): string;
  /** #2122 §10 step 3: grok's sessions, `<dir>/<encodeURIComponent(cwd)>/<session>/updates.jsonl`; absent: grok is not read. */
  grokSessionsDir?(): string;
  /**
   * #2122 §10 step 4: muse's sessions, `<dir>/<YYYY>/<MM>/<DD>/<id>/session.jsonl` and its subagents'
   * `<id>/subagent/<sub>/session.jsonl`; absent: muse is not read.
   */
  museSessionsDir?(): string;
  /** #2122 §10 step 5: OpenCode's database (`<XDG_DATA_HOME>/opencode/opencode.db`); absent: OpenCode is not read. */
  opencodeDbPath?(): string;
  /** One OpenCode scan (default: on a worker thread, kiro-usage-run.ts; tests run it in-process). */
  opencodeScan?(input: OpencodeScanInput): Promise<OpencodeScanOutput>;
  /** #2122 §10 step 6: Antigravity's conversation databases' directory; absent: Antigravity is not read. */
  antigravityDir?(profile: string): string;
  /**
   * agy's version as AgEnD's cached CLI probe recorded it (never a probe from here); null: not known yet. Only a version
   * the field map is checked on is read (antigravityUsageSupported).
   */
  antigravityVersion?(): string | null;
  /** One Antigravity scan (default: on a worker thread, kiro-usage-run.ts; tests run it in-process). */
  antigravityScan?(input: AntigravityScanInput): Promise<AntigravityScanOutput>;
  /** Rollout files with their mtimes (the shared rollout index). */
  listRollouts(root: string): Array<{ path: string; mtimeMs: number }>;
  /** #2122: how much the last listing of `root` could not read (rollout-index.ts `unreadable`); absent: 0. */
  rolloutsUnreadable?(root: string): number;
  /** Where the rollout → working-directory map is kept (one session_meta read per rollout, ever). */
  metaPath: string;
  now?: () => number;
  passBytes?: number;
  pauseMs?: number;
  intervalMs?: number;
  log?: (level: "info" | "warn" | "debug", msg: string, extra?: Record<string, unknown>) => void;
  /** Monotonic milliseconds for the published report's age (tests); default performance.now. */
  monotonic?: () => number;
  /** #2122: the zone days are folded in (defaults.scheduler.default_timezone, else the host's). */
  zone?: () => string;
  /** #2122 §10: Kiro's shared classic store and KIRO_HOME; absent: Kiro instances are not read. */
  kiroDbPath?(): string;
  kiroHome?(): string;
  /** One bounded Kiro scan (default: on a worker thread, kiro-usage-run.ts; tests run it in-process). */
  kiroScan?(input: KiroScanInput): Promise<KiroScanOutput>;
  /** #3450: one historical page (default: worker thread), serialized with the recent scans. */
  kiroHistoryScan?(input: KiroHistoryInput): Promise<KiroHistoryOutput>;
}

export type CacheWindow = "24h" | "7d" | "30d";
export const WINDOWS: Record<CacheWindow, number> = { "24h": 86_400_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000 };
/** A window name as asked (a query string, a tool argument); anything unknown is the default, 7 days. */
export const cacheWindow = (w: string): CacheWindow => (Object.prototype.hasOwnProperty.call(WINDOWS, w) ? w as CacheWindow : "7d");

interface RolloutMetadata { ino: number; cwd: string | null; id?: string | null; parent?: string | null }
interface RolloutFile { path: string; ino: number; size: number; sessionId?: string; parentPath?: string; identityOnly?: boolean; orphaned?: true; missingParent?: string }
const rolloutSessionId = (path: string): string => {
  const stem = basename(path, ".jsonl");
  return /^rollout-.*-([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.exec(stem)?.[1] ?? stem;
};

export interface InstanceReport {
  name: string;
  backend: string;
  /**
   * "ok" with `analysis`; "no_data": nothing read yet (or no transcript); "credit_billed": kiro; "unsupported";
   * "shared": its transcripts cannot be told apart from another instance's (the same working directory) — `with`.
   */
  status: "ok" | "no_data" | "credit_billed" | "unsupported" | "shared";
  with?: string[];
  analysis?: InstanceAnalysis;
}

export interface CacheReport {
  window: CacheWindow;
  from: number;
  to: number;
  pricesChecked: string;
  priceSources: readonly string[];
  /** `caughtUp`: a catch-up has finished since the fleet started (before that, what is shown may be partial). */
  scanning: { active: boolean; caughtUp: boolean; pendingBytes: number; pendingFiles: number };
  /** `switchTo1h` (#2010): instances whose 5-minute cache measurably expires in 5–60 minute gaps — set prompt_cache_ttl: "1h". */
  fleet: { expiryCost: number; saving: number; recommended: number; analysed: number; priced: boolean; switchTo1h: number };
  instances: InstanceReport[];
}

const DAY = 86_400_000;
const META_MAX_BYTES = 256 * 1024;   // session_meta carries the instructions (~22 KB in real rollouts)
// Both OpenCode versions read the same database. Share the directory collision check and scan.
const kindOf = (backend: string): TranscriptKind | null =>
  (backend === "claude-code" ? "claude" : backend === "codex" ? "codex" : backend === "kiro-cli" ? "kiro" : backend === "grok" ? "grok" : backend === "muse" ? "muse" : backend === "opencode" || backend === OPENCODE2_SPEC.id ? "opencode" : backend === "antigravity" ? "antigravity" : null);
/** The readers the cache analysis covers; the others are in the usage report only. */
const analysed = (kind: TranscriptKind | null): kind is "claude" | "codex" => kind === "claude" || kind === "codex";
const sleep = (ms: number): Promise<void> => new Promise((r) => { const h = setTimeout(r, ms); h.unref?.(); });
const dict = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;
/** An error that means the path is not there (never was, or went): a real absence, not a failure to read it. */
const gone = (err: unknown): boolean => (err as NodeJS.ErrnoException | null)?.code === "ENOENT";

export class CacheService {
  private readonly ledgers = new Map<string, Ledger>();
  /** #2122: each instance's daily rollup (usage-rollup.ts), beside its ledger. */
  private readonly rollups = new Map<string, UsageDays>();
  /** #2661: each instance's carried lifetime total (usage-rollup.ts UsageLifetime), beside its rollup. */
  private readonly lifetimes = new Map<string, UsageLifetime>();
  private readonly dirty = new Set<string>();
  /** Rollout path → the inode its session_meta was read from, and the cwd it names (null: not a session_meta). */
  private meta: Record<string, RolloutMetadata> | null = null;
  private metaDirty = false;
  private running: Promise<void> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;
  /** Set by stop() to fence new scan admission while the current pass drains. */
  private closing = false;
  private pending = { bytes: 0, files: 0 };
  private caughtUp = false;
  /**
   * #2122 §5.5: instances whose transcripts could not all be listed or read during this catch-up (EACCES, EIO… — a source
   * that is simply not there is not one). The catch-up then proves nothing about them: no coverage is recorded.
   */
  private readonly unread = new Set<string>();
  private readonly now: () => number;

  constructor(private readonly o: CacheServiceOptions) { this.now = o.now ?? Date.now; }

  /** Catch up now (joins a catch-up already running). */
  kick(): Promise<void> {
    if (this.stopped || this.closing) return Promise.resolve();
    return this.running ??= this.catchUp().catch((err) => { this.o.log?.("warn", "cache analysis: a pass failed", { err: String(err) }); })
      .finally(() => { this.running = null; });
  }

  /** Keep up on a timer from now on (the first report starts it). */
  start(): void {
    if (this.timer || this.stopped || this.closing) return;
    this.timer = setInterval(() => { void this.kick(); }, this.o.intervalMs ?? 10 * 60_000);
    this.timer.unref?.();
  }

  /** Stop the timer, fence new scan admission, drain the current pass, then
   * do one bounded save. Returns a promise callers MUST await for durability.
   *
   * Sequence:
   *  1. Cancel timer and set closing=true so kick()/start() refuse new work.
   *  2. Join this.running (if any) — the current catchUp() loop will exit at
   *     its next iteration boundary because closing=true, writing its own dirty
   *     data before returning.
   *  3. Do one final save() of anything that is still dirty.
   *  4. Set stopped=true.
   *
   * This bounds shutdown to one physical pass rather than scanning the entire
   * backlog.
   */
  stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    // Set closing now so: (a) the current catchUp() loop exits after its next
    // physical pass instead of rescanning the full backlog, and (b) no new
    // kicks or timers can restart work once we start draining.
    this.closing = true;
    const inFlight = this.running ?? Promise.resolve();
    return inFlight
      .catch(() => {}) // a failed pass must not prevent the flush
      .then(async () => {
        // One bounded save for anything dirtied by the just-completed pass
        // (or already dirty). Use save() directly, not kick(), to avoid
        // re-entering the full scan loop.
        if (this.dirty.size > 0 || this.metaDirty) {
          const insts = this.o.instances();
          await this.save(insts).catch(() => {});
        }
      })
      .finally(() => { this.stopped = true; });
  }

  scanning(): CacheReport["scanning"] {
    return { active: this.running !== null, caughtUp: this.caughtUp, pendingBytes: this.pending.bytes, pendingFiles: this.pending.files };
  }

  private async catchUp(): Promise<void> {
    this.unread.clear();
    for (;;) {
      const left = await this.pass();
      if (left === 0) { this.caughtUp = ![...this.ledgers.values()].some(l => l.codexRebuild); await this.recordCoverage(); }
      // Stop looping when: all caught up, explicitly stopped, or closing (stop()
      // fenced new admission — let the current physical pass write its dirty data,
      // then exit rather than scanning the full backlog during shutdown).
      if (this.stopped || this.closing || left === 0) return;
      await sleep(this.o.pauseMs ?? 25);
    }
  }

  /** Whether this service is told where that reader's stores are (Kiro and Grok are optional). */
  private reads(kind: TranscriptKind): boolean {
    return kind === "kiro" ? !!this.o.kiroDbPath : kind === "grok" ? !!this.o.grokSessionsDir : kind === "muse" ? !!this.o.museSessionsDir
      : kind === "opencode" ? !!this.o.opencodeDbPath : kind === "antigravity" ? (!!this.o.antigravityDir || this.o.instances().some(i => i.backend === "antigravity" && !!i.antigravityConversationsDir)) && antigravityUsageSupported(this.o.antigravityVersion?.() ?? null) : true;
  }
  private zone(): string { return this.o.zone?.() || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; }
  private daysPath(inst: CacheInstance): string { return join(dirname(inst.ledgerPath), "usage-days.json"); }
  private lifetimePath(inst: CacheInstance): string { return join(dirname(inst.ledgerPath), "usage-lifetime.json"); }
  /** #2661: an instance's carried lifetime total, read once. */
  async lifetimeFor(inst: CacheInstance): Promise<UsageLifetime> {
    let l = this.lifetimes.get(inst.name);
    if (l) return l;
    l = await readLifetime(this.lifetimePath(inst));
    const again = this.lifetimes.get(inst.name);
    if (again) return again;
    this.lifetimes.set(inst.name, l);
    return l;
  }
  /** #2122: an instance's rollup, read once. */
  async rollupFor(inst: CacheInstance): Promise<UsageDays> {
    let d = this.rollups.get(inst.name);
    if (d) return d;
    d = await readDays(this.daysPath(inst));
    const again = this.rollups.get(inst.name);
    if (again) return again;
    this.rollups.set(inst.name, d);
    return d;
  }
  /**
   * #2122 §5.2: fold the hours about to leave the ledger into the rollup — on a copy, kept only once it is on disk — and
   * return the checkpoint that is durable now (the ledger is pruned through it, never past it).
   */
  private async foldBeforePrune(inst: CacheInstance, ledger: Ledger, cutoff: number): Promise<number> {
    const current = await this.rollupFor(inst);
    const next: UsageDays = structuredClone(current);
    const folded = foldHours(next, ledger, cutoff, this.zone());
    // #2661: the days about to be pruned are carried into the lifetime file first, and pruned only once it is on disk
    // (usage-rollup.ts UsageLifetime: a crash between the two writes never counts a day twice or loses one).
    const life = structuredClone(await this.lifetimeFor(inst));
    if (carryPruned(life, next, this.now(), this.zone())) {
      if (await writeDays(this.lifetimePath(inst), life)) this.lifetimes.set(inst.name, life);
      else this.o.log?.("warn", "usage lifetime: could not be saved; the rollup keeps those days until it can", { instance: inst.name });
    }
    const pruned = pruneDays(next, this.now(), this.zone(), (await this.lifetimeFor(inst)).through);
    if (!folded && !pruned) return current.checkpoint;
    if (!(await writeDays(this.daysPath(inst), next))) {
      this.o.log?.("warn", "usage rollup: could not be saved; the ledger keeps those hours until it can", { instance: inst.name });
      return current.checkpoint;
    }
    this.rollups.set(inst.name, next);
    return next.checkpoint;
  }
  /**
   * #2122 §5.5: a catch-up finished — for each instance whose sources were all listed and read, every one changed in the
   * read window has been read up to now (an empty source included: a real zero). One that failed proves nothing.
   */
  private async recordCoverage(): Promise<void> {
    const now = this.now();
    const insts = this.o.instances();
    const shared = await this.shared(insts);
    for (const inst of insts) {
      const kind = kindOf(inst.backend);
      if (!kind || !this.reads(kind) || shared.has(inst.name) || this.unread.has(inst.name)) continue;
      const next: UsageDays = structuredClone(await this.rollupFor(inst));
      addCoverage(next, now - KEEP_DAYS * DAY, now);
      if (await writeDays(this.daysPath(inst), next)) this.rollups.set(inst.name, next);
    }
  }

  private readonly loading = new Map<string, Promise<Ledger>>();
  private async ledgerFor(inst: CacheInstance): Promise<Ledger> {
    const cached = this.ledgers.get(inst.name);
    if (cached) return cached;
    const pending = this.loading.get(inst.name);
    if (pending) return pending;
    const load = loadLedger(inst.ledgerPath).then(ledger => {
      this.ledgers.set(inst.name, ledger);
      return ledger;
    }).finally(() => this.loading.delete(inst.name));
    this.loading.set(inst.name, load);
    return load;
  }

  /**
   * The instances whose transcripts land where another's do — the same Claude project (working directory), the
   * same Codex cwd — mapped to the others. They are not read: nothing in a transcript says which one wrote it.
   */
  private async shared(insts: CacheInstance[]): Promise<Map<string, string[]>> {
    const groups = new Map<string, string[]>();
    for (const i of insts) {
      const kind = kindOf(i.backend);
      if (!kind) continue;
      const source = kind === "antigravity"
        ? (i.antigravityConversationsDir ? `antigravity-dir:${i.antigravityConversationsDir}` : `antigravity:${i.profile ?? "default"}`)
        : kind;
      const keys = kind === "claude" ? [`claude|${this.o.claudeKey(i.workingDirectory)}`] : (await cwdKeys(i.workingDirectory)).map((k) => `${source}|${k}`);
      for (const k of keys) groups.set(k, [...(groups.get(k) ?? []), i.name]);
    }
    const out = new Map<string, string[]>();
    for (const names of groups.values()) {
      const unique = [...new Set(names)];
      if (unique.length < 2) continue;
      for (const n of unique) out.set(n, [...new Set([...(out.get(n) ?? []), ...unique.filter((m) => m !== n)])]);
    }
    return out;
  }

  private passing: Promise<unknown> = Promise.resolve();
  /**
   * One bounded pass over every instance's files. Returns the bytes still behind afterwards. Passes never overlap
   * (two reading one file from the same cursor would count it twice): a pass asked for during another runs after it.
   */
  pass(): Promise<number> {
    const run = this.passing.then(() => this.passOnce());
    this.passing = run.catch(() => {});
    return run;
  }

  /**
   * Finish one bounded read of the old profile's project while the old process is stopped. The active
   * conversation is first. A carried file is an exact copy up to its placed size, so the new profile's
   * cursor starts there even if the old directory had more pending bytes than this read could cover.
   */
  withClaudeProfileSwitch<T>(inst: CacheInstance, sessionId: string | null,
    carry: (placed: (copy: { path: string; ino: number; size: number }) => void) => Promise<T>): Promise<T> {
    const run = this.passing.then(async () => {
      const at = this.now(), cutoff = at - KEEP_DAYS * DAY;
      const ledger = await this.ledgerFor(inst);
      try { await this.readOldClaudeProfile(inst, sessionId, ledger, at, cutoff); }
      catch { this.o.log?.("warn", "usage: old Claude profile catch-up unavailable", { instance: inst.name }); }
      try {
        return await carry(({ path, ino, size }) => { ledger.files[path] = { kind: "claude", ino, offset: size, profileSwitchAt: at }; });
      } finally {
        this.changes++;
        try {
          if (await writeAtomic(inst.ledgerPath, JSON.stringify(ledger))) this.dirty.delete(inst.name);
          else this.dirty.add(inst.name);
        } catch { this.dirty.add(inst.name); }
      }
    });
    this.passing = run.catch(() => {});
    return run;
  }

  private async readOldClaudeProfile(inst: CacheInstance, sessionId: string | null, ledger: Ledger, at: number, cutoff: number): Promise<void> {
    if (!inst.claudeConfigDir || !inst.workingDirectory || !inst.profile || inst.backend !== "claude-code") return;
    const key = this.o.claudeKey(inst.workingDirectory);
    if (this.o.instances().some(i => i.name !== inst.name && i.backend === "claude-code" && this.o.claudeKey(i.workingDirectory) === key)) return;
    const canonical = join(await realpath(inst.claudeConfigDir), "projects", key);
    if (canonical !== await realpath(canonical)) return;
    // Match the paths the normal scanner already has in the ledger, including a symlink alias of the config root.
    const dir = join(inst.claudeConfigDir, "projects", key);
    const eligible = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.jsonl$/i;
    const active = sessionId ? `${sessionId.trim()}.jsonl` : "";
    const files = new Set<string>();
    if (eligible.test(active)) files.add(active);
    const entries = await opendir(dir);
    try {
      for (let n = 0; n < 128; n++) {
        const entry = await entries.read();
        if (!entry) break;
        if (entry.isFile() && eligible.test(entry.name)) files.add(entry.name);
      }
    } finally { await entries.close(); }
    let budget = Math.min(this.o.passBytes ?? Infinity, 2 * 1024 * 1024);
    for (const name of files) {
      if (budget <= 0) break;
      const path = join(dir, name), f = await lstat(path).catch(() => null);
      if (!f?.isFile() || f.mtimeMs < cutoff) continue;
      let cursor = ledger.files[path];
      if (!cursor) cursor = ledger.files[path] = { kind: "claude", ino: f.ino, offset: 0 };
      else if (cursor.ino !== f.ino || cursor.offset > f.size) cursor = this.followFromEnd(ledger, path, cursor, f.ino, f.size);
      cursor.profileSwitchAt = at;
      if (cursor.offset < f.size && cursor.stalled !== f.size) {
        const read = await this.read(ledger, cursor, path, budget, cutoff, inst.profile);
        budget -= read.read;
      }
    }
  }

  private async passOnce(): Promise<number> {
    const cutoff = this.now() - KEEP_DAYS * DAY;
    let budget = this.o.passBytes ?? 16 * 1024 * 1024;
    let behindBytes = 0, behindFiles = 0;
    const insts = this.o.instances();
    const shared = await this.shared(insts);
    const codex = await this.codexFilesByInstance(insts.filter((i) => !shared.has(i.name)), cutoff);
    const muse = await this.museFilesByInstance(insts.filter((i) => kindOf(i.backend) === "muse" && !shared.has(i.name)), cutoff);
    const kiro = await this.kiroPass(insts.filter((i) => kindOf(i.backend) === "kiro" && !shared.has(i.name)), cutoff, budget);
    budget -= kiro.read;
    await this.opencodePass(insts.filter((i) => kindOf(i.backend) === "opencode" && !shared.has(i.name)), cutoff);
    await this.antigravityPass(insts, shared, cutoff);
    behindBytes += kiro.behindBytes; behindFiles += kiro.behindSources;
    for (const inst of insts) {
      // Warm ledger reads can resolve in microtasks. Let pending I/O run between complete instances.
      await yieldToEventLoop();
      if (this.stopped) break;
      const kind = kindOf(inst.backend);
      if (!kind || shared.has(inst.name)) { await this.keepHistory(inst, cutoff); continue; }
      const published = await this.ledgerFor(inst);
      // A bounded, restartable replacement generation repairs already inflated recent hours. Do not publish a
      // partially read replacement, nor tag old totals as repaired merely because new dedupe was enabled.
      let ledger = kind === "codex" && (published.codexMethod !== 1 || published.codexRebuild)
        ? (published.codexRebuild ??= codexRebuild(published, cutoff)) : published;
      if (kind === "kiro" || kind === "opencode" || kind === "antigravity") { pruneLedger(ledger, cutoff, await this.foldBeforePrune(inst, ledger, cutoff)); continue; }
      const files = kind === "claude" ? await this.claudeFiles(inst, cutoff) : kind === "grok" ? await this.grokFiles(inst, cutoff)
        : kind === "muse" ? muse.get(inst.name) ?? [] : codex.get(inst.name) ?? [];
      const listed = new Set(files.map((f) => f.path));
      if (kind === "codex") for (const generation of new Set([published, ledger])) {
        for (const f of files) {
          if (generation.files[f.path]) continue;
          const id = "sessionId" in f && typeof f.sessionId === "string" ? f.sessionId : rolloutSessionId(f.path);
          const moved = Object.entries(generation.files).find(([path, cur]) => !listed.has(path) && cur.kind === "codex" && cur.ino === f.ino && (cur.sessionId ?? rolloutSessionId(path)) === id);
          if (!moved) continue;
          const [before, cur] = moved;
          generation.files[f.path] = cur; delete generation.files[before];
          for (const event of Object.values(generation.codexEvents ?? {})) if (event.path === before) event.path = f.path;
          this.dirty.add(inst.name);
        }
      }
      if (kind === "codex" && ledger === published && files.some(f => "parentPath" in f && f.parentPath && published.files[f.path]?.orphaned)) {
        ledger = published.codexRebuild = codexRebuild(published, cutoff);
      }
      // A listing that could not read everything is no inventory: a cursor it missed stays, or the file would be counted
      // again from its start once it is listed (Prism #2605). An instance whose store stays unreadable keeps its cursors
      // until it is readable again — bounded by its own files.
      const terminalParents = new Set(files.flatMap(f => "missingParent" in f && typeof f.missingParent === "string" ? [f.missingParent] : []));
      if (ledger !== published && Object.entries(published.files).some(([path, f]) => f.kind === "codex" && (f.last?.t ?? 0) >= cutoff && !listed.has(path) && !terminalParents.has(f.sessionId ?? rolloutSessionId(path)))) {
        // A repair cannot turn unavailable recent source data into a measured zero. Keep the published generation;
        // a later complete inventory can resume the candidate without erasing the only surviving accounting.
        this.unread.add(inst.name);
      }
      // #3066 §1d: a Codex turn's profile is the one its run was launched under (read once a pass, off the thread).
      const spans = kind === "codex" && inst.profileTimelinePath ? await readProfileTimeline(inst.profileTimelinePath) : null;
      const profileOf = spans && spans.length ? (t: number) => profileAt(spans, t) : inst.profile;
      if (!this.unread.has(inst.name)) for (const [path, cursor] of Object.entries(ledger.files)) {
        // Only the Antigravity directory scan can retire a database cursor, even after a backend switch.
        if (cursor.kind === "antigravity") continue;
        if (!listed.has(path) && !(cursor.kind === "claude" && (cursor.profileSwitchAt ?? 0) >= cutoff)) {
          delete ledger.files[path]; this.dirty.add(inst.name);
        }
      }
      let instanceBehind = false;
      for (const f of files) {
        let cur = ledger.files[f.path];
        if (!cur) { cur = ledger.files[f.path] = { kind, ino: f.ino, offset: 0 }; this.dirty.add(inst.name); }
        else if (cur.ino !== f.ino || f.size < cur.offset) { cur = this.followFromEnd(ledger, f.path, cur, f.ino, f.size); this.dirty.add(inst.name); }
        if ("sessionId" in f && typeof f.sessionId === "string" && cur.sessionId !== f.sessionId) {
          cur.sessionId = f.sessionId; this.dirty.add(inst.name);
        }
        if ("orphaned" in f && f.orphaned) cur.orphaned = true; else delete cur.orphaned;
        if (cur.offset >= f.size) continue;
        // Only an unfinished line was left, and the file has not grown since: nothing new to read.
        if (cur.stalled === f.size) continue;
        const parentPath = "parentPath" in f ? f.parentPath : undefined;
        const parent = parentPath ? files.find(p => p.path === parentPath) : undefined;
        const parentCursor = parent ? ledger.files[parent.path] : undefined;
        const waitingForParent = parent && (parentCursor?.offset ?? 0) < parent.size && parentCursor?.stalled !== parent.size;
        if (waitingForParent && this.unread.has(inst.name)) continue;
        if (budget <= 0 || waitingForParent) { behindBytes += f.size - cur.offset; behindFiles++; instanceBehind = true; continue; }
        const done = await this.read(ledger, cur, f.path, budget, cutoff, profileOf, "identityOnly" in f && f.identityOnly === true);
        if (done.failed) this.unread.add(inst.name);
        this.dirty.add(inst.name);
        budget -= done.read;
        if (done.behind > 0) { behindBytes += done.behind; behindFiles++; instanceBehind = true; }
      }
      if (kind === "codex" && !this.unread.has(inst.name)) {
        // Retain old fingerprints as long as an inventoried descendant still references them, including ancient
        // inherited prefixes. Pruning by event date would recount an old prefix when a new fork appears today.
        for (const [key, event] of Object.entries(ledger.codexEvents ?? {})) if (!ledger.files[event.path]) delete ledger.codexEvents![key];
      }
      if (ledger !== published) {
        this.dirty.add(inst.name);
        if (instanceBehind || this.unread.has(inst.name)) continue;
        this.ledgers.set(inst.name, ledger);
      }
      // #2122: fold, then prune — the ledger never drops an hour the rollup does not durably hold.
      pruneLedger(ledger, cutoff, await this.foldBeforePrune(inst, ledger, cutoff));
    }
    // Recent sources always get their pass first. At most one historical page per pass across the fleet; catchUp's
    // existing pause yields between pages. Shutdown drains this page, never the entire historical backlog.
    if (!this.closing && !this.stopped && await this.kiroHistoryPass(insts.filter(i => kindOf(i.backend) === "kiro" && !shared.has(i.name)), cutoff)) {
      behindBytes++; behindFiles++;
    }
    this.pending = { bytes: behindBytes, files: behindFiles };
    // A ledger read something new (or lost a file): a published report is out of date (Fable #2030 P2 — a pass that
    // read nothing, such as the one every report starts, leaves it as it is).
    if (this.dirty.size) this.changes++;
    await this.save(insts);
    return behindBytes;
  }

  /**
   * #2122: an instance not read now (a backend AgEnD cannot measure, or a working directory it shares) keeps what it
   * measured before: its ledger's old hours are still folded into the rollup before they leave, as anyone's.
   */
  private async keepHistory(inst: CacheInstance, cutoff: number): Promise<void> {
    const ledger = await this.ledgerFor(inst);
    const before = Object.keys(ledger.hours).length;
    if (!before) return;
    pruneLedger(ledger, cutoff, await this.foldBeforePrune(inst, ledger, cutoff));
    if (Object.keys(ledger.hours).length !== before) this.dirty.add(inst.name);
  }

  /** TUI session file → its signature and cwd, as the last Kiro scan saw them (kiro-usage-scan.ts). */
  private kiroTuiIndex: KiroScanInput["tuiIndex"] = Object.create(null);
  private readonly kiroHistory = new Map<string, KiroHistoryJob>();
  private kiroHistoryNext = 0;
  private async kiroHistoryPass(insts: CacheInstance[], cutoff: number): Promise<boolean> {
    const dbPath = this.o.kiroDbPath?.(), home = this.o.kiroHome?.();
    if (!dbPath || !home) return false;
    const at = this.kiroHistoryNext++ % Math.max(1, insts.length);
    for (const inst of [...insts.slice(at), ...insts.slice(0, at)]) {
      try {
        const path = join(dirname(inst.ledgerPath), "kiro-history-v1.json");
        const configured = (i: CacheInstance) => historyBinding([i.ledgerPath, i.workingDirectory, i.profile ?? "default", i.kiroDbPath ?? dbPath, home]);
        const config = configured(inst), cwds = await cwdKeys(inst.workingDirectory);
        const identity = async (path: string) => stat(path).then(s => `${s.dev}:${s.ino}`).catch(e => { if (gone(e)) return "-"; throw e; });
        const source = await identity(inst.kiroDbPath ?? dbPath), tuiSource = await identity(home);
        const binding = historyBinding([config, cwds, source, tuiSource]);
        const current = () => !this.closing && !this.stopped && this.o.kiroDbPath?.() === dbPath && this.o.kiroHome?.() === home &&
          this.o.instances().some(i => i.name === inst.name && i.backend === inst.backend &&
            configured(i) === config);
        const currentBinding = async (expected: string): Promise<boolean> => {
          const nowCwds = await cwdKeys(inst.workingDirectory), nowHome = await identity(home);
          const sharedNow = await this.shared(this.o.instances());
          const nowSource = await identity(inst.kiroDbPath ?? dbPath);
          return current() && !sharedNow.has(inst.name) && historyBinding([config, nowCwds, nowSource, nowHome]) === expected;
        };
        let job = this.kiroHistory.get(inst.name) ?? await readHistoryJob(path);
        if (job?.phase === "done") { this.kiroHistory.set(inst.name, job); continue; }
        const life = await this.lifetimeFor(inst);
        if (!job || (job.binding !== binding && !life.kiroBackfill)) {
          job = { v: 1, binding, before: historyBefore(cutoff, this.zone(), await this.rollupFor(inst), life, await this.ledgerFor(inst)),
            zone: this.zone(), profile: inst.profile ?? "default", phase: "scanning", cursor: { phase: "classic", key: "", id: "" }, rows: [] };
        }
        // A completed lifetime write must finish its rollup from the ready journal, even after a source rebind.
        // Otherwise never publish a page captured under an old cwd/profile/source binding.
        if (job.phase === "scanning") {
          const scan = this.o.kiroHistoryScan ?? (async (i: KiroHistoryInput) => (await import("./kiro-usage-run.js")).runKiroHistoryScan(i));
          const out = await scan({ dbPath: inst.kiroDbPath ?? dbPath, kiroHome: home, cwds,
            profile: job.profile, zone: job.zone, before: job.before, cursor: job.cursor });
          if (!await currentBinding(binding)) return false;
          const next = structuredClone(job);
          mergeHistoryRows(next.rows, out.rows); next.cursor = out.cursor;
          if (out.done) {
            // Recheck the boundary against durable/live data that may have predated this new scan. The job rows are
            // then immutable through all write retries, including a crash after its lifetime receipt.
            const before = historyBefore(cutoff, job.zone, await this.rollupFor(inst), await this.lifetimeFor(inst), await this.ledgerFor(inst));
            next.rows = next.rows.filter(r => r.date < before); next.phase = "ready";
          }
          if (!current()) return false;
          if (!await writeHistoryJob(path, next)) throw new Error("Kiro history progress could not be saved");
          this.kiroHistory.set(inst.name, next); job = next;
          if (!out.done) return true;
        }
        if (!current()) return false;
        const nextLife = structuredClone(await this.lifetimeFor(inst));
        // Saving a ready journal awaited filesystem work. It is not authority to import an old source: obtain the
        // complete binding again before the first receipt. A matching durable receipt instead authorizes only
        // finishing that immutable journal's rollup, even when the original source has since been replaced.
        if (nextLife.kiroBackfill !== job.binding && !await currentBinding(job.binding)) return false;
        if (!current()) return false;
        applyHistoryLifetime(nextLife, job);
        if (!await writeDays(this.lifetimePath(inst), nextLife)) throw new Error("Kiro history lifetime could not be saved");
        this.lifetimes.set(inst.name, nextLife);
        const nextDays = structuredClone(await this.rollupFor(inst));
        applyHistoryDays(nextDays, job);
        pruneDays(nextDays, this.now(), job.zone, nextLife.through);
        if (!await writeDays(this.daysPath(inst), nextDays)) throw new Error("Kiro history rollup could not be saved");
        this.rollups.set(inst.name, nextDays); this.changes++;
        const done: KiroHistoryJob = { ...job, phase: "done", rows: [] };
        if (!await writeHistoryJob(path, done)) throw new Error("Kiro history completion could not be saved");
        this.kiroHistory.set(inst.name, done);
        return insts.some(i => i.name !== inst.name && this.kiroHistory.get(i.name)?.phase !== "done");
      } catch (err) {
        // No completion on corrupt/unreadable/oversized sources or failed writes. Retry on the next ordinary scan,
        // not a tight catch-up loop. Recent usage and the daemon remain available.
        this.o.log?.("warn", "usage: Kiro history backfill remains pending", { instance: inst.name, err: String(err) });
        return false;
      }
    }
    return false;
  }
  /**
   * #2122 §10: one bounded scan of Kiro's stores for these instances (on a worker thread), its estimated turns added to
   * their ledgers. A scan that fails or times out reads nothing and covers no one; the next pass tries again from the
   * same cursors.
   */
  private async kiroPass(insts: CacheInstance[], cutoff: number, budget: number): Promise<{ read: number; behindBytes: number; behindSources: number }> {
    const none = { read: 0, behindBytes: 0, behindSources: 0 };
    if (!insts.length) return none;
    const dbPath = this.o.kiroDbPath?.(), home = this.o.kiroHome?.();
    if (!dbPath || !home) return none;
    const ledgers = new Map<string, Ledger>();
    const input: KiroScanInput = { kiroHome: home, cutoff, maxBytes: Math.max(budget, 1), tuiIndex: this.kiroTuiIndex, instances: [] };
    for (const inst of insts) {
      const ledger = await this.ledgerFor(inst);
      ledgers.set(inst.name, ledger);
      const cursors: KiroScanInput["instances"][number]["cursors"] = Object.create(null);
      for (const [k, f] of Object.entries(ledger.files)) if (f.kind === "kiro" && f.sig !== undefined) cursors[k] = { sig: f.sig, after: f.after ?? cutoff };
      input.instances.push({ name: inst.name, cwds: await cwdKeys(inst.workingDirectory), dbPath: inst.kiroDbPath ?? dbPath, cursors });
    }
    let out: KiroScanOutput;
    try {
      out = await (this.o.kiroScan ?? (async (i: KiroScanInput) => (await import("./kiro-usage-run.js")).runKiroUsageScan(i)))(input);
    } catch (err) {
      this.o.log?.("warn", "usage: the Kiro scan failed; it is tried again next pass", { err: String(err) });
      for (const i of insts) this.unread.add(i.name);
      return none;
    }
    this.kiroTuiIndex = out.tuiIndex;
    const byName = new Map(insts.map((i) => [i.name, i]));
    for (const r of out.instances) {
      await yieldToEventLoop();
      const inst = byName.get(r.name), ledger = ledgers.get(r.name);
      if (!inst || !ledger) continue;
      // A scan that could not read everything is no inventory: its cursors stay (Prism #2605: dropping them would count a
      // source again from the start once it is readable).
      if (r.failed) this.unread.add(r.name);
      else {
        const live = new Set(r.live);
        for (const [k, f] of Object.entries(ledger.files)) if (f.kind === "kiro" && !live.has(k)) { delete ledger.files[k]; this.dirty.add(r.name); }
      }
      for (const u of r.updates) {
        const cur: FileCursor = ledger.files[u.key] ??= { kind: "kiro", ino: 0, offset: 0 };
        for (const t of [...u.turns].sort((a, b) => a.t - b.t)) addTurn(ledger, cur, t, cutoff, inst.profile ?? "default");
        cur.sig = u.sig; cur.after = u.after;
        this.dirty.add(r.name);
      }
    }
    return { read: out.readBytes, behindBytes: out.behindBytes, behindSources: out.behindSources };
  }

  /**
   * #2122 §10 step 5: one OpenCode scan for these instances (on a worker thread), its finished messages added to their
   * ledgers. A failed scan reads nothing and covers no one; the cursor (`opencode:db`) stays where it was.
   */
  private async opencodePass(insts: CacheInstance[], cutoff: number): Promise<void> {
    const dbPath = this.o.opencodeDbPath?.();
    if (!insts.length || !dbPath) return;
    const ledgers = new Map<string, Ledger>();
    const input: OpencodeScanInput = { dbPath, cutoff, instances: [] };
    for (const inst of insts) {
      const ledger = await this.ledgerFor(inst);
      ledgers.set(inst.name, ledger);
      const c = ledger.files["opencode:db"];
      input.instances.push({ name: inst.name, cwds: await cwdKeys(inst.workingDirectory), byCompletion: inst.backend === OPENCODE2_SPEC.id,
        cursor: c ? { after: c.after ?? cutoff, ids: c.ids ?? [] } : null });
    }
    let out: OpencodeScanOutput;
    try {
      out = await (this.o.opencodeScan ?? (async (i: OpencodeScanInput) => (await import("./kiro-usage-run.js")).runOpencodeUsageScan(i)))(input);
    } catch (err) {
      this.o.log?.("warn", "usage: the OpenCode scan failed; it is tried again next pass", { err: String(err) });
      for (const i of insts) this.unread.add(i.name);
      return;
    }
    const byName = new Map(insts.map((i) => [i.name, i]));
    for (const r of out.instances) {
      await yieldToEventLoop();
      const inst = byName.get(r.name), ledger = ledgers.get(r.name);
      if (!inst || !ledger) continue;
      if (r.failed) { this.unread.add(r.name); continue; }
      const cur: FileCursor = ledger.files["opencode:db"] ??= { kind: "opencode", ino: 0, offset: 0 };
      // Keep the same dedup cursor across backend switches, but label new hours with the current backend.
      cur.kind = inst.backend === OPENCODE2_SPEC.id ? inst.backend : "opencode";
      for (const t of [...r.turns].sort((a, b) => a.t - b.t)) addTurn(ledger, cur, t, cutoff, inst.profile ?? "default");
      if (r.turns.length || cur.after !== r.cursor.after) this.dirty.add(r.name);
      cur.after = r.cursor.after; cur.ids = r.cursor.ids;
    }
  }

  /** Antigravity database → its signature and workspace, as the last scan saw them (antigravity-usage-scan.ts). */
  private readonly antigravityIndexes = new Map<string, AntigravityScanInput["index"]>();
  /**
   * #2122 §10 step 6: one Antigravity scan per configured account (on a worker thread), its generations added to their
   * ledgers. As the Kiro pass: a failed scan reads nothing and covers no one, and keeps every cursor.
   */
  private async antigravityPass(insts: CacheInstance[], shared: Map<string, string[]>, cutoff: number): Promise<void> {
    if ((!this.o.antigravityDir && !insts.some(i => i.backend === "antigravity" && i.antigravityConversationsDir))
      || !insts.some(i => i.backend === "antigravity") || !this.reads("antigravity")) return;
    const groups = new Map<string, CacheInstance[]>();
    for (const inst of insts) {
      if (inst.backend !== "antigravity" || shared.has(inst.name)) continue;
      const profile = inst.profile ?? "default";
      const dir = inst.antigravityConversationsDir ?? this.o.antigravityDir?.(profile);
      if (!dir) continue;
      if (!groups.has(dir)) groups.set(dir, []);
      groups.get(dir)!.push(inst);
    }
    for (const dir of this.antigravityIndexes.keys()) if (!groups.has(dir)) this.antigravityIndexes.delete(dir);
    if (!groups.size) return;
    // A generation belongs to one database even when the workspace changes hands. Rebuild the
    // high-water marks from the same durable ledgers as the counts, including former owners.
    const consumed = new Map<string, AntigravityScanInput["instances"][number]["cursors"]>();
    for (const dir of groups.keys()) consumed.set(dir, Object.create(null));
    for (const inst of insts) {
      const ledger = await this.ledgerFor(inst);
      for (const [key, f] of Object.entries(ledger.files)) {
        if (f.kind !== "antigravity" || !key.startsWith("agy:") || f.sig === undefined) continue;
        const dbPath = key.slice(4);
        const cursors = consumed.get(dirname(dbPath));
        if (cursors && (!cursors[key] || (f.after ?? -1) > cursors[key]!.after)) {
          cursors[key] = { sig: f.sig, after: f.after ?? -1 };
        }
        // #5669: when an existing agent migrated a conversation DB from a legacy account folder
        // into its private `agy-home/conversations/`, seed the new path's `after` high-water mark
        // from the old cursor for the same `<uuid>.db` filename so pre-migration turns are never
        // counted twice (empty sig forces the first scan to inspect the migrated DB for newer idx).
        if (inst.backend === "antigravity" && inst.antigravityConversationsDir && dirname(dbPath) !== inst.antigravityConversationsDir) {
          const perAgentCursors = consumed.get(inst.antigravityConversationsDir);
          const migratedKey = `agy:${join(inst.antigravityConversationsDir, basename(dbPath))}`;
          const prevAfter = f.after ?? -1;
          if (perAgentCursors && (!perAgentCursors[migratedKey] || prevAfter > perAgentCursors[migratedKey]!.after)) {
            perAgentCursors[migratedKey] = { sig: perAgentCursors[migratedKey]?.sig ?? "", after: prevAfter };
          }
        }
      }
    }
    for (const [dir, group] of groups) {
      if (this.closing || this.stopped) break;
      // Never attribute another account through an alias, or prune cursors during an outage.
      if (await realpath(dir).catch(() => null) !== resolve(dir)) {
        for (const i of group) this.unread.add(i.name);
        continue;
      }
      await this.scanAntigravityDirectory(dir, group, cutoff, consumed.get(dir)!);
    }
  }

  private async scanAntigravityDirectory(dir: string, insts: CacheInstance[], cutoff: number,
    cursors: AntigravityScanInput["instances"][number]["cursors"]): Promise<void> {
    const ledgers = new Map<string, Ledger>();
    const timelines = new Map<string, Awaited<ReturnType<typeof readProfileTimeline>>>();
    const input: AntigravityScanInput = { dir, cutoff, index: this.antigravityIndexes.get(dir) ?? Object.create(null), instances: [] };
    // A profile switch must retain the other directory's cursor for the switch back.
    const belongs = (key: string) => key.startsWith("agy:") && dirname(key.slice(4)) === dir;
    for (const inst of insts) {
      const ledger = await this.ledgerFor(inst);
      ledgers.set(inst.name, ledger);
      if (inst.profileTimelinePath) {
        timelines.set(inst.name, await readProfileTimeline(inst.profileTimelinePath));
      }
      input.instances.push({ name: inst.name, cwds: await cwdKeys(inst.workingDirectory), cursors });
    }
    let out: AntigravityScanOutput;
    try {
      out = await (this.o.antigravityScan ?? (async (i: AntigravityScanInput) => (await import("./kiro-usage-run.js")).runAntigravityUsageScan(i)))(input);
    } catch (err) {
      this.o.log?.("warn", "usage: the Antigravity scan failed; it is tried again next pass", { err: String(err) });
      for (const i of insts) this.unread.add(i.name);
      return;
    }
    this.antigravityIndexes.set(dir, out.index);
    const byName = new Map(insts.map((i) => [i.name, i]));
    for (const r of out.instances) {
      await yieldToEventLoop();
      const inst = byName.get(r.name), ledger = ledgers.get(r.name);
      if (!inst || !ledger) continue;
      const spans = timelines.get(r.name);
      const profileOf = spans && spans.length ? (t: number) => profileAt(spans, t) : () => inst.profile ?? "default";
      if (r.failed) this.unread.add(r.name);
      else {
        // A database may still exist but belong to a different workspace in this pass.
        for (const [k, f] of Object.entries(ledger.files)) if (f.kind === "antigravity" && belongs(k) && !out.index[k.slice(4)]) { delete ledger.files[k]; this.dirty.add(r.name); }
      }
      for (const u of r.updates) {
        const cur: FileCursor = ledger.files[u.key] ??= { kind: "antigravity", ino: 0, offset: 0 };
        for (const t of [...u.turns].sort((a, b) => a.t - b.t)) addTurn(ledger, cur, t, cutoff, profileOf(t.t));
        cur.sig = u.sig; cur.after = u.after;
        this.dirty.add(r.name);
      }
    }
  }

  /** A file that is not the one the cursor read (another inode, or shorter): keep the session's end, start at its end. */
  private followFromEnd(ledger: Ledger, path: string, cur: FileCursor, ino: number, size: number): FileCursor {
    const next: FileCursor = { kind: cur.kind, ino, offset: size };
    if (cur.last) { next.last = cur.last; next.first = cur.first; }
    if (cur.ttl !== undefined) next.ttl = cur.ttl;
    return ledger.files[path] = next;
  }

  private async read(ledger: Ledger, cur: FileCursor, path: string, budget: number, cutoff: number, profile?: string | ((t: number) => string), identityOnly = false): Promise<{ read: number; behind: number; failed?: true }> {
    const pf = (t: number): string | undefined => (typeof profile === "function" ? profile(t) : profile);
    try {
      const res = await scanJsonl(path, cur.offset, { maxBytes: budget, ino: cur.ino }, (line) => {
        if (cur.kind === "grok") { for (const t of grokLine(line, cur)) addTurn(ledger, cur, t, cutoff, pf(t.t)); return; }
        const turn = cur.kind === "claude" ? claudeLine(line, cur) : cur.kind === "muse" ? museLine(line, cur) : codexLine(line, cur);
        let replay = identityOnly;
        if (turn?.eventKey) {
          const events = ledger.codexEvents ??= dict();
          const original = events[turn.eventKey];
          if (original !== undefined) {
            replay = true; turn.t = original.t;
            if (!ledger.files[original.path]) original.path = path;
          } else events[turn.eventKey] = { t: turn.t, path };
        }
        // Mark only the response matched by this count, not other responses sharing its timestamp.
        if (replay && turn?.codexPending) turn.codexPending.replay = true;
        if (turn) addTurn(ledger, cur, turn, cutoff, pf(turn.t), !replay);
        // #3066 §2: responses timed by these lines (their last block seen) — counted into their hour, under the profile in
        // effect at their time (§1d), then dropped.
        if (cur.speeds?.length) { if (!identityOnly) for (const s of cur.speeds) addSpeed(ledger, cur, s, cutoff, pf(s.t)); delete cur.speeds; }
      });
      if (res.replaced) { this.followFromEnd(ledger, path, cur, res.ino, res.size); return { read: 0, behind: 0 }; }
      cur.offset = res.offset;
      // Read to the end with an unfinished line left: the CLI is still writing it. Not behind, and not read again
      // until the file grows.
      if (res.done && res.offset < res.size) cur.stalled = res.size; else delete cur.stalled;
      return { read: Math.max(res.read, 1), behind: res.done ? 0 : res.size - res.offset };
    } catch (err) {
      this.o.log?.("debug", "cache analysis: could not read a transcript", { path, err: String(err) });
      // Gone since the listing: nothing left to read. Anything else: not read (the cursor stays; a later pass retries).
      return gone(err) ? { read: 1, behind: 0 } : { read: 1, behind: 0, failed: true };
    }
  }

  private async claudeFiles(inst: CacheInstance, cutoff: number): Promise<Array<{ path: string; ino: number; size: number }>> {
    const projects = inst.claudeConfigDir ? join(inst.claudeConfigDir, "projects") : this.o.claudeProjectsDir();
    const dir = join(projects, this.o.claudeKey(inst.workingDirectory));
    let names: string[];
    // No project directory: this instance has written nothing there (a real zero). Unreadable: not listed at all.
    try { names = await readdir(dir); } catch (err) { if (!gone(err)) this.unread.add(inst.name); return []; }
    const out: Array<{ path: string; ino: number; size: number }> = [];
    for (const n of names) {
      if (!n.endsWith(".jsonl")) continue;
      const path = join(dir, n);
      try { const st = await stat(path); if (st.isFile() && st.mtimeMs >= cutoff) out.push({ path, ino: st.ino, size: st.size }); }
      catch (err) { if (!gone(err)) this.unread.add(inst.name); }
    }
    return out;
  }

  /** #2122 §10 step 3: a grok instance's sessions' `updates.jsonl` of the last KEEP_DAYS (its directory is its cwd). */
  private async grokFiles(inst: CacheInstance, cutoff: number): Promise<Array<{ path: string; ino: number; size: number }>> {
    const root = this.o.grokSessionsDir?.();
    if (!root) return [];
    const out: Array<{ path: string; ino: number; size: number }> = [];
    for (const cwd of await cwdKeys(inst.workingDirectory)) {
      const dir = join(root, encodeURIComponent(cwd));
      let names: string[];
      // Sessions are directories; grok also keeps plain files there (prompt_history.jsonl), which are not sessions.
      try { names = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name); }
      catch (err) { if (!gone(err)) this.unread.add(inst.name); continue; }
      for (const n of names) {
        const path = join(dir, n, "updates.jsonl");
        try { const st = await stat(path); if (st.isFile() && st.mtimeMs >= cutoff) out.push({ path, ino: st.ino, size: st.size }); }
        catch (err) { if (!gone(err)) this.unread.add(inst.name); }
      }
    }
    return out;
  }

  /** Muse session → the inode its head was read from and the workspace it names (null: none in its head). */
  private readonly museWorkspace = new Map<string, { ino: number; ws: string | null }>();
  /**
   * #2122 §10 step 4: Muse sessions (and their subagents') changed in the last KEEP_DAYS, by the instance whose working
   * directory the session's `workspace_root` names. A main session records it in its first lines (read once per file,
   * at most META_MAX_BYTES); a subagent session is its parent's.
   */
  private async museFilesByInstance(insts: CacheInstance[], cutoff: number): Promise<Map<string, Array<{ path: string; ino: number; size: number }>>> {
    const out = new Map<string, Array<{ path: string; ino: number; size: number }>>();
    const root = this.o.museSessionsDir?.();
    if (!insts.length || !root) return out;
    const byCwd = new Map<string, string>();
    for (const i of insts) for (const k of await cwdKeys(i.workingDirectory)) byCwd.set(k, i.name);
    const unlisted = (): void => { for (const i of insts) this.unread.add(i.name); };
    // Directories only, and never muse's own dot-entries (`.msp-view-v1/`, lock and marker files): a plain file there is no
    // session, and listing through it would fail every pass (Fable #2606).
    const list = async (dir: string): Promise<string[]> => {
      try { return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name); }
      catch (err) { if (!gone(err)) unlisted(); return []; }
    };
    const live = new Set<string>();
    for (const y of await list(root)) for (const m of await list(join(root, y))) for (const d of await list(join(root, y, m))) {
      for (const id of await list(join(root, y, m, d))) {
        const dir = join(root, y, m, d, id), main = join(dir, "session.jsonl");
        const files = [main, ...(await list(join(dir, "subagent"))).map((s) => join(dir, "subagent", s, "session.jsonl"))];
        const stats: Array<{ path: string; ino: number; size: number }> = [];
        for (const path of files) {
          try { const st = await stat(path); if (st.isFile() && st.mtimeMs >= cutoff) stats.push({ path, ino: st.ino, size: st.size }); }
          catch (err) { if (!gone(err)) unlisted(); }
        }
        if (!stats.length) continue;
        live.add(main);
        let st;
        try { st = await stat(main); } catch (err) { if (!gone(err)) unlisted(); continue; }
        let meta = this.museWorkspace.get(main);
        if (!meta || meta.ino !== st.ino || meta.ws === null) {
          const head = await museHead(main);
          if (head === "unreadable") { unlisted(); continue; }
          meta = { ino: st.ino, ws: head };
          this.museWorkspace.set(main, meta);
        }
        const name = meta.ws ? byCwd.get(resolve(meta.ws)) : undefined;
        if (name) out.set(name, [...(out.get(name) ?? []), ...stats]);
      }
    }
    for (const p of this.museWorkspace.keys()) if (!live.has(p)) this.museWorkspace.delete(p);
    return out;
  }

  /** Recent Codex rollouts, with their ancestors first even when those ancestors have old mtimes. */
  private async codexFilesByInstance(insts: CacheInstance[], cutoff: number): Promise<Map<string, RolloutFile[]>> {
    const out = new Map<string, RolloutFile[]>();
    const codexInsts = insts.filter(i => kindOf(i.backend) === "codex");
    if (!codexInsts.length) return out;
    const byCwd = new Map<string, string>();
    for (const i of codexInsts) for (const k of await cwdKeys(i.workingDirectory)) byCwd.set(k, i.name);
    if (!this.meta) {
      this.meta = dict();
      try {
        for (const [p, v] of Object.entries(JSON.parse(await readFile(this.o.metaPath, "utf8")) as Record<string, unknown>)) {
          const e = v as Partial<RolloutMetadata> | null;
          if (e && typeof e.ino === "number" && (typeof e.cwd === "string" || e.cwd === null)) this.meta[p] = {
            ino: e.ino, cwd: e.cwd,
            ...(typeof e.id === "string" || e.id === null ? { id: e.id } : {}),
            ...(typeof e.parent === "string" || e.parent === null ? { parent: e.parent } : {}),
          };
        }
      } catch { /* none yet */ }
    }
    const rollouts = new Map<string, { path: string; mtimeMs: number; archived: boolean }>();
    let complete = true;
    const unlisted = (): void => { complete = false; for (const i of codexInsts) this.unread.add(i.name); };
    const root = this.o.codexSessionsDir();
    for (const dir of new Set([root, join(dirname(root), "archived_sessions")])) {
      try {
        for (const r of this.o.listRollouts(dir)) if (!rollouts.has(r.path)) rollouts.set(r.path, { ...r, archived: dir !== root });
        if ((this.o.rolloutsUnreadable?.(dir) ?? 0) > 0) unlisted();
      } catch (err) { if (!gone(err)) unlisted(); }
    }
    const live = new Set(rollouts.keys());
    const inventory = new Map<string, RolloutFile & { meta: RolloutMetadata; recent: boolean; archived: boolean }>();
    const sessions = new Map<string, string>();
    // Codex filenames carry the session ID. Cached header IDs support older/custom names. Only recent files and
    // ancestors they reference are stat'ed/read here; the shared listing already maintains the historical inventory.
    for (const r of rollouts.values()) {
      const id = rolloutSessionId(r.path);
      sessions.set(id, r.path);
      if (this.meta[r.path]?.id) sessions.set(this.meta[r.path]!.id!, r.path);
    }
    const load = async (path: string): Promise<(RolloutFile & { meta: RolloutMetadata; recent: boolean; archived: boolean }) | undefined> => {
      const existing = inventory.get(path);
      if (existing) return existing;
      const r = rollouts.get(path);
      if (!r) return;
      let st;
      try { st = await stat(path); } catch (err) { if (!gone(err)) unlisted(); return; }
      let m = this.meta![path];
      if (!m || m.ino !== st.ino || m.id === undefined || m.parent === undefined) {
        const read = await rolloutMeta(path);
        if (read === "unreadable") { unlisted(); delete this.meta![path]; return; }
        if (read) { m = this.meta![path] = read; this.metaDirty = true; } else { delete this.meta![path]; return; }
      }
      if (m.ino !== st.ino) return;
      const f = { path, ino: st.ino, size: st.size, meta: m, recent: r.mtimeMs >= cutoff, archived: r.archived };
      inventory.set(path, f);
      if (m.id) sessions.set(m.id, path);
      return f;
    };
    for (const r of rollouts.values()) if (r.mtimeMs >= cutoff) await load(r.path);
    for (const inst of codexInsts) {
      const selected = new Map<string, RolloutFile>();
      const visiting = new Set<string>();
      const visit = async (path: string): Promise<boolean> => {
        if (selected.has(path)) return true;
        if (visiting.has(path)) { this.unread.add(inst.name); return false; }
        const f = await load(path);
        if (!f) { this.unread.add(inst.name); return false; }
        visiting.add(path);
        let parentPath = f.meta.parent ? sessions.get(f.meta.parent) : undefined;
        if (parentPath && (await load(parentPath))?.meta.id !== f.meta.parent) parentPath = undefined;
        let orphaned: true | undefined;
        if (f.meta.parent) {
          if (parentPath) {
            if (!await visit(parentPath)) { visiting.delete(path); return false; }
          } else if (complete) orphaned = true;
          else { visiting.delete(path); this.unread.add(inst.name); return false; }
        }
        visiting.delete(path);
        const owner = f.meta.cwd ? byCwd.get(resolve(f.meta.cwd)) : undefined;
        selected.set(path, { path, ino: f.ino, size: f.size, ...(f.meta.id ? { sessionId: f.meta.id } : {}), ...(parentPath ? { parentPath } : {}), ...(orphaned ? { orphaned, missingParent: f.meta.parent! } : {}), ...(owner !== inst.name || (f.archived && !f.recent) ? { identityOnly: true } : {}) });
        return true;
      };
      for (const f of [...inventory.values()]) if (f.recent && f.meta.cwd && byCwd.get(resolve(f.meta.cwd)) === inst.name) await visit(f.path);
      out.set(inst.name, [...selected.values()]);
    }
    for (const p of Object.keys(this.meta)) if (!live.has(p)) { delete this.meta[p]; this.metaDirty = true; }
    return out;
  }

  /** Write what changed; whatever fails to write stays dirty and is written by a later pass. */
  private async save(insts: CacheInstance[]): Promise<void> {
    const byName = new Map(insts.map((i) => [i.name, i]));
    for (const name of [...this.dirty]) {
      const inst = byName.get(name), l = this.ledgers.get(name);
      if (!inst || !l) { this.dirty.delete(name); continue; }
      if (await writeAtomic(inst.ledgerPath, JSON.stringify(l))) this.dirty.delete(name);
    }
    if (this.metaDirty && this.meta && await writeAtomic(this.o.metaPath, JSON.stringify(this.meta))) this.metaDirty = false;
  }

  /** Ledger changes so far: a catch-up pass that read new lines (or dropped a file). */
  private changes = 0;
  private readonly memo = new Map<CacheWindow, { at: number; changes: number; report: Promise<CacheReport> }>();
  /**
   * #2001: the report as last worked out, for get_cache_report — the same as report(), reused for up to a minute and
   * until a catch-up reads something new, so agents asking in turn do not each redo it (or start another catch-up).
   * Never reads a transcript itself.
   */
  published(window: CacheWindow, maxAgeMs = 60_000): Promise<CacheReport> {
    const m = this.memo.get(window), now = (this.o.monotonic ?? (() => performance.now()))();
    if (m && m.changes === this.changes && now - m.at < maxAgeMs) return m.report;
    const report = this.report(window);
    this.memo.set(window, { at: now, changes: this.changes, report });
    report.catch(() => this.memo.delete(window));
    return report;
  }

  /**
   * #2122: what the usage report reads — each instance's ledger and rollup as they are now, or why it has none. Never
   * reads a transcript (a catch-up is started, not waited for).
   */
  async usageData(hours?: UsageHourRange): Promise<{ scanning: CacheReport["scanning"]; instances: Array<{ inst: CacheInstance; status: InstanceReport["status"]; with?: string[]; ledger: Ledger; days: UsageDays }> }> {
    this.start();
    void this.kick();
    const insts = this.o.instances();
    const shared = await this.shared(insts);
    const out: Array<{ inst: CacheInstance; status: InstanceReport["status"]; with?: string[]; ledger: Ledger; days: UsageDays }> = [];
    for (const inst of insts) {
      await this.ledgerFor(inst);
      await this.rollupFor(inst);
      // One instance's ledger and rollup copied together, with no await between: a pass folds an hour into a new rollup
      // and prunes it from the ledger later, so both copies hold it (the report counts it once, by the checkpoint) or
      // one does — never neither. Copies, so a pass that runs while the next instance is loaded changes nothing here.
      const live = this.ledgers.get(inst.name)!;
      const rollup = this.rollups.get(inst.name)!;
      const ledger = emptyLedger();
      if (live.writesSeen) ledger.writesSeen = true;
      let days: UsageDays;
      if (hours) {
        // Hour reports use the checkpoint but never the daily rows. Keep only the requested whole hours in the snapshot.
        const hourMs = 3_600_000;
        const first = Math.floor(hours.fromMs / hourMs) * hourMs;
        for (const [key, hour] of Object.entries(live.hours)) {
          const h = Number(key);
          if (h >= first && h < hours.toMs && h > rollup.checkpoint) ledger.hours[key] = structuredClone(hour);
        }
        days = { ...emptyDays(), checkpoint: rollup.checkpoint };
      } else {
        ledger.hours = structuredClone(live.hours);
        days = structuredClone(rollup);
      }
      // `status` is about collecting now; what it measured before (another backend, a directory it did not share yet)
      // is in `ledger` and `days` either way.
      const kind = kindOf(inst.backend), others = shared.get(inst.name);
      if (!kind || !this.reads(kind)) out.push({ inst, status: inst.backend.startsWith("kiro") ? "credit_billed" : "unsupported", ledger, days });
      else if (others) out.push({ inst, status: "shared", with: others, ledger, days });
      else out.push({ inst, status: "ok", ledger, days });
    }
    return { scanning: this.scanning(), instances: out };
  }

  /**
   * #2661: every instance's Office level (office-levels.ts), from its ledger, rollup and lifetime file as they are now —
   * read in place, one instance at a time with no await between its reads (as usageData copies them), never copied or changed.
   * Never reads a transcript (a catch-up is started, not waited for).
   */
  async officeLevels(now: number): Promise<Record<string, OfficeLevel>> {
    this.start();
    void this.kick();
    const out: Record<string, OfficeLevel> = Object.create(null) as Record<string, OfficeLevel>;
    for (const inst of this.o.instances()) {
      await this.ledgerFor(inst);
      await this.rollupFor(inst);
      await this.lifetimeFor(inst);
      const one = officeLevels({ now, zone: this.zone(), instances: [{ name: inst.name, ledger: this.ledgers.get(inst.name)!, days: this.rollups.get(inst.name)!, life: this.lifetimes.get(inst.name)! }] });
      out[inst.name] = one[inst.name]!;
    }
    return out;
  }

  /** The analysis for a window, from the ledgers as they are now (a catch-up is started, not waited for). */
  async report(window: CacheWindow): Promise<CacheReport> {
    this.start();
    void this.kick();
    const to = this.now(), from = to - WINDOWS[window];
    const instances: InstanceReport[] = [];
    const fleet = { expiryCost: 0, saving: 0, recommended: 0, analysed: 0, priced: true, switchTo1h: 0 };
    const insts = this.o.instances();
    const shared = await this.shared(insts);
    for (const inst of insts) {
      const kind = kindOf(inst.backend);
      // Kiro is in the usage report (estimated), not in the cache analysis: it records no cache use to analyse.
      if (!analysed(kind)) { instances.push({ name: inst.name, backend: inst.backend, status: inst.backend.startsWith("kiro") ? "credit_billed" : "unsupported" }); continue; }
      const others = shared.get(inst.name);
      if (others) { instances.push({ name: inst.name, backend: inst.backend, status: "shared", with: others }); continue; }
      const ledger = await this.ledgerFor(inst);
      const analysis = analyzeLedger(ledger, { backend: kind, from, to });
      if (!analysis.requests && !analysis.sim.tailPings) { instances.push({ name: inst.name, backend: inst.backend, status: "no_data" }); continue; }
      instances.push({ name: inst.name, backend: inst.backend, status: "ok", analysis });
      fleet.analysed++;
      if (analysis.recommendation.reason === "switch_to_1h") fleet.switchTo1h++;
      if (!analysis.priced) { fleet.priced = false; continue; }
      fleet.expiryCost += analysis.sim.expiryCost;
      if (analysis.recommendation.on) { fleet.recommended++; fleet.saving += analysis.sim.net; }
    }
    return { window, from, to, pricesChecked: PRICES_CHECKED, priceSources: PRICE_SOURCES, scanning: this.scanning(), fleet, instances };
  }
}

/** A working directory as configured and as the filesystem resolves it (a rollout records either). */
async function cwdKeys(dir: string): Promise<string[]> {
  const keys = [resolve(dir)];
  try { const real = await realpath(dir); if (real !== keys[0]) keys.push(real); } catch { /* missing: as configured */ }
  return keys;
}

/**
 * A rollout's session_meta, read with one bounded read through the descriptor whose inode it records. Null while the
 * first line is not complete yet, or the file is gone (the next pass reads it again); `cwd: null` for a complete first
 * line that is not a session_meta; "unreadable" when it is there and could not be read (EACCES, EIO… — #2122: not a
 * real absence).
 */
export async function rolloutMeta(path: string): Promise<RolloutMetadata | null | "unreadable"> {
  let fh;
  try {
    fh = await open(path, "r");
    const ino = (await fh.stat()).ino;
    const buf = Buffer.alloc(META_MAX_BYTES);
    const { bytesRead } = await fh.read(buf, 0, META_MAX_BYTES, 0);
    const nl = buf.subarray(0, bytesRead).indexOf(10);
    if (nl === -1) return bytesRead >= META_MAX_BYTES ? { ino, cwd: null, id: null, parent: null } : null;
    try {
      const d = JSON.parse(buf.toString("utf8", 0, nl)) as { type?: unknown; payload?: { cwd?: unknown; id?: unknown; forked_from_id?: unknown } };
      const p = d.type === "session_meta" ? d.payload : undefined;
      return { ino, cwd: typeof p?.cwd === "string" ? p.cwd : null, id: typeof p?.id === "string" ? p.id : null, parent: typeof p?.forked_from_id === "string" ? p.forked_from_id : null };
    } catch { return { ino, cwd: null, id: null, parent: null }; }
  } catch (err) {
    return gone(err) ? null : "unreadable";
  } finally {
    await fh?.close().catch(() => {});
  }
}

/**
 * #2122 §10 step 4: the workspace a Muse session's first lines name (`payload.record.workspace_root`, in its
 * `runtime.session.metadata` record), read with one bounded read; null: none there (yet); "unreadable": there and not
 * readable.
 */
export async function museHead(path: string): Promise<string | null | "unreadable"> {
  let fh;
  try {
    fh = await open(path, "r");
    const buf = Buffer.alloc(META_MAX_BYTES);
    const { bytesRead } = await fh.read(buf, 0, META_MAX_BYTES, 0);
    for (const line of buf.toString("utf8", 0, bytesRead).split("\n")) {
      if (line.indexOf("workspace_root") === -1) continue;
      try {
        const ws = (JSON.parse(line) as { payload?: { record?: { workspace_root?: unknown } } }).payload?.record?.workspace_root;
        if (typeof ws === "string" && ws) return ws;
      } catch { /* the last, cut line */ }
    }
    return null;
  } catch (err) {
    return gone(err) ? null : "unreadable";
  } finally {
    await fh?.close().catch(() => {});
  }
}

async function writeAtomic(path: string, text: string): Promise<boolean> {
  const tmp = `${path}.${process.pid}.tmp`;
  try { await mkdir(dirname(path), { recursive: true, mode: 0o700 }); await writeFile(tmp, text); await rename(tmp, path); return true; } catch { return false; }
}
