import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ForcedUpdates, type ForcedDeps } from "../src/forced-updates.js";
import { resolveUpdates } from "../src/update-settings.js";
import type { ChannelRules } from "../src/forced-update-table.js";

const rules: ChannelRules = { version: "2.5.0-alpha.6", table: {
  schema: 1,
  claudeSerious: [{ from: "2.1.1", until: "2.1.3", minAgend: "2.5.0-alpha.5" }],
  codexMinimum: [{ from: "2.5.0-alpha.1", until: "2.5.0-alpha.5", minCodex: "0.176.0" }],
} };
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function world() {
  const dir = mkdtempSync(join(tmpdir(), "compat-")); dirs.push(dir);
  const host = { now: 10, enabled: true, current: "2.5.0-alpha.2", idle: false, claude: "2.1.1", codex: "0.175.0", audited: "0.177.0" };
  const d: ForcedDeps = {
    now: () => host.now, enabled: () => host.enabled, current: () => host.current, idle: () => host.idle, paused: () => false,
    version: vi.fn(async id => id === "codex" ? host.codex : host.claude), audited: () => host.audited,
    update: vi.fn(async () => null), codex: vi.fn(async () => null),
    outcome: vi.fn(() => "pending" as const), notify: vi.fn(),
  };
  return { host, d, c: new ForcedUpdates(dir, d), restart: () => new ForcedUpdates(dir, d) };
}

it("requires explicit opt-in and valid rules", async () => {
  expect(resolveUpdates(undefined).compatibility).toBeFalsy();
  const { c, host, d } = world();
  host.enabled = false;
  await c.check(rules);
  host.enabled = true;
  await c.check();
  expect(d.version).not.toHaveBeenCalled();
  expect(c.pending).toBe(false);
});

it("holds for idle up to six hours across a restart, uses the tag and waits for the exact restart before updating Codex", async () => {
  const { c, host, d, restart } = world();
  await c.check(rules);
  host.now += 6 * 3600_000 - 1;
  const next = restart();
  await next.check(rules);
  expect(d.update).not.toHaveBeenCalled();
  host.now++;
  await Promise.all([next.tick(), next.tick()]);
  expect(d.update).toHaveBeenCalledExactlyOnceWith(rules.version, host.now, expect.any(Function));
  await next.tick();
  expect(d.outcome).toHaveBeenCalledWith(rules.version, host.now);
  expect(d.codex).not.toHaveBeenCalled();
  host.current = rules.version;
  host.audited = "0.178.0";
  host.codex = "0.177.0";
  d.outcome = () => "done";
  const resumed = restart();
  await resumed.tick();
  expect(d.codex).toHaveBeenCalledTimes(1);
  expect(resumed.notices.map(n => n.product)).toEqual(["Codex", "AgEnD"]);
  expect(resumed.notices[0].text).toContain("0.178.0");
  expect(d.notify).toHaveBeenCalledTimes(4);
  await restart().tick();
  expect(d.codex).toHaveBeenCalledTimes(1);
});

it("starts early at idle and stops on rollback or an unrelated boot", async () => {
  const { c, host, d, restart } = world();
  await c.check(rules);
  host.idle = true;
  await c.tick();
  expect(d.update).toHaveBeenCalledTimes(1);
  d.outcome = () => "done";
  await restart().check(rules);
  await restart().check(rules);
  expect(d.update).toHaveBeenCalledTimes(1);
  expect(d.codex).not.toHaveBeenCalled();
});

it("checks a changed switch and re-probes Claude before admission", async () => {
  const { c, host, d } = world();
  await c.check(rules);
  host.claude = "2.1.3";
  host.idle = true;
  host.codex = "0.176.0";
  await c.tick();
  expect(c.pending).toBe(false);
  host.claude = "2.1.2";
  d.version = async () => { host.enabled = false; return host.claude; };
  await c.check(rules);
  expect(d.update).not.toHaveBeenCalled();
  expect(d.codex).not.toHaveBeenCalled();
});

it("updates only installed, unsupported Codex and reports a failure once across checks and restarts", async () => {
  const { c, host, d, restart } = world();
  host.claude = "2.1.3";
  for (host.codex of ["", "0.176.0", "0.178.0"]) await c.check(rules);
  expect(d.codex).not.toHaveBeenCalled();
  host.codex = "0.174.1";
  d.codex = vi.fn(async () => "busy" as const);
  await c.check(rules);
  await c.check(rules);
  await restart().check(rules);
  expect(d.update).not.toHaveBeenCalled();
  expect(d.codex).toHaveBeenCalledTimes(1);
  expect(d.notify).toHaveBeenCalledTimes(2);
  expect(c.notices[0].text).toContain("0.176.0");
});

it("never downgrades or acts on a tag below the required fix", async () => {
  const { c, host, d } = world();
  host.idle = true;
  host.codex = "0.180.0";
  for (const version of ["2.5.0-alpha.1", "2.5.0-alpha.4"]) await c.check({ ...rules, version });
  host.current = "2.5.0-alpha.7";
  await c.check(rules);
  expect(d.update).not.toHaveBeenCalled();
  expect(d.codex).not.toHaveBeenCalled();
});

it("the fleet respects pins, launches the exact channel version unattended and keeps a Needs you record", async () => {
  const { FleetManager } = await import("../src/fleet-manager.js");
  const { host } = world();
  const fm = Object.create(FleetManager.prototype);
  const notice = vi.fn(() => true);
  const launch = vi.fn(async () => null);
  Object.assign(fm, {
    dataDir: dirs[0], startupComplete: true, fleetConfig: { updates: { compatibility: true, pin: "2.4.0" } },
    runningAgendVersion: () => host.current, hubUpdateIdle: () => true, ensureUpdateCard: () => ({ beginRun: vi.fn() }),
    availabilityStore: { freshVersion: vi.fn(async () => ({ version: host.claude })) },
    findGeneralInstance: () => "general", webOnlyPromptPlace: () => false, notifyInstanceTopic: notice,
    needsYou: { poke: vi.fn() }, launchInstalledUpdate: launch,
  });
  const controller = fm.compatibilityUpdates() as ForcedUpdates;
  await controller.check(rules);
  expect(fm.backendAvailability.freshVersion).not.toHaveBeenCalled();
  delete fm.fleetConfig.updates.pin;
  await controller.check(rules);
  expect(launch).toHaveBeenCalledWith(expect.any(String), expect.any(Object), expect.any(Function), rules.version, "unattended");
  expect(notice).toHaveBeenCalledWith("general", controller.notices[0].text, undefined, expect.any(Function));
  expect(fm.needsYou.poke).toHaveBeenCalled();
  expect(controller.notices[0].text).toContain(host.claude);
}, 30_000);

it("the fleet asks the normal host installer for a Codex update and rechecks consent", async () => {
  const { FleetManager } = await import("../src/fleet-manager.js");
  const { auditedVersion } = await import("../src/cli-audited.js");
  world();
  const fm = Object.create(FleetManager.prototype);
  Object.assign(fm, {
    dataDir: dirs[0], startupComplete: true, fleetConfig: { updates: { compatibility: true } },
    runningAgendVersion: () => "2.5.0-alpha.2", webOnlyPromptPlace: () => true, recordWebNotice: vi.fn(),
    availabilityStore: { freshVersion: async () => ({ version: "0.1.0" }) },
    startWebInstall: vi.fn(async (backend, reporter, execution, mode) => {
      expect([backend, mode]).toEqual(["codex", "update"]);
      expect(execution.current()).toBe(true);
      fm.fleetConfig.updates.compatibility = false;
      expect(execution.current()).toBe(false);
      reporter.done({ ok: true, verified: true, version: auditedVersion("codex") });
      return { started: true };
    }),
  });
  const controller = fm.compatibilityUpdates() as ForcedUpdates;
  await controller.check(rules);
  expect(fm.startWebInstall).toHaveBeenCalledTimes(1);
  expect(fm.recordWebNotice).toHaveBeenCalledTimes(2);
  expect(controller.notices[0].text).toContain(auditedVersion("codex"));
}, 30_000);

it("withdraws waiting work on an invalid check, and a pause still holds at six hours", async () => {
  const { c, d, host, restart } = world();
  await c.check(rules);
  expect(restart().needsMetadata).toBe(true);
  host.now += 6 * 3600_000;
  d.paused = () => true;
  await c.tick();
  expect(d.update).not.toHaveBeenCalled();
  await c.check(undefined);
  d.paused = () => false;
  await c.tick();
  expect(c.pending).toBe(false);
  expect(d.update).not.toHaveBeenCalled();
});

it("does not replay an interrupted Codex install", async () => {
  const { c, d, host, restart } = world();
  host.claude = "2.1.4";
  let complete!: (failure: null) => void;
  d.codex = vi.fn(() => new Promise<null>(resolve => { complete = resolve; }));
  const pending = c.check(rules);
  await vi.waitFor(() => expect(d.codex).toHaveBeenCalledOnce());
  const next = restart();
  await next.check(rules);
  await restart().check(rules);
  expect(d.codex).toHaveBeenCalledOnce();
  complete(null);
  await pending;
});

it("defers launch if a pause starts during the final Claude probe after six hours", async () => {
  const { c, d, host } = world();
  await c.check(rules);
  host.now += 6 * 3600_000 + 1;
  d.version = async () => {
    d.paused = () => true;
    return host.claude;
  };
  await c.tick();
  expect(d.update).not.toHaveBeenCalled();
  expect(c.pending).toBe(true);
  d.paused = () => false;
  d.version = async () => host.claude;
  await c.tick();
  expect(d.update).toHaveBeenCalledTimes(1);
});

it("revokes admission when a concurrent check withdraws the policy during launch", async () => {
  const { c, d, host } = world();
  host.idle = true;
  const admission: boolean[] = [];
  d.update = async (_version, _at, allowed) => {
    admission.push(allowed());
    await c.check(undefined);
    admission.push(allowed());
    return "install";
  };
  await c.check(rules);
  expect(admission).toEqual([true, false]);
});

it.each([
  { verified: false, wrongVersion: false },
  { verified: true, wrongVersion: true },
])("stops after a clean Codex exit with verified=$verified and wrongVersion=$wrongVersion", async ({ verified, wrongVersion }) => {
  const { FleetManager } = await import("../src/fleet-manager.js");
  const { auditedVersion } = await import("../src/cli-audited.js");
  const { t } = await import("../src/locale.js");
  const { restart } = world();
  const fm = Object.create(FleetManager.prototype);
  Object.assign(fm, {
    dataDir: dirs[0], startupComplete: true, fleetConfig: { updates: { compatibility: true } },
    runningAgendVersion: () => "2.5.0-alpha.2", webOnlyPromptPlace: () => true, recordWebNotice: vi.fn(),
    availabilityStore: { freshVersion: async () => ({ version: "0.1.0" }) },
    startWebInstall: vi.fn(async (_backend, reporter) => {
      reporter.done({ ok: true, verified, version: wrongVersion ? "0.1.0" : auditedVersion("codex") });
      return { started: true };
    }),
  });
  const controller = fm.compatibilityUpdates() as ForcedUpdates;
  await controller.check(rules);
  const failure = t("compat.failed", "Codex", t("compat.verify"));
  expect(controller.notices[0].text).toContain(failure);
  expect(fm.recordWebNotice).toHaveBeenLastCalledWith("update", expect.stringContaining(failure));
  await controller.check(rules);
  expect(fm.startWebInstall).toHaveBeenCalledTimes(1);
  expect(restart().notices[0].text).toContain(failure);
}, 30_000);

it("recovers from an AgEnD failure only once the running version meets the original minimum", async () => {
  const { c, host, d, restart } = world();
  host.idle = true;
  d.update = vi.fn(async () => "install" as const);
  await c.check(rules);
  expect(c.notices[0].text).toMatch(/Settings → Updates|「設定」→「更新」/);
  c.verifiedInstall("Codex", "9.9.9");
  expect(c.notices).toHaveLength(1);
  host.current = "2.5.0-alpha.4";
  await restart().check(rules);
  expect(restart().notices).toHaveLength(1);
  expect(d.update).toHaveBeenCalledOnce();
  host.current = "2.5.0-alpha.5"; // adequate even though the offered tag was alpha.6
  await restart().tick();
  expect(restart().notices).toEqual([]);
  expect(d.codex).not.toHaveBeenCalled();
});

it("a verified manual Codex upgrade clears the failure without replaying the failed install", async () => {
  const { c, host, d, restart } = world();
  host.claude = "2.1.3";
  d.codex = vi.fn(async () => "verify" as const);
  await c.check(rules);
  for (host.codex of ["", "0.175.9"]) {
    await restart().check(rules);
    expect(restart().notices).toHaveLength(1);
  }
  host.codex = "0.176.0";
  await restart().check(rules);
  expect(restart().notices).toEqual([]);
  expect(d.codex).toHaveBeenCalledOnce();
  host.codex = "0.175.0";
  await restart().check(rules);
  expect(d.codex).toHaveBeenCalledTimes(2);
});
