/**
 * M-4665: a Settings save that moves a regular agent to another login — the agent drawer's Account, or "Move agents here",
 * both a PATCH of the instance's backend_options — restarted it fresh: the reconcile's restart branch stopped and started
 * it with no carry, so its Claude conversation stayed in the old profile (found in 2.5.0-alpha.1 testing, M-4663 Leg T).
 * Only update_instance_config and a ClassicBot room's profile change took it along. The restart branch now does what
 * they do: the launched login against the new one, the conversation carried between the old CLI's stop and the new
 * one's start (claude-code), a switch that loses it starting fresh (kiro), a backend change always starting fresh (S-1588).
 *
 * Driven through the real Settings apply (startSettingsApply → reconcileInstances), as a Settings save runs it. Nothing
 * starts a CLI: AGEND_HOME is a scratch folder, and stopInstance / the unattended start / switchConversation's copy
 * are replaced (the copy itself is claude-carry-1753's).
 */
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import type { ApplyJob } from "../src/apply-job.js";
import { removeScratchDirSync } from "./helpers/fleet-scratch-dir.js";

const dirs: string[] = [];
const fleets: FleetManager[] = [];
afterEach(async () => {
  for (const fm of fleets.splice(0)) {
    await (fm as unknown as { parkedNoticesStore: { dispose(): Promise<void> } | null }).parkedNoticesStore?.dispose();
  }
  for (const dir of dirs.splice(0)) removeScratchDirSync(dir);
  vi.restoreAllMocks();
});

const block = (backend: string, profile?: string, extra: string[] = []) => [
  "instances:", "  desk:", "    working_directory: /tmp/desk", `    backend: ${backend}`,
  ...(profile === undefined ? [] : ["    backend_options:", `      ${backend}:`, `        credential_profile: ${JSON.stringify(profile)}`]),
  ...extra, "",
].join("\n");

/** A running "desk" launched on `from`, then a Settings save of `to` and its apply. */
async function settingsSave(from: string, to: string, record?: string) {
  const dir = mkdtempSync(join(tmpdir(), "agend-4665-"));
  dirs.push(dir);
  const configPath = join(dir, "fleet.yaml");
  writeFileSync(configPath, from);
  const fm = new FleetManager(dir);
  fleets.push(fm);
  fm.loadConfig(configPath);
  (fm as unknown as { startupComplete: boolean }).startupComplete = true;
  const launched = structuredClone(fm.fleetConfig!.instances.desk!);
  fm.lifecycle.daemons.set("desk", { getConfigSnapshot: () => launched, applyConfigUpdate: vi.fn(), ...(record ? { collectHandoverContext: () => record } : {}) } as never);
  const sent: Array<{ type: string; content: string }> = [];
  fm.instanceIpcClients.set("desk", { send: (m: never) => { sent.push(m); return true; } } as never);
  mkdirSync(fm.getInstanceDir("desk"), { recursive: true });   // a running instance has one
  const stop = vi.spyOn(fm, "stopInstance").mockResolvedValue({ backgroundWorkEnded: false });
  const start = vi.spyOn(fm as unknown as { startInstanceUnattended(...a: unknown[]): Promise<boolean> }, "startInstanceUnattended").mockResolvedValue(true);
  // Only claude-code's copy is replaced; for any other backend the real switchConversation decides (kiro: a fresh marker).
  type Switch = { switchConversation(name: string, sw: { backend: string }): Promise<unknown> };
  const real = (fm as unknown as Switch).switchConversation.bind(fm);
  const carry = vi.spyOn(fm as unknown as Switch, "switchConversation").mockImplementation(async (name, sw) =>
    sw.backend === "claude-code" ? { carried: true, sessionId: "s", bytes: 1, ms: 1, replacedOlderCopy: false } : real(name, sw));
  const info = vi.spyOn((fm as unknown as { logger: { info: (...a: unknown[]) => void } }).logger, "info");
  // Settings persists before it applies; the apply reloads what was saved.
  writeFileSync(configPath, to);
  fm.loadConfig(configPath);
  const { job } = fm.startSettingsApply(`key-${Math.random().toString(36).slice(2, 10)}`) as { job: ApplyJob };
  await vi.waitFor(() => expect(fm.applyJobs.get(job.id)!.status).toBe("done"));
  const fresh = existsSync(join(fm.getInstanceDir("desk"), "crash-state.json"));
  const restartLog = info.mock.calls.find(c => c[1] === "Instance config changed — restarting")?.[0];
  return { stop, start, carry, fresh, restartLog, sent };
}

describe("M-4665: a Settings account switch on a regular agent", () => {
  it("claude-code profa → profb: the conversation is carried between the stop and the start, and the switch is logged", async () => {
    const { stop, start, carry, fresh, restartLog } = await settingsSave(block("claude-code", "profa"), block("claude-code", "profb"));
    expect(carry.mock.calls).toEqual([["desk", { backend: "claude-code", from: "profa", to: "profb", workingDirectory: "/tmp/desk" }]]);
    expect(stop.mock.invocationCallOrder[0]).toBeLessThan(carry.mock.invocationCallOrder[0]!);
    expect(carry.mock.invocationCallOrder[0]).toBeLessThan(start.mock.invocationCallOrder[0]!);
    expect(fresh).toBe(false);
    expect(restartLog).toEqual({ name: "desk", profileFrom: "profile:profa", profileTo: "profile:profb" });
  });

  it("the shared login → a profile, and back: carried both ways (the shared login is `from`/`to` null)", async () => {
    const there = await settingsSave(block("claude-code"), block("claude-code", "profb"));
    expect(there.carry.mock.calls).toEqual([["desk", { backend: "claude-code", from: null, to: "profb", workingDirectory: "/tmp/desk" }]]);
    const back = await settingsSave(block("claude-code", "profb"), block("claude-code", ""));
    expect(back.carry.mock.calls).toEqual([["desk", { backend: "claude-code", from: "profb", to: null, workingDirectory: "/tmp/desk" }]]);
  });

  it("a cold change on the same login (the model) restarts as before: nothing carried, no fresh marker", async () => {
    const { stop, carry, fresh, restartLog } = await settingsSave(block("claude-code", "profa"), block("claude-code", "profa", ["    model: opus"]));
    expect(stop).toHaveBeenCalledWith("desk");
    expect([carry.mock.calls.length, fresh]).toEqual([0, false]);
    expect(restartLog).toEqual({ name: "desk" });
  });

  it("a backend change that also changes the login starts fresh: nothing carried (S-1588)", async () => {
    const { stop, start, carry, fresh } = await settingsSave(block("claude-code", "profa"), block("codex", "profb"));
    expect([stop.mock.calls.length, start.mock.calls.length, carry.mock.calls.length, fresh]).toEqual([1, 1, 0, true]);
  });

  it("S-1588: another CLI gets the record of the latest messages once it is up; the same CLI gets none", async () => {
    const { start, sent, fresh } = await settingsSave(block("claude-code"), block("codex"), "RECORD-OF-WORK");
    expect(fresh).toBe(true);
    expect(start).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 6_000 });
    expect(sent[0]!.type).toBe("fleet_inbound");
    expect(sent[0]!.content).toContain("You now run on Codex instead of Claude Code.");
    expect(sent[0]!.content).toContain("RECORD-OF-WORK");
    const same = await settingsSave(block("codex", "profa"), block("codex", "profb"), "RECORD-OF-WORK");
    const carried = await settingsSave(block("claude-code", "profa"), block("claude-code", "profb"), "RECORD-OF-WORK");
    await new Promise(resolve => setTimeout(resolve, 3_300));
    expect([same.sent, carried.sent]).toEqual([[], []]);
  }, 20_000);

  it("S-1588: a Kiro account change loses the conversation, so it gives the record too", async () => {
    const { fresh, sent } = await settingsSave(block("kiro-cli", "profa"), block("kiro-cli", "profb"), "RECORD-OF-WORK");
    expect(fresh).toBe(true);
    await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 6_000 });
    expect(sent[0]!.content).toContain("Your subscription changed from profa to profb.");
    expect(sent[0]!.content).toContain("RECORD-OF-WORK");
  }, 20_000);

  it("kiro: the other subscription holds other conversations, so it starts fresh (switchConversation's own answer)", async () => {
    const { carry, fresh } = await settingsSave(block("kiro-cli", "profa"), block("kiro-cli", "profb"));
    expect(carry.mock.calls).toEqual([["desk", { backend: "kiro-cli", from: "profa", to: "profb", workingDirectory: "/tmp/desk" }]]);
    expect(fresh).toBe(true);
  });

  it("codex: restarted, its conversation resumes where it is (codex keeps history outside the login)", async () => {
    const { stop, start, fresh } = await settingsSave(block("codex", "profa"), block("codex", "profb"));
    expect([stop.mock.calls.length, start.mock.calls.length, fresh]).toEqual([1, 1, false]);
  });
});
