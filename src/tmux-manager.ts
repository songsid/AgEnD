import { composerShowsText, withoutFaintComposer, type ComposerFaint } from "./ansi-faint.js";
import type { Pane, WindowState } from "./pane-port.js";
import { execFile } from "./child-process.js";
import { promisify } from "node:util";
import type { TerminalConfig } from "./types.js";
import { tmuxWindowTarget, tmuxReadArgs, type TmuxReadPort, type TmuxReadQuery, windowIsGone } from "./tmux-read.js";
import { tmuxExecHelper } from "./tmux-exec-helper.js";
import { measureSyncWork } from "./sync-work-attribution.js";
import { tmuxBinary, tmuxConfArgs, tmuxEnv, tmuxSocket } from "./tmux-binary.js";

const execAsync = promisify(execFile);
/**
 * Every `tmux` (and `stty`) call here. Starting a child process is synchronous on the fleet's loop — a fork whose cost
 * grows with the fleet's memory (#1235, #1956) — so the fleet's spawn helper starts it when it is running; otherwise it
 * is the direct call, attributed as "tmux.spawn" as before. Either way: the same command, once; the same result.
 */
const exec = ((file: string, args: string[], given?: { timeout?: number; maxBuffer?: number }) => {
  // M-2457: the bundled tmux runs with its own environment (tmux-binary.ts).
  const opts = { ...(given ?? {}), env: tmuxEnv() };
  return tmuxExecHelper.exec(file, args, opts, () => measureSyncWork("tmux.spawn", () => execAsync(file, args, opts)));
}) as unknown as typeof execAsync;
/** The bundled tmux's environment for a call: spread into the options. */
const bundledEnv = (): { env: NodeJS.ProcessEnv } => ({ env: tmuxEnv() });
/** `exec`, bounded when a timeout is given — and in exactly the old (file, args) form when it is not. */
const execBounded = (args: string[], timeoutMs?: number) => timeoutMs ? exec(tmuxBinary(), args, { timeout: timeoutMs }) : exec(tmuxBinary(), args);
/** Keys sendKeySequence may send: cursor moves and deletions inside an input line. */
const EDITING_KEYS: ReadonlySet<string> = new Set(["C-a", "C-e", "C-u", "C-k", "BSpace", "DC", "Home", "End", "Left", "Right"]);

/** A load-buffer write can transiently fail under fleet-wide fd/pipe pressure. */
const LOAD_BUFFER_MAX_ATTEMPTS = 3;
const LOAD_BUFFER_RETRY_BACKOFF_MS = 25;

function formatExecError(err: unknown): string {
  const error = err instanceof Error ? err : new Error(String(err));
  const stderr = String((error as Error & { stderr?: string }).stderr ?? "").trim();
  const code = (error as Error & { code?: string | number }).code;
  return [error.message, stderr && !error.message.includes(stderr) ? stderr : "", code ? `code=${code}` : ""]
    .filter(Boolean)
    .join("; ");
}

/** Only retry OS resource exhaustion; tmux/content/target errors are permanent. */
function isTransientLoadBufferError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: unknown }).code;
  return code === "EAGAIN" || code === "EMFILE";
}

/** Feed a tmux buffer through stdin so payload bytes never become an argv element. */
function execTmuxWithInput(tmuxArgs: string[], input: string, timeoutMs?: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = (error: Error | null, _stdout: string | Buffer, stderr: string | Buffer) => {
      if (!error) {
        resolve();
        return;
      }
      const detail = String(stderr || "").trim();
      if (detail && !error.message.includes(detail)) error.message = `${error.message}: ${detail}`;
      reject(error);
    };
    // Through the spawn helper when it runs (#1956); else the direct call as it always was. The input goes to the
    // command's stdin either way.
    const direct = (): Promise<{ stdout: string; stderr: string }> => new Promise((ok, fail) => {
      const cb = (error: Error | null, stdout: string | Buffer, stderr: string | Buffer) => {
        if (error) { Object.assign(error, { stdout: String(stdout ?? ""), stderr: String(stderr ?? "") }); fail(error); } else ok({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
      };
      // Options only when a bound is asked for: every other caller keeps execFile's (file, args, callback) form.
      const env = bundledEnv();
      const child = measureSyncWork("tmux.spawn", () => timeoutMs
        ? execFile(tmuxBinary(), tmuxArgs, { timeout: timeoutMs, ...env }, cb)
        : env.env ? execFile(tmuxBinary(), tmuxArgs, env, cb) : execFile(tmuxBinary(), tmuxArgs, cb));
      child?.stdin?.on("error", fail);
      child?.stdin?.end(input);
    });
    tmuxExecHelper.exec(tmuxBinary(), tmuxArgs, { ...(timeoutMs ? { timeout: timeoutMs } : {}), input }, direct)
      .then(({ stdout, stderr }) => done(null, stdout, stderr), (err: Error & { stdout?: string; stderr?: string }) => done(err, err.stdout ?? "", err.stderr ?? ""));
  });
}

export interface TmuxLogicalSize {
  columns: number;
  rows: number;
}

export const DEFAULT_TMUX_LOGICAL_SIZE: Readonly<TmuxLogicalSize> = Object.freeze({
  columns: 120,
  rows: 36,
});

export const LEGACY_TMUX_LOGICAL_SIZE: Readonly<TmuxLogicalSize> = Object.freeze({
  columns: 80,
  rows: 24,
});

/** Resolve an effective config into the geometry that must be pinned in tmux. */
export function resolveTmuxLogicalSize(config?: TerminalConfig): TmuxLogicalSize {
  if (config?.enabled === false) return { ...LEGACY_TMUX_LOGICAL_SIZE };
  return {
    columns: config?.columns ?? DEFAULT_TMUX_LOGICAL_SIZE.columns,
    rows: config?.rows ?? DEFAULT_TMUX_LOGICAL_SIZE.rows,
  };
}

/** Hard bound for tmux operations on the remote login/install path: a wedged tmux must never hold a teardown open. */
const LOGIN_TMUX_OP_TIMEOUT_MS = 10_000;

export class TmuxManager implements Pane {
  private static ensureSessionInFlight = new Map<string, Promise<void>>();
  private windowId: string;
  private lastSendSpecialKeyError: string | null = null;
  private lastPasteError: string | null = null;
  private lastPasteFailureRecoverable = false;

  // Socket isolation: null = use tmux default socket (backward compatible).
  // Set to a name to use `-L <name>` for custom AGEND_HOME isolation.
  private static socketName: string | null = null;

  static setSocketName(name: string | null): void {
    TmuxManager.socketName = name;
  }

  /** Prefix tmux args with -L (the socket set by the fleet, else this home's: never tmux's default) and the -f config. */
  private static tmuxArgs(args: string[]): string[] {
    return ["-L", TmuxManager.socketName ?? tmuxSocket(), ...tmuxConfArgs(), ...args];
  }

  constructor(
    private sessionName: string,
    windowId: string,
    private logicalSize: TmuxLogicalSize = { ...DEFAULT_TMUX_LOGICAL_SIZE },
    private readPort?: TmuxReadPort,
  ) {
    this.windowId = windowId;
  }

  // === Static session-level methods ===

  /** M-2457 §6: while set, no session is created (an old tmux server AgEnD could not prove its own may hold the socket). */
  private static heldReason: string | null = null;
  static setHold(reason: string | null): void { TmuxManager.heldReason = reason; }

  /** M-2457 §6 rule 2: called after ensureSession created the session — after a server crash, that is a new server. */
  private static sessionCreated: ((name: string) => Promise<void>) | null = null;
  static onSessionCreated(fn: ((name: string) => Promise<void>) | null): void { TmuxManager.sessionCreated = fn; }

  static async ensureSession(name: string): Promise<void> {
    if (TmuxManager.heldReason) throw new Error(TmuxManager.heldReason);
    const existing = TmuxManager.ensureSessionInFlight.get(name);
    if (existing) return existing;
    const operation = (async () => {
      let created = false;
      // Strict: only a POSITIVE "no such session" leads to creating one. A
      // timeout or spawn failure rejects instead of being read as "absent".
      if (!(await TmuxManager.sessionExistsStrict(name))) {
        try {
          await exec(tmuxBinary(), TmuxManager.tmuxArgs(["new-session", "-d", "-s", name]), { timeout: LOGIN_TMUX_OP_TIMEOUT_MS });
          created = true;
        } catch (err) {
          if (!String(err).includes("duplicate session")) throw err;
        }
      }

      // This is deliberately a session option, not `set-option -g`: enabling the
      // global default would also change tmux sessions that AgEnD does not own.
      await exec(tmuxBinary(), TmuxManager.tmuxArgs([
        "set-option", "-t", name, "mouse", "on",
      ]), { timeout: LOGIN_TMUX_OP_TIMEOUT_MS });
      // The fleet records the server it now runs on (server.json): a rollback or a handover must know it.
      if (created && TmuxManager.sessionCreated) await TmuxManager.sessionCreated(name).catch(() => { /* logged by the hook */ });
    })().finally(() => {
      if (TmuxManager.ensureSessionInFlight.get(name) === operation) {
        TmuxManager.ensureSessionInFlight.delete(name);
      }
    });
    TmuxManager.ensureSessionInFlight.set(name, operation);
    return operation;
  }

  /** PID identifies a concrete tmux server generation. */
  static async getServerPid(sessionName: string): Promise<number | null> {
    try {
      const { stdout } = await exec(tmuxBinary(), TmuxManager.tmuxArgs([
        "display-message", "-p", "-t", sessionName, "#{pid}",
      ]));
      const pid = Number.parseInt(stdout.trim(), 10);
      return Number.isSafeInteger(pid) && pid > 1 ? pid : null;
    } catch {
      return null;
    }
  }

  static async sessionExists(name: string): Promise<boolean> {
    try {
      await exec(tmuxBinary(), TmuxManager.tmuxArgs(["has-session", "-t", name]));
      return true;
    } catch { return false; }
  }

  /**
   * Bounded, tri-state-safe variant for the login/install path: true = exists,
   * false = tmux positively says the session is absent, anything else
   * (timeout, spawn failure, unexpected exit) REJECTS — never "absent".
   */
  static async sessionExistsStrict(name: string): Promise<boolean> {
    try {
      await exec(tmuxBinary(), TmuxManager.tmuxArgs(["has-session", "-t", name]), { timeout: LOGIN_TMUX_OP_TIMEOUT_MS });
      return true;
    } catch (err) {
      const e = err as { code?: unknown; killed?: boolean; stderr?: unknown };
      const text = String(e.stderr ?? "");
      if (e.code === 1 && !e.killed && /can't find session|no server running|error connecting to .*No such file/.test(text)) return false;
      throw new Error(`tmux has-session could not be determined for ${name}`);
    }
  }

  static async killSession(name: string): Promise<void> {
    try {
      await exec(tmuxBinary(), TmuxManager.tmuxArgs(["kill-session", "-t", name]));
    } catch {
      // Expected if session doesn't exist
    }
  }

  static async listWindows(sessionName: string, readPort?: TmuxReadPort): Promise<Array<{ id: string; name: string }>> {
    try {
      const stdout = readPort ? await TmuxManager.portRead(readPort, { kind: "windows", session: sessionName }, 10_000) : (await exec(tmuxBinary(), TmuxManager.tmuxArgs([
        "list-windows", "-t", sessionName, "-F", "#{window_id}|||#{window_name}"
      ]))).stdout;
      return stdout.trim().split("\n").filter(Boolean).map(line => {
        const [id, name] = line.split("|||");
        return { id, name };
      });
    } catch { return []; }
  }

  /** Bounded health/login read: errors REJECT instead of proving "no windows". */
  static async listWindowsStrict(sessionName: string, readPort?: TmuxReadPort): Promise<Array<{ id: string; name: string }>> {
    const stdout = readPort ? await TmuxManager.portRead(readPort, { kind: "windows", session: sessionName }, LOGIN_TMUX_OP_TIMEOUT_MS)
      : (await exec(tmuxBinary(), TmuxManager.tmuxArgs([
      "list-windows", "-t", sessionName, "-F", "#{window_id}|||#{window_name}"
    ]), { timeout: LOGIN_TMUX_OP_TIMEOUT_MS })).stdout;
    return stdout.trim().split("\n").filter(Boolean).map(line => {
      const [id, name] = line.split("|||");
      return { id, name };
    });
  }

  static async getPanePid(sessionName: string, windowId: string, timeoutMs = LOGIN_TMUX_OP_TIMEOUT_MS): Promise<number | null> {
    try {
      const { stdout } = await exec(tmuxBinary(), TmuxManager.tmuxArgs([
        "list-panes", "-t", tmuxWindowTarget(sessionName, windowId), "-F", "#{pane_pid}",
      ]), { timeout: timeoutMs });
      const pid = parseInt(stdout.trim(), 10);
      return isNaN(pid) ? null : pid;
    } catch { return null; }
  }

  /** #2015: every pane of the session as its shell's pid and its window's name (one read; empty on any failure). */
  static async listPanePids(sessionName: string, timeoutMs = LOGIN_TMUX_OP_TIMEOUT_MS): Promise<Array<{ pid: number; window: string }>> {
    try {
      const { stdout } = await exec(tmuxBinary(), TmuxManager.tmuxArgs([
        "list-panes", "-s", "-t", sessionName, "-F", "#{pane_pid}|||#{window_name}",
      ]), { timeout: timeoutMs });
      return stdout.trim().split("\n").filter(Boolean).flatMap(line => {
        const [pid, window] = line.split("|||");
        const n = Number.parseInt(pid, 10);
        return Number.isSafeInteger(n) && n > 0 && window ? [{ pid: n, window }] : [];
      });
    } catch { return []; }
  }

  // === Instance window methods ===

  private static portRead(port: TmuxReadPort, query: TmuxReadQuery, timeoutMs: number, owner?: object): Promise<string> {
    if (!port.isFor(query.session, TmuxManager.socketName)) return Promise.reject(new Error("tmux read port scope mismatch"));
    return owner ? port.read(query, timeoutMs, owner) : port.read(query, timeoutMs);
  }

  private async read(query: TmuxReadQuery, timeoutMs = LOGIN_TMUX_OP_TIMEOUT_MS): Promise<string> {
    if ("window" in query) tmuxWindowTarget(query.session, query.window);
    if (this.readPort) return TmuxManager.portRead(this.readPort, query, timeoutMs, query.kind === "capture" ? this : undefined);
    return (await exec(tmuxBinary(), TmuxManager.tmuxArgs(tmuxReadArgs(query)), { timeout: timeoutMs })).stdout;
  }

  /** Window name handed to createWindow(), kept so a cleanup can find a window whose id we never learned. */
  private pendingWindowName: string | null = null;
  /** M-5388: the pane tmux named when this object created its window; null for a window it found or restarted in place. */
  private createdPane: { windowId: string; paneId: string } | null = null;
  getCreatedPaneId(): string | null { return this.createdPane?.windowId === this.windowId ? this.createdPane.paneId : null; }

  async createWindow(command: string, cwd: string, windowName?: string, launch?: () => void): Promise<string> {
    this.readPort?.invalidateCaptures?.();
    this.pendingWindowName = windowName ?? null;
    if (windowName) {
      // Strict listing: a tmux that cannot answer must not be read as "no
      // duplicates" — that would create a second window (fail-closed).
      const sameName = (await TmuxManager.listWindowsStrict(this.sessionName))
        .filter(window => window.name === windowName);
      if (sameName.length > 0) {
        // Reuse one exact window id instead of creating another window with the
        // same display name. `respawn-window -k` is atomic from tmux's point of
        // view and, unlike kill-then-new, cannot destroy the session when this is
        // its last window. Remove any older duplicates left by previous buggy
        // respawns before reusing the survivor.
        const survivor = sameName.find(window => window.id === this.windowId) ?? sameName[0];
        for (const stale of sameName) {
          if (stale.id === survivor.id) continue;
          await new TmuxManager(this.sessionName, stale.id, this.logicalSize).killWindow();
        }
        this.windowId = survivor.id;
        await this.respawnWindow(command, cwd, undefined, launch);
        await exec(tmuxBinary(), TmuxManager.tmuxArgs([
          "set-window-option", "-t", tmuxWindowTarget(this.sessionName, this.windowId),
          "allow-rename", "off",
        ]), { timeout: LOGIN_TMUX_OP_TIMEOUT_MS }).catch(() => {});
        return this.windowId;
      }
    }

    const args = ["new-window", "-a", "-t", this.sessionName, "-c", cwd];
    if (windowName) args.push("-n", windowName);
    args.push("-P", "-F", "#{window_id} #{pane_id}", command);
    // M-5999: in the same tmux command, before tmux can notice that the program ended. Set afterwards, a CLI that exits at once took its
    // window with it: no exit code, no last words, and nothing left to say that it is gone. `session:` is the window just made.
    args.push(";", "set-option", "-w", "-t", `${this.sessionName}:`, "remain-on-exit", "on");
    // Hard bound: a wedged tmux must not hold a login/install teardown open forever.
    launch?.();
    const { stdout } = await exec(tmuxBinary(), TmuxManager.tmuxArgs(args), { timeout: 15_000 });
    const [windowId = "", paneId = ""] = stdout.trim().split(" ");
    this.windowId = windowId;
    this.createdPane = /^%\d+$/.test(paneId) ? { windowId, paneId } : null;
    try {
      // Apply the configured geometry and hand sizing to real terminals. The
      // control-mode client is kept harmless by its `ignore-size` flag, which is
      // what makes `window-size latest` safe here (see applyLogicalSize).
      await this.applyLogicalSize();
      if (windowName) {
        await exec(tmuxBinary(), TmuxManager.tmuxArgs(["set-window-option", "-t", tmuxWindowTarget(this.sessionName, this.windowId), "allow-rename", "off"]), { timeout: LOGIN_TMUX_OP_TIMEOUT_MS }).catch(() => {});
      }
    } catch (err) {
      // Do not leave a live instance in an unpinned geometry if setup fails.
      await this.killWindow();
      throw err;
    }
    return this.windowId;
  }

  /** Restart the process inside the existing window, preserving its window id. */
  async respawnWindow(command: string, cwd: string, admission?: () => void, launch?: () => void): Promise<void> {
    this.readPort?.invalidateCaptures?.();
    if (!this.windowId) throw new Error("Cannot respawn tmux window without a window id");
    this.createdPane = null;
    // Apply before respawn so the new CLI sees the intended COLUMNS/LINES from
    // its first frame. Reapplying is idempotent and repairs external drift.
    admission?.();
    await this.applyLogicalSize();
    admission?.();
    launch?.();
    await exec(tmuxBinary(), TmuxManager.tmuxArgs([
      "respawn-window", "-k", "-t", tmuxWindowTarget(this.sessionName, this.windowId),
      "-c", cwd, command,
    ]), { timeout: LOGIN_TMUX_OP_TIMEOUT_MS });
    admission?.();
  }

  /**
   * Give the window its configured geometry, then hand sizing authority to real
   * terminals: with `window-size latest`, a human `tmux attach` resizes the
   * window to their terminal instead of being stuck at the configured size.
   *
   * ORDER MATTERS. `resize-window -x/-y` implicitly switches the option back to
   * `manual`, so `latest` must be set AFTER the resize or it is silently undone.
   *
   * Safe because the shared control-mode client attaches with `-f ignore-size`
   * (see tmux-control.ts): verified on a scratch tmux server that under `latest`
   * an ignore-size control client does NOT collapse the window to its synthetic
   * 80 columns, while a real 200x50 PTY client does take over — and the size
   * persists after that client detaches.
   */
  private async applyLogicalSize(rows = this.logicalSize.rows): Promise<void> {
    this.readPort?.invalidateCaptures?.();
    if (!this.windowId) throw new Error("Cannot size tmux window without a window id");
    const target = tmuxWindowTarget(this.sessionName, this.windowId);
    await exec(tmuxBinary(), TmuxManager.tmuxArgs([
      "resize-window", "-t", target,
      "-x", String(this.logicalSize.columns),
      "-y", String(rows),
    ]), { timeout: LOGIN_TMUX_OP_TIMEOUT_MS });
    await exec(tmuxBinary(), TmuxManager.tmuxArgs([
      "set-window-option", "-t", target, "window-size", "latest",
    ]), { timeout: LOGIN_TMUX_OP_TIMEOUT_MS });
  }

  async killWindow(): Promise<void> {
    this.readPort?.invalidateCaptures?.();
    if (!this.windowId) return;
    try {
      await exec(tmuxBinary(), TmuxManager.tmuxArgs(["kill-window", "-t", tmuxWindowTarget(this.sessionName, this.windowId)]), { timeout: LOGIN_TMUX_OP_TIMEOUT_MS });
    } catch {
      // Expected if window already exited
    }
  }

  private namedWindowFormat(name: string): string | null {
    // Only literal names fit in a tmux format argument. If the name cannot be checked, leave the window alone.
    if (!/^@\d+$/.test(this.windowId) || !/^[\p{L}\p{M}\p{N}_. -]+$/u.test(name)) return null;
    return `#{&&:#{==:#{window_id},${this.windowId}},#{==:#{window_name},${name}}}`;
  }

  /** Ask the server to compare names. A client without a UTF-8 locale can alter names it prints. */
  async isWindowNamed(name: string): Promise<boolean> {
    const owns = this.namedWindowFormat(name);
    if (!owns) return false;
    try {
      const { stdout } = await exec(tmuxBinary(), TmuxManager.tmuxArgs([
        "display-message", "-p", "-t", tmuxWindowTarget(this.sessionName, this.windowId), owns,
      ]), { timeout: LOGIN_TMUX_OP_TIMEOUT_MS });
      return stdout.trim() === "1";
    } catch {
      return false;
    }
  }

  /** A saved id can be reused by a new server. Check its current name in the server command that kills it. */
  async killWindowIfNamed(name: string): Promise<boolean> {
    this.readPort?.invalidateCaptures?.();
    const id = this.windowId;
    const owns = this.namedWindowFormat(name);
    if (!owns) return false;
    try {
      const { stdout } = await exec(tmuxBinary(), TmuxManager.tmuxArgs([
        "if-shell", "-F", "-t", tmuxWindowTarget(this.sessionName, id), owns, `kill-window -t ${id} ; display-message -p killed`,
      ]), { timeout: LOGIN_TMUX_OP_TIMEOUT_MS });
      return stdout.trim() === "killed";
    } catch {
      return false;
    }
  }

  /**
   * killWindow() then verify by listing: true only when the window is
   * positively absent. A tmux error while listing is "unknown" → false, so
   * callers never report a cleanup as done on a guess.
   */
  async killWindowConfirmed(): Promise<boolean> {
    this.readPort?.invalidateCaptures?.();
    const name = this.pendingWindowName;
    if (!this.windowId && !name) return true;          // nothing was ever asked for
    const mine = (w: { id: string; name: string }) => (this.windowId ? w.id === this.windowId : w.name === name);
    const list = async () => {
      const { stdout } = await exec(tmuxBinary(), TmuxManager.tmuxArgs(["list-windows", "-t", this.sessionName, "-F", "#{window_id}|||#{window_name}"]), { timeout: 10_000 });
      return stdout.trim().split("\n").filter(Boolean).map(line => { const [id, n] = line.split("|||"); return { id, name: n ?? "" }; });
    };
    try {
      // Kill by id when known; otherwise every window carrying the name we
      // asked for (a createWindow that timed out may still have made one).
      // Kills run in PARALLEL so the total stays bounded regardless of how
      // many duplicates exist: list (10 s) + kills (10 s) + list (10 s) ≤ 30 s.
      const targets = (await list()).filter(mine);
      await Promise.all(targets.map(w =>
        exec(tmuxBinary(), TmuxManager.tmuxArgs(["kill-window", "-t", `${this.sessionName}:${w.id}`]), { timeout: LOGIN_TMUX_OP_TIMEOUT_MS }).catch(() => { /* judged by the re-list */ })));
      return !(await list()).some(mine);
    } catch (err) {
      // No such session at all ⇒ no window either; anything else is unknown → not confirmed.
      const text = String((err as { stderr?: unknown })?.stderr ?? (err as Error).message ?? "");
      return /can't find session|no server running/.test(text);
    }
  }

  /**
   * Check if the tmux window still exists in the session.
   * Note: with remain-on-exit enabled, a window with a dead pane still
   * returns true. Use getPaneStatus() to distinguish alive vs dead pane.
   */
  async isWindowAlive(): Promise<boolean> {
    if (!this.windowId) return false;
    try {
      const windows = await TmuxManager.listWindows(this.sessionName, this.readPort);
      return windows.some(w => w.id === this.windowId);
    } catch { return false; }
  }

  windowGone(error: unknown): boolean { return !this.windowId || windowIsGone(error); }

  /** Enable remain-on-exit so dead panes are preserved for exit code capture. */
  async setRemainOnExit(): Promise<void> {
    await exec(tmuxBinary(), TmuxManager.tmuxArgs([
      "set-option", "-t", tmuxWindowTarget(this.sessionName, this.windowId),
      "remain-on-exit", "on",
    ]), { timeout: LOGIN_TMUX_OP_TIMEOUT_MS });
  }

  /**
   * Get pane status. Returns null if the window doesn't exist.
   * When remain-on-exit is enabled, a dead pane has alive=false with exitCode.
   * exitCode is undefined if tmux version doesn't support pane_dead_status (< 3.1).
   */
  async getPaneStatus(): Promise<{ alive: boolean; exitCode?: number; pid?: number } | null> {
    if (!this.windowId) return null;
    // Kiro CLI 2.8.0 can coincide with a transient tmux `list-panes` failure
    // while its TUI is redrawing. A single failed query must not be treated as
    // a vanished window. Retry locally; the daemon also performs a slower
    // liveness recheck before classifying a crash.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const stdout = await this.read({ kind: "pane", session: this.sessionName, window: this.windowId, field: "status" });
        const line = stdout.trim().split("\n")[0];
        if (!line) return null;
        const parts = line.split(" ");
        const dead = parts[0];
        if (dead === "1") {
          const code = parseInt(parts[1], 10);
          return { alive: false, exitCode: Number.isNaN(code) ? undefined : code };
        }
        const pid = Number(parts[2]);
        return { alive: true, ...(Number.isSafeInteger(pid) && pid > 0 ? { pid } : {}) };
      } catch {
        if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    return null;
  }

  /** See Pane.windowState. */
  async windowState(): Promise<WindowState> {
    const status = await this.getPaneStatus();
    if (status) return status.alive ? "alive" : "dead";
    if (!this.windowId) return "unknown";
    // No status can be a slow or cut read. Gone only when tmux itself says so: it lists the session without this window, or knows neither.
    try { return (await TmuxManager.listWindowsStrict(this.sessionName, this.readPort)).some(w => w.id === this.windowId) ? "unknown" : "gone"; }
    catch (err) { return windowIsGone(err) ? "gone" : "unknown"; }
  }

  /** M-5671: see Pane.setTemporaryRows. A new or respawned window always starts at the configured size. */
  async setTemporaryRows(rows: number | null): Promise<boolean> {
    if (!this.windowId) return false;
    const want = Math.max(rows ?? 0, this.logicalSize.rows);
    await this.applyLogicalSize(want);
    return (await this.getWindowGeometry()).rows === want;
  }

  /** Return tmux's effective window geometry and sizing policy (diagnostics/tests). */
  async getWindowGeometry(): Promise<TmuxLogicalSize & { mode: string }> {
    if (!this.windowId) throw new Error("Cannot inspect tmux window without a window id");
    const target = tmuxWindowTarget(this.sessionName, this.windowId);
    const { stdout } = await exec(tmuxBinary(), TmuxManager.tmuxArgs([
      "display-message", "-p", "-t", target,
      "#{window_width} #{window_height}",
    ]));
    const { stdout: modeOutput } = await exec(tmuxBinary(), TmuxManager.tmuxArgs([
      "show-window-options", "-v", "-t", target, "window-size",
    ]));
    const [columnsRaw, rowsRaw] = stdout.trim().split(/\s+/);
    const columns = Number.parseInt(columnsRaw, 10);
    const rows = Number.parseInt(rowsRaw, 10);
    if (!Number.isFinite(columns) || !Number.isFinite(rows)) {
      throw new Error(`Invalid tmux window geometry: ${stdout.trim()}`);
    }
    return { columns, rows, mode: modeOutput.trim() };
  }

  /** Positive termios evidence that a TUI, not the spawning shell, owns stdin. */
  async getPaneInputMode(): Promise<"raw" | "cooked" | "unknown"> {
    if (!this.windowId) return "unknown";
    try {
      const stdout = await this.read({ kind: "tty", session: this.sessionName, window: this.windowId }, 2_000);
      const tty = stdout.trim();
      if (!/^\/dev\/(?:pts\/\d+|tty\w*)$/.test(tty)) return "unknown";
      const flag = process.platform === "darwin" ? "-f" : "-F";
      const { stdout: modes } = await exec("stty", [flag, tty, "-a"], { timeout: 2_000 });
      return /(?:^|\s)-icanon(?:\s|$)/.test(modes) && /(?:^|\s)-echo(?:\s|$)/.test(modes)
        ? "raw" : "cooked";
    } catch {
      return "unknown";
    }
  }

  /**
   * M-2267 (the user, hmsg-b8a170c0): whether the pane is in a tmux mode — copy-mode, a person scrolling it from an
   * attached client. Its keys then go to the mode, not the CLI: tmux takes the delivery's Enter (the paste itself still
   * reaches the CLI), so the message would sit unsent while delivery believed it submitted. A read only. null: unknown.
   */
  async paneInMode(timeoutMs = 2_000): Promise<boolean | null> {
    if (!this.windowId) return null;
    try {
      const { stdout } = await execBounded(TmuxManager.tmuxArgs(["display-message", "-p", "-t", tmuxWindowTarget(this.sessionName, this.windowId), "#{pane_in_mode}"]), timeoutMs);
      const v = String(stdout).trim();
      return v === "1" ? true : v === "0" ? false : null;
    } catch { return null; }
  }

  async sendKeys(text: string): Promise<boolean> {
    this.readPort?.invalidateCaptures?.();
    try {
      await exec(tmuxBinary(), TmuxManager.tmuxArgs(["send-keys", "-l", "-t", tmuxWindowTarget(this.sessionName, this.windowId), text]));
      return true;
    } catch { return false; }
  }

  /**
   * Several editing keys in ONE send-keys call, so they reach the CLI in order
   * with nothing interleaved (#829: emptying an input box). Only the keys in
   * EDITING_KEYS: no text, and nothing that submits, cancels or quits (Enter,
   * Escape, C-c) — those go through sendSpecialKey, one deliberate key at a time.
   */
  async sendKeySequence(keys: readonly string[]): Promise<boolean> {
    this.readPort?.invalidateCaptures?.();
    if (keys.length === 0 || !keys.every(key => EDITING_KEYS.has(key))) return false;
    try {
      await exec(tmuxBinary(), TmuxManager.tmuxArgs(["send-keys", "-t", tmuxWindowTarget(this.sessionName, this.windowId), ...keys]));
      return true;
    } catch { return false; }
  }

  async sendSpecialKey(key: "Enter" | "Escape" | "Up" | "Down" | "Right" | "Left" | "C-c" | "C-q", timeoutMs?: number): Promise<boolean> {
    this.readPort?.invalidateCaptures?.();
    this.lastSendSpecialKeyError = null;
    try {
      await execBounded(TmuxManager.tmuxArgs(["send-keys", "-t", tmuxWindowTarget(this.sessionName, this.windowId), key]), timeoutMs);
      return true;
    } catch (err) {
      const stderr = err && typeof err === "object" && "stderr" in err
        ? String((err as { stderr?: unknown }).stderr ?? "").trim()
        : "";
      this.lastSendSpecialKeyError = stderr || (err instanceof Error ? err.message : String(err));
      return false;
    }
  }

  /** Delete `count` characters before the cursor (a paste AgEnD must take back before submitting it). */
  async deleteBackward(count: number, timeoutMs?: number): Promise<boolean> {
    this.readPort?.invalidateCaptures?.();
    if (!Number.isInteger(count) || count <= 0) return true;
    try {
      await execBounded(TmuxManager.tmuxArgs(["send-keys", "-t", tmuxWindowTarget(this.sessionName, this.windowId), "-N", String(count), "BSpace"]), timeoutMs);
      return true;
    } catch { return false; }
  }

  /** Diagnostic from the most recent failed sendSpecialKey call. */
  getLastSendSpecialKeyError(): string | null {
    return this.lastSendSpecialKeyError;
  }

  /** Diagnostic from the most recent failed paste, including tmux stderr/errno. */
  getLastPasteError(): string | null {
    return this.lastPasteError;
  }

  /** Only a target-pane failure benefits from window recovery and retry. */
  isLastPasteFailureRecoverable(): boolean {
    return this.lastPasteFailureRecoverable;
  }

  /**
   * `guard`, when given, is asked before every step that touches tmux — each load attempt and the paste into the
   * pane — so a caller that stopped waiting (its owner stopped, its deadline passed) is never followed by a late pane
   * write. `timeoutMs` bounds each tmux call.
   */
  private pasteNotSent = false;
  lastInputWasNotSent(): boolean { return this.pasteNotSent; }

  private async loadAndPaste(text: string, opts: { guard?: () => boolean; timeoutMs?: number } = {}): Promise<boolean> {
    this.readPort?.invalidateCaptures?.();
    const target = tmuxWindowTarget(this.sessionName, this.windowId);
    const allowed = () => !opts.guard || opts.guard();
    this.pasteNotSent = true;
    const bufName = `paste-${this.windowId}-${Date.now()}`;
    this.lastPasteError = null;
    this.lastPasteFailureRecoverable = false;
    let loadError: unknown;
    let loaded = false;
    for (let attempt = 1; attempt <= LOAD_BUFFER_MAX_ATTEMPTS; attempt++) {
      if (!allowed()) return false;
      try {
        await execTmuxWithInput(TmuxManager.tmuxArgs(["load-buffer", "-b", bufName, "-"]), text, opts.timeoutMs);
        loaded = true;
        break;
      } catch (err) {
        loadError = err;
        if (!isTransientLoadBufferError(err) || attempt === LOAD_BUFFER_MAX_ATTEMPTS) break;
        await new Promise(resolve => setTimeout(resolve, LOAD_BUFFER_RETRY_BACKOFF_MS * attempt));
      }
    }
    if (!loaded) {
      // Preserve the final errno/stderr for the daemon's delivery-failure
      // report. A load-buffer failure is not a stale target-pane failure, so it
      // must never enter the window-recovery retry loop.
      this.lastPasteError = formatExecError(loadError);
      return false;
    }
    let pasteStarted = false;
    try {
      if (!allowed()) return false;
      pasteStarted = true;
      this.pasteNotSent = false;
      try {
        await execBounded(TmuxManager.tmuxArgs(["paste-buffer", "-d", "-b", bufName, "-t", target, "-p"]), opts.timeoutMs);
        return true;
      } catch (err) {
        this.lastPasteError = formatExecError(err);
        this.lastPasteFailureRecoverable = true;
        return false;
      }
    } finally {
      // Cancellation may return false or throw (e.g. a revoked consent capability).
      // Both retain ownership of the loaded buffer and must dispose of it without a pane write.
      if (!pasteStarted) void execBounded(TmuxManager.tmuxArgs(["delete-buffer", "-b", bufName]), opts.timeoutMs).catch(() => {});
    }
  }

  /**
   * Paste text and submit it.
   *
   * `retryEnter` re-sends Enter a second later, because a TUI that is busy
   * redrawing can swallow the first one. Its old comment claimed the extra Enter
   * "is a no-op on an empty input for all supported CLIs" — but `deliverMessage`
   * states the opposite for the same keystroke: *"Do NOT probe for busy — a second
   * bare Enter can mutate the queue."* Both cannot be right, and the delivery path
   * is the one that learned it from a real backend.
   *
   * So it is now the caller's choice, keyed off `supportsQueuedInput()`. Defaults
   * to true, which is the long-standing behaviour for every backend without a
   * native input queue.
   */
  async pasteText(text: string, opts: { retryEnter?: boolean } = {}): Promise<boolean> {
    const retryEnter = opts.retryEnter !== false;
    try {
      const target = tmuxWindowTarget(this.sessionName, this.windowId);
      if (!(await this.loadAndPaste(text))) return false;
      await new Promise(r => setTimeout(r, 500));
      await exec(tmuxBinary(), TmuxManager.tmuxArgs(["send-keys", "-t", target, "Enter"]));
      if (retryEnter) {
        await new Promise(r => setTimeout(r, 1000));
        await exec(tmuxBinary(), TmuxManager.tmuxArgs(["send-keys", "-t", target, "Enter"]));
      }
      return true;
    } catch (err) {
      this.lastPasteError = formatExecError(err);
      return false;
    }
  }

  /**
   * Paste text into the pane WITHOUT submitting (no Enter). Returns false on failure.
   * Callers that need to verify the idle→busy transition before/after Enter use this
   * together with sendSpecialKey("Enter") so they control submit timing and retries.
   */
  async pasteBuffer(text: string, opts: { guard?: () => boolean; timeoutMs?: number } = {}): Promise<boolean> {
    return this.loadAndPaste(text, opts);
  }

  async pipeOutput(logPath: string): Promise<void> {
    // pipe-pane's shell command runs via /bin/sh -c. Reject control characters
    // that would break out of the single-quote escape (newlines, NULs, etc.);
    // only expect absolute paths produced by getAgendHome() / instanceDir.
    if (/[\x00-\x1f]/.test(logPath)) {
      throw new Error(`Invalid log path (contains control characters): ${JSON.stringify(logPath)}`);
    }
    const escaped = logPath.replace(/'/g, "'\\''");
    await exec(tmuxBinary(), TmuxManager.tmuxArgs([
      "pipe-pane", "-t", tmuxWindowTarget(this.sessionName, this.windowId),
      `cat >> '${escaped}'`,
    ]));
  }

  /** M-5063: the backend's input-box row whose faint text (a prompt suggestion) is left out of captures; null: none. */
  private composerFaint: ComposerFaint | null = null;
  setComposerFaint(composer: ComposerFaint | null): void { this.composerFaint = composer; }

  async capturePane(timeoutMs = LOGIN_TMUX_OP_TIMEOUT_MS): Promise<string> {
    const plain = await this.read({ kind: "capture", session: this.sessionName, window: this.windowId }, timeoutMs);
    const composer = this.composerFaint;
    // M-5063: only when the box shows something after its prompt does a styled read follow, to leave a faint suggestion
    // out (gflow, 12-22: Claude's suggestion read as a draft). A failed styled read keeps the plain capture.
    if (!composer || !composerShowsText(plain, composer)) return plain;
    let styled: string;
    try { styled = await this.read({ kind: "capture", session: this.sessionName, window: this.windowId, styled: true }, timeoutMs); }
    catch { return plain; }
    return withoutFaintComposer(plain, styled, composer);
  }

  /** Capture visible pane with SGR color attributes (`capture-pane -p -e`) for dialogs whose selection is color-only. */
  async capturePaneStyled(timeoutMs = LOGIN_TMUX_OP_TIMEOUT_MS): Promise<string> {
    return this.read({ kind: "capture", session: this.sessionName, window: this.windowId, styled: true }, timeoutMs);
  }

  /** Capture pane content including scrollback history (last N lines). */
  async capturePaneWithHistory(lines: number = 50, timeoutMs = LOGIN_TMUX_OP_TIMEOUT_MS): Promise<string> {
    return this.read({ kind: "capture", session: this.sessionName, window: this.windowId, history: lines }, timeoutMs);
  }

  /**
   * Capture with wrapped lines joined (`-J`): a long OAuth URL that wraps
   * across physical rows comes back as one logical line. Used by login flows,
   * where URL reassembly matters more than screen-faithful geometry.
   */
  async capturePaneJoined(lines: number = 50): Promise<string> {
    return this.read({ kind: "capture", session: this.sessionName, window: this.windowId, history: lines, joined: true });
  }

  getWindowId(): string { return this.windowId; }
  /** M-3175: the pid of this window's pane process (its shell), or null. */
  getPanePid(): Promise<number | null> { return TmuxManager.getPanePid(this.sessionName, this.windowId).catch(() => null); }
}
