/**
 * S-403 (M-4545 P1-1, P1-3, P2-3): update transaction switch-on blockers on release/2.3.5-alpha:
 *   1. OwnedService records systemd scope ("user" | "system"); root + --user units (WSL installs)
 *      use --user across serviceExecStart, serviceManager, runnerLaunchCommand, refreshServiceDefinition,
 *      and update-resolve rather than deriving scope from uid !== 0.
 *   2. Go back keeps later withdrawals in muse-door-tokens.json, web-remote-access.json, and fleet.yaml
 *      web access controls (web.guests, web.verified_authority, web.public_link.allow_public), failing closed.
 *   3. web-remote-access.json is listed in WRITER_INVENTORY.
 *   4. selectUpdatePhase and FleetManager.updateRequestContextOn read real request-context state, failing closed.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import { ownershipDiff, proveOwnership, systemdIsUser, type OwnedService, type Ownership } from "../src/install-ownership.js";
import { serviceExecStart, type HostEnv } from "../src/update-host.js";
import { refreshServiceDefinition } from "../src/update-hands.js";
import { serviceManager } from "../src/update-recovery/service-manager.js";
import { runnerLaunchCommand } from "../src/update-recovery/runner.js";
import { resolveClear, recoverAttempt, type ResolveDeps } from "../src/update-resolve.js";
import { openAttempt, finish, newAttemptId, defaultJournalIo } from "../src/update-journal.js";
import { dropInPath } from "../src/update-recovery/route.js";
import { classify, rollbackEligible, WRITER_INVENTORY } from "../src/update-snapshot-scope.js";
import { keepWithdrawnCredentials, MUSE_DOOR_TOKENS_FILE, WEB_REMOTE_ACCESS_FILE } from "../src/update-restore-credentials.js";
import { accessPlanRefusal, keepWithdrawnFleetAccess } from "../src/update-goback-fleet-access.js";
import { requestContextPhaseOf, selectUpdatePhase, type PhaseInputs } from "../src/update-phase.js";
import { FleetManager } from "../src/fleet-manager.js";

const dirs: string[] = [];
const scratch = (prefix = "agend-s403-") => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d; };
afterEach(() => { vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

// ── Part 1: OwnedService systemd scope (root + user unit) ───────────────────────────────────────────

describe("S-403 part 1: OwnedService systemd scope (root + --user)", () => {
  const rootUserService: OwnedService = {
    kind: "systemd",
    unit: "com.agend.fleet.service",
    fragmentPath: "/root/.config/systemd/user/com.agend.fleet.service",
    scope: "user",
  };
  const rootSystemService: OwnedService = {
    kind: "systemd",
    unit: "agend.service",
    fragmentPath: "/etc/systemd/system/agend.service",
    scope: "system",
  };

  it("systemdIsUser respects explicit scope over uid and infers legacy scope from fragmentPath", () => {
    expect(systemdIsUser(rootUserService, 0)).toBe(true);
    expect(systemdIsUser(rootSystemService, 0)).toBe(false);
    expect(systemdIsUser(rootSystemService, 1000)).toBe(false);
    // Legacy journal record without `scope` field: infer from fragmentPath and unit name before uid fallback.
    expect(systemdIsUser({ kind: "systemd", unit: "com.agend.fleet.service", fragmentPath: "/root/.config/systemd/user/com.agend.fleet.service" }, 0)).toBe(true);
    expect(systemdIsUser({ kind: "systemd", unit: "com.agend.fleet.service", fragmentPath: "/opt/agend/symlinked-unit.service" }, 0)).toBe(true);
    expect(systemdIsUser({ kind: "systemd", unit: "custom.service", fragmentPath: "/etc/systemd/user/custom.service" }, 0)).toBe(true);
    expect(systemdIsUser({ kind: "systemd", unit: "custom.service", fragmentPath: "/run/systemd/user/custom.service" }, 0)).toBe(true);
    expect(systemdIsUser({ kind: "systemd", unit: "agend.service", fragmentPath: "/etc/systemd/system/agend.service" }, 1000)).toBe(false);
  });

  it("proveOwnership preserves scope; ownershipDiff accepts legacy scope-less records with matching effective scope and catches mismatches", () => {
    const dir = scratch();
    const home = join(dir, "home"), prefix = join(dir, "prefix"), frag = join(dir, "unit.service");
    mkdirSync(join(home), { recursive: true });
    mkdirSync(join(prefix, "lib", "node_modules"), { recursive: true });
    mkdirSync(join(prefix, "bin"), { recursive: true });
    writeFileSync(frag, "[Service]\n");
    const deps = {
      uid: () => 0,
      realpath: (p: string) => (existsSync(p) ? p : null),
      lexists: (p: string) => existsSync(p),
      linkTarget: () => null,
      ownerUid: () => 0,
      readFile: () => null,
      interpreterFor: () => "/usr/bin/node",
      execStart: () => ["/usr/bin/node", "/x/dist/cli.js", "fleet", "start"],
      platform: "linux" as const,
    };
    const a = proveOwnership({ home, prefix, service: { kind: "systemd", unit: "com.agend.fleet.service", fragmentPath: frag, scope: "user" } }, deps);
    const b = proveOwnership({ home, prefix, service: { kind: "systemd", unit: "com.agend.fleet.service", fragmentPath: frag, scope: "system" } }, deps);
    const legacy = proveOwnership({ home, prefix, service: { kind: "systemd", unit: "com.agend.fleet.service", fragmentPath: frag } }, deps);
    expect(a.ok && a.value.service?.scope).toBe("user");
    expect(b.ok && b.value.service?.scope).toBe("system");
    expect(legacy.ok && legacy.value.service?.scope).toBeUndefined();
    if (!a.ok || !b.ok || !legacy.ok) throw new Error("expected proven");
    expect(ownershipDiff(a.value, b.value)).toEqual(["service.scope"]);
    // Go back across upgrade boundary: legacy record (no scope, com.agend.fleet.service -> user) matches new record with scope: "user".
    expect(ownershipDiff(legacy.value, a.value)).toEqual([]);
    // Legacy user record vs new scope: "system" still catches the mismatch.
    expect(ownershipDiff(legacy.value, b.value)).toEqual(["service.scope"]);
  });

  it("serviceExecStart, serviceManager, refreshServiceDefinition, and runnerLaunchCommand pass --user for root + user unit", () => {
    const calls: Array<{ cmd: string; args: string[] }> = [];
    const run = (cmd: string, args: string[]) => {
      calls.push({ cmd, args });
      if (args.includes("NeedDaemonReload")) return { status: 0, stdout: "yes\n", stderr: "" };
      if (args.includes("MainPID")) return { status: 0, stdout: "4321\n", stderr: "" };
      if (args.includes("is-active")) return { status: 0, stdout: "inactive\n", stderr: "" };
      if (args.includes("--version")) return { status: 0, stdout: "2.4.5\n", stderr: "" };
      if (cmd === "busctl" && args.includes("LoadUnit")) return { status: 0, stdout: JSON.stringify({ type: "o", data: ["/org/freedesktop/systemd1/unit/com_2eagend_2efleet_2eservice"] }), stderr: "" };
      if (cmd === "busctl" && args.includes("LoadState")) return { status: 0, stdout: JSON.stringify({ type: "s", data: "loaded" }), stderr: "" };
      if (cmd === "busctl" && args.includes("ExecStart")) return { status: 0, stdout: JSON.stringify({ type: "a(sasbttttuii)", data: [["/usr/bin/node", ["/usr/bin/node", "/pkg/dist/cli.js", "fleet", "start"]]] }), stderr: "" };
      return { status: 0, stdout: "", stderr: "" };
    };
    const hostEnv: HostEnv = {
      run, uid: () => 0, sleep: () => {}, now: () => 0, realpath: p => p, readFile: () => null,
      exists: () => false, kill: () => true, spawnDetached: () => true, execPath: "/usr/bin/node", unlink: () => true,
    };

    // 1. serviceExecStart (update-host.ts)
    const argv = serviceExecStart(rootUserService, hostEnv);
    expect(argv).toEqual(["/usr/bin/node", "/pkg/dist/cli.js", "fleet", "start"]);
    expect(calls.some(c => c.cmd === "busctl" && c.args.includes("--user"))).toBe(true);

    // 2. serviceManager (update-recovery/service-manager.ts)
    calls.length = 0;
    const mgr = serviceManager(rootUserService, { run, uid: 0, sleep: () => {}, now: () => 0 });
    expect(mgr.mainPid()).toBe(4321);
    expect(mgr.reload()).toBe(true);
    expect(mgr.stop()).toBe(true);
    expect(mgr.start()).toBe(true);
    expect(calls.length).toBeGreaterThanOrEqual(5);
    for (const c of calls) expect(c.args[0], `${c.cmd} ${c.args.join(" ")}`).toBe("--user");

    // Control: root + system unit omits --user.
    calls.length = 0;
    const sysMgr = serviceManager(rootSystemService, { run, uid: 0, sleep: () => {}, now: () => 0 });
    expect(sysMgr.reload()).toBe(true);
    expect(calls[0]!.args).toEqual(["daemon-reload"]);

    // 3. refreshServiceDefinition (update-hands.ts)
    calls.length = 0;
    let reads = 0;
    const ref = refreshServiceDefinition(
      { bin: "/usr/bin/agend", version: "2.4.5", service: rootUserService },
      { run, uid: () => 0, readFile: () => (reads++ === 0 ? "old" : "new") },
    );
    expect(ref).toMatchObject({ kind: "refreshed", reloaded: true });
    const scCalls = calls.filter(c => c.cmd === "systemctl");
    expect(scCalls.length).toBe(2);
    for (const c of scCalls) expect(c.args[0]).toBe("--user");

    // 4. runnerLaunchCommand (update-recovery/runner.ts)
    const ownership: Ownership = {
      uid: 0, home: "/root/.agend", prefix: "/usr/local", packagePath: "/usr/local/lib/node_modules/@songsid/agend",
      binLinks: { agend: "/usr/local/bin/agend", "agend-agent": "/usr/local/bin/agend-agent" },
      service: rootUserService,
    };
    const tuple = {
      version: "2.4.4", integrity: null, bins: { agend: "/a", "agend-agent": "/b" },
      entry: "/pkg/dist/cli.js", interpreter: "/usr/bin/node", execStart: ["/usr/bin/node", "/pkg/dist/cli.js", "fleet", "start"],
    };
    const fakeAttempt = { id: "20261215T000000Z-12345678", stage: "installing", ownership, expected: { old: tuple } } as any;
    const launchUser = runnerLaunchCommand("/root/.agend", fakeAttempt, 0);
    expect(launchUser?.command).toBe("systemd-run");
    expect(launchUser?.args[0]).toBe("--user");

    const launchSys = runnerLaunchCommand("/root/.agend", { ...fakeAttempt, ownership: { ...ownership, service: rootSystemService } }, 0);
    expect(launchSys?.command).toBe("systemd-run");
    expect(launchSys?.args[0]).not.toBe("--user");
  });

  it("update-resolve uses --user in reload guidance for root + user unit", () => {
    const home = scratch();
    const unitDir = join(home, "unit"); mkdirSync(unitDir);
    const frag = join(unitDir, "com.agend.fleet.service"); writeFileSync(frag, "[Service]\n");
    const ownership: Ownership = {
      uid: 0, home, prefix: "/usr/local", packagePath: "/usr/local/lib/node_modules/@songsid/agend",
      binLinks: { agend: "/usr/local/bin/agend", "agend-agent": "/usr/local/bin/agend-agent" },
      service: { kind: "systemd", unit: "com.agend.fleet.service", fragmentPath: frag, scope: "user" },
    };
    const tuple = {
      version: "2.4.4", integrity: null, bins: { agend: "/a", "agend-agent": "/b" },
      entry: "/pkg/dist/cli.js", interpreter: "/usr/bin/node", execStart: ["/usr/bin/node", "/pkg/dist/cli.js", "fleet", "start"],
    };
    const id = newAttemptId(new Date("2026-12-15T00:00:00Z"), "abcdef01");
    const opened = openAttempt(home, {
      id, kind: "update", updater: { pid: 999999, start: { processStart: "Tue Dec 15 00:00:00 2026" } },
      from: { name: "@songsid/agend", version: "2.4.4", integrity: null },
      to: { name: "@songsid/agend", version: "2.4.5", integrity: null },
      extra: { ownership, expected: { old: tuple }, fleets: [] },
    });
    if (!opened.ok) throw new Error(opened.reason);
    finish(home, opened.attempt, { kind: "manual-recovery", reason: "test" });
    const route = dropInPath(ownership.service as never);
    if (route) { mkdirSync(join(route, ".."), { recursive: true }); writeFileSync(route, "[Service]\nExecStartPre=/kit/recover.cjs\n"); }
    const liveness = {
      exists: (pid: number) => pid === process.pid,
      processStart: (pid: number) => (pid === process.pid ? "Tue Dec 15 00:01:00 2026" : null),
      startTicks: () => null, bootId: () => null,
    };
    const deps: ResolveDeps = {
      uid: 0,
      liveness,
      plistArgs: () => null,
      lockDeps: { ...liveness, pid: process.pid, newToken: () => "f".repeat(32), now: () => new Date(), log: () => {} },
      reload: () => false,
      userBus: () => ({ ok: true, env: { DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/0/bus" } }),
      io: defaultJournalIo,
    };
    const cleared = resolveClear(home, id, deps);
    expect(cleared.lines.join("\n")).toContain("systemctl --user daemon-reload");
    void recoverAttempt;
  });
});

// ── Part 2: WRITER_INVENTORY includes web-remote-access.json ────────────────────────────────────────

describe("S-403 part 2: web-remote-access.json in WRITER_INVENTORY", () => {
  it("lists web-remote-access.json as a post-commit home writer inside snapshot scope", () => {
    const entry = WRITER_INVENTORY.find(w => w.where === "home" && w.path === WEB_REMOTE_ACCESS_FILE);
    expect(entry).toMatchObject({ path: WEB_REMOTE_ACCESS_FILE, where: "home", phase: "post-commit" });
    expect(classify(WEB_REMOTE_ACCESS_FILE)).toEqual({ included: true });
    expect(rollbackEligible()).toEqual({ ok: true });
  });
});

// ── Part 3: Go back keeps later withdrawals (muse-door-tokens, web-remote-access, fleet.yaml web) ──

describe("S-403 part 3: Go back keeps later withdrawals", () => {
  it("muse-door-tokens.json: keeps active unchanged tokens, keeps revocations/replacements/deletions, idempotent, fails closed", () => {
    const root = scratch(), home = join(root, "home"), aside = join(root, "aside");
    mkdirSync(home); mkdirSync(aside);
    const v1 = "sha256:" + "1".repeat(64), v2 = "sha256:" + "2".repeat(64), v3 = "sha256:" + "3".repeat(64), v4 = "sha256:" + "4".repeat(64);
    const mk = (id: string, verifier: string, revokedAt: string | null) =>
      ({ id, verifier, label: id, personId: "p1", personLabel: "Admin", createdAt: "2026-12-01T00:00:00.000Z", revokedAt });
    const idKeep = "11111111-1111-4111-8111-111111111111";
    const idRevoked = "22222222-2222-4222-8222-222222222222";
    const idReplaced = "33333333-3333-4333-8333-333333333333";
    const idRemoved = "44444444-4444-4444-8444-444444444444";

    writeFileSync(join(home, MUSE_DOOR_TOKENS_FILE), JSON.stringify({
      version: 1,
      tokens: [mk(idKeep, v1, null), mk(idRevoked, v2, null), mk(idReplaced, v3, null), mk(idRemoved, v4, null)],
    }));
    writeFileSync(join(aside, MUSE_DOOR_TOKENS_FILE), JSON.stringify({
      version: 1,
      tokens: [
        mk(idKeep, v1, null),
        mk(idRevoked, v2, "2026-12-10T05:00:00.000Z"),
        mk(idReplaced, "sha256:" + "9".repeat(64), null),
      ],
    }));

    const fixedNow = () => new Date("2026-12-15T00:00:00.000Z");
    const r1 = keepWithdrawnCredentials(home, aside, undefined, fixedNow);
    expect(r1.museDoorTokens).toEqual({ restored: 4, kept: 1 });
    expect(r1.failedClosed).toEqual([]);
    const after = JSON.parse(readFileSync(join(home, MUSE_DOOR_TOKENS_FILE), "utf8"));
    const byId = Object.fromEntries(after.tokens.map((t: any) => [t.id, t]));
    expect(byId[idKeep].revokedAt).toBeNull();
    expect(byId[idRevoked].revokedAt).toBe("2026-12-10T05:00:00.000Z");
    expect(byId[idReplaced].revokedAt).toBe("2026-12-15T00:00:00.000Z");
    expect(byId[idRemoved].revokedAt).toBe("2026-12-15T00:00:00.000Z");

    // Idempotent on replay.
    const snapshotText = readFileSync(join(home, MUSE_DOOR_TOKENS_FILE), "utf8");
    keepWithdrawnCredentials(home, aside, undefined, fixedNow);
    expect(readFileSync(join(home, MUSE_DOOR_TOKENS_FILE), "utf8")).toBe(snapshotText);

    // Fail closed on corrupt current file.
    writeFileSync(join(aside, MUSE_DOOR_TOKENS_FILE), "{bad");
    const rBad = keepWithdrawnCredentials(home, aside, undefined, fixedNow);
    expect(existsSync(join(home, MUSE_DOOR_TOKENS_FILE))).toBe(false);
    expect(rBad.failedClosed.join(" ")).toContain(MUSE_DOOR_TOKENS_FILE);
  });

  it("web-remote-access.json: never revives removed/replaced TOTP, turned-off outside, or revoked handles; keeps strict, lastStep, lockout; fails closed", () => {
    const root = scratch(), home = join(root, "home"), aside = join(root, "aside");
    mkdirSync(home); mkdirSync(aside);
    const sHost = "A".repeat(32);
    const sAdminA = "B".repeat(32);
    const sAdminB = "C".repeat(32);
    const sReplaced = "D".repeat(32);
    writeFileSync(join(home, WEB_REMOTE_ACCESS_FILE), JSON.stringify({
      v: 1,
      totp: { secret: sHost, enrolledAt: 100, lastStep: 10 },
      admins: {
        "dc\u00001": { secret: sAdminA, enrolledAt: 100, lastStep: 10 },
        "dc\u00002": { secret: sAdminB, enrolledAt: 100, lastStep: 10 },
      },
      outside: true,
      handles: ["h-kept", "h-revoked"],
      wrong: 0, level: 0, pausedUntil: 0,
    }));
    // Current: outside turned off, host TOTP kept with higher lastStep & strict:true, adminA removed, adminB kept with higher lastStep, lockout active.
    writeFileSync(join(aside, WEB_REMOTE_ACCESS_FILE), JSON.stringify({
      v: 1,
      totp: { secret: sHost, enrolledAt: 100, lastStep: 42, strict: true },
      admins: {
        "dc\u00002": { secret: sAdminB, enrolledAt: 100, lastStep: 55, strict: true },
      },
      outside: false,
      handles: ["h-kept"],
      wrong: 3, level: 2, pausedUntil: 999_999,
    }));

    const r1 = keepWithdrawnCredentials(home, aside);
    expect(r1.failedClosed).toEqual([]);
    expect(r1.webRemoteAccess).toEqual({ restored: 3, kept: 2, outside: false });
    const after = JSON.parse(readFileSync(join(home, WEB_REMOTE_ACCESS_FILE), "utf8"));
    expect(after.outside).toBe(false);
    expect(after.handles).toEqual([]);
    expect(after.totp).toMatchObject({ secret: sHost, lastStep: 42, strict: true });
    expect(after.admins["dc\u00001"]).toBeUndefined();
    expect(after.admins["dc\u00002"]).toMatchObject({ secret: sAdminB, lastStep: 55, strict: true });
    expect(after.pausedUntil).toBe(999_999);
    expect(after.level).toBe(2);
    expect(after.wrong).toBe(3);

    // If host TOTP secret was replaced in current, old host secret is dropped (never revived).
    writeFileSync(join(aside, WEB_REMOTE_ACCESS_FILE), JSON.stringify({
      v: 1,
      totp: { secret: sReplaced, enrolledAt: 200, lastStep: 60 },
      outside: true, handles: ["h-kept"], wrong: 0, level: 0, pausedUntil: 0,
    }));
    keepWithdrawnCredentials(home, aside);
    const replaced = JSON.parse(readFileSync(join(home, WEB_REMOTE_ACCESS_FILE), "utf8"));
    expect(replaced.totp).toBeUndefined();
    expect(replaced.outside).toBe(false);

    // Fail closed on corrupt current file.
    writeFileSync(join(aside, WEB_REMOTE_ACCESS_FILE), "{broken");
    const rBad = keepWithdrawnCredentials(home, aside);
    expect(existsSync(join(home, WEB_REMOTE_ACCESS_FILE))).toBe(false);
    expect(rBad.failedClosed.join(" ")).toContain(WEB_REMOTE_ACCESS_FILE);
  });

  it("fleet.yaml: keeps later withdrawals across web.guests, web.verified_authority, and web.public_link.allow_public (even when omitted in snapshot)", () => {
    const root = scratch(), home = join(root, "home"), aside = join(root, "aside");
    mkdirSync(home); mkdirSync(aside);
    // Snapshot: guests enabled with two grants (one trusted) and open_instances; verified_authority & public_link omitted (permissive defaults).
    writeFileSync(join(home, "fleet.yaml"), [
      "web:",
      "  guests:",
      "    enabled: true",
      "    chat: true",
      "    open_instances:",
      "      dc: [alpha, beta]",
      "    grants:",
      "      'dc:1': { instances: [alpha, beta], level: trusted }",
      "      'dc:2': { instances: [alpha] }",
      "",
    ].join("\n"));
    // Current: guests disabled, chat disabled, open_instances narrowed, dc:2 revoked, dc:1 narrowed & downgraded to chat,
    // verified_authority tightened (enabled=false, named_link=false, quick_link=false, loopback_only=true), public_link disabled.
    writeFileSync(join(aside, "fleet.yaml"), [
      "web:",
      "  guests:",
      "    enabled: false",
      "    chat: false",
      "    open_instances:",
      "      dc: [alpha]",
      "    grants:",
      "      'dc:1': { instances: [alpha], level: chat }",
      "  verified_authority:",
      "    enabled: false",
      "    named_link: false",
      "    quick_link: false",
      "    loopback_only: true",
      "  public_link:",
      "    allow_public: false",
      "",
    ].join("\n"));

    expect(accessPlanRefusal(home, aside)).toBeNull();
    const r = keepWithdrawnFleetAccess(home, aside);
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error(r.reason);
    expect(r.changed).toEqual(expect.arrayContaining([
      "web.guests.enabled", "web.guests.chat", "web.guests.open_instances.dc", "web.guests.grants",
      "web.verified_authority.enabled", "web.verified_authority.named_link",
      "web.verified_authority.quick_link", "web.verified_authority.loopback_only",
      "web.public_link.allow_public",
    ]));

    const parsed = parse(readFileSync(join(home, "fleet.yaml"), "utf8"));
    expect(parsed.web.guests.enabled).toBe(false);
    expect(parsed.web.guests.chat).toBe(false);
    expect(parsed.web.guests.open_instances.dc).toEqual(["alpha"]);
    expect(parsed.web.guests.grants).toEqual({ "dc:1": { instances: ["alpha"], level: "chat" } });
    expect(parsed.web.verified_authority).toEqual({ enabled: false, named_link: false, quick_link: false, loopback_only: true });
    expect(parsed.web.public_link).toEqual({ allow_public: false });

    // Idempotent on replay.
    expect(keepWithdrawnFleetAccess(home, aside)).toEqual({ ok: true, changed: [] });

    // Invalid web access shape refuses Go back in accessPlanRefusal before moving anything.
    writeFileSync(join(aside, "fleet.yaml"), "web:\n  verified_authority:\n    enabled: 'nope'\n");
    expect(accessPlanRefusal(home, aside)).toContain("web.verified_authority.enabled");
  });

  it("fleet.yaml: handles derived-to-explicit grants switch, web.guests.narrow carry/intersection, and empty YAML sections (Scalar null)", () => {
    const root = scratch(), home = join(root, "home"), aside = join(root, "aside");
    mkdirSync(home); mkdirSync(aside);

    // 1. Derived-to-explicit grants switch: snapshot has derived scope (no `grants`), current switched to explicit `grants: {}`.
    writeFileSync(join(home, "fleet.yaml"), "web:\n  guests:\n    enabled: true\n");
    writeFileSync(join(aside, "fleet.yaml"), "web:\n  guests:\n    enabled: true\n    grants: {}\n");
    expect(accessPlanRefusal(home, aside)).toBeNull();
    const rGrants = keepWithdrawnFleetAccess(home, aside);
    expect(rGrants).toEqual({ ok: true, changed: ["web.guests.grants"] });
    expect(parse(readFileSync(join(home, "fleet.yaml"), "utf8")).web.guests.grants).toEqual({});
    expect(keepWithdrawnFleetAccess(home, aside)).toEqual({ ok: true, changed: [] });

    // 2. web.guests.narrow: intersect shared accounts and carry new current-only narrowings.
    writeFileSync(join(home, "fleet.yaml"), [
      "web:",
      "  guests:",
      "    enabled: true",
      "    narrow:",
      "      'dc:1': [alpha, beta]",
      "",
    ].join("\n"));
    writeFileSync(join(aside, "fleet.yaml"), [
      "web:",
      "  guests:",
      "    enabled: true",
      "    narrow:",
      "      'dc:1': [alpha]",
      "      'dc:2': [beta]",
      "",
    ].join("\n"));
    expect(accessPlanRefusal(home, aside)).toBeNull();
    const rNarrow = keepWithdrawnFleetAccess(home, aside);
    expect(rNarrow).toEqual({ ok: true, changed: ["web.guests.narrow"] });
    expect(parse(readFileSync(join(home, "fleet.yaml"), "utf8")).web.guests.narrow).toEqual({ "dc:1": ["alpha"], "dc:2": ["beta"] });
    expect(keepWithdrawnFleetAccess(home, aside)).toEqual({ ok: true, changed: [] });

    // Malformed web.guests.narrow fails closed in accessPlanRefusal.
    writeFileSync(join(aside, "fleet.yaml"), "web:\n  guests:\n    enabled: true\n    narrow: bad\n");
    expect(accessPlanRefusal(home, aside)).toContain("web.guests.narrow");

    // 3. Empty YAML sections (Scalar null) never throw TypeError or false Unsure.
    writeFileSync(join(home, "fleet.yaml"), "web:\n  verified_authority:\n  public_link:\n");
    writeFileSync(join(aside, "fleet.yaml"), "web:\n  verified_authority:\n    enabled: false\n  public_link:\n    allow_public: false\n");
    expect(accessPlanRefusal(home, aside)).toBeNull();
    const rEmpty = keepWithdrawnFleetAccess(home, aside);
    expect(rEmpty).toEqual({ ok: true, changed: ["web.verified_authority.enabled", "web.public_link.allow_public"] });
    expect(parse(readFileSync(join(home, "fleet.yaml"), "utf8")).web).toEqual({
      verified_authority: { enabled: false },
      public_link: { allow_public: false },
    });
  });

  it("muse-door-tokens.json writes compact JSON within 64 KiB cap (with reclaim) and web-remote-access.json preserves ordered lockout tuple, idents, and retired holdUntil", () => {
    const root = scratch(), home = join(root, "home"), aside = join(root, "aside");
    mkdirSync(home); mkdirSync(aside);

    // 1. muse-door-tokens.json: compact serialization stays under 64 KiB and reclaims lastUsedAt/oldest revoked rows.
    const makeRow = (n: number, revokedAt: string | null) => ({
      id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
      verifier: "sha256:" + "1".repeat(64),
      label: "L".repeat(60),
      personId: "p".repeat(120),
      personLabel: "N".repeat(120),
      createdAt: "2026-12-01T00:00:00.000Z",
      revokedAt,
      lastUsedAt: "2026-12-02T00:00:00.000Z",
    });
    const rows = [makeRow(0, null), makeRow(1, null)];
    for (let i = 2; i < 110; i++) rows.push(makeRow(i, `2026-12-01T00:00:${String(i % 60).padStart(2, "0")}.000Z`));
    // Pad the last revoked row so the compact file sits right under 64 KiB (pretty-printing would blow past 64 KiB,
    // and revoking row 1 adds ~22 bytes triggering reclaim if needed).
    const compactInput = JSON.stringify({ version: 1, tokens: rows }) + "\n";
    expect(Buffer.byteLength(compactInput, "utf8")).toBeGreaterThan(60 * 1024);
    expect(Buffer.byteLength(compactInput, "utf8")).toBeLessThanOrEqual(64 * 1024);
    writeFileSync(join(home, MUSE_DOOR_TOKENS_FILE), compactInput);
    writeFileSync(join(aside, MUSE_DOOR_TOKENS_FILE), JSON.stringify({ version: 1, tokens: [rows[0]] }) + "\n");
    const rMuse = keepWithdrawnCredentials(home, aside, undefined, () => new Date("2026-12-15T00:00:00.000Z"));
    expect(rMuse.failedClosed).toEqual([]);
    const written = readFileSync(join(home, MUSE_DOOR_TOKENS_FILE), "utf8");
    expect(Buffer.byteLength(written, "utf8")).toBeLessThanOrEqual(64 * 1024);
    expect(written.trim().includes("\n")).toBe(false); // compact single-line JSON

    // 2. web-remote-access.json: ordered (pausedUntil, level, wrong) tuple, idents merge, and current.retired -> holdUntil.
    const sHost = "A".repeat(32);
    const idKeyA = "a".repeat(64), idKeyB = "b".repeat(64);
    writeFileSync(join(home, WEB_REMOTE_ACCESS_FILE), JSON.stringify({
      v: 1,
      totp: { secret: sHost, enrolledAt: 100, lastStep: 10 },
      outside: true, handles: [],
      wrong: 4, level: 0, pausedUntil: 0,
      idents: { [idKeyA]: { wrong: 2, level: 0, pausedUntil: 0, at: 100, told: false } },
    }));
    writeFileSync(join(aside, WEB_REMOTE_ACCESS_FILE), JSON.stringify({
      v: 1,
      totp: { secret: sHost, enrolledAt: 100, lastStep: 10 },
      outside: true, handles: [],
      wrong: 0, level: 1, pausedUntil: 999_999,
      retired: [{ who: "dc\u00009", secret: "E".repeat(32), until: 888_888 }],
      idents: {
        [idKeyA]: { wrong: 1, level: 1, pausedUntil: 777_777, at: 200, told: true },
        [idKeyB]: { wrong: 3, level: 0, pausedUntil: 0, at: 200, told: false },
      },
    }));
    const rWeb = keepWithdrawnCredentials(home, aside);
    expect(rWeb.failedClosed).toEqual([]);
    const afterWeb = JSON.parse(readFileSync(join(home, WEB_REMOTE_ACCESS_FILE), "utf8"));
    // Ordered tuple: picks current's (999_999, 1, 0), never splices restored's wrong:4 onto level:1!
    expect(afterWeb.pausedUntil).toBe(999_999);
    expect(afterWeb.level).toBe(1);
    expect(afterWeb.wrong).toBe(0);
    // current.retired[*].until folded into holdUntil:
    expect(afterWeb.holdUntil).toBe(888_888);
    // idents merged with stricterLim:
    expect(afterWeb.idents[idKeyA]).toEqual({ wrong: 1, level: 1, pausedUntil: 777_777, at: 200, told: true });
    expect(afterWeb.idents[idKeyB]).toEqual({ wrong: 3, level: 0, pausedUntil: 0, at: 200, told: false });
  });
});

// ── Part 4: Request-context gate (selectUpdatePhase & FleetManager.updateRequestContextOn) ──────────

describe("S-403 part 4: request-context gate reads real state and fails closed", () => {
  const baseInputs: PhaseInputs = {
    switchedOn: true, preflightClass: "self", runningTx: 1, targetTx: 1,
    service: "systemd", systemUnit: false, root: false, requestContext: "off", journal: "none",
  };

  it("requestContextPhaseOf maps null/off -> off, active/draining -> on, error -> unknown (failing closed to Phase 1)", () => {
    expect(requestContextPhaseOf(() => null)).toBe("off");
    expect(requestContextPhaseOf(() => ({ mode: "off" }))).toBe("off");
    expect(requestContextPhaseOf(() => ({ mode: "active" }))).toBe("on");
    expect(requestContextPhaseOf(() => ({ mode: "draining" }))).toBe("on");
    expect(requestContextPhaseOf(() => { throw new Error("corrupt db"); })).toBe("unknown");

    expect(selectUpdatePhase({ ...baseInputs, requestContext: requestContextPhaseOf(() => null) })).toMatchObject({ phase: 2 });
    expect(selectUpdatePhase({ ...baseInputs, requestContext: requestContextPhaseOf(() => ({ mode: "active" })) })).toMatchObject({ phase: 1 });
    expect(selectUpdatePhase({ ...baseInputs, requestContext: requestContextPhaseOf(() => ({ mode: "draining" })) })).toMatchObject({ phase: 1 });
    expect(selectUpdatePhase({ ...baseInputs, requestContext: requestContextPhaseOf(() => { throw new Error("boom"); }) })).toMatchObject({ phase: 1 });
  });

  it("FleetManager.updateRequestContextOn reads live policy/boot/DB state and fails closed on errors", () => {
    const dir = scratch();
    const fm = new FleetManager(dir) as any;

    // Clean legacy dataDir (no delivery-outbox.db): off -> false.
    expect(fm.updateRequestContextOn()).toBe(false);

    // Live policy reports active or draining -> true; off -> false.
    fm.requestContextPolicy = { installedMode: () => "active" };
    expect(fm.updateRequestContextOn()).toBe(true);
    fm.requestContextPolicy = { installedMode: () => "draining" };
    expect(fm.updateRequestContextOn()).toBe(true);
    fm.requestContextPolicy = { installedMode: () => "off" };
    expect(fm.updateRequestContextOn()).toBe(false);

    // Policy throws -> fail closed (true).
    fm.requestContextPolicy = { installedMode: () => { throw new Error("fenced"); } };
    expect(fm.updateRequestContextOn()).toBe(true);

    // Boot object in first-On preparation (initial === null) without policy -> fail closed (true).
    fm.requestContextPolicy = undefined;
    fm.requestContextBoot = { initial: null };
    expect(fm.updateRequestContextOn()).toBe(true);

    // Corrupt delivery-outbox.db on disk -> fail closed (true).
    fm.requestContextBoot = undefined;
    writeFileSync(join(dir, "delivery-outbox.db"), "not-a-sqlite-db");
    expect(fm.updateRequestContextOn()).toBe(true);
  });

  it("GET /update/idle keeps answering idle/busy when AGEND_UPDATE_TX is off even if request-context is active or throws, and refuses only with AGEND_UPDATE_TX=1", async () => {
    const dir = scratch();
    writeFileSync(join(dir, "fleet.yaml"), `health_port: 0\ninstances:\n  dev:\n    working_directory: ${dir}\n    backend: claude-code\n`);
    const fm = new FleetManager(dir) as any;
    const quiet = () => {};
    fm.logger = { info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet, fatal: quiet, child: () => fm.logger };
    fm.notifyFleetError = () => true;
    fm.loadConfig(join(dir, "fleet.yaml"));
    let busy = false;
    fm.updateBarrierSnapshot = () => ({
      pin: false, inPause: false, startupComplete: true, shuttingDown: false, reconcileInFlight: false,
      anotherClaim: false, scheduleInRun: false, outboxInFlight: false,
      agents: [{ process: "running", execution: busy ? "busy" : "idle" }], pending: [],
    });
    fm.initializeWebAuthTokens();
    fm.startHealthServer(0);
    const prevTx = process.env.AGEND_UPDATE_TX;
    try {
      await vi.waitFor(() => expect(fm.getDashboardAccess().ready).toBe(true));
      const port = (fm.healthServer.address() as { port: number }).port;
      const token = fm.getDashboardAccess().token as string;
      const getIdle = () => new Promise<any>((resolve, reject) => {
        const req = httpRequest({ host: "127.0.0.1", port, method: "GET", path: "/update/idle", headers: { host: `127.0.0.1:${port}`, "X-Agend-Token": token } }, res => {
          let body = ""; res.on("data", c => { body += c; }); res.on("end", () => resolve(JSON.parse(body)));
        });
        req.on("error", reject); req.end();
      });

      // Switch OFF (Phase 1): request-context active -> still idle/busy (never refused, so Phase 1 still waits).
      process.env.AGEND_UPDATE_TX = "0";
      fm.requestContextPolicy = { installedMode: () => "active" };
      busy = false;
      expect(await getIdle()).toEqual({ idle: "idle" });
      busy = true;
      expect(await getIdle()).toEqual({ idle: "busy" });

      // Switch OFF (Phase 1): state read throws -> still idle/busy, while Phase 2 armUpdateBarrier still refuses.
      fm.requestContextPolicy = { installedMode: () => { throw new Error("fenced"); } };
      busy = false;
      expect(await getIdle()).toEqual({ idle: "idle" });
      expect(fm.armUpdateBarrier({ id: "20261215T000000Z-12345678" })).toEqual({ status: "ok", value: "refused" });

      // M-4696: default and invalid values stay on the ordinary updater.
      delete process.env.AGEND_UPDATE_TX;
      expect(await getIdle()).toEqual({ idle: "idle" });
      process.env.AGEND_UPDATE_TX = "true";
      expect(await getIdle()).toEqual({ idle: "idle" });

      // Switch ON (AGEND_UPDATE_TX=1): active and throwing both refuse GET /update/idle; off answers idle.
      process.env.AGEND_UPDATE_TX = "1";
      expect(await getIdle()).toEqual({ idle: "refused", why: "request-context" });
      fm.requestContextPolicy = { installedMode: () => "active" };
      expect(await getIdle()).toEqual({ idle: "refused", why: "request-context" });
      fm.requestContextPolicy = { installedMode: () => "off" };
      expect(await getIdle()).toEqual({ idle: "idle" });
    } finally {
      if (prevTx === undefined) delete process.env.AGEND_UPDATE_TX;
      else process.env.AGEND_UPDATE_TX = prevTx;
      await new Promise<void>(r => fm.healthServer?.close(() => r()));
    }
  });
});
