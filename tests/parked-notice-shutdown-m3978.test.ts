import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { releaseProcessFleetLock } from "../src/fleet-lock.js";

vi.mock("../src/fleet-lock.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/fleet-lock.js")>(),
  releaseProcessFleetLock: vi.fn(),
}));

it("an unconfirmed notice drain is logged while later teardown still runs", async () => {
  const root = mkdtempSync(join(tmpdir(), "agend-notice-shutdown-"));
  try {
    // Empty, unstarted manager; process-lock release and instance lifecycle are inert boundaries.
    const fm = new FleetManager(root) as any;
    fm.stopInstancesInBatches = vi.fn(async () => {});
    fm.retirePendingNoncePrompts = vi.fn(async () => {});
    fm.logger = { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() };
    fm.parkedNoticesStore = { dispose: vi.fn(async () => { throw Error("drain timed out"); }) };
    const archived = vi.fn(), flushed = vi.fn();
    fm.topicArchiver = { stop: archived };
    fm.webSessions = { flush: flushed };
    await expect(fm.doStopAll()).resolves.toBeUndefined();
    expect(fm.logger.warn).toHaveBeenCalledWith({ err: expect.any(Error) }, expect.stringContaining("continuing fleet teardown"));
    expect(archived).toHaveBeenCalledOnce(); expect(flushed).toHaveBeenCalledOnce();
    expect(releaseProcessFleetLock).toHaveBeenCalled();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
