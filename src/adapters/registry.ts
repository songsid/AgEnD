import type { AdapterCapabilities, AdapterHealth, CliAdapter, InstanceRunner, TmuxRunner } from "./types.js";
import { tmuxCapabilities } from "./tmux-adapter.js";

/** The adapter each runner was built by. Weak: a runner that is dropped takes its entry with it. */
const adapters = new WeakMap<object, CliAdapter>();

export function bindAdapter(adapter: CliAdapter): void {
  adapters.set(adapter.runner, adapter);
}

export function adapterOf(runner: InstanceRunner): CliAdapter | undefined {
  return adapters.get(runner);
}

/**
 * What a running instance's adapter can do. A runner with no adapter bound is a `tmux` daemon built before adapters
 * existed (or a test double for one): `tmux` is the only adapter that ever lacks a binding.
 */
export function capabilitiesOf(runner: InstanceRunner | undefined): AdapterCapabilities {
  return (runner && adapters.get(runner)?.capabilities) ?? tmuxCapabilities("");
}

/** The message a pane-only operation gives when the instance's adapter has no pane. */
export function noPaneMessage(instance: string, operation: string): string {
  return `${operation} is not available for "${instance}": its adapter has no terminal pane.`;
}

/** Interrupt the running turn through the instance's adapter (the daemon's own cancel key when none is bound). */
export function cancelRunner(runner: InstanceRunner): Promise<void> {
  const adapter = adapters.get(runner);
  return adapter ? adapter.cancel() : runner.sendEscape();
}

/** Whether the instance's CLI process runs, asked of its adapter (the daemon's own process state when none is bound). */
export function processStatusOf(runner: InstanceRunner): AdapterHealth["process"] {
  const adapter = adapters.get(runner);
  return adapter ? adapter.health().process : runner.getProcessStatus();
}

/**
 * The tmux runner behind `runner`, for request-context code aimed at that one instance (its start, its retirement, a Hub reply input
 * to it). A runner another adapter built is never one: it throws instead of letting a Daemon-only call reach it. Those paths are
 * unreachable for such a runner in practice (its `captureRequestContextIdle` is null, so activation refuses while one runs, and a start
 * with request context installed is refused); this is the backstop that keeps it a refusal rather than a TypeError.
 *
 * A loop over every instance uses `requestContextTmuxRunnerOrSkip` instead: one instance on another adapter must not fail it.
 */
export function requestContextTmuxRunner<T extends InstanceRunner | undefined>(runner: T): T extends undefined ? TmuxRunner | undefined : TmuxRunner {
  const bound = runner ? adapters.get(runner) : undefined;
  if (bound && bound.id !== "tmux") throw new Error(`Request context is not available for an instance that runs over ${bound.id}`);
  return runner as unknown as T extends undefined ? TmuxRunner | undefined : TmuxRunner;
}

/**
 * The tmux runner behind `runner`, or undefined when another adapter built it (or there is none): for a loop over every instance, which
 * skips that runner. Only a call aimed at that one instance gets the refusal (`requestContextTmuxRunner`).
 */
export function requestContextTmuxRunnerOrSkip(runner: InstanceRunner | undefined): TmuxRunner | undefined {
  const bound = runner ? adapters.get(runner) : undefined;
  return bound && bound.id !== "tmux" ? undefined : runner as unknown as TmuxRunner | undefined;
}
