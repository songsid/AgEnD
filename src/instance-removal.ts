/**
 * Capability carried only by authenticated, explicit instance-deletion
 * boundaries. Automatic topology observations must never manufacture one.
 */
const explicitRemovalBrand: unique symbol = Symbol("agend.explicit-instance-removal");

export type ExplicitInstanceRemovalSource = "dashboard-confirmed" | "delete-instance-tool";

export interface ExplicitInstanceRemoval {
  readonly source: ExplicitInstanceRemovalSource;
  /** M-4350: the caller saw that the agent's worktree has uncommitted changes and chose to discard them. Without it,
   *  a worktree with changes (or one whose state can't be read) refuses the whole removal before anything stops. */
  readonly discardChanges: boolean;
  readonly [explicitRemovalBrand]: true;
}

export function authorizeExplicitInstanceRemoval(source: ExplicitInstanceRemovalSource,
  opts: { discardChanges?: boolean } = {}): ExplicitInstanceRemoval {
  return Object.freeze({ source, discardChanges: opts.discardChanges === true, [explicitRemovalBrand]: true as const });
}

/**
 * M-4350 (sub-topic chats §3): a removal refused because the agent's worktree holds work that isn't committed.
 * Nothing was stopped or removed. `changes` is null when the worktree's state couldn't be read.
 */
export class UncommittedWorktreeError extends Error {
  readonly code = "uncommitted_changes";
  constructor(readonly instance: string, readonly path: string, readonly changes: number | null) {
    super(changes === null
      ? `${instance}: AgEnD couldn't read whether its worktree ${path} has uncommitted changes, so nothing was deleted`
      : `${instance}: its worktree ${path} has ${changes} uncommitted change${changes === 1 ? "" : "s"}, so nothing was deleted`);
    this.name = "UncommittedWorktreeError";
  }
}

/**
 * M-4350 (#5082 review r4): a delete without the person's choice to discard, refused because a shell or editor has the
 * agent's worktree open (worktree-in-use.ts). The worktree and the agent stay as they were.
 */
export class WorktreeInUseError extends Error {
  readonly code = "worktree_in_use";
  constructor(readonly instance: string, readonly path: string) {
    super(`${instance}: a shell or editor has its worktree ${path} open, so nothing was deleted`);
    this.name = "WorktreeInUseError";
  }
}

/**
 * M-4350 (#5082 review r6): a delete without the person's choice to discard, refused because one of the agent's own
 * processes is still running after its stop (and couldn't be proven to be the agent's to end). Nothing was deleted.
 */
export class AgentProcessRunningError extends Error {
  readonly code = "agent_process_running";
  constructor(readonly instance: string) {
    super(`${instance}: one of its processes is still running, so nothing was deleted`);
    this.name = "AgentProcessRunningError";
  }
}

export function assertExplicitInstanceRemoval(value: unknown): asserts value is ExplicitInstanceRemoval {
  if (!value || typeof value !== "object" || (value as Partial<ExplicitInstanceRemoval>)[explicitRemovalBrand] !== true) {
    throw new Error("Refusing destructive instance removal without explicit authorization");
  }
}
