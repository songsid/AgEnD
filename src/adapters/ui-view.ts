import { adapterOf } from "./registry.js";
import type { CliAdapterId } from "./config.js";
import type { InstanceRunner } from "./types.js";

/** What the web UI needs to know about how an instance runs (the status frame carries it per instance). */
export interface AdapterUiView {
  /** The effective `cli_adapter` (an unset one is `tmux`). */
  cli_adapter: CliAdapterId;
  /** There is a terminal pane: attach, pane capture, raw keys and the web terminal make sense. */
  pane_view: boolean;
  /** `acp` only: `skipPermissions` (unset = true): every permission request is allowed once without asking. */
  skip_permissions?: boolean;
  /** `acp`, running: the CLI release the agent reported in its handshake (null: it gave none). */
  acp_cli_version?: string | null;
  /**
   * `acp`, running: the gated behaviours this release is not verified for (#3731 review, must-fix 4), each on its safe path: `ownTool` (own
   * tools ask), `interject` (interjections wait in the queue), `cancelAfterLoad` (cancels are asked again). Empty: everything is verified.
   */
  acp_unverified?: string[];
}

/**
 * The adapter view of one instance. A running instance answers with what its bound adapter can do; one that is not
 * running (or has no adapter bound) answers from its configuration: only `tmux` has a pane.
 */
export function adapterUiView(
  runner: InstanceRunner | undefined,
  config: { cli_adapter?: unknown; skipPermissions?: unknown } | undefined,
  defaults?: { cli_adapter?: unknown; skipPermissions?: unknown },
): AdapterUiView {
  const configured = config?.cli_adapter ?? defaults?.cli_adapter;
  const cli_adapter: CliAdapterId = configured === "acp" ? "acp" : "tmux";
  const bound = runner ? adapterOf(runner) : undefined;
  const pane_view = bound ? bound.capabilities.paneView : cli_adapter === "tmux";
  const acp = bound?.id === "acp" ? bound as unknown as { agentVersion?: string | null; unverifiedBehaviours?(): string[]; health?(): { process: string } } : undefined;
  const version = acp && typeof acp.unverifiedBehaviours === "function" && acp.health?.().process === "running"
    ? { acp_cli_version: acp.agentVersion ?? null, acp_unverified: acp.unverifiedBehaviours() } : {};
  return { cli_adapter, pane_view, ...(cli_adapter === "acp" ? { skip_permissions: (config?.skipPermissions ?? defaults?.skipPermissions) !== false, ...version } : {}) };
}
