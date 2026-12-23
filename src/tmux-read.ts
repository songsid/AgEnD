import type { ChildProcess } from "node:child_process";
import { tmuxBinary, tmuxConfArgs, tmuxEnvOption } from "./tmux-binary.js";
import { execFile } from "./child-process.js";
import { measureSyncWork } from "./sync-work-attribution.js";

export const TMUX_READ_MAX_BYTES = 1024 * 1024;
export const TMUX_READ_QUEUE_LIMIT = 256;
export const TMUX_CONTROL_ATTEMPT_MS = 2_000;
export const TMUX_FALLBACK_CHILDREN = 2;

/** Internal read operations only. No arbitrary command/format capability. */
export type TmuxReadQuery = { session: string } & (
  | { kind: "capture"; window: string; history?: number; joined?: boolean; styled?: boolean }
  | { kind: "windows" }
  /** M-5388: every window of the session with its pane, in one read. */
  | { kind: "panes" }
  | { kind: "pane"; window: string; field: "id" | "status" | "pid" }
  | { kind: "tty"; window: string }
);

export interface TmuxReadPort {
  isFor(session: string, socket: string | null): boolean;
  invalidateCaptures?(): void;
  read(query: TmuxReadQuery, timeoutMs?: number, owner?: object): Promise<string>;
}

/** tmux's own words for a target that isn't there. Any other refusal (a permission, a bad command) says nothing about it. */
const NO_SUCH_TARGET = /^(?:can't find (?:window|session|pane): |no server running on )/m;

export class TmuxReadError extends Error {
  readonly code?: string | number;
  /** M-5413: tmux said that the window, its session or the server does not exist. */
  readonly missing: boolean;
  /** `said`: tmux's error text. It is only tested, never kept: it can quote what was asked. */
  constructor(readonly kind: "transport" | "command" | "limit" | "timeout" | "stopped", message: string, cause?: unknown, said?: string) {
    super(message, { cause });
    const code = (cause as { code?: unknown } | null)?.code;
    if (typeof code === "string" || typeof code === "number") this.code = code;
    this.missing = kind === "command" && said !== undefined && NO_SUCH_TARGET.test(said);
  }
}

/** Only an ordinary nonzero exit is a semantic tmux command failure. */
function fallbackReadError(error: unknown, stderr?: unknown): TmuxReadError {
  const detail = error as { code?: unknown; killed?: boolean; signal?: unknown } | null;
  const kind = detail?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "limit"
    : detail?.killed ? "timeout"
    : typeof detail?.code === "number" && detail.code !== 0 && !detail.signal ? "command" : "transport";
  const said = stderr ?? (error as { stderr?: unknown } | null)?.stderr;
  return new TmuxReadError(kind, "tmux fallback read failed", error, said === undefined || said === null ? undefined : String(said));
}

/**
 * M-5413: whether a failed read of one window means that it is gone: only when tmux said so in its own words. A slow, cut
 * or refused read proves nothing about the window (Prism on #5849).
 */
export function windowIsGone(error: unknown): boolean {
  return (error instanceof TmuxReadError ? error : fallbackReadError(error)).missing;
}

/** An empty window selector means tmux's active window, never an owned pane. */
export function tmuxWindowTarget(session: string, window: string): string {
  if (!window.trim()) throw new TmuxReadError("command", "Cannot target tmux window without a window id");
  return `${session}:${window}`;
}

export function tmuxReadArgs(query: TmuxReadQuery): string[] {
  const target = "window" in query ? tmuxWindowTarget(query.session, query.window) : query.session;
  if (/[\x00-\x1f\x7f]/u.test(target)) throw new TmuxReadError("command", "Invalid tmux read target");
  switch (query.kind) {
    case "windows": return ["list-windows", "-t", target, "-F", "#{window_id}|||#{window_name}"];
    case "panes": return ["list-panes", "-s", "-t", target, "-F", "#{window_id} #{pane_id}"];
    case "pane": return ["list-panes", "-t", target, "-F", {
      id: "#{pane_id}", status: "#{pane_dead} #{pane_dead_status} #{pane_pid}", pid: "#{pane_pid}",
    }[query.field]];
    case "tty": return ["display-message", "-p", "-t", target, "#{pane_tty}"];
    case "capture": {
      const args = ["capture-pane", "-t", target, "-p"];
      if (query.styled) args.push("-e");   // M-5063: with its attributes (SGR), to tell faint text from typed text
      if (query.joined) args.push("-J");
      if (query.history !== undefined) {
        if (!Number.isSafeInteger(query.history)) throw new TmuxReadError("command", "Invalid tmux history size");
        args.push("-S", `-${query.history}`);
      }
      return args;
    }
  }
}

/** tmux's command lexer, not a shell: quoted parts concatenate into one token. */
export function tmuxCommandToken(value: string): string {
  if (/[\x00-\x1f\x7f]/u.test(value)) throw new TmuxReadError("command", "Invalid tmux command token");
  return `'${value.replace(/'/g, "'\\''")}'`;
}

interface ReadJob {
  args: string[];
  deadline: number;
  lifetime: number;
  resolve: (output: string) => void;
  reject: (error: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
  done: boolean;
  child?: ChildProcess;
}

interface ControlReadTransport {
  ready(): boolean;
  execute(args: string[], deadline: number): Promise<string>;
  retire(): void;
}

function killReadChild(child?: ChildProcess): void {
  try { child?.kill(); } catch { /* physical ownership still waits for exit */ }
}

/** One logical FIFO shared by control and fallback; physical children can outlive a job. */
export class TmuxReadLane {
  private jobs: ReadJob[] = [];
  private active: ReadJob | null = null;
  private physical = new Set<ReadJob>();
  private stopped = false;
  private lifetime = 0;

  constructor(private socket: string | null, private control: ControlReadTransport) {}

  start(): void { this.stopped = false; }
  wake(): void { this.pump(); }

  stop(): void {
    this.stopped = true;
    this.lifetime++;
    for (const job of [this.active, ...this.jobs]) {
      if (job) this.finish(job, new TmuxReadError("stopped", "tmux read client stopped"));
    }
    for (const job of this.physical) killReadChild(job.child);
  }

  read(args: string[], timeoutMs: number): Promise<string> {
    if (this.stopped) return Promise.reject(new TmuxReadError("stopped", "tmux read client stopped"));
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return Promise.reject(new TmuxReadError("timeout", "tmux read deadline expired"));
    if (this.jobs.length + Number(this.active !== null) >= TMUX_READ_QUEUE_LIMIT) {
      return Promise.reject(new TmuxReadError("limit", "tmux read queue full"));
    }
    return new Promise((resolve, reject) => {
      const job = {
        args, deadline: performance.now() + timeoutMs, lifetime: this.lifetime, resolve, reject, done: false,
      } as ReadJob;
      job.timer = setTimeout(() => {
        if (this.active === job && !job.child) this.control.retire();
        killReadChild(job.child);
        this.finish(job, new TmuxReadError("timeout", "tmux read deadline expired"));
      }, Math.max(1, Math.floor(timeoutMs)));
      this.jobs.push(job);
      this.pump();
    });
  }

  private current(job: ReadJob): boolean {
    return !job.done && !this.stopped && job.lifetime === this.lifetime && performance.now() < job.deadline;
  }

  private finish(job: ReadJob, error?: unknown, output = ""): void {
    if (job.done) return;
    job.done = true;
    clearTimeout(job.timer);
    this.jobs = this.jobs.filter(item => item !== job);
    if (this.active === job) this.active = null;
    if (error) job.reject(error); else job.resolve(output);
    this.pump();
  }

  private pump(): void {
    if (this.stopped || this.active) return;
    const job = this.jobs[0];
    if (!job) return;
    if (!this.current(job)) {
      this.finish(job, new TmuxReadError("timeout", "tmux read deadline expired"));
      return;
    }
    if (!this.control.ready() && this.physical.size >= TMUX_FALLBACK_CHILDREN) return;
    this.jobs.shift();
    this.active = job;
    void this.run(job);
  }

  private async run(job: ReadJob): Promise<void> {
    if (this.control.ready()) {
      try {
        const remaining = job.deadline - performance.now();
        const attempt = performance.now() + Math.min(TMUX_CONTROL_ATTEMPT_MS, remaining / 2);
        const result = await this.control.execute(job.args, attempt);
        if (!this.current(job)) throw new TmuxReadError("timeout", "tmux read deadline expired");
        this.finish(job, undefined, result);
        return;
      } catch (error) {
        if (job.done) return;
        if (!(error instanceof TmuxReadError) || error.kind !== "transport") {
          this.finish(job, error);
          return;
        }
      }
    }
    if (!this.current(job)) {
      this.finish(job, new TmuxReadError("timeout", "tmux read deadline expired"));
      return;
    }
    // A timed-out fallback child keeps its physical slot until actual exit.
    if (this.physical.size >= TMUX_FALLBACK_CHILDREN) {
      this.active = null;
      this.jobs.unshift(job);
      return;
    }
    this.physical.add(job);
    const release = () => { if (this.physical.delete(job)) this.pump(); };
    let spawnReturned = false;
    let callbackError: unknown;
    try {
      const args = [...(this.socket ? ["-L", this.socket] : []), ...tmuxConfArgs(), ...job.args];
      const child = measureSyncWork("tmux.spawn", () => execFile(tmuxBinary(), args, {
        timeout: Math.max(1, Math.floor(job.deadline - performance.now())), maxBuffer: TMUX_READ_MAX_BYTES, ...tmuxEnvOption(),
      }, (error, stdout, stderr) => {
        // Node can invoke this callback on error before a live child exits
        // (e.g. kill EPERM). It settles the read, not physical ownership.
        callbackError = error;
        if (spawnReturned && error && job.child?.pid === undefined) release();
        if (job.done) return;
        if (!this.current(job)) this.finish(job, new TmuxReadError("timeout", "tmux read deadline expired"));
        else this.finish(job, error ? fallbackReadError(error, stderr) : undefined, String(stdout));
      }));
      job.child = child;
      spawnReturned = true;
      child?.once("exit", release);
      child?.once("close", release);
      child?.once("error", () => { if (child.pid === undefined) release(); });
      // Native execFile always returns a ChildProcess. The no-child branch
      // also permits inert test doubles; a failed spawn has no process to own.
      if (!child || (callbackError && child.pid === undefined)) release();
      if (job.done && this.physical.has(job)) killReadChild(child);
    } catch (error) {
      if (!spawnReturned || job.child?.pid === undefined) release();
      this.finish(job, fallbackReadError(error));
    }
  }
}
