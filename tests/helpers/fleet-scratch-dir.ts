/**
 * M-4102: removing a FleetManager's scratch data dir in a test teardown.
 *
 * FleetManager.finishStartup() starts the parked-dialog notice sweep without awaiting it (`void
 * this.parkedNotices.sweep()`), and the sweep always persists `parked-notices.json` through an atomic
 * write (a `<file>.<pid>.<rand>.tmp` sibling, then a rename). A test that removes the dir right after
 * its last assertion races that write: rmSync empties the dir, the tmp file lands, and the final rmdir
 * fails with ENOTEMPTY (CI runs 46970481289, 46999642518, 47002188837).
 *
 * Settle the fleet's own writer first: dispose() waits for the sweep and closes the writer. Any
 * fleet-like object works (a real FleetManager, or one made with Object.create(FleetManager.prototype));
 * one whose store was never created has nothing to wait for. The removal still retries ENOTEMPTY, as a
 * backstop for a writer this helper does not know about.
 */
import { rmSync } from "node:fs";

export async function settleFleetWrites(...fleets: unknown[]): Promise<void> {
  for (const fm of fleets) {
    const store = (fm as { parkedNoticesStore?: { dispose(): Promise<void> } | null } | null)?.parkedNoticesStore;
    await store?.dispose().catch(() => {});
  }
}

/**
 * For a synchronous teardown that does not hold the fleet: retry ENOTEMPTY. It covers one late file only: Node empties the
 * dir once more and then just repeats the rmdir, so a writer that is still at work (another thread) fails all the retries
 * (M-5418). Such a writer has to be stopped, or never started, by the test.
 */
export function removeScratchDirSync(dir: string): void {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
}

export async function removeFleetDir(dir: string, ...fleets: unknown[]): Promise<void> {
  await settleFleetWrites(...fleets);
  removeScratchDirSync(dir);
}
