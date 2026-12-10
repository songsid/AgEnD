/**
 * M-4349 (#5089 review): a Fleet door first task (outbox kind fleet_door_task) is delivered only to the agent its
 * operation made (its door_operation marker), as the person via the door (no from_instance), never as human_control.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager, FLEET_DOOR_TASK_KIND } from "../src/fleet-manager.js";

const dirs: string[] = [];
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function rig(marker: string | undefined) {
  const dataDir = mkdtempSync(join(tmpdir(), "agend-4349-dispatch-")); dirs.push(dataDir);
  vi.stubEnv("AGEND_HOME", dataDir);
  const configPath = join(dataDir, "fleet.yaml");
  writeFileSync(configPath, `instances:\n  notes:\n    working_directory: ${dataDir}\n${marker ? `    door_operation: "${marker}"\n` : ""}`);
  const fm = new FleetManager(dataDir);
  fm.loadConfig(configPath);
  const outbox = { failBeforeBegin: vi.fn(() => true), get: vi.fn(() => ({ state: "delivering" })), retryBeforeBegin: vi.fn(), cancelUnsubmittedRequestTask: vi.fn(() => false) };
  (fm as any).deliveryOutbox = outbox;
  const deliver = vi.spyOn(fm as any, "deliverToInstance").mockResolvedValue(true);
  vi.spyOn(fm as any, "waitForDurableLaneRelease").mockReturnValue(Promise.resolve());
  return { fm, outbox, deliver };
}
const claimed = (over: Record<string, unknown> = {}) => ({
  deliveryId: "d1", operationId: "fleet-door:tok-1:op-1", sourceKey: "fleet-door:tok-1:op-1", sourceInstance: "agend-system",
  targetInstance: "notes", kind: FLEET_DOOR_TASK_KIND, attemptNo: 1, targetDaemonBootId: "b", correlationId: null,
  payload: { type: "fleet_inbound", targetSession: "notes", content: "[Handed over…]\n\nhello",
    meta: { message_id: "fleet-door-op-1", user: "Han (via Muse)", user_id: "muse-door:tok-1", source: "muse-door" } },
  ...over,
});

describe("dispatching a Fleet door first task", () => {
  it("goes to the agent its operation made, as the person via the door (no from_instance, not cross-instance)", async () => {
    const { fm, outbox, deliver } = rig("tok-1:op-1");
    await (fm as any).dispatchDurableDelivery(claimed());
    expect(outbox.failBeforeBegin).not.toHaveBeenCalled();
    expect(deliver).toHaveBeenCalledTimes(1);
    const [target, payload, opts] = deliver.mock.calls[0] as [string, any, any];
    expect(target).toBe("notes");
    expect(payload.meta).toMatchObject({ user: "Han (via Muse)", user_id: "muse-door:tok-1", source: "muse-door", delivery_id: "d1" });
    expect(payload.meta.from_instance).toBeUndefined();
    expect(payload.human_receipt_id ?? payload.meta.human_receipt_id).toBeUndefined();
    expect(opts.isCrossInstance).toBe(false);
    // Fenced up to input: a same-name replacement made while it waits is no longer current.
    expect(opts.stillCurrent()).toBe(true);
    fm.fleetConfig!.instances["notes"]!.door_operation = undefined;
    expect(opts.stillCurrent()).toBe(false);
  });
  it("a same-name replacement (no marker, or another operation's) never receives it: the row fails before input", async () => {
    for (const marker of [undefined, "tok-1:op-2", "tok-2:op-1"]) {
      const { fm, outbox, deliver } = rig(marker);
      await (fm as any).dispatchDurableDelivery(claimed());
      expect(deliver).not.toHaveBeenCalled();
      expect(outbox.failBeforeBegin).toHaveBeenCalledWith("d1", expect.stringMatching(/replaced/));
    }
  });
  it("is refused from any source but agend-system with a fleet-door: key", async () => {
    for (const over of [{ sourceInstance: "notes" }, { sourceKey: "human-control:x", operationId: "human-control:x" }]) {
      const { fm, deliver } = rig("tok-1:op-1");
      await (fm as any).dispatchDurableDelivery(claimed(over)).catch(() => {});
      expect(deliver).not.toHaveBeenCalled();
    }
  });
});
