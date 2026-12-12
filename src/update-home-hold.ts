/**
 * Prism #5177 (S-261): the boundary before a step that restarts the fleet or installs outside the transaction. Every gate
 * read earlier (the journal at the command's start, at selection) is a snapshot; the step itself acts only after taking
 * the home update lock — the lock an attempt opens under, and S-230's activation takes — and reading the journal again
 * under it. Refused: the lock is released at once and the step never runs. Held: until this process exits, so no attempt
 * can open while the step runs.
 */
export interface HomeHoldDeps {
  acquire(): { ok: true; release(): void } | { ok: false; reason: string };
  /** The journal read now: the refusal text, or null when no attempt stands in the way. */
  unresolved(): string | null;
  /** Registers the release for this process's exit. */
  onExit(release: () => void): void;
}

/** Null: held, go on. A string: refused, and why. */
export function holdHomeForStep(d: HomeHoldDeps): string | null {
  const home = d.acquire();
  if (!home.ok) return home.reason;
  let why: string | null;
  try { why = d.unresolved(); } catch (err) { why = `the update journal can't be read (${(err as Error).message})`; }
  if (why) { home.release(); return why; }
  d.onExit(() => home.release());
  return null;
}
