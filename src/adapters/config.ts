/**
 * The `cli_adapter` setting, kept free of imports so the config loader and validator can use it without pulling in
 * the runtime (the setup host must not be able to reach the daemon).
 */

/** Only enabled locations may reach local workspace selection. */
export function runtimeProblem(value: unknown): string | null {
  return value === undefined || value === "wsl" || value === "windows" ? null : "must be wsl or windows";
}

/** The adapters `cli_adapter` may name. An id is added together with the code that implements it. */
export type CliAdapterId = "tmux";

/** Adapters a `cli_adapter` value may name. */
export const SUPPORTED_CLI_ADAPTERS: readonly CliAdapterId[] = ["tmux"];

/**
 * Why a `cli_adapter` value is refused, or null when it is acceptable. Absent (or null) means `tmux`.
 * One rule for the config validator, the loader and `selectAdapter`. `backend` is the instance's effective backend;
 * `tmux` runs every backend, so it is not consulted yet (an adapter that runs only some backends will judge it here).
 */
export function cliAdapterProblem(value: unknown, _backend?: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return "must be a string";
  if (value === "tmux") return null;
  return `"${value}" is not supported yet (use "tmux", or leave it unset for the default)`;
}

/**
 * Why a Windows runtime agent may not name an adapter, or null when it names none. A Windows agent runs through its own
 * `native_adapter` (`exec` or `pane`); `cli_adapter` is for an agent on this host, so setting
 * it on one is refused at config load instead of being quietly ignored. The one rule for the loader and the validator.
 */
export function windowsAdapterProblem(inst: { cli_adapter?: unknown }): { key: "cli_adapter"; message: string } | null {
  if (inst.cli_adapter !== undefined && inst.cli_adapter !== null) {
    return { key: "cli_adapter", message: "is not accepted for a Windows runtime agent (it runs through native_adapter: exec or pane, and its behaviour does not change)" };
  }
  return null;
}

/**
 * What `cli_adapter` becomes when an agent's Runtime or CLI is switched (`config` is the new configuration, runtime and backend
 * already set). A Windows agent never takes one, and a backend that cannot run it drops it, so the agent goes back to the
 * terminal / native way of running. `skipPermissions` is not touched.
 */
export function adapterAfterRuntimeChange<T extends { cli_adapter?: unknown; runtime?: unknown; backend?: unknown }>(config: T, defaultBackend?: string): T {
  if (config.cli_adapter === undefined || config.cli_adapter === null) return config;
  const backend = (typeof config.backend === "string" ? config.backend : undefined) ?? defaultBackend ?? "claude-code";
  if (config.runtime === "windows" || cliAdapterProblem(config.cli_adapter, backend) !== null) delete config.cli_adapter;
  return config;
}

/**
 * The same rules the config loader and validator apply to an instance, judged on a configuration about to be saved by a Runtime
 * switch: a Windows agent with an adapter, an adapter its backend cannot run. A switch that gives one is
 * refused, so a `fleet.yaml` that would not load again is never written. Null: fine.
 */
export function runtimeConfigProblem(config: { cli_adapter?: unknown; runtime?: unknown; backend?: unknown }, defaultBackend?: string): string | null {
  const backend = (typeof config.backend === "string" ? config.backend : undefined) ?? defaultBackend ?? "claude-code";
  if (config.runtime === "windows") {
    const windows = windowsAdapterProblem(config);
    if (windows) return `${windows.key} ${windows.message}`;
  }
  const adapter = cliAdapterProblem(config.cli_adapter, backend);
  return adapter ? `cli_adapter ${adapter}` : null;
}
