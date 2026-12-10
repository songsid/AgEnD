import type { CliBackend } from "../backend/types.js";
import { bindAdapter } from "./registry.js";
import { TmuxAdapter, tmuxCapabilities } from "./tmux-adapter.js";
import { cliAdapterProblem } from "./config.js";
import type { AdapterCapabilities, TmuxRunner } from "./types.js";

/** How to build each adapter's runner; `selectAdapter` calls exactly one. */
export interface AdapterBuilders {
  tmux(): { runner: TmuxRunner; backend: Pick<CliBackend, "getSessionId"> };
}

/**
 * The one place that chooses how an instance runs. `tmux` is the only adapter so far, so every instance gets it; a
 * value that is not supported for the backend throws. It is refused at config load first, so this is the backstop for a
 * config that never went through it. There is no fallback from one adapter to another.
 */
export function selectAdapter(backendName: string, config: { cli_adapter?: unknown }, build: AdapterBuilders): TmuxAdapter {
  const problem = cliAdapterProblem(config.cli_adapter, backendName);
  if (problem) throw new Error(`cli_adapter ${problem}`);
  const { runner, backend } = build.tmux();
  const adapter = new TmuxAdapter(runner, backend, backendName);
  bindAdapter(adapter);
  return adapter;
}

/** What an instance's configured adapter can do, for callers with no running instance (the CLI reading fleet.yaml). */
export function configuredCapabilities(backendName: string, config: { cli_adapter?: unknown }): AdapterCapabilities {
  const problem = cliAdapterProblem(config.cli_adapter, backendName);
  if (problem) throw new Error(`cli_adapter ${problem}`);
  return tmuxCapabilities(backendName);
}

/**
 * The config `selectAdapter` judges. A native Windows pane is the tmux runner's own feature set: it never takes another
 * adapter, whatever the config says (config load already refuses `cli_adapter` on a Windows agent; this is the backstop).
 */
export function adapterConfigOf<T extends { cli_adapter?: unknown }>(config: T, nativePane: boolean): T {
  return nativePane ? { ...config, cli_adapter: undefined } : config;
}
