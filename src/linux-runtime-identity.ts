// Target bundles must not import the Fleet pane protocol. Its Windows worker
// also has an executable entry point when bundled into the same file.
import type { CliId } from "./cli-registry.js";

// #5285 limits both launch modes to the first two Linux adapters, independently
// of which providers can be installed or signed in on a Windows Runtime.
export const linuxAdapters = ["codex", "claude-code"] as const satisfies readonly CliId[];

export const linuxMachineId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
