import { ensureAgendHome } from "./agend-home.js";
import { closeSync, fsyncSync, openSync, writeSync } from "node:fs";
import { join } from "node:path";

/** Synchronous evidence before shutdown: neither a network nor logger worker is required. */
export function recordFleetFatal(dataDir: string, error: unknown): void {
  ensureAgendHome(dataDir);
  const fd = openSync(join(dataDir, "fleet-fatal.log"), "a", 0o600);
  try {
    writeSync(fd, JSON.stringify({ timestamp: new Date().toISOString(), pid: process.pid,
      argv: process.argv, reason: "uncaughtException", error: String(error),
      stack: error instanceof Error ? error.stack : undefined }) + "\n");
    fsyncSync(fd);
  } finally { closeSync(fd); }
}

interface FleetProcessOptions {
  dataDir: string;
  manager: { stopAll(): Promise<void>; notifyFleetError(message: string): void; noteRequestedShutdown?(): void };
  runtime: Pick<NodeJS.Process, "on" | "exit">;
  describeSignal: () => string;
  console?: Pick<Console, "log" | "error">;
  writeFatal?: typeof recordFleetFatal;
}

/** Identical process policy for cold start and the legacy in-process reload. */
export function installFleetProcessHandlers(options: FleetProcessOptions): { readonly stopping: boolean } {
  const { runtime, manager } = options;
  const output = options.console ?? console;
  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    output.log("\nStopping fleet...");
    // stopAll fences new controls and drains CPU profiles before disposal.
    try {
      await manager.stopAll();
      // Only a completed signal shutdown is an explicit requested boundary.
      // Fatal cleanup below must never manufacture a manual-restart cause.
      manager.noteRequestedShutdown?.();
    } catch (error) { output.error("Shutdown error:", error); }
    runtime.exit(0);
  };
  runtime.on("SIGINT", shutdown);
  runtime.on("SIGTERM", () => {
    output.log(options.describeSignal());
    return shutdown();
  });
  runtime.on("uncaughtException", async error => {
    output.error("Uncaught exception:", error);
    try { (options.writeFatal ?? recordFleetFatal)(options.dataDir, error); }
    catch (writeError) { output.error("Failed to persist fleet fatal reason:", writeError); }
    if (stopping) return;
    stopping = true;
    // Arbitrary uncaught exceptions still leave unknown state and remain fatal.
    await manager.stopAll().catch(() => {});
    runtime.exit(1);
  });
  runtime.on("unhandledRejection", error => {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("409") && message.includes("getUpdates")) {
      output.error("Bot polling conflict (409) — retrying...");
      return;
    }
    output.error("Unhandled rejection (fleet continues):", error);
    if (error instanceof Error && error.stack) output.error(error.stack);
    try {
      manager.notifyFleetError(`⚠️ Fleet caught an unhandled error and kept running:\n\`${message}\`\nSee fleet.log for the stack trace.`);
    } catch (notifyError) { output.error("Failed to report unhandled rejection:", notifyError); }
  });
  return { get stopping() { return stopping; } };
}

/** Deliberate config/tmux refusals are failed starts, not runtime rejections to keep alive. */
export async function startFleetOrExit(
  manager: { startAll(path: string): Promise<void>; stopAll(): Promise<void> },
  path: string,
  runtime: Pick<NodeJS.Process, "exit">,
  output: Pick<Console, "error">,
): Promise<void> {
  try { await manager.startAll(path); }
  catch (error) {
    const { ConfigStartupError } = await import("./config-history.js");
    const { BundledTmuxStartupError } = await import("./bundled-tmux-guard.js");
    // S-1502: no usable tmux means no agent can start: the same refusal, not a rejection that "the fleet continues" from.
    const { TmuxUnavailableError } = await import("./tmux-binary.js");
    const { getLocale } = await import("./locale.js");
    if (error instanceof TmuxUnavailableError) output.error(error.textIn(getLocale()));
    else if (error instanceof ConfigStartupError || error instanceof BundledTmuxStartupError) output.error(error.message);
    else throw error;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([manager.stopAll().catch(() => {}), new Promise<void>(resolve => { timer = setTimeout(resolve, 10_000); })]);
    } finally { if (timer) clearTimeout(timer); }
    runtime.exit(1);
  }
}
