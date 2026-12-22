/**
 * Where the AgEnD daemon runs, as the shell sees it.
 *
 * The shell never starts, stops or reads the daemon directly: it asks a `DaemonRuntime`. Today there is one, the
 * local runtime (`local-runtime.ts`): the daemon is a process on this computer, on AgEnD's own Node. The install-time
 * choice of M4 adds two more behind this same interface, without touching the window or the controller:
 *
 *   - WSL: the same five operations through `wsl.exe -d <distro> -- agend …`, and the token read inside the distro;
 *   - native Windows: the daemon as a Windows process.
 *
 * Everything that differs between those places is here: how to run a command, where the fleet's files are, and how
 * to reach its HTTP address. Nothing here knows about Electron.
 */
import type { Secret } from "./secret.js";

/** What one look at the daemon found. */
export interface DaemonProbe {
  /** Something answered HTTP on the fleet's address. Any status counts: a degraded fleet answers 503. */
  answering: boolean;
  /** `/health` said the fleet finished starting. False until then, and whenever nothing answers. */
  startupComplete: boolean;
  /**
   * The process id written in this fleet's own `fleet.pid`, if that process is alive. Null when the file is missing or
   * the process is gone. It is what tells this fleet from another program that happens to answer on the same port.
   */
  pid: number | null;
}

/** A start that was asked for. The daemon is its own process: this only reports how the command that started it ended. */
export interface StartHandle {
  /**
   * Resolves when the start command exits. With no service installed that command IS the daemon, so this resolves
   * when the fleet stops. With a service installed it hands over and exits 0 at once. So an exit means "failed" only
   * with a non-zero code before the fleet ever answered; the controller decides, from probes.
   */
  exited: Promise<{ code: number | null; signal: string | null }>;
}

export interface CommandOutcome {
  ok: boolean;
  /** One line for a person. Never a token or a code. */
  message: string;
}

export interface DaemonRuntime {
  readonly kind: "local";
  /** What the window shows so the person knows which fleet this is, e.g. the fleet's folder. */
  readonly label: string;
  /** The one origin the dashboard may be loaded from, `http://127.0.0.1:<port>`. Fixed for the life of the shell. */
  readonly origin: string;
  /** Where the output of the start command goes, for the person to read after a failed start. */
  readonly startLogPath: string;

  probe(): Promise<DaemonProbe>;
  /** Start this fleet as a process of its own. It must outlive the shell. Throws if the command cannot be run at all. */
  start(): Promise<StartHandle>;
  /** Ask this fleet, and no other, to stop. Resolves when the stop command has finished. */
  stop(): Promise<CommandOutcome>;
  /** A one-time sign-in code for the dashboard, from the running fleet. Throws a message without secrets on failure. */
  issueSigninCode(): Promise<Secret>;
}

/** An error whose message is safe to show and log: it is written here, never copied from a response or a URL. */
export class RuntimeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RuntimeError";
  }
}
