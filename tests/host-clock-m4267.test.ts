/**
 * M-4267: Settings' "This computer's clock" row. host-clock.ts reads auto sync (timedatectl), the Windows clock on WSL
 * and whether this process may set the clock (root, or CAP_SYS_TIME with the hardware clock readable), and runs the one
 * command it chose. The routes: GET for an administrator (header token or session); POST …/sync only as a confirmed
 * Settings change replayed for a local administrator, never over the public link. A sync answers the offsets before and
 * after, and goes to the event log. The command is never taken from the request.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clockPlan, hasCapSysTime, readAutoSync, readWindowsOffset, realClockDeps, syncClock, type ClockRunner, type HostClockDeps } from "../src/host-clock.js";
import { handleSettingsRequest } from "../src/settings-api.js";
import { HOST_CLOCK_SYNC_PATH, isSettingsMutation, prepareSettingsEffect } from "../src/settings-effect.js";
import { SettingsConfirmationStore } from "../src/settings-confirmation.js";
import { SettingsHttpConfirmation } from "../src/settings-http-confirmation.js";
import { SettingsBaselines } from "../src/settings-baseline.js";
import { authorizeSession } from "../src/web-auth.js";
import { WebSessionStore, tokenEpoch, csrfTokenFor } from "../src/web-session.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { createSettingsReplay } from "../src/settings-request-capability.js";
import { SettingsExecution } from "../src/settings-transaction.js";

const PS = "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";
const CAP_SYS_TIME = "CapEff:\t0000000002000000\n", NO_CAPS = "CapEff:\t0000000000000000\n";
interface Host { wsl?: boolean; uid?: number; status?: string; rtc?: boolean; timesyncd?: boolean; run?: ClockRunner; now?: () => number; steady?: () => number }
function deps(o: Host = {}): HostClockDeps & { calls: string[][] } {
  const calls: string[][] = [];
  const run: ClockRunner = o.run ?? (async (file, args) => {
    if (file === "timedatectl") return { ok: true, stdout: "NTP=yes\nNTPSynchronized=no\n" };
    return { ok: true, stdout: "" };
  });
  return {
    calls, platform: "linux",
    host: { env: o.wsl ? { WSL_DISTRO_NAME: "Ubuntu", WSL_INTEROP: "/run/WSL/1_interop" } : {}, osRelease: o.wsl ? "6.6.87.2-microsoft-standard-WSL2" : "6.8.0-generic",
      binfmt: o.wsl ? ["WSLInterop"] : [], exists: path => path === PS },
    run: (file, args, ms) => { calls.push([file, ...args]); return run(file, args, ms); },
    now: o.now ?? Date.now, steady: o.steady ?? (() => performance.now()), uid: () => o.uid ?? 1000, procStatus: () => o.status ?? NO_CAPS,
    readable: path => path === "/dev/rtc0" && o.rtc !== false, exists: path => o.timesyncd === true && path.endsWith("/systemd-timesyncd"), sleep: async () => {},
  };
}

describe("this computer's clock (host-clock.ts)", () => {
  it("CAP_SYS_TIME is bit 25 of the effective set", () => {
    expect(hasCapSysTime(CAP_SYS_TIME)).toBe(true);
    expect(hasCapSysTime("CapEff:\t000001ffffffffff\n")).toBe(true);
    expect(hasCapSysTime(NO_CAPS)).toBe(false);
    expect(hasCapSysTime("CapEff:\t0000000001ffffff\n")).toBe(false);
    expect(hasCapSysTime("CapPrm:\t0000000002000000\nCapEff:\t0000000000000000\n")).toBe(false);
    expect(hasCapSysTime(null)).toBe(false);
  });
  it("auto sync from timedatectl: on/off and synchronized; no answer is unknown", async () => {
    const answer = (stdout: string, ok = true) => deps({ run: async () => ({ ok, stdout }) });
    expect(await readAutoSync(answer("NTP=yes\nNTPSynchronized=yes\n"))).toEqual({ on: true, synchronized: true });
    expect(await readAutoSync(answer("NTP=no\nNTPSynchronized=no\n"))).toEqual({ on: false, synchronized: false });
    expect(await readAutoSync(answer("", false))).toBeNull();
    expect(await readAutoSync(answer("NTP=maybe\n"))).toBeNull();
  });
  it.each([
    ["WSL as root", { wsl: true, uid: 0 }, "hwclock", true, "sudo hwclock -s"],
    ["WSL with CAP_SYS_TIME and the hardware clock readable", { wsl: true, status: CAP_SYS_TIME }, "hwclock", true, "sudo hwclock -s"],
    ["WSL with CAP_SYS_TIME, the hardware clock unreadable", { wsl: true, status: CAP_SYS_TIME, rtc: false }, "hwclock", false, "sudo hwclock -s"],
    ["WSL, a plain account", { wsl: true }, "hwclock", false, "sudo hwclock -s"],
    ["Linux with timesyncd, root", { uid: 0, timesyncd: true }, "timesyncd", true, "sudo systemctl restart systemd-timesyncd"],
    ["Linux with timesyncd, CAP_SYS_TIME only (a restart needs root)", { status: CAP_SYS_TIME, timesyncd: true }, "timesyncd", false, "sudo systemctl restart systemd-timesyncd"],
    ["Linux without timesyncd, root", { uid: 0 }, "hwclock", true, "sudo hwclock -s"],
    ["WSL with timesyncd: still the hardware clock (it follows Windows)", { wsl: true, uid: 0, timesyncd: true }, "hwclock", true, "sudo hwclock -s"],
  ] as const)("%s", (_name, host, method, canSet, command) => {
    expect(clockPlan(deps(host))).toMatchObject({ method, canSet, command });
  });
  it("the Windows clock: one PowerShell read on WSL; none elsewhere; an odd answer is no answer", async () => {
    const plain = deps();
    expect(await readWindowsOffset(plain)).toBeUndefined(); expect(plain.calls).toEqual([]);
    const local = 1_800_000_000_000, wsl = deps({ wsl: true, now: () => local, run: async () => ({ ok: true, stdout: `${local + 61_250}\r\n` }) });
    expect(await readWindowsOffset(wsl)).toBe(61_250);
    expect(wsl.calls).toEqual([[PS, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()"]]);
    expect(await readWindowsOffset(deps({ wsl: true, run: async () => ({ ok: true, stdout: "Get-Date: denied" }) }))).toBeUndefined();
    expect(await readWindowsOffset(deps({ wsl: true, run: async () => ({ ok: false, stdout: "1800000000000" }) }))).toBeUndefined();
  });
  it("a sync runs the plan's one command and measures the step against the steady clock", async () => {
    let local = 1_000_000;
    const h = deps({ wsl: true, uid: 0, now: () => local, steady: () => 5, run: async file => { if (file === "hwclock") local += 61_000; return { ok: true, stdout: "" }; } });
    expect(await syncClock(h, clockPlan(h))).toEqual({ ok: true, method: "hwclock", stepMs: 61_000 });
    expect(h.calls).toEqual([["hwclock", "-s"]]);
    let synced = false;
    const t = deps({ uid: 0, timesyncd: true, run: async (file, args) => {
      if (file === "systemctl") { synced = true; return { ok: true, stdout: "" }; }
      return { ok: true, stdout: `NTP=yes\nNTPSynchronized=${synced ? "yes" : "no"}\n` };
    } });
    expect(await syncClock(t, clockPlan(t))).toMatchObject({ ok: true, method: "timesyncd" });
    expect(t.calls).toEqual([["systemctl", "restart", "systemd-timesyncd"], ["timedatectl", "show", "-p", "NTP", "-p", "NTPSynchronized"]]);
    const failed = deps({ wsl: true, uid: 0, run: async () => ({ ok: false, stdout: "" }) });
    expect(await syncClock(failed, clockPlan(failed))).toMatchObject({ ok: false });
  });
});

const token = "c".repeat(48), origin = "http://127.0.0.1:19280";
const cleanup: Array<() => void> = []; afterEach(() => { for (const fn of cleanup.splice(0)) fn(); });
function fixture(host: Host = { wsl: true, uid: 0 }, o: { tier?: "admin" | "read"; hubMs?: number } = {}) {
  const root = mkdtempSync(join(tmpdir(), "host-clock-")), configPath = join(root, "fleet.yaml"); writeFileSync(configPath, "instances: {}\n");
  const config: any = { instances: {}, defaults: {} }, sessions = new WebSessionStore(), session = sessions.create({ tier: o.tier ?? "admin", surface: "local", label: "Fixture admin", tokenEpoch: tokenEpoch(token) });
  const store = new SettingsConfirmationStore({ audit: vi.fn() }); cleanup.push(() => { store.close(); rmSync(root, { recursive: true, force: true }); });
  let local = 1_800_000_000_000, hubMs = o.hubMs;
  const clock = deps({ ...host, now: () => local, steady: () => 0, run: host.run ?? (async (file) => {
    if (file === "timedatectl") return { ok: true, stdout: "NTP=yes\nNTPSynchronized=no\n" };
    if (file === PS) return { ok: true, stdout: String(1_800_000_000_000 + 30_000) };
    // The clock jumped: the member link ends to measure the Hub's again (src/hub/clock.ts), so no live offset just now.
    if (file === "hwclock") { local += 61_000; hubMs = undefined; }
    return { ok: true, stdout: "" };
  }) });
  const events: Array<[string, string, unknown]> = [];
  const ctx: any = { fleetConfig: config, configPath, dataDir: root, webToken: token, webSessions: sessions, logger: { info: vi.fn(), warn: vi.fn() },
    hostClockDeps: () => clock, hubClockOffsetMs: () => hubMs, eventLog: { insert: (i: string, type: string, payload: unknown) => { events.push([i, type, payload]); } } };
  const baselines = new SettingsBaselines({ dataDir: root, configPath: () => configPath, config: () => config, current: () => 0 });
  const gate = new SettingsHttpConfirmation(store, { principal: req => { const who = authorizeSession(req as any, token, sessions, { touch: false }); if (who.kind !== "ok") return null; const record = who.session;
    return { id: record.idHash, label: record.label, source: "web_session", current: () => sessions.isCurrent(record, tokenEpoch(token)), localAdmin: () => record.tier === "admin" }; },
    baseline: () => baselines.read(), snapshot: () => baselines.snapshot() });
  function request(method: string, path: string, body?: unknown, o2: { direct?: boolean; headers?: Record<string, string>; gateway?: boolean } = {}) {
    return new Promise<{ status: number; body: any }>((resolve, reject) => {
      const req: any = Object.assign(new EventEmitter(), { method, url: path, headers: { host: "127.0.0.1:19280", origin, cookie: "agend_session=" + session.sessionId, "x-agend-csrf": csrfTokenFor(session.sessionId), ...o2.headers }, destroy() {} });
      if (o2.gateway) bindGatewayRequest(req, { surface: "gateway", exposureId: "e".repeat(32), expectedOrigin: "https://example.test", isCurrent: () => true });
      let status = 0; const res: any = { headersSent: false, destroyed: false, once() {}, setHeader() {}, writeHead(n: number) { status = n; this.headersSent = true; }, end(raw: string) { resolve({ status, body: JSON.parse(raw) }); } };
      const next = (r: any, s: any, u: URL) => handleSettingsRequest(r, s, u, ctx);
      try { const u = new URL(path, origin); expect((!o2.direct && gate.handle(req, res, u, next)) || next(req, res, u)).toBe(true);
        queueMicrotask(() => { if (body !== undefined) req.emit("data", Buffer.from(JSON.stringify(body))); req.emit("end"); }); } catch (e) { reject(e); }
    });
  }
  const confirm = async (id: string) => store.decide(id, "confirm", { label: "Fixture confirmer", current: () => true });
  return { request, confirm, clock, events, sessions, session };
}

describe("the clock routes", () => {
  it("GET: auto sync, the Hub's and Windows' offsets, and whether Sync time now may run here", async () => {
    const h = fixture({ wsl: true, uid: 0 }, { hubMs: -2_400 });
    expect((await h.request("GET", "/api/settings/host-clock?windows=1")).body).toEqual({ platform: "wsl", autoSync: { on: true, synchronized: false }, canSet: true,
      command: "sudo hwclock -s", syncing: false, hubMs: -2_400, windowsMs: 30_000 });
    // Windows is read only when the row asks (?windows=1); no Hub link: no Hub offset.
    const plain = fixture({ wsl: true });
    expect((await plain.request("GET", "/api/settings/host-clock")).body).toEqual({ platform: "wsl", autoSync: { on: true, synchronized: false }, canSet: false,
      command: "sudo hwclock -s", syncing: false });
    expect(plain.clock.calls.some(c => c[0] === PS)).toBe(false);
  });
  it("GET: an administrator only, never over the public link", async () => {
    expect((await fixture(undefined, { tier: "read" }).request("GET", "/api/settings/host-clock")).status).toBe(403);
    expect((await fixture().request("GET", "/api/settings/host-clock", undefined, { gateway: true })).body).toEqual({ error: "not_over_public_link" });
    expect((await fixture().request("GET", "/api/settings/host-clock", undefined, { headers: { cookie: "", "x-agend-token": token } })).status).toBe(200);
  });
  it("Sync time now: held for confirmation, then runs hwclock -s once and answers the offsets before and after, logged", async () => {
    const h = fixture({ wsl: true, uid: 0 }, { hubMs: 61_400 });
    const pending = await h.request("POST", HOST_CLOCK_SYNC_PATH, {});
    expect(pending.status).toBe(202); expect(h.clock.calls.some(c => c[0] === "hwclock")).toBe(false);
    const decided = await h.confirm(pending.body.pending_change.id);
    expect(decided.state).toBe("applied");
    expect(h.clock.calls.filter(c => c[0] === "hwclock")).toEqual([["hwclock", "-s"]]);
    expect(h.events).toEqual([["fleet", "host_clock_synced", { method: "hwclock", ok: true, stepMs: 61_000, hubBeforeMs: 61_400, hubAfterMs: 400,
      windowsBeforeMs: 30_000, windowsAfterMs: -31_000 }]]);
  });
  it("Sync time now: refused unless confirmed, by an administrator, on this computer's own dashboard", async () => {
    const h = fixture();
    expect((await h.request("POST", HOST_CLOCK_SYNC_PATH, {}, { direct: true })).body).toEqual({ error: "admin_confirmation_required" });
    expect((await h.request("POST", HOST_CLOCK_SYNC_PATH, {}, { gateway: true })).status).toBe(403);
    // A body naming a command is not the sync's: the confirmation refuses it before anything is held.
    expect((await h.request("POST", HOST_CLOCK_SYNC_PATH, { command: "date -s 2001-01-01" })).status).toBe(400);
    // A read session is refused at the confirmation gate itself: nothing is held for another admin to confirm.
    const read = fixture(undefined, { tier: "read" });
    expect(await read.request("POST", HOST_CLOCK_SYNC_PATH, {})).toMatchObject({ status: 403, body: { error: "admin_required" } });
    for (const f of [h, read]) { expect(f.clock.calls.some(c => c[0] === "hwclock")).toBe(false); expect(f.events).toEqual([]); }
  });
  it("a replay for someone no longer a local administrator runs nothing", async () => {
    const cap = new SettingsExecution({ current: () => true, snapshot: () => null }); cleanup.push(() => cap.close());
    const h = fixture({ wsl: true, uid: 0 });
    const req = createSettingsReplay({ method: "POST", url: HOST_CLOCK_SYNC_PATH, body: Buffer.from("{}"), binding: "owned", localAdmin: () => false }, cap);
    const answer = await new Promise<{ status: number; body: any }>(resolve => { let status = 0;
      handleSettingsRequest(req, { writeHead(n: number) { status = n; }, end(raw: string) { resolve({ status, body: JSON.parse(raw) }); } } as never, new URL(HOST_CLOCK_SYNC_PATH, origin),
        { logger: { info: vi.fn(), warn: vi.fn() }, hostClockDeps: () => h.clock, eventLog: { insert: vi.fn() } } as never); });
    expect(answer).toEqual({ status: 403, body: { error: "admin_confirmation_required" } });
    expect(h.clock.calls.some(c => c[0] === "hwclock")).toBe(false);
  });
  it("Sync time now where this process may not set the clock: nothing runs, the command to run is answered", async () => {
    const cap = new SettingsExecution({ current: () => true, snapshot: () => null }); cleanup.push(() => cap.close());
    const h = fixture({ wsl: true });
    const req = createSettingsReplay({ method: "POST", url: HOST_CLOCK_SYNC_PATH, body: Buffer.from("{}"), binding: "owned", localAdmin: () => true }, cap);
    const answer = await new Promise<{ status: number; body: any }>(resolve => { let status = 0;
      handleSettingsRequest(req, { writeHead(n: number) { status = n; }, end(raw: string) { resolve({ status, body: JSON.parse(raw) }); } } as never, new URL(HOST_CLOCK_SYNC_PATH, origin),
        { logger: { info: vi.fn(), warn: vi.fn() }, hostClockDeps: () => h.clock, eventLog: { insert: vi.fn() } } as never); });
    expect(answer).toEqual({ status: 409, body: { ok: false, error: "not_permitted", command: "sudo hwclock -s" } });
    expect(h.clock.calls.some(c => c[0] === "hwclock")).toBe(false);
  });
  it("a failed command is answered and logged as failed", async () => {
    const h = fixture({ wsl: true, uid: 0, run: async file => file === "hwclock" ? { ok: false, stdout: "" } : { ok: true, stdout: file === "timedatectl" ? "NTP=no\nNTPSynchronized=no\n" : "" } });
    const decided = await h.confirm((await h.request("POST", HOST_CLOCK_SYNC_PATH, {})).body.pending_change.id);
    expect(decided.state).not.toBe("applied");
    expect(h.events).toEqual([["fleet", "host_clock_synced", { method: "hwclock", ok: false, stepMs: 0 }]]);
  });
  it("is a held Settings change whose summary names this computer's command", () => {
    expect(isSettingsMutation("POST", HOST_CLOCK_SYNC_PATH)).toBe(true);
    const effect = prepareSettingsEffect("POST", HOST_CLOCK_SYNC_PATH, {}, { config: { instances: {} } as never, classic: {} });
    const command = clockPlan(realClockDeps()).command.replace(/^sudo /, "");
    expect(effect.diff?.summary).toEqual([`Set this computer's clock now: ${command}`]);
    expect(effect.diff?.summary_i18n).toEqual([{ v: 1, fallback: `Set this computer's clock now: ${command}`, parts: [{ key: "host_clock.sync", args: [command] }] }]);
    expect(() => prepareSettingsEffect("POST", HOST_CLOCK_SYNC_PATH, { method: "timesyncd" }, { config: { instances: {} } as never, classic: {} })).toThrow();
  });
});

describe("FleetManager's Hub clock offset for Settings", () => {
  it("only while the member link is up", async () => {
    const { FleetManager } = await import("../src/fleet-manager.js");
    const read = (link: string, value: (() => number | undefined) | null) => FleetManager.prototype.hubClockOffsetMs.call({ hubMemberLink: link, hubClockRead: value } as never);
    expect(read("online", () => -2_400)).toBe(-2_400);
    expect(read("offline", () => -2_400)).toBeUndefined();
    expect(read("online", null)).toBeUndefined();
    expect(read("online", () => { throw Error("closed"); })).toBeUndefined();
  });
});
