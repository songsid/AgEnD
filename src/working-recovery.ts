import { createHash } from "node:crypto";
import type Database from "better-sqlite3";
import { authoritativeIdleStop, hasInterruptedExecution, type WorkingStateSnapshot } from "./working-state-journal.js";
import type { MemoryPressureSnapshot } from "./memory-pressure.js";
import { isPlainId } from "./turn-resume.js";

export const WORKING_RECOVERY_KIND = "working_recovery";
export const RECOVERY_STABLE_MS = 120_000;
export const RECOVERY_NORMAL_MS = 30_000;
export const RECOVERY_PACE_MS = 5_000;
const UNCERTAIN_RELEASED = "uncertain_worked_since";
const STOPPED_BY_PERSON = "stopped_by_person";
export type RecoveryCause = "manual_restart" | "update" | "unknown_interruption";
export type RecoveryOutcome = "deferred" | "excluded" | "admitted";
export interface RecoveryEpisode {
  instance: string; key: string; group: string; snapshot: WorkingStateSnapshot;
  outcome: RecoveryOutcome; reason: string; deliveryId: string | null;
}
export interface RecoveryLive {
  owner: string;
  configuration: string;
  sessionId: string | null;
  idle: boolean;
  paused: boolean;
  stopped: boolean;
  legacyPending: boolean;
  legacyCovered: boolean;
  nativeWork: boolean;
  freshChoice?: boolean;
  crashLoopFresh?: boolean;
  cancelled: boolean;
  background: boolean | null;
  /**
   * M-5325: which conversation this launch really continued, for a CLI that names no session: this agent's "own", the
   * latest one in its "folder", or a "fresh" one. Absent or null: AgEnD has no proof.
   */
  conversation?: LaunchConversation | null;
  /** Another agent runs the same CLI in the same folder, so "the latest one in the folder" may be that agent's. */
  sharedFolder?: boolean;
  /** The agent is still held to a Hub, guest or restricted-room request; null: that could not be read. */
  restricted?: boolean | null;
  /** M-5443: something was typed into this launch, by anyone, or it went on by itself: it has read what its CLI left for it. */
  inputSinceLaunch?: boolean;
  /** How long this launch has been up (absent: only the fleet's own stability counts). */
  settledForMs?: number;
}
export type LaunchConversation = "own" | "folder" | "fresh";
export interface RecoveryCard { uuid: string; version: number; assignee: string | null; status: string }
/** What the agent was on when it was cut off, by id only: never a request's text, a person's name or a chat. */
export interface RecoveryWork { request: string | null; tasks: string[]; owed: string[] }
export type RecoveryVerdict = { outcome: "deferred" | "excluded"; reason: string } | { outcome: "ready"; work: RecoveryWork; advisory: boolean };
const taskMetadataOnly = (snapshot: WorkingStateSnapshot) => !hasInterruptedExecution(snapshot) && !snapshot.observation.turn;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function buildWorkingRecoveryPrompt(work: RecoveryWork, cause: RecoveryCause, advisory: boolean): string {
  const owed = work.owed.filter(isPlainId).map(id => `"${id}"`), unnamed = work.owed.length - owed.length;
  const on = [work.request ? (isPlainId(work.request) ? `request "${work.request}"` : "a request") : "",
    work.tasks.length ? `task cards ${work.tasks.join(", ")}` : "",
    owed.length ? `replies you owe ${owed.join(", ")}${unnamed ? ` and ${unnamed} more` : ""}`
      : unnamed ? `${unnamed} ${unnamed === 1 ? "reply" : "replies"} you owe` : ""].filter(Boolean).join("; ");
  return "[system:working-recovery] You were interrupted while you were working"
    + (cause === "update" ? " (AgEnD was being updated)" : cause === "manual_restart" ? " (AgEnD was being restarted)" : "") + ". "
    + (on ? `You were on: ${on}. ` : "AgEnD has no request or card on record for it: check what you were doing. ")
    + "First check what is already done: running jobs, processes, files, worktrees, messages you sent, and each card as it is now. "
    + (advisory ? "AgEnD can't tell whether your background jobs are still running. " : "")
    + "Then continue only what is unfinished and still yours. Never repeat a command, or send a message or a delegation again, without checking first. "
    + "If you don't have this context, look it up or ask. If someone is waiting for your answer, send it the usual way (the reply tool for a person). "
    + "If nothing is left to do, do nothing. AgEnD sends this once.";
}

/** Work identity, not boot identity: another failed boot must not create another prompt. */
export function recoveryKey(instance: string, snapshot: WorkingStateSnapshot): string {
  return digest([instance, snapshot.observation.configuration, snapshot.observation.sessionId,
    snapshot.observation.turn, snapshot.observation.recoveryDeliveryId ?? null,
    [...snapshot.references].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    // M-5325: an agent whose CLI names no session, with no turn or card, is told apart by the last request it took up.
    // Left out where an older build recorded none, so an episode it already decided keeps its key and its receipt.
    ...(snapshot.observation.lastInputId ? [snapshot.observation.lastInputId] : [])]);
}
/** What one cancel covers: that session's current request, not everything the session does later. */
const cancelScope = (o: WorkingStateSnapshot["observation"]): string | null =>
  o.lastInputId ? digest([o.sessionId, o.lastInputId]) : o.sessionId;

/**
 * May this launch be told about what an earlier one was on? Only an agent that still runs, is held to no outside request,
 * and goes on with the same conversation. Null: it may.
 */
export function launchRefusal(previous: { configuration: string; sessionId: string | null }, live: RecoveryLive):
  { outcome: "deferred" | "excluded"; reason: string } | null {
  const excluded = (reason: string) => ({ outcome: "excluded" as const, reason }), deferred = (reason: string) => ({ outcome: "deferred" as const, reason });
  if (live.stopped) return excluded("session_oom_stopped");
  if (live.cancelled) return excluded("cancelled");
  if (live.restricted === null) return deferred("origin_unreadable");
  if (live.restricted) return excluded("restricted_request");
  if (previous.configuration !== live.configuration) return excluded("configuration_changed");
  if (live.freshChoice) return excluded("fresh_session_choice");
  if (live.crashLoopFresh) return null;
  if (previous.sessionId && live.sessionId) return previous.sessionId !== live.sessionId ? excluded("session_changed") : null;
  // Claude names its session only once it works again, and other CLIs never do: what the launch did is the proof.
  if (!live.conversation) return deferred("session_unknown");
  if (live.conversation === "fresh") return excluded("fresh_conversation");
  if (live.conversation === "folder" && live.sharedFolder !== false) return excluded("shared_folder");
  return null;
}

/**
 * M-5325 (#2473 stage 4): the one place that decides whether a cut-off agent is told to continue, whatever CLI it runs.
 * #1209's own continuation, the fleet's restart notice and a prompt already sent leave a receipt (settleElsewhere), so
 * none of them is ever followed by a second one.
 */
export function decideWorkingRecovery(episode: RecoveryEpisode, live: RecoveryLive | null, enabled: boolean,
  card: (id: string) => RecoveryCard | undefined | null,
  owedOpen: (instance: string, correlationId: string) => boolean = () => true): RecoveryVerdict {
  const excluded = (reason: string) => ({ outcome: "excluded" as const, reason }), deferred = (reason: string) => ({ outcome: "deferred" as const, reason });
  if (!hasInterruptedExecution(episode.snapshot)) return excluded("not_working_at_interruption");
  if (!enabled) return deferred("opted_out");
  const snapshot = episode.snapshot, previous = snapshot.observation;
  // A Hub question or a guest's request must never go on with the agent's normal rights: a restart loses the limits that
  // were in memory. Not knowing counts as restricted.
  // M-5442: no origin at all is what an older build leaves, once, on the first start after an update from it.
  if (previous.workOrigin !== "open") return excluded(previous.workOrigin === "restricted" ? "restricted_request"
    : previous.workOrigin === undefined ? "origin_not_recorded" : "origin_unknown");
  if (!live) return deferred("not_running");
  const launch = launchRefusal(previous, live);
  if (launch) return launch;
  if (live.legacyPending) return deferred("legacy_pending");
  if (live.legacyCovered) return excluded("legacy_owned");
  let had = previous.turn ? 1 : 0;
  const turnIds = [previous.turn?.correlationId, previous.turn?.messageId, previous.turn?.deliveryId].filter((id): id is string => !!id);
  const work: RecoveryWork = { request: turnIds.find(isPlainId) ?? turnIds[0] ?? null, tasks: [], owed: [] };
  for (const ref of snapshot.references) {
    if (ref.kind !== "task") {
      if (ref.kind !== "owed") continue; // waiting on another agent never authorizes a resend
      had++;
      if (owedOpen(episode.instance, ref.correlationId)) work.owed.push(ref.correlationId);
      continue;
    }
    if (ref.status === "claimed") had++;
    const current = card(ref.id);
    if (current === null) return deferred("task_store_unavailable");
    if (current && current.assignee === episode.instance && current.status === "claimed") work.tasks.push(ref.id);
  }
  if (live.crashLoopFresh ? !work.tasks.length : had > 0 && !previous.turn && !work.tasks.length && !work.owed.length) return excluded("no_unfinished_task");
  if (live.nativeWork) return excluded("native_reengaged");
  if ((live.settledForMs ?? RECOVERY_STABLE_MS) < RECOVERY_STABLE_MS) return deferred("awaiting_stability");
  if (live.paused || !live.idle) return deferred("not_idle");
  if (live.background === true) return deferred("background_running");
  return { outcome: "ready", work, advisory: live.background === null };
}

const admissionReason = (advisory: boolean): string => advisory ? "advisory_background_unknown" : "outbox_owned";

/** Authoritative recovery state on the SAME SQLite connection as the outbox. */
export class WorkingRecoveryStore {
  constructor(private readonly db: Database.Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS working_recovery_episodes (
      instance_name TEXT PRIMARY KEY, episode_key TEXT NOT NULL, episode_group TEXT NOT NULL,
      snapshot_json TEXT NOT NULL CHECK(length(CAST(snapshot_json AS BLOB))<=8192),
      outcome TEXT NOT NULL, reason TEXT NOT NULL, delivery_id TEXT
    );
    CREATE TABLE IF NOT EXISTS working_recovery_receipts (episode_key TEXT PRIMARY KEY, outcome TEXT NOT NULL, reason TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS working_recovery_run (singleton INTEGER PRIMARY KEY CHECK(singleton=1),
      boot_id TEXT NOT NULL, pid INTEGER NOT NULL, started_at INTEGER NOT NULL, requested_cause TEXT);
    CREATE TABLE IF NOT EXISTS working_recovery_cancellations (instance_name TEXT PRIMARY KEY, configuration TEXT NOT NULL, session_id TEXT);`);
  }
  beginRun(bootId: string, pid: number, now: number): RecoveryCause {
    return this.db.transaction(() => {
      const previous = this.db.prepare("SELECT boot_id,requested_cause FROM working_recovery_run WHERE singleton=1").get() as
        { boot_id: string; requested_cause: string | null } | undefined;
      if (previous?.boot_id === bootId) return "unknown_interruption";
      this.db.prepare("INSERT OR REPLACE INTO working_recovery_run VALUES(1,?,?,?,NULL)").run(bootId, pid, now);
      return previous?.requested_cause === "manual_restart" || previous?.requested_cause === "update" ? previous.requested_cause : "unknown_interruption";
    })();
  }
  requested(bootId: string, cause: "manual_restart" | "update"): void {
    this.db.prepare("UPDATE working_recovery_run SET requested_cause=? WHERE singleton=1 AND boot_id=?").run(cause, bootId);
  }
  clearRequested(bootId: string): void {
    this.db.prepare("UPDATE working_recovery_run SET requested_cause=NULL WHERE singleton=1 AND boot_id=?").run(bootId);
  }
  cancel(instance: string, observation: WorkingStateSnapshot["observation"]): void {
    this.db.prepare("INSERT OR REPLACE INTO working_recovery_cancellations VALUES(?,?,?)").run(instance, observation.configuration, cancelScope(observation));
  }
  cancelled(instance: string, snapshot: WorkingStateSnapshot): boolean {
    const row = this.db.prepare("SELECT configuration,session_id FROM working_recovery_cancellations WHERE instance_name=?").get(instance) as
      { configuration: string; session_id: string | null } | undefined;
    return !!row && row.configuration === snapshot.observation.configuration && (row.session_id === cancelScope(snapshot.observation)
      // Written by an older build, which kept the session alone.
      || row.session_id !== null && row.session_id === snapshot.observation.sessionId);
  }
  discover(instance: string, snapshot: WorkingStateSnapshot, group = snapshot.managerBootId): void {
    if (!hasInterruptedExecution(snapshot)) {
      if (authoritativeIdleStop(snapshot)) {
        this.db.transaction(() => {
          const current = this.get(instance);
          if (!current || current.outcome === "admitted") return;
          this.db.prepare("DELETE FROM working_recovery_episodes WHERE instance_name=? AND episode_key=?").run(instance, current.key);
          this.db.prepare("DELETE FROM working_recovery_receipts WHERE episode_key=? AND outcome='excluded'").run(current.key);
        })();
      }
      return;
    }
    const key = recoveryKey(instance, snapshot);
    this.db.transaction(() => {
      let current = this.get(instance);
      // Pre-fix task-only idle rows never proved an interruption. Remove only
      // their no-input decisions; admitted/uncertain deliveries keep their fence.
      if (current && current.outcome !== "admitted" && taskMetadataOnly(current.snapshot)) {
        this.db.prepare("DELETE FROM working_recovery_episodes WHERE instance_name=? AND episode_key=?").run(instance, current.key);
        this.db.prepare("DELETE FROM working_recovery_receipts WHERE episode_key=? AND outcome='excluded'").run(current.key);
        current = null;
      }
      const receipt = this.db.prepare("SELECT outcome,reason FROM working_recovery_receipts WHERE episode_key=?").get(key) as { outcome: string; reason: string } | undefined;
      if (current?.key === key) {
        // Same durable work, new fleet-start interval: keep the episode/receipt
        // and record the interval it now belongs to.
        if (current.outcome === "deferred" && current.group !== group) {
          this.db.prepare("UPDATE working_recovery_episodes SET episode_group=? WHERE instance_name=? AND episode_key=?")
            .run(group, instance, key);
        }
        // Decided already, and cut off again on the same work: this record is spent too, and must not keep the next
        // interruption from being recorded. It is another run's copy, so it is matched on itself, not on the episode's.
        if (current.outcome !== "deferred") this.clearPrior({ instance, snapshot });
        return;
      }
      // An admitted/uncertain delivery is owned by the outbox, never replaced by a new candidate.
      if (current?.outcome === "admitted" && current.deliveryId) {
        const delivery = this.db.prepare("SELECT state FROM deliveries WHERE delivery_id=?").get(current.deliveryId) as { state: string } | undefined;
        if (!delivery || !["delivered", "failed", "cancelled"].includes(delivery.state)
          && !(delivery.state === "uncertain" && current.reason === UNCERTAIN_RELEASED)) return;
      }
      this.db.prepare(`INSERT OR REPLACE INTO working_recovery_episodes VALUES(?,?,?,?,?,?,NULL)`)
        .run(instance, key, group, JSON.stringify(snapshot), receipt?.outcome ?? "deferred", receipt?.reason ?? "awaiting_stability");
      // Already decided under this key: the snapshot is spent, and must not keep the next interruption from being recorded.
      if (receipt) this.clearPrior({ instance, snapshot });
    })();
  }
  /**
   * M-5325: what this agent was cut off on: the snapshot kept for it, else one another launch than `bootId` left as the
   * current one, and the episode still open. Whoever tells the agent to go on, or settles it, looks here.
   */
  cutOff(instance: string, bootId: string): { open: RecoveryEpisode | null; cut: Array<{ key: string; snapshot: WorkingStateSnapshot }> } {
    const { prior, current } = this.snapshots(instance);
    const snapshot = prior ?? (current && current.observation.owner.bootId !== bootId ? current : null);
    const episode = this.get(instance), open = episode?.outcome === "deferred" ? episode : null;
    return { open, cut: [...(snapshot && hasInterruptedExecution(snapshot) ? [{ key: recoveryKey(instance, snapshot), snapshot }] : []),
      ...(open ? [{ key: open.key, snapshot: open.snapshot }] : [])] };
  }
  private snapshots(instance: string): { prior: WorkingStateSnapshot | null; current: WorkingStateSnapshot | null } {
    const row = this.db.prepare("SELECT current_json,prior_json FROM working_state_journal WHERE instance_name=?").get(instance) as
      { current_json: string; prior_json: string | null } | undefined;
    return { prior: row?.prior_json ? JSON.parse(row.prior_json) as WorkingStateSnapshot : null, current: row ? JSON.parse(row.current_json) as WorkingStateSnapshot : null };
  }
  /**
   * M-5325 (leader): a person stopped or paused this agent. That was no interruption, so what it was on gets its receipt
   * and is never followed by a prompt, whenever the agent starts again. Returns a prompt already queued for it.
   */
  stoppedByPerson(instance: string): string | null {
    return this.db.transaction(() => {
      const { prior, current } = this.snapshots(instance), episode = this.get(instance);
      const keys = new Set([prior, current].filter((s): s is WorkingStateSnapshot => !!s && hasInterruptedExecution(s)).map(s => recoveryKey(instance, s)));
      if (episode?.outcome === "deferred") keys.add(episode.key);
      for (const key of keys) this.db.prepare("INSERT OR IGNORE INTO working_recovery_receipts VALUES(?,'excluded',?)").run(key, STOPPED_BY_PERSON);
      this.db.prepare("UPDATE working_recovery_episodes SET outcome='excluded',reason=? WHERE instance_name=? AND outcome='deferred'").run(STOPPED_BY_PERSON, instance);
      if (prior) this.db.prepare("UPDATE working_state_journal SET prior_json=NULL WHERE instance_name=?").run(instance);
      return episode?.outcome === "admitted" ? episode.deliveryId : null;
    })();
  }
  /**
   * M-5325: something else told this agent to go on (#1209's continuation, the fleet's restart notice), or proved that it
   * needs no telling. The episode's receipt is written BEFORE that text is typed, so a fleet that dies in between never
   * sends a second one. "already": this interruption has its receipt; "none": nothing cut off is on record.
   */
  settleElsewhere(instance: string, bootId: string, reason: string): "settled" | "already" | "none" {
    return this.db.transaction(() => {
      const { open, cut } = this.cutOff(instance, bootId), keys = new Set(cut.map(c => c.key));
      if (!keys.size) return "none";
      let settled = false;
      for (const key of keys) {
        settled = this.db.prepare("INSERT OR IGNORE INTO working_recovery_receipts VALUES(?,'excluded',?)").run(key, reason).changes === 1 || settled;
      }
      if (open && settled) {
        this.db.prepare("UPDATE working_recovery_episodes SET outcome='excluded',reason=? WHERE instance_name=? AND episode_key=? AND outcome='deferred'")
          .run(reason, instance, open.key);
        this.clearPrior(open);
      }
      return settled ? "settled" : "already";
    })();
  }
  /**
   * A prompt that may or may not have arrived holds its episode, so a later interruption is not taken up. Once the agent
   * has worked and gone idle after the writer let go, that question is over: other work may form its own episode. The
   * receipt and the delivery stay, so the same work is still never prompted twice.
   */
  releaseUncertain(instance: string): boolean {
    return this.db.prepare(`UPDATE working_recovery_episodes SET reason=? WHERE instance_name=? AND outcome='admitted' AND reason<>?
      AND EXISTS (SELECT 1 FROM deliveries d WHERE d.delivery_id=working_recovery_episodes.delivery_id AND d.state='uncertain')`)
      .run(UNCERTAIN_RELEASED, instance, UNCERTAIN_RELEASED).changes === 1;
  }
  get(instance: string): RecoveryEpisode | null {
    const row = this.db.prepare("SELECT * FROM working_recovery_episodes WHERE instance_name=?").get(instance) as any;
    return row ? { instance: row.instance_name, key: row.episode_key, group: row.episode_group, snapshot: JSON.parse(row.snapshot_json),
      outcome: row.outcome, reason: row.reason, deliveryId: row.delivery_id } : null;
  }
  list(): RecoveryEpisode[] {
    return (this.db.prepare("SELECT instance_name FROM working_recovery_episodes ORDER BY instance_name").all() as Array<{ instance_name: string }>).map(r => this.get(r.instance_name)!);
  }
  private clearPrior(episode: Pick<RecoveryEpisode, "instance" | "snapshot">): void {
    this.db.prepare("UPDATE working_state_journal SET prior_json=NULL WHERE instance_name=? AND prior_json=?")
      .run(episode.instance, JSON.stringify(episode.snapshot));
  }
  decision(episode: RecoveryEpisode, outcome: "deferred" | "excluded", reason: string): void {
    const before = this.get(episode.instance);
    if (before?.key !== episode.key || before.outcome === "admitted"
      || before.outcome === outcome && before.reason === reason) return;
    this.db.transaction(() => {
      const current = this.get(episode.instance);
      if (current?.key !== episode.key || current.outcome === "admitted") return;
      if (reason === "not_working_at_interruption" && taskMetadataOnly(episode.snapshot)) {
        this.db.prepare("DELETE FROM working_recovery_episodes WHERE instance_name=? AND episode_key=?").run(episode.instance, episode.key);
        this.db.prepare("DELETE FROM working_recovery_receipts WHERE episode_key=? AND outcome='excluded'").run(episode.key);
        return; // An old idle card must not poison a later genuinely working interval with the same task version.
      }
      this.db.prepare("UPDATE working_recovery_episodes SET outcome=?,reason=? WHERE instance_name=? AND episode_key=?").run(outcome, reason, episode.instance, episode.key);
      if (outcome === "excluded") {
        this.db.prepare("INSERT OR IGNORE INTO working_recovery_receipts VALUES(?,?,?)").run(episode.key, outcome, reason);
        this.clearPrior(episode);
      }
    })();
  }
  /** The delivery admission and episode receipt commit together, or neither does. */
  admit(episode: RecoveryEpisode, insert: () => string, advisory = false): boolean {
    return this.db.transaction(() => {
      const current = this.get(episode.instance);
      if (current?.key !== episode.key || current.outcome !== "deferred") return false;
      if (this.db.prepare("SELECT 1 FROM working_recovery_receipts WHERE episode_key=?").get(episode.key)) return false;
      const deliveryId = insert();
      this.db.prepare("UPDATE working_recovery_episodes SET outcome='admitted',reason=?,delivery_id=? WHERE instance_name=? AND episode_key=?")
        .run(admissionReason(advisory), deliveryId, episode.instance, episode.key);
      this.db.prepare("INSERT INTO working_recovery_receipts VALUES(?,'admitted',?)")
        .run(episode.key, admissionReason(advisory));
      this.clearPrior(episode);
      return true;
    })();
  }
}

export interface WorkingRecoveryDependencies {
  store: WorkingRecoveryStore;
  now: () => number; // monotonic stability/pacing; durable timestamps are stored separately
  active: () => boolean;
  pressure: () => MemoryPressureSnapshot;
  storm: () => boolean;
  enabled: (instance: string) => boolean;
  live: (instance: string) => RecoveryLive | null;
  card: (id: string) => RecoveryCard | undefined | null;
  owedOpen?: (instance: string, correlationId: string) => boolean;
  laneFree: (instance: string) => boolean;
  admit: (episode: RecoveryEpisode, work: RecoveryWork, advisory: boolean) => boolean;
  log: (episode: RecoveryEpisode, outcome: string, reason: string, sessions: {
    previousSessionPresent: boolean; liveSessionPresent: boolean; sameSession: boolean | null;
  }) => void;
}

/** No spawn or native probes. Missing prerequisites leave the durable candidate deferred. */
export class WorkingRecoveryCoordinator {
  private readyAt: number | null = null;
  private normalAt: number | null = null;
  private lastAdmittedAt = Number.NEGATIVE_INFINITY;
  private lastDispatchedAt = Number.NEGATIVE_INFINITY;
  private dispatchOwner: { instance: string; key: string } | null = null;
  constructor(private readonly deps: WorkingRecoveryDependencies) {}
  ready(): void { this.readyAt = this.deps.now(); this.normalAt = null; }
  reset(): void { this.readyAt = null; this.normalAt = null; }
  stable(): boolean {
    const now = this.deps.now(), p = this.deps.pressure();
    if (!this.deps.active() || this.deps.storm() || p.level !== "normal" || p.sampledAt === null || p.recovering) {
      this.normalAt = null; return false;
    }
    this.normalAt ??= now;
    return this.readyAt !== null && now - this.readyAt >= RECOVERY_STABLE_MS && now - this.normalAt >= RECOVERY_NORMAL_MS;
  }
  verdict(episode: RecoveryEpisode, live = this.deps.live(episode.instance)): RecoveryVerdict {
    if (this.deps.store.cancelled(episode.instance, episode.snapshot)) return { outcome: "excluded", reason: "cancelled" };
    return decideWorkingRecovery(episode, live, this.deps.enabled(episode.instance), this.deps.card, this.deps.owedOpen);
  }
  tick(): void {
    if (!this.stable()) return;
    for (const row of this.deps.store.list()) {
      if (row.outcome !== "deferred") continue;
      const live = this.deps.live(row.instance);
      const verdict = this.verdict(row, live);
      const before = row.snapshot.observation.sessionId, after = live?.sessionId;
      const sessions = { previousSessionPresent: !!before, liveSessionPresent: !!after,
        sameSession: before && after ? before === after : null };
      if (verdict.outcome !== "ready") {
        this.deps.store.decision(row, verdict.outcome, verdict.reason);
        if (row.reason !== verdict.reason || row.outcome !== verdict.outcome) this.deps.log(row, verdict.outcome, verdict.reason, sessions);
        continue;
      }
      if (!this.deps.laneFree(row.instance) || this.deps.now() - this.lastAdmittedAt < RECOVERY_PACE_MS) continue;
      if (this.deps.admit(row, verdict.work, verdict.advisory)) {
        this.lastAdmittedAt = this.deps.now();
        this.deps.log(row, "admitted", admissionReason(verdict.advisory), sessions);
      }
    }
  }
  /** Called again by the local pane writer, including after every awaited prerequisite. */
  accepts(instance: string, key: string): boolean {
    if (!this.stable()) return false;
    const row = this.deps.store.get(instance);
    return !!row && row.key === key && row.outcome === "admitted" && this.verdict(row).outcome === "ready";
  }
  /** Recovered queued rows also pass this physical-write pace, independently of admission. */
  canDispatch(instance: string, key: string): boolean {
    return this.dispatchOwner === null && this.deps.now() - this.lastDispatchedAt >= RECOVERY_PACE_MS
      && this.accepts(instance, key);
  }
  reserveDispatch(instance: string, key: string): (() => void) | null {
    if (!this.canDispatch(instance, key)) return null;
    const owner = { instance, key };
    this.dispatchOwner = owner; this.lastDispatchedAt = this.deps.now();
    return () => { if (this.dispatchOwner === owner) this.dispatchOwner = null; };
  }
}
