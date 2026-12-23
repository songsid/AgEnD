import { UnsupportedCliError, type CliBackend } from "../backend/types.js";
import { bindAdapter } from "./registry.js";
import { TmuxAdapter, tmuxCapabilities } from "./tmux-adapter.js";
import { acpAccountProblem, cliAdapterProblem } from "./config.js";
import { acpProfileFor } from "./acp/profiles.js";
import type { AcpAdapter } from "./acp/acp-adapter.js";
import type { AdapterCapabilities, TmuxRunner } from "./types.js";

/** How to build each adapter's runner; `selectAdapter` calls exactly one. */
export interface AdapterBuilders {
  tmux(): { runner: TmuxRunner; backend: Pick<CliBackend, "getSessionId"> };
  /** Builds an `AcpAdapter` (and the runner it hosts) for the backend's ACP profile. */
  acp?(): AcpAdapter;
}

/**
 * An instance whose `cli_adapter` this build cannot run (a value written by a newer AgEnD, then rolled back; or a typo). Only that
 * instance is refused: it stays stopped with this message, which names the field and the value, and the rest of the fleet loads and
 * starts. It is an `UnsupportedCliError`, so an unattended start is not retried: nothing changes until the configuration does.
 */
export class UnsupportedAdapterError extends UnsupportedCliError {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedAdapterError";
  }
}

/** The refusal for an instance whose configured `cli_adapter` is not supported for its backend, or null when it can start. */
export function adapterRefusal(name: string, backendName: string, config: { cli_adapter?: unknown; backend_options?: unknown }): UnsupportedAdapterError | null {
  const problem = cliAdapterProblem(config.cli_adapter, backendName) ?? acpAccountProblem(config, backendName);
  return problem ? new UnsupportedAdapterError(`instances.${name}.cli_adapter: ${problem}`) : null;
}

/**
 * The one place that chooses how an instance runs: `tmux` unless the instance says `cli_adapter: acp`. A value that
 * is not supported for the backend throws. The fleet refuses such an instance before it starts it, so this is the
 * backstop for a caller that did not ask first. There is no fallback from one adapter to the other.
 */
export function selectAdapter(backendName: string, config: { cli_adapter?: unknown }, build: AdapterBuilders): TmuxAdapter | AcpAdapter {
  const problem = cliAdapterProblem(config.cli_adapter, backendName);
  if (problem) throw new UnsupportedAdapterError(`cli_adapter ${problem}`);
  if (config.cli_adapter === "acp") {
    if (!build.acp) throw new Error("cli_adapter acp is not available here");
    const adapter = build.acp();
    bindAdapter(adapter);
    return adapter;
  }
  const { runner, backend } = build.tmux();
  const adapter = new TmuxAdapter(runner, backend, backendName);
  bindAdapter(adapter);
  return adapter;
}

/** What an instance's configured adapter can do, for callers with no running instance (the CLI reading fleet.yaml). */
export function configuredCapabilities(backendName: string, config: { cli_adapter?: unknown }): AdapterCapabilities {
  const problem = cliAdapterProblem(config.cli_adapter, backendName);
  if (problem) throw new Error(`cli_adapter ${problem}`);
  if (config.cli_adapter === "acp") return acpProfileFor(backendName)!.capabilities;
  return tmuxCapabilities(backendName);
}

/**
 * The config `selectAdapter` judges. A native Windows pane is the tmux runner's own feature set: it never takes another
 * adapter, whatever the config says (config load already refuses `cli_adapter` on a Windows agent; this is the backstop).
 */
export function adapterConfigOf<T extends { cli_adapter?: unknown }>(config: T, nativePane: boolean): T {
  return nativePane ? { ...config, cli_adapter: undefined } : config;
}
