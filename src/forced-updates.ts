import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CliId } from "./cli-registry.js";
import { atomicWriteFileSync } from "./atomic-write.js";
import { compareSemver } from "./update-check.js";
import { matchingRange, type ChannelRules } from "./forced-update-table.js";
import { t } from "./locale.js";

const WAIT = 6 * 60 * 60 * 1000;
type Failure = "busy" | "install" | "verify";
type Job = { product: "AgEnD" | "Codex"; to: string; minimum: string; reason: string; at: number };
type State = {
  wait?: { since: number; current: string };
  active?: Job;
  follow?: string;
  stopped?: Pick<Job, "product" | "minimum" | "at">;
  notices: { at: number; text: string; product: string }[];
};
export interface ForcedDeps {
  now(): number;
  enabled(): boolean;
  current(): string;
  idle(): boolean;
  paused(): boolean;
  version(cli: CliId): Promise<string | null>;
  audited(): string | null;
  update(version: string, at: number, allowed: () => boolean): Promise<Failure | null>;
  outcome(version: string, at: number): "pending" | "done" | "failed";
  codex(allowed: () => boolean): Promise<Failure | null>;
  notify(text: string): void;
  changed?(): void;
}

/** One fleet writer. Persist intent before dispatch. A crash cannot replay an
 * ambiguous install. Persisted state never supplies a version to an installer. */
export class ForcedUpdates {
  private readonly file: string;
  private state: State;
  private rules?: ChannelRules;
  private busy = false;
  constructor(dir: string, private readonly d: ForcedDeps) {
    this.file = join(dir, "forced-updates.json");
    try {
      this.state = JSON.parse(readFileSync(this.file, "utf8"));
      if (!Array.isArray(this.state.notices)) throw Error("Invalid update history");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      this.state = { notices: [] };
    }
  }

  get notices() { return this.state.notices; }
  get needsMetadata() { return !!this.state.wait && !this.rules; }
  get pending() { return !!(this.state.wait || this.state.active || this.state.follow); }
  private save(state = this.state) { atomicWriteFileSync(this.file, JSON.stringify(state), { mode: 0o600 }); }

  private report(job: Job, result?: Failure | null) {
    const { product, to, at, reason } = job;
    const line = result ? t("compat.failed", product, t(`compat.${result}`))
      : t(result === null ? "compat.done" : "compat.start", product, to);
    const text = reason + " " + line;
    const s = this.state;
    s.notices = [{ at, product, text }, ...s.notices.filter(n => n.at !== at || n.product !== product)].slice(0, 2);
    if (result === undefined) s.active = job;
    else {
      delete s.active;
      if (result) s.stopped = { product, minimum: job.minimum, at };
      else if (product === "AgEnD") s.follow = to;
    }
    this.save();
    this.d.notify(text);
  }

  /** Called only after a confirmed off-to-on settings write, or after a
   * fresh installed version proves the failed rule has been satisfied. */
  clearFailure() {
    const failure = this.state.stopped;
    if (!failure) return;
    const next = { ...this.state, notices: this.state.notices.filter(n =>
      n.product !== failure.product || n.at !== failure.at) };
    delete next.stopped;
    this.save(next);
    this.state = next;
    this.d.changed?.();
  }

  verifiedInstall(product: Job["product"], installed: string | null) {
    const failure = this.state.stopped;
    if (failure?.product === product && installed && failure.minimum
        && (compareSemver(installed, failure.minimum) ?? -1) >= 0) this.clearFailure();
  }

  check(rules?: ChannelRules) {
    // A concurrent check returning the identical document doesn't revoke a
    // launch in preparation. A changed or withdrawn policy does.
    const next = this.d.enabled() ? rules : undefined;
    if (JSON.stringify(this.rules) !== JSON.stringify(next)) this.rules = next;
    if (!this.rules && this.state.wait) { delete this.state.wait; this.save(); }
    return this.tick();
  }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try { await this.run(); }
    finally { this.busy = false; }
  }

  private async run() {
    const d = this.d, s = this.state, rules = this.rules;
    if (s.active) {
      // A Codex process callback belongs to its original daemon only.
      const job = s.active;
      const outcome = job.product === "AgEnD" ? d.outcome(job.to, job.at) : "failed";
      if (outcome === "pending") return;
      this.report(job, outcome === "done" && d.current() === job.to ? null : "install");
    }
    if (!d.enabled()) {
      this.rules = undefined;
      if (s.wait || s.follow) { delete s.wait; delete s.follow; this.save(); }
      return;
    }
    if (s.stopped) {
      // Neither a new tag nor an unrelated upgrade absolves the old failure.
      const failure = s.stopped;
      const installed = failure.product === "AgEnD" ? d.current() : await d.version("codex");
      if (this.state === s && d.enabled()) this.verifiedInstall(failure.product, installed);
      return;
    }
    // A pause window is an explicit scheduling constraint. The six hours
    // bound only the wait for idle, never an installer lock or a pin.
    if (d.paused() && s.follow) return;
    const current = d.current();
    const allowed = () => d.enabled() && !d.paused() && d.current() === current && rules === this.rules;
    if (s.follow && s.follow !== current) { delete s.follow; this.save(); }
    const follow = s.follow === current;
    if (!follow && !rules) return;
    if (!follow && rules) {
      if (s.wait && s.wait.current === current && (d.paused() || (!d.idle() && d.now() - s.wait.since < WAIT))) return;
      const claude = rules.table.claudeSerious.length ? await d.version("claude-code") : null;
      if (!d.enabled() || d.current() !== current || rules !== this.rules) return;
      const impact = matchingRange(rules.table.claudeSerious, claude);
      if (impact && compareSemver(current, impact.minAgend) === -1
          && (compareSemver(rules.version, impact.minAgend) ?? -1) >= 0) {
        if (!s.wait || s.wait.current !== current) { s.wait = { current, since: d.now() }; this.save(); }
        if (d.paused() || (!d.idle() && d.now() - s.wait.since < WAIT)) return;
        delete s.wait;
        const job: Job = { product: "AgEnD", at: d.now(), to: rules.version, minimum: impact.minAgend, reason: t("compat.claude", claude!, impact.minAgend) };
        this.report(job);
        const failure = await d.update(job.to, job.at, allowed).catch(() => "install" as const);
        if (failure) this.report(job, failure);
        return;
      }
      if (s.wait) { delete s.wait; this.save(); }
    }
    const minimum = rules && matchingRange(rules.table.codexMinimum, current)?.minCodex;
    if (!follow && !minimum) return;
    if (d.paused()) return;
    const codex = await d.version("codex");
    if (!allowed()) return;
    const to = d.audited();
    if (!codex || !to || compareSemver(codex, to) !== -1
        || (!follow && compareSemver(codex, minimum!) !== -1)) {
      if (s.follow) { delete s.follow; this.save(); }
      return;
    }
    // Transfer the follow-up to the Codex receipt in a single atomic write.
    delete s.follow;
    const job: Job = { product: "Codex", at: d.now(), to, minimum: follow ? to : minimum!,
      reason: follow ? t("compat.follow") : t("compat.codex", codex, minimum!) };
    this.report(job);
    const result = await d.codex(allowed).catch(() => "install" as const);
    this.report(job, result);
  }
}
