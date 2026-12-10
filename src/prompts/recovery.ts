import type { DurablePrompt, PromptClaim, PromptOutcome } from "./durable-spec.js";
import type { PromptStore } from "./store.js";

type ReconciledOutcome = Omit<PromptOutcome, "state" | "time"> & {
  state: "done" | "partial" | "failed";
};

export interface PromptRecoveryOwner {
  reconcile(ref: string, executionKey: string): Promise<ReconciledOutcome | null>;
  stillOpen?(ref: string, row: DurablePrompt): Promise<boolean>;
}

interface RecoveryHost {
  ownerFor(service: string): PromptRecoveryOwner | undefined;
  mayResume(kind: string): boolean;
  now(): number;
  rearm(row: DurablePrompt, remainingMs: number): void;
}

export async function reconcilePromptClaim(
  store: PromptStore,
  row: DurablePrompt,
  claim: PromptClaim,
  owner: PromptRecoveryOwner | undefined,
  now: () => number,
  phase: "startup" | "live",
): Promise<void> {
  let answer: ReconciledOutcome | null | undefined;
  try {
    answer = await owner?.reconcile(row.owner.ref, claim.executionKey);
  } catch {
    // An unavailable owner cannot prove the effect failed.
  }
  const time = now();
  const outcome: PromptOutcome = answer && ["done", "partial", "failed"].includes(answer.state)
    ? { ...answer, time }
    : { state: "uncertain", code: phase === "startup" ? "ended-uncertain" : "uncertain-live", fields: {}, time };
  store.record(row.id, claim.executionKey, outcome);
}

/** Run before any durable buttons become pressable. Never call their action code from recovery. */
export async function recoverPromptRows(store: PromptStore, host: RecoveryHost): Promise<void> {
  for (const row of store.openRows()) {
    const owner = host.ownerFor(row.owner.service);
    const attempt = store.latestClaim(row.id);
    if (attempt?.unsettled) {
      await reconcilePromptClaim(store, row, attempt.claim, owner, host.now, "startup");
      continue;
    }
    let now = host.now();
    if (now >= row.deadline) {
      store.endOpen(row.id, "expired", row.deadline);
      continue;
    }
    let live = false;
    if (host.mayResume(row.kind)) {
      try {
        live = await owner?.stillOpen?.(row.owner.ref, row) === true;
      } catch {
        // An unverified owner reference cannot re-arm the prompt.
      }
      now = host.now();
    }
    if (now >= row.deadline) store.endOpen(row.id, "expired", row.deadline);
    else if (live) host.rearm(row, row.deadline - now);
    else store.endOpen(row.id, "ended-restart", now);
  }
}
