/**
 * #3145's fleet seams for the Hub representative: DeliveryOptions.beforeInput runs after the storm/idle gates and
 * immediately before the IPC hand-off (false sends nothing), the Hub question's cross-instance payload, and the
 * report_result hook (reserved target + live Hub id + the designated caller; everything else takes the ordinary route).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { outboundHandlers } from "../src/outbound-handlers.js";
import { HUB_ANSWER_UNKNOWN, HUB_REPORT_TARGET } from "../src/hub-report-target.js";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("beforeInput in the delivery facade", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date("2026-11-06T00:00:00Z")); });
  afterEach(() => vi.useRealTimers());
  function manager() {
    const fm = new FleetManager("/tmp/agend-hub-representative-fleet-test");
    vi.spyOn(fm.lifecycle, "isPaused").mockReturnValue(false);
    (fm as any).instanceStateCache.set("worker", { state: "idle", observedAt: Date.now(), receivedAt: Date.now() });
    const order: string[] = [];
    (fm as any).sendWhenConnected = vi.fn(async () => { order.push("send"); return true; });
    return { fm, order };
  }

  it("runs only after the storm hold clears and only at the connected hand-off; false sends nothing", async () => {
    const { fm, order } = manager();
    (fm as any).sendWhenConnected = (FleetManager.prototype as any).sendWhenConnected; // the real hand-off
    const ipc = { connected: true, send: vi.fn((p: { type?: string }) => { if (p.type === "fleet_inbound") order.push("send"); return true; }) };
    (fm as any).instanceIpcClients.set("worker", ipc);
    fm.stormWindow.recordServerDead("worker", ["worker"]);
    const before = vi.fn(async () => { order.push("beforeInput"); return true; });
    const delivery = (fm as any).deliverWithIdleGate("worker", { type: "fleet_inbound" }, 5, 0, false, undefined, undefined, before);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(before).not.toHaveBeenCalled(); // never a lease while the delivery is still held
    fm.stormWindow.markRecovered("worker");
    await expect(delivery).resolves.toBe(true);
    expect(order).toEqual(["beforeInput", "send"]);

    const refused = vi.fn(async () => false);
    const second = (fm as any).deliverWithIdleGate("worker", { type: "fleet_inbound" }, 5, 0, false, undefined, undefined, refused);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(second).resolves.toBe(false);
    expect(refused).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["beforeInput", "send"]); // the refused one sent nothing
    fm.stormWindow.shutdown();
  });

  it("requires matching consent and an approval for this policy version, while preserving a legacy share", async () => {
    const { fm } = manager();
    try {
      (fm as any).fleetConfig = { instances: { worker: { backend: "claude-code" } } };
      const deliver = vi.spyOn(fm, "deliverToInstance").mockResolvedValue(true);
      const consent = { exposureId: "share", consentId: "original" };
      const input = { sharingConsent: consent, agent: "worker", correlationId: "hub-test", text: "Question",
        stillCurrent: () => true, beforeInput: async () => true };
      const policy = { level: 3, version: 3, text: "Ask first" };
      for (const view of [null, { ...consent, legacy: false, policy: null },
        { ...consent, consentId: "changed", policy }, { ...consent, policy }]) {
        (fm as any).hubMemberExposureApi = { sharingPolicy: () => view };
        expect(await (fm as any).deliverHubQuestion({ ...input, ownerDecisionVersion: 2 })).toBe(false);
      }
      expect(deliver).not.toHaveBeenCalled();
      expect(await (fm as any).deliverHubQuestion({ ...input, ownerDecisionVersion: 3 })).toBe(true);
      const replaceDuringInput = vi.fn(async () => {
        (fm as any).hubMemberExposureApi = { sharingPolicy: () => ({ ...consent, policy: { ...policy, version: 4 } }) };
        return true;
      });
      await (fm as any).deliverHubQuestion({ ...input, ownerDecisionVersion: 3, beforeInput: replaceDuringInput });
      const options = deliver.mock.calls[1][2];
      await expect(options!.beforeInput!()).resolves.toBe(false);
      expect(replaceDuringInput).toHaveBeenCalledOnce();
      (fm as any).hubMemberExposureApi = { sharingPolicy: () => ({ ...consent, legacy: true, policy: null }) };
      expect(await (fm as any).deliverHubQuestion(input)).toBe(true);
      expect(deliver.mock.calls[2][1].content).toBe(input.text);
      expect(deliver.mock.calls[2][1].meta).not.toHaveProperty("hub_sharing_policy");
    } finally { fm.stormWindow.shutdown(); }
  });

  it("#3147 review: during an IPC reconnect wait no lease is taken; the hook runs once the client is connected", async () => {
    const { fm, order } = manager();
    (fm as any).sendWhenConnected = (FleetManager.prototype as any).sendWhenConnected;
    const down = { connected: false, send: vi.fn(() => false) };
    (fm as any).instanceIpcClients.set("worker", down);
    const before = vi.fn(async () => { order.push("beforeInput"); return true; });
    const delivery = (fm as any).deliverWithIdleGate("worker", { type: "fleet_inbound" }, 5, 0, false, undefined, undefined, before);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(before).not.toHaveBeenCalled(); // still reconnecting: nothing spent
    const up = { connected: true, send: vi.fn(() => { order.push("send"); return true; }) };
    (fm as any).instanceIpcClients.set("worker", up); // a reconnect replaces the client
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(delivery).resolves.toBe(true);
    expect(order).toEqual(["beforeInput", "send"]);
    fm.stormWindow.shutdown();
  });

  it("#3147 review: once the intent is spent, a client lost or a fence moved during the hook is a single failed attempt, never retried", async () => {
    const { fm } = manager();
    (fm as any).sendWhenConnected = (FleetManager.prototype as any).sendWhenConnected;
    const ipc = { connected: true, send: vi.fn(() => true) };
    (fm as any).instanceIpcClients.set("worker", ipc);
    const before = vi.fn(async () => { ipc.connected = false; return true; }); // the client drops while the lease is fetched
    const delivery = (fm as any).deliverWithIdleGate("worker", { type: "fleet_inbound" }, 5, 0, false, undefined, undefined, before);
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(delivery).resolves.toBe(false);
    expect(before).toHaveBeenCalledTimes(1);
    expect(ipc.send).not.toHaveBeenCalled();

    let fenced = false;
    const ipc2 = { connected: true, send: vi.fn(() => true) };
    (fm as any).instanceIpcClients.set("worker", ipc2);
    const fencing = vi.fn(async () => { fenced = true; return true; }); // e.g. consent withdrawn during the lease
    const second = (fm as any).deliverWithIdleGate("worker", { type: "fleet_inbound" }, 5, 0, false, () => !fenced, undefined, fencing);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(second).resolves.toBe(false);
    expect(ipc2.send).not.toHaveBeenCalled();
    fm.stormWindow.shutdown();
  });

  it("a cancel that lands during beforeInput drops the delivery unsent", async () => {
    const { fm } = manager();
    (fm as any).sendWhenConnected = (FleetManager.prototype as any).sendWhenConnected;
    const ipc = { connected: true, send: vi.fn(() => true) };
    (fm as any).instanceIpcClients.set("worker", ipc);
    const before = vi.fn(async () => { (fm as any).deliveryEpochs.set("worker", 1); return true; });
    const delivery = (fm as any).deliverWithIdleGate("worker", { type: "fleet_inbound" }, 5, 0, false, undefined, undefined, before);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(delivery).resolves.toBe(false);
    expect(before).toHaveBeenCalledTimes(1);
    expect(ipc.send).not.toHaveBeenCalled();
    fm.stormWindow.shutdown();
  });

  it("a Hub question is an ordinary cross-instance delivery from the reserved Hub sender, with its correlation id", async () => {
    const { fm } = manager();
    (fm as any).fleetConfig = { instances: { worker: { working_directory: "/tmp/w", backend: "claude-code" } } };
    const deliver = vi.spyOn(fm, "deliverToInstance").mockResolvedValue(true);
    const beforeInput = async () => true, stillCurrent = () => true;
    const roomContextGeneration = "a8bca560-2787-4e3b-9c50-ec674f10cd72";
    await expect((fm as any).deliverHubQuestion({ agent: "worker", correlationId: "hub-0000", text: "Q", beforeInput, stillCurrent, roomContextGeneration })).resolves.toBe(true);
    const [name, payload, options] = deliver.mock.calls[0]!;
    expect(name).toBe("worker");
    expect(payload).toMatchObject({ type: "fleet_inbound", content: "Q", meta: { from_instance: HUB_REPORT_TARGET, correlation_id: "hub-0000", requires_reply: "true", hub_room_context_generation: roomContextGeneration } });
    expect(options).toMatchObject({ isCrossInstance: true, beforeInput: expect.any(Function), stillCurrent });
    // Not a configured instance, or a Windows agent (no pre-input hook there): never delivered.
    await expect((fm as any).deliverHubQuestion({ agent: "gone", correlationId: "hub-1", text: "Q", beforeInput, stillCurrent })).resolves.toBe(false);
    (fm as any).fleetConfig.instances.win = { working_directory: "C:/w", runtime: "windows" };
    await expect((fm as any).deliverHubQuestion({ agent: "win", correlationId: "hub-2", text: "Q", beforeInput, stillCurrent })).resolves.toBe(false);
    expect(deliver).toHaveBeenCalledTimes(1);
    fm.stormWindow.shutdown();
  });

  it("snapshots the local sharing policy separately for each Hub question", async () => {
    const { fm } = manager();
    try {
      (fm as any).fleetConfig = { instances: { worker: { backend: "claude-code" } } };
      const deliver = vi.spyOn(fm, "deliverToInstance").mockResolvedValue(true);
      const sharingConsent = { exposureId: "exposure", consentId: "local-consent" };
      const input = { sharingConsent, agent: "worker", text: "Question", stillCurrent: () => true, beforeInput: async () => true };
      for (const [version, text] of [[1, "只談進度。"], [2, "Share the release date."]] as const) {
        (fm as any).hubMemberExposureApi = { sharingPolicy: () => ({ ...sharingConsent, legacy: false, policy: { level: 2, version, text } }) };
        await (fm as any).deliverHubQuestion({ ...input, correlationId: "hub-" + version });
      }
      expect(deliver.mock.calls.map(call => call[1].content)).toEqual([
        "[Sharing policy · level 2 · v1]\n只談進度。\n[End sharing policy]\n\nQuestion",
        "[Sharing policy · level 2 · v2]\nShare the release date.\n[End sharing policy]\n\nQuestion",
      ]);
      expect(deliver.mock.calls[1][1].meta).toMatchObject({hub_sharing_policy: "answer-only"});
    } finally { fm.stormWindow.shutdown(); }
  });

  it("#3147 review: the lifecycle token is durable across restarts and never revives after replacement or A→B→A", () => {
    const home = mkdtempSync(join(tmpdir(), "agend-hub-token-"));
    try {
      const made: FleetManager[] = [];
      const make = (instances: Record<string, unknown>) => {
        const fm = new FleetManager(home);
        (fm as any).fleetConfig = { instances };
        made.push(fm);
        return fm;
      };
      const a = { working_directory: "/tmp/w", backend: "claude-code", display_name: "W" };
      const fm1 = make({ worker: { ...a } });
      const token = (fm1 as any).hubAgentToken("worker");
      expect(token).toMatch(/^[0-9a-f]{64}$/);
      expect((fm1 as any).hubAgentToken("missing")).toBeNull();
      expect(statSync(join(home, "hub-member", "agent-incarnations.json")).mode & 0o777).toBe(0o600);
      // Restart: the same agent keeps its token; a label change does not matter.
      const fm2 = make({ worker: { ...a, display_name: "Renamed" } });
      expect((fm2 as any).hubAgentToken("worker")).toBe(token);
      // Removed (a reload without it), then re-added with the very same name and config, then a restart: a new token.
      (fm2 as any).fleetConfig = { instances: {} };
      (fm2 as any).observeHubAgentIncarnations();
      const fm3 = make({ worker: { ...a } });
      const readded = (fm3 as any).hubAgentToken("worker");
      expect(readded).not.toBe(token);
      expect((make({ worker: { ...a } }) as any).hubAgentToken("worker")).toBe(readded);
      // A → B → A (folder): every change seen by the running fleet rotates it; going back never revives the old one.
      (fm3 as any).fleetConfig = { instances: { worker: { ...a, working_directory: "/tmp/other" } } };
      (fm3 as any).observeHubAgentIncarnations();
      const moved = (fm3 as any).hubAgentToken("worker");
      (fm3 as any).fleetConfig = { instances: { worker: { ...a } } };
      (fm3 as any).observeHubAgentIncarnations();
      const back = (fm3 as any).hubAgentToken("worker");
      expect(new Set([token, readded, moved, back]).size).toBe(4);
      // Removing it through the fleet (remove_instance) forgets it as well.
      (fm3 as any).forgetHubAgentIncarnation("worker");
      const after = (fm3 as any).hubAgentToken("worker");
      expect(after).not.toBe(back);
      // No configuration loaded yet (startup): nothing is forgotten.
      const fm4 = new FleetManager(home);
      made.push(fm4);
      (fm4 as any).observeHubAgentIncarnations();
      (fm4 as any).fleetConfig = { instances: { worker: { ...a } } };
      expect((fm4 as any).hubAgentToken("worker")).toBe(after);
      for (const fm of made) fm.stormWindow.shutdown();
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});

describe("#3147 r2: a failed incarnation write never revives old consent", () => {
  function home() { return mkdtempSync(join(tmpdir(), "agend-hub-inc-")); }
  const a = { working_directory: "/tmp/w", backend: "claude-code" };
  const make = (dir: string, instances: Record<string, unknown>) => { const fm = new FleetManager(dir); (fm as any).fleetConfig = { instances }; return fm; };
  const block = (dir: string) => mkdirSync(join(dir, "hub-member", `agent-incarnations.json.${process.pid}.tmp`), { recursive: true });
  const unblock = (dir: string) => rmSync(join(dir, "hub-member", `agent-incarnations.json.${process.pid}.tmp`), { recursive: true, force: true });

  it("A → B → A with the write failing: the original token never returns (same process, and after a restart)", () => {
    const dir = home();
    try {
      const fm = make(dir, { worker: { ...a } });
      const original = (fm as any).hubAgentToken("worker");
      expect(original).toMatch(/^[0-9a-f]{64}$/);
      block(dir);
      (fm as any).fleetConfig = { instances: { worker: { ...a, working_directory: "/tmp/b" } } };
      (fm as any).observeHubAgentIncarnations();
      expect((fm as any).hubAgentToken("worker")).toBeNull();
      (fm as any).fleetConfig = { instances: { worker: { ...a } } };
      (fm as any).observeHubAgentIncarnations();
      expect((fm as any).hubAgentToken("worker")).not.toBe(original);
      expect((make(dir, { worker: { ...a } }) as any).hubAgentToken("worker")).not.toBe(original); // restart, still blocked
      unblock(dir);
      const after = (make(dir, { worker: { ...a } }) as any).hubAgentToken("worker"); // restart, writable again
      expect(after).toMatch(/^[0-9a-f]{64}$/);
      expect(after).not.toBe(original);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("removal with the write failing, then the same name and config re-added after a restart: a new token", () => {
    const dir = home();
    try {
      const fm = make(dir, { worker: { ...a } });
      const original = (fm as any).hubAgentToken("worker");
      block(dir);
      (fm as any).fleetConfig = { instances: {} };
      (fm as any).observeHubAgentIncarnations();
      unblock(dir);
      const readded = (make(dir, { worker: { ...a } }) as any).hubAgentToken("worker");
      expect(readded).toMatch(/^[0-9a-f]{64}$/);
      expect(readded).not.toBe(original);
      // remove_instance's own path: the same, strict.
      const fm2 = make(dir, { worker: { ...a } });
      block(dir);
      expect(() => (fm2 as any).forgetHubAgentIncarnation("worker", true)).not.toThrow(); // cleared: durable
      unblock(dir);
      expect((make(dir, { worker: { ...a } }) as any).hubAgentToken("worker")).not.toBe(readded);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it.skipIf(process.getuid?.() === 0)("nothing writable at all: a save/removal is refused, and this process hands out no token", () => {
    const dir = home();
    try {
      const fm = make(dir, { worker: { ...a } });
      expect((fm as any).hubAgentToken("worker")).toMatch(/^[0-9a-f]{64}$/);
      chmodSync(join(dir, "hub-member"), 0o500); // neither the write nor removing the file can happen
      (fm as any).fleetConfig = { instances: { worker: { ...a, working_directory: "/tmp/b" } } };
      expect(() => (fm as any).observeHubAgentIncarnations(true)).toThrow(/not saved/);   // saveFleetConfig's fence
      expect(() => (fm as any).forgetHubAgentIncarnation("worker", true)).toThrow(/refusing/); // removeInstance's
      (fm as any).fleetConfig = { instances: { worker: { ...a } } };
      expect((fm as any).hubAgentToken("worker")).toBeNull(); // the old id is still on disk: never handed out again here
    } finally { chmodSync(join(dir, "hub-member"), 0o700); rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("M-2451 (#3147 residual): an invalidation hub-member/ could not keep survives a restart", () => {
  const a = { working_directory: "/tmp/w", backend: "claude-code" };
  const make = (dir: string, instances: Record<string, unknown>) => { const fm = new FleetManager(dir); (fm as any).fleetConfig = { instances }; return fm; };
  const marker = (dir: string) => existsSync(join(dir, "hub-member-invalidate.pending"));

  it.skipIf(process.getuid?.() === 0)("A → B → A with hub-member/ unwritable: no restart revives the original token", () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-hub-2451-"));
    try {
      const original = (make(dir, { worker: { ...a } }) as any).hubAgentToken("worker");
      expect(original).toMatch(/^[0-9a-f]{64}$/);
      chmodSync(join(dir, "hub-member"), 0o500);
      const fm = make(dir, { worker: { ...a } });
      expect((fm as any).hubAgentToken("worker")).toBeNull();   // this process cannot rewrite it: no token, fail closed
      (fm as any).fleetConfig = { instances: { worker: { ...a, working_directory: "/tmp/b" } } };   // a hand edit, reloaded
      (fm as any).observeHubAgentIncarnations();
      expect(marker(dir)).toBe(true);   // the withdrawal is recorded outside hub-member/
      // The file is back to A (hand edit), then a restart while hub-member/ is still unwritable: nothing handed out.
      expect((make(dir, { worker: { ...a } }) as any).hubAgentToken("worker")).toBeNull();
      chmodSync(join(dir, "hub-member"), 0o700);
      // A restart once it is writable: every incarnation was cleared first, so a new token, never the original.
      const after = (make(dir, { worker: { ...a } }) as any).hubAgentToken("worker");
      expect(after).toMatch(/^[0-9a-f]{64}$/);
      expect(after).not.toBe(original);
      expect(marker(dir)).toBe(false);
      expect((make(dir, { worker: { ...a } }) as any).hubAgentToken("worker")).toBe(after);   // and it then lasts
    } finally { chmodSync(join(dir, "hub-member"), 0o700); rmSync(dir, { recursive: true, force: true }); }
  });

  it.skipIf(process.getuid?.() === 0)("a removal with hub-member/ unwritable, then re-added and restarted: a new token", () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-hub-2451-"));
    try {
      const fm = make(dir, { worker: { ...a } });
      const original = (fm as any).hubAgentToken("worker");
      chmodSync(join(dir, "hub-member"), 0o500);
      (fm as any).fleetConfig = { instances: {} };
      (fm as any).observeHubAgentIncarnations();
      expect(marker(dir)).toBe(true);
      chmodSync(join(dir, "hub-member"), 0o700);
      const readded = (make(dir, { worker: { ...a } }) as any).hubAgentToken("worker");
      expect(readded).toMatch(/^[0-9a-f]{64}$/);
      expect(readded).not.toBe(original);
    } finally { chmodSync(join(dir, "hub-member"), 0o700); rmSync(dir, { recursive: true, force: true }); }
  });

  it("control: an ordinary restart with nothing pending keeps the token and writes no marker", () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-hub-2451-"));
    try {
      const token = (make(dir, { worker: { ...a } }) as any).hubAgentToken("worker");
      expect((make(dir, { worker: { ...a } }) as any).hubAgentToken("worker")).toBe(token);
      expect(marker(dir)).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("report_result to the Hub", () => {
  function call(ctx: Record<string, unknown>, args: Record<string, unknown>, meta: Record<string, unknown> = { instanceName: "rep" }) {
    return new Promise<{ result: unknown; error?: string }>((resolve) => {
      void outboundHandlers.get("report_result")!(ctx as never, args, (result: unknown, error?: string) => resolve({ result, error }), meta as never);
    });
  }
  const base = () => ({ logger: { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} }, fleetConfig: { instances: {} }, instanceIpcClients: new Map(), sessionRegistry: new Map() });

  it("a live Hub id from its agent is answered by the hook; anything else takes the ordinary route", async () => {
    const hubReport = vi.fn((input: { correlationId: string; caller: string; text: string }) =>
      input.correlationId === "hub-live" && input.caller === "rep" ? Promise.resolve({ ok: true as const, message: "Delivered to the Hub asker." }) : null);
    const ctx = { ...base(), hubReport };
    expect(await call(ctx, { target_instance: HUB_REPORT_TARGET, correlation_id: "hub-live", summary: "The answer", artifacts: "a.txt" }))
      .toEqual({ result: { sent: true, target: HUB_REPORT_TARGET, correlation_id: "hub-live", message: "Delivered to the Hub asker." }, error: undefined });
    expect(hubReport).toHaveBeenLastCalledWith({ correlationId: "hub-live", caller: "rep", text: "The answer\n\nArtifacts: a.txt", callerCurrent: expect.any(Function) });
    // Not claimed (another caller, an unknown id): refused with the reason, never "not found" (M-3637).
    expect((await call(ctx, { target_instance: HUB_REPORT_TARGET, correlation_id: "hub-live", summary: "x" }, { instanceName: "other" })).error).toBe(HUB_ANSWER_UNKNOWN);
    expect((await call(ctx, { target_instance: HUB_REPORT_TARGET, correlation_id: "hub-gone", summary: "x" })).error).toBe(HUB_ANSWER_UNKNOWN);
    // No correlation id, an external MCP session sending as the agent, or another target: never asked.
    hubReport.mockClear();
    expect((await call(ctx, { target_instance: HUB_REPORT_TARGET, summary: "x" })).error).toMatch(/not found/);
    expect((await call(ctx, { target_instance: HUB_REPORT_TARGET, correlation_id: "hub-live", summary: "x" }, { instanceName: "rep", senderSessionName: "ext" })).error).toMatch(/not found/);
    expect((await call(ctx, { target_instance: "peer", correlation_id: "hub-live", summary: "x" })).error).toMatch(/not found/);
    expect(hubReport).not.toHaveBeenCalled();
  });

  it("#3147 review: the source-daemon generation fence — a retired generation never claims; the current one is rechecked later", async () => {
    let boot = "boot-2";
    const hubReport = vi.fn((input: { callerCurrent(): boolean }) => Promise.resolve({ ok: true as const, message: String(input.callerCurrent()) }));
    const ctx = { ...base(), hubReport, getDaemonBootId: () => boot };
    expect(await call(ctx, { target_instance: HUB_REPORT_TARGET, correlation_id: "hub-live", summary: "x" }, { instanceName: "rep", sourceDaemonBootId: "retired-boot" }))
      .toEqual({ result: null, error: "Source daemon generation is no longer current; outcome is unknown" });
    expect(hubReport).not.toHaveBeenCalled();
    const ok = await call(ctx, { target_instance: HUB_REPORT_TARGET, correlation_id: "hub-live", summary: "x" }, { instanceName: "rep", sourceDaemonBootId: "boot-2" });
    expect(ok.result).toMatchObject({ sent: true, message: "true" });
    const { callerCurrent } = hubReport.mock.calls[0]![0];
    boot = "boot-3"; // the agent's daemon restarted while the answer was being released
    expect(callerCurrent()).toBe(false);
  });

  it("a claimed id the Hub refuses tells the agent so", async () => {
    const ctx = { ...base(), hubReport: () => Promise.resolve({ ok: false as const, message: "Not delivered to the Hub asker" }) };
    expect(await call(ctx, { target_instance: HUB_REPORT_TARGET, correlation_id: "hub-x", summary: "x" })).toEqual({ result: null, error: "Not delivered to the Hub asker" });
  });
});


describe("Hub contact window at the Fleet handoff", () => {
  it("activates at the daemon's write (M-3660: not while the question waits), persists across Fleet replacement, and a successful matching report closes it", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hub-contact-fleet-"));
    const fm = new FleetManager(dir), restored = new FleetManager(dir);
    try {
      (fm as any).fleetConfig = { instances: { worker: {} } };
      let hook: (() => Promise<boolean>) | undefined;
      let beforeWrite: (() => Promise<() => boolean>) | undefined;
      (fm.daemons as Map<string, unknown>).set("worker", {
        registerHubContactAdmission: (_id: string, _body: string, admit: () => Promise<() => boolean>) => { beforeWrite = admit; },
        releaseHubContactAdmission() {},
      });
      vi.spyOn(fm, "deliverToInstance").mockImplementation(async (_name, _payload, options) => { hook = options?.beforeInput; return true; });
      await (fm as any).deliverHubQuestion({ agent: "worker", correlationId: "hub-first", text: "Q", stillCurrent: () => true, inputCurrent: () => true, beforeInput: async () => true });
      expect(fm.hubContactRestricted("worker")).toBe(false); // queued/waiting delivery is not input
      expect(await hook!()).toBe(true);
      expect(fm.hubContactRestricted("worker")).toBe(false); // M-3660: handed to the daemon, still waiting for the idle pane
      expect((await beforeWrite!())()).toBe(true);
      (fm as any).hubQuestionInput("worker", "hub-first");    // the daemon's hub_question_input, just before its write
      expect(restored.hubContactRestricted("worker")).toBe(true);
      (fm as any).hubReports = () => Promise.resolve({ ok: false });
      await fm.hubReport({ caller: "worker", correlationId: "hub-first", text: "invalid", callerCurrent: () => true });
      expect(fm.hubContactRestricted("worker")).toBe(true);
      (fm as any).hubReports = () => Promise.resolve({ ok: true });
      await fm.hubReport({ caller: "worker", correlationId: "hub-first", text: "answer", callerCurrent: () => true });
      expect(fm.hubContactRestricted("worker")).toBe(true);   // M-3660: inside its own running turn the answer lifts nothing
      (fm as any).hubQuestionTurnEnded("worker", "hub-first");
      await (fm as any).contactWindows().drain();
      expect(fm.hubContactRestricted("worker")).toBe(false);
      (fm as any).hubAnswerTurns.set("worker", null); await (fm as any).contactWindows().begin("worker", "hub-late");   // a window outside any turn (the daemon said none runs)
      await fm.hubReport({ caller: "worker", correlationId: "hub-late", text: "answer", callerCurrent: () => true });
      await (fm as any).contactWindows().drain();
      expect(fm.hubContactRestricted("worker")).toBe(false);  // …a successful matching report still closes it
    } finally { await (fm as any).hubContactWindows?.drain(); fm.stormWindow.shutdown(); restored.stormWindow.shutdown(); rmSync(dir, { recursive: true, force: true }); }
  });
  it("does not open a window for a declined input or an opted-out share", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hub-contact-fleet-")), fm = new FleetManager(dir);
    try {
      (fm as any).fleetConfig = { instances: { worker: {} } };
      vi.spyOn(fm, "deliverToInstance").mockImplementation(async (_name, _payload, options) => { await options?.beforeInput?.(); return true; });
      for (const [before, limit] of [[false, true], [true, false]]) {
        await (fm as any).deliverHubQuestion({ agent: "worker", correlationId: "hub-first", text: "Q", contactLimit: limit, stillCurrent: () => true, beforeInput: async () => before });
        expect(fm.hubContactRestricted("worker")).toBe(false);
        if (!limit) { (fm as any).hubQuestionInput("worker", "hub-first", false); expect(fm.hubContactRestricted("worker")).toBe(false); } // opted out (meta): the write opens nothing
      }
    } finally { fm.stormWindow.shutdown(); rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("S-230 accepted Hub input admission",()=>{
 it("the actual Fleet facade waits for its owned turn before spending begin, and sends the server input key",async()=>{
  const home=mkdtempSync(join(tmpdir(),"hub-input-admission-")),fm:any=new FleetManager(home);
  try{
   fm.fleetConfig={instances:{worker:{working_directory:home,backend:"claude-code"}}};fm.requestContextPolicy={installedMode:()=>"active"};
   const order:string[]=[],capture=vi.fn(()=>({inputId:"hub-input:00000000-0000-4000-8000-000000000001",waitBeforeInput:async()=>{order.push("owned turn clear");return true;}}));fm.requestContextHubAdmission=capture;
   vi.spyOn(fm,"deliverToInstance").mockImplementation(async(_name:any,payload:any,options:any)=>{expect(payload.request_context_input_id).toBe("hub-input:00000000-0000-4000-8000-000000000001");const ready=await options.beforeInput();if(ready)order.push("send");return ready;});
   const input={agent:"worker",correlationId:"hub-fixture",text:"Q",contactLimit:false,stillCurrent:()=>true,beforeInput:async()=>{order.push("begin");return true;}};
   await expect(fm.deliverHubQuestion(input)).resolves.toBe(true);expect(capture).toHaveBeenCalledWith(input);expect(order).toEqual(["owned turn clear","begin","send"]);
   fm.requestContextHubAdmission=undefined;await expect(fm.deliverHubQuestion(input)).rejects.toThrow(/admission is unavailable/);
  }finally{fm.stormWindow.shutdown();rmSync(home,{recursive:true,force:true});}
 });
});
