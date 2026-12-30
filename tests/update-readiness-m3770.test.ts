// M-3770 slice 1.2 (design #4480 §4): the pre-flight's classes and checks P1, P3, P4, P5, P7, P9 and P10, on fake
// probes (no npm, systemctl or filesystem of the host is touched), and the launch's refusal words.
import { describe, expect, it, vi } from "vitest";
import { procUidBy } from "../src/update-readiness-host.js";
import { mergePreflight, preflightAllows, preflightClass, preflightRefusal, runUpdatePreflight, summarize, type PreflightCheck, type ReadinessDeps } from "../src/update-readiness.js";
import { setLocale, t } from "../src/locale.js";
import { selectUpdatePhase } from "../src/update-phase.js";
import { renderLaunchdPlist, renderSystemdUnit } from "../src/service-installer.js";

const PREFIX = "/home/u/.nvm/versions/node/v22.14.0";
const ROOT = `${PREFIX}/lib/node_modules`;
const PKG = `${ROOT}/@songsid/agend`;
const AGEND = `${PREFIX}/bin/agend`;
const BIN_TARGET = `${PKG}/dist/cli.js`;
const USER_UNIT_CGROUP = "0::/user.slice/user-1000.slice/user@1000.service/app.slice/com.agend.fleet.service\n";

type Opts = {
  packageDir?: string; realPkg?: string | Error; npmRoot?: string; pathAgend?: string | null; pathAgendReal?: string;
  cgroup?: string | null; platform?: NodeJS.Platform; uid?: number; linger?: boolean; reload?: string; notify?: boolean;
  unwritable?: string[]; symlink?: boolean; linkTarget?: string; files?: string[]; initCgroup?: string;
  ping?: { status: number | null; stderr: string; timedOut?: boolean }; registry?: boolean;
  view?: string | null; node?: string | null; env?: NodeJS.ProcessEnv; ppid?: number;
  /** `systemctl show`'s answer (default: a loaded, active unit; NeedDaemonReload from `reload`). */
  unit?: { status: number | null; stdout: string; timedOut?: boolean };
  /** `launchctl print`'s answer (default: the job running). */
  launchd?: { status: number | null; stdout: string };
  /** The clock `now()` reads (default: a fixed instant); `pingGate`: `npm ping` waits for it. */
  clock?: { t: number }; pingGate?: Promise<void>;
  /** Host (P2/P6/P8): files by path, directory listings, other processes, free bytes, lock holders, an update marker. */
  texts?: Record<string, string>; dirs?: Record<string, string[]>; reals?: Record<string, string>;
  procs?: Array<{ pid: number; argv: string[] | null; env: Record<string, string> | null; uid?: number | "gone" | null }>;
  /** /proc can't be listed; `missing`: paths whose realpath fails (no such file). */
  pidsUnlisted?: boolean; missing?: string[];
  free?: number | null; duKb?: number | null; locks?: Record<string, { state: "live" | "stale" | "unknown"; pid: number }>; inProgress?: boolean;
  journal?: "none" | "open" | "unknown" | "manual" | "closing";
  /** This process's fleet.lock pid (default: this process, 4321). */
  fleetLockPid?: number | null;
  /** What `npm config ls` lists (default: a user .npmrc with nothing set). */
  npmConfig?: string;
};

function rig(o: Opts = {}) {
  const runs: string[] = [];
  const pingEnv: Array<NodeJS.ProcessEnv | undefined> = [];
  const files = new Set(o.files ?? []);
  if (o.linger !== false) files.add("/var/lib/systemd/linger/u");
  const real = (p: string): string => {
    if (p === (o.packageDir ?? PKG)) { if (o.realPkg instanceof Error) throw o.realPkg; return o.realPkg ?? PKG; }
    if (p === PKG) return o.symlink ? (o.linkTarget ?? "/home/u/src/agend") : PKG;
    if (p === `${PKG}/dist/cli.js` || p === AGEND) return BIN_TARGET;
    if (p === o.pathAgend) return o.pathAgendReal ?? BIN_TARGET;
    if (o.reals && p in o.reals) return o.reals[p]!;
    if (o.missing?.includes(p)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return p;
  };
  const executable = new Set([`${PREFIX}/bin/npm`, ...(o.pathAgend ? [o.pathAgend] : [])]);
  const d: ReadinessDeps = {
    dispatch: {
      packageDir: o.packageDir ?? PKG,
      execPath: `${PREFIX}/bin/node`,
      pathEnv: `${PREFIX}/bin:/usr/bin`,
      homeDir: "/home/u",
      listDir: async () => [],
      isExecutable: async p => executable.has(p),
      realpath: async p => real(p),
      readFile: async p => { if (p === `${PKG}/package.json`) return JSON.stringify({ name: "@songsid/agend", version: "2.4.0", bin: { agend: "dist/cli.js" } }); throw new Error("ENOENT"); },
      run: async (cmd, args) => {
        runs.push([cmd, ...args].join(" "));
        if (cmd === "npm" && args[0] === "root") return { status: 0, stdout: `${o.npmRoot ?? ROOT}\n` };
        if (cmd === "npm" && args[0] === "prefix") return { status: 0, stdout: `${PREFIX}\n` };
        return { status: 1, stdout: "" };
      },
    },
    platform: o.platform ?? "linux",
    env: o.env ?? { PATH: [o.pathAgend ? o.pathAgend.replace(/\/agend$/, "") : null, `${PREFIX}/bin`, "/usr/bin"].filter(Boolean).join(":"), NOTIFY_SOCKET: o.notify === false ? undefined : "/run/user/1000/systemd/notify" },
    uid: o.uid ?? 1000,
    user: "u",
    ppid: o.ppid ?? 4242,
    ownCgroup: async () => (o.cgroup === undefined ? USER_UNIT_CGROUP : o.cgroup),
    exists: async p => files.has(p),
    writable: async p => !(o.unwritable ?? []).includes(p),
    isSymlink: async p => p === PKG && !!o.symlink,
    realpath: async p => real(p),
    readText: async p => {
      if (p === "/proc/1/cgroup") return o.initCgroup ?? "0::/init.scope\n";
      if (p === "/home/u/.agend/fleet.lock") return o.fleetLockPid === null ? null : JSON.stringify({ pid: o.fleetLockPid ?? 4321, nonce: "n" });
      if (o.texts && p in o.texts) return o.texts[p]!;
      return null;
    },
    run: async (cmd, args, _timeout, env) => {
      runs.push([cmd, ...args].join(" "));
      if (cmd === "systemctl") return { ...(o.unit ?? { status: 0, stdout: `LoadState=loaded\nActiveState=active\nNeedDaemonReload=${o.reload ?? "no"}\n` }), stderr: "" };
      if (cmd === "launchctl") return { ...(o.launchd ?? { status: 0, stdout: "gui/501/com.agend.fleet = {\n\tstate = running\n\tpid = 812\n}\n" }), stderr: "" };
      if (cmd === "npm" && args[0] === "config") return o.registry === false ? { status: 1, stdout: "", stderr: "" } : { status: 0, stdout: o.npmConfig ?? "; \"user\" config from /home/u/.npmrc\n", stderr: "" };
      if (cmd === "npm" && args[0] === "ping") { pingEnv.push(env); if (o.pingGate) await o.pingGate; return { ...(o.ping ?? { status: 0, stderr: "" }), stdout: "" }; }
      if (cmd === "npm" && args[0] === "view") return o.view === null ? { status: 1, stdout: "", stderr: "E404" } : { status: 0, stdout: o.view ?? JSON.stringify({ version: "2.5.0", engines: { node: ">=22.14.0" }, optionalDependencies: {} }), stderr: "" };
      if (cmd === "ps") return { status: 0, stdout: "", stderr: "" };                      // macOS: no other fleet
      if (cmd === "du") return o.duKb === null ? { status: 1, stdout: "", stderr: "" } : { status: 0, stdout: `${o.duKb ?? 200_000}\t${args[1]}\n`, stderr: "" };
      if (cmd === "sh") return o.node === null ? { status: 127, stdout: "", stderr: "" } : { status: 0, stdout: `${o.node ?? "22.14.0"} /usr/bin/node\n`, stderr: "" };
      return { status: 1, stdout: "", stderr: "" };
    },
    host: () => ({ platform: "linux", arch: "x64", id: "linux-x64", glibc: "2.35", darwinRelease: null }),
    now: () => o.clock?.t ?? 1_700_000_000_000,
    pid: 4321, home: "/home/u/.agend", homeDir: "/home/u",
    listDir: async p => o.dirs?.[p] ?? [],
    listPids: async () => (o.pidsUnlisted ? null : (o.procs ?? []).map(x => x.pid)),
    procArgv: async pid => o.procs?.find(x => x.pid === pid)?.argv ?? null,
    procEnv: async pid => o.procs?.find(x => x.pid === pid)?.env ?? null,
    procUid: async pid => { const x = o.procs?.find(q => q.pid === pid); return x ? (x.uid === undefined ? 1000 : x.uid) : "gone"; },
    freeBytes: async () => (o.free === undefined ? 50e9 : o.free),
    lockHolder: path => { const l = o.locks?.[path]; return l ? { state: l.state, record: { pid: l.pid } } : { state: "free" }; },
    updateInProgress: () => !!o.inProgress,
    journalState: () => o.journal ?? "none",
  };
  return { d, runs, pingEnv };
}

/** One check's row without its time (the merge tests below are about the times). */
const byId = (p: { checks: PreflightCheck[] }, id: string) => {
  const row = p.checks.find(c => c.id === id);
  if (!row) return undefined;
  const { checkedAt: _at, ...rest } = row;
  return rest;
};

describe("M-3770 pre-flight (#4480 §4.1): the classes", () => {
  it("a global install under its user unit, lingering on, writable, the registry up, the target's Node met: self", async () => {
    const { d } = rig();
    const p = await runUpdatePreflight({ target: "2.5.0" }, d);
    expect(p.checks.map(c => [c.id, c.ok])).toEqual([["P1", true], ["P2", true], ["P3", true], ["P4", true], ["P5", true], ["P6", true], ["P7", true], ["P8", true], ["P9", true], ["P10", true]]);
    expect(p.checks.every(c => c.checkedAt === 1_700_000_000_000)).toBe(true);
    expect(p).toMatchObject({ class: "self", pressHere: true, checkedAt: 1_700_000_000_000, target: "2.5.0", install: AGEND });
  });

  it("the worst failing check sets the class; a press needs pressHere, anything unattended needs self", () => {
    const adminOnly = summarize([{ id: "P1", ok: true }, { id: "P3", ok: false, code: "not-service" }], 1);
    expect(adminOnly).toMatchObject({ class: "admin-only", pressHere: true });
    expect([preflightAllows(adminOnly, "press"), preflightAllows(adminOnly, "unattended")]).toEqual([true, false]);
    const noWrite = summarize([{ id: "P4", ok: false, code: "no-write" }], 1);
    expect(noWrite).toMatchObject({ class: "admin-only", pressHere: false });     // §4 P4: no button on the web or in chat
    expect(preflightClass([{ id: "P3", ok: false }, { id: "P9", ok: false }])).toBe("stop");
    // Prism #4483 (2): a partial or empty result is never self — P1, P3, P4 and P9 must be present and pass.
    expect(summarize([], 1).class).toBe("admin-only");
    expect(summarize([{ id: "P1", ok: true }, { id: "P4", ok: true }, { id: "P9", ok: true }], 1).class).toBe("admin-only");
    // M-3770 1.3: P2 (one fleet per install and home) and P8 (nothing else updating) are needed for self too.
    expect(summarize([{ id: "P1", ok: true }, { id: "P3", ok: true }, { id: "P4", ok: true }, { id: "P9", ok: true }], 1).class).toBe("admin-only");
    expect(summarize([{ id: "P1", ok: true }, { id: "P2", ok: true }, { id: "P3", ok: true }, { id: "P4", ok: true }, { id: "P8", ok: true }, { id: "P9", ok: true }], 1).class).toBe("self");
  });
});

describe("M-3770 P1: this is the install that runs", () => {
  it("a source checkout is stop (it is not refused today: it updated PATH's global install)", async () => {
    const p = await runUpdatePreflight({}, rig({ packageDir: "/home/u/src/agend", realPkg: "/home/u/src/agend" }).d);
    expect(byId(p, "P1")).toEqual({ id: "P1", ok: false, code: "checkout" });
    expect(p.class).toBe("stop");
    expect(byId(p, "P4")).toBeUndefined();                                         // no proven install: nothing to judge
  });

  it("an unreadable location is stop with its own code; a copy npm does not manage is other-copy", async () => {
    const unreadable = await runUpdatePreflight({}, rig({ realPkg: Object.assign(new Error("EACCES"), { code: "EACCES" }) }).d);
    expect(byId(unreadable, "P1")).toEqual({ id: "P1", ok: false, code: "unreadable" });
    const other = await runUpdatePreflight({}, rig({ npmRoot: "/usr/local/lib/node_modules" }).d);
    expect(byId(other, "P1")).toMatchObject({ ok: false, code: "other-copy", detail: { path: PKG } });
    expect(other.class).toBe("stop");
  });

  it("PATH's agend that is another file is path-shadow — checked before the install now, not after", async () => {
    const p = await runUpdatePreflight({}, rig({ pathAgend: "/usr/local/bin/agend", pathAgendReal: "/usr/local/lib/node_modules/@songsid/agend/dist/cli.js" }).d);
    expect(byId(p, "P1")).toEqual({ id: "P1", ok: false, code: "path-shadow", detail: { path: "/usr/local/bin/agend" } });
    const same = await runUpdatePreflight({}, rig({ pathAgend: "/home/u/bin/agend", pathAgendReal: BIN_TARGET }).d);
    expect(byId(same, "P1")).toEqual({ id: "P1", ok: true });                       // a link to the same file is fine
  });
});

it("a login-shell warning is advisory and survives the local admission recheck", async () => {
  const { d } = rig();
  const baseline = await runUpdatePreflight({}, d);
  d.loginPath = vi.fn(async () => ({ kind: "missing" as const, nvmDefault: "22", installNode: "v22.14.0" }));
  await runUpdatePreflight({}, d);
  await runUpdatePreflight({ checkLoginPath: () => false }, d);
  expect(d.loginPath).not.toHaveBeenCalled();
  const full = await runUpdatePreflight({ checkLoginPath: () => true }, d);
  expect(d.loginPath).toHaveBeenCalledExactlyOnceWith(AGEND);
  expect(full.loginPath).toEqual({ kind: "missing", nvmDefault: "22", installNode: "v22.14.0" });
  expect(full).toMatchObject({ class: baseline.class, pressHere: baseline.pressHere, checks: baseline.checks });
  const local = await runUpdatePreflight({ localOnly: true, checkLoginPath: () => true }, d);
  expect(d.loginPath).toHaveBeenCalledTimes(1);
  expect(mergePreflight(full, local, null).loginPath).toEqual(full.loginPath);
  expect(mergePreflight(full, { ...local, loginPath: null }, null).loginPath).toBeNull();
  expect(mergePreflight(full, { ...local, install: "/different/bin/agend" }, null).loginPath).toBeUndefined();
});

it("distinguishes a failed PATH probe from a successful or intentionally skipped one", async () => {
  const { d } = rig();
  const checked = () => runUpdatePreflight({ checkLoginPath: () => true }, d);
  const baseline = await runUpdatePreflight({}, d);
  for (const result of [null, "ready", "skipped"] as const) {
    d.loginPath = async () => result;
    const view = await checked();
    expect(view.loginPath).toEqual(result === null ? { kind: "unavailable" } : result === "ready" ? null : undefined);
    expect(view).toMatchObject({ class: baseline.class, pressHere: baseline.pressHere, checks: baseline.checks });
  }
  d.loginPath = async () => { throw new Error("spawn failed"); };
  expect((await checked()).loginPath).toEqual({ kind: "unavailable" });
});

describe("M-3770 P3: the service brings it back", () => {
  it("a detached fleet is admin-only (not-service)", async () => {
    const p = await runUpdatePreflight({}, rig({ cgroup: "0::/user.slice/user-1000.slice/session-3.scope\n", notify: false }).d);
    expect(byId(p, "P3")).toEqual({ id: "P3", ok: false, code: "not-service" });
    expect(p).toMatchObject({ class: "admin-only", pressHere: true });
  });

  it("a user unit without lingering is linger-off, naming the user", async () => {
    const p = await runUpdatePreflight({}, rig({ linger: false }).d);
    expect(byId(p, "P3")).toEqual({ id: "P3", ok: false, code: "linger-off", detail: { user: "u" } });
  });

  it("a system unit needs a root updater; a pending daemon-reload is its own code", async () => {
    const sys = await runUpdatePreflight({}, rig({ cgroup: "0::/system.slice/agend.service\n" }).d);
    expect(byId(sys, "P3")).toEqual({ id: "P3", ok: false, code: "system-unit-not-root" });
    const root = await runUpdatePreflight({}, rig({ cgroup: "0::/system.slice/agend.service\n", uid: 0 }).d);
    expect(byId(root, "P3")).toEqual({ id: "P3", ok: true });
    const { d, runs } = rig({ reload: "yes" });
    expect(byId(await runUpdatePreflight({}, d), "P3")).toEqual({ id: "P3", ok: false, code: "unit-reload-pending" });
    expect(runs).toContain("systemctl --user show com.agend.fleet.service -p LoadState -p ActiveState -p NeedDaemonReload");
  });

  it("macOS: its launchd job, named and running, passes; a hand-run does not", async () => {
    const mac = rig({ platform: "darwin", env: { PATH: `${PREFIX}/bin`, XPC_SERVICE_NAME: "com.agend.fleet" } });
    expect(byId(await runUpdatePreflight({}, mac.d), "P3")).toMatchObject({ id: "P3", ok: true });
    expect(mac.runs).toContain("launchctl print gui/1000/com.agend.fleet");
    const hand = rig({ platform: "darwin", env: { PATH: `${PREFIX}/bin` } });
    expect(byId(await runUpdatePreflight({}, hand.d), "P3")).toMatchObject({ ok: false, code: "not-service" });
  });

  it("M-4011: a Background plist (a headless Hub) is looked up in user/<uid>; a GUI plist stays in gui/<uid>", async () => {
    const plist = "/home/u/Library/LaunchAgents/com.agend.fleet.plist";
    const render = (background: boolean) => renderLaunchdPlist({ label: "com.agend.fleet", nodePath: `${PREFIX}/bin/node`, execPath: BIN_TARGET, path: `${PREFIX}/bin:/usr/bin`,
      workingDirectory: "/home/u/.agend", logPath: "/home/u/.agend/fleet.log", isRoot: false, ...(background ? { launchdSessionType: "Background" as const } : {}) });
    // launchctl knows the job in ONE domain only: the other one answers 113 (no such service), as launchd does.
    const onlyIn = (domain: string, text: string) => {
      const r = rig({ platform: "darwin", env: { PATH: `${PREFIX}/bin`, XPC_SERVICE_NAME: "com.agend.fleet" }, texts: { [plist]: text } });
      const run = r.d.run;
      r.d.run = async (cmd, args, ms, env) => (cmd === "launchctl"
        ? (r.runs.push([cmd, ...args].join(" ")), args[1] === `${domain}/1000/com.agend.fleet` ? { status: 0, stdout: `${domain}/1000/com.agend.fleet = {\n\tstate = running\n\tpid = 812\n}\n`, stderr: "" } : { status: 113, stdout: "", stderr: "Could not find service" })
        : run(cmd, args, ms, env));
      return r;
    };
    expect(render(true)).toContain("<key>LimitLoadToSessionType</key>");
    const hub = onlyIn("user", render(true));
    const p = await runUpdatePreflight({ localOnly: true }, hub.d);
    expect([byId(p, "P3"), p.class]).toEqual([{ id: "P3", ok: true }, "self"]);
    expect(hub.runs).toContain("launchctl print user/1000/com.agend.fleet");
    // Control: a GUI plist is looked up in gui/<uid>, and a GUI job is not found by looking in user/<uid>.
    const gui = onlyIn("gui", render(false));
    expect(byId(await runUpdatePreflight({ localOnly: true }, gui.d), "P3")).toEqual({ id: "P3", ok: true });
    expect(gui.runs).toContain("launchctl print gui/1000/com.agend.fleet");
    const guiJobBackgroundPlist = await runUpdatePreflight({ localOnly: true }, onlyIn("gui", render(true)).d);
    expect([byId(guiJobBackgroundPlist, "P3"), guiJobBackgroundPlist.class]).toEqual([{ id: "P3", ok: false, code: "service-unknown" }, "admin-only"]);
    // No plist readable: gui/<uid>, as before. A plist whose session type is ambiguous proves nothing.
    const none = rig({ platform: "darwin", env: { PATH: `${PREFIX}/bin`, XPC_SERVICE_NAME: "com.agend.fleet" } });
    expect(byId(await runUpdatePreflight({ localOnly: true }, none.d), "P3")).toEqual({ id: "P3", ok: true });
    expect(none.runs).toContain("launchctl print gui/1000/com.agend.fleet");
    const twice = render(true).replace("<key>LimitLoadToSessionType</key>", "<key>LimitLoadToSessionType</key>\n    <string>Aqua</string>\n    <key>LimitLoadToSessionType</key>");
    const ambiguous = onlyIn("user", twice);
    expect(byId(await runUpdatePreflight({ localOnly: true }, ambiguous.d), "P3")).toEqual({ id: "P3", ok: false, code: "service-unknown" });
    expect(ambiguous.runs.some(r => r.startsWith("launchctl"))).toBe(false);
  });

  // Prism #4483 (2): a service that can't be proven is never a passing P3, and never self or unattended.
  it.each([
    ["systemctl fails", { unit: { status: 1, stdout: "" } }],
    ["systemctl times out", { unit: { status: null, stdout: "", timedOut: true } }],
    ["systemctl answers nothing", { unit: { status: 0, stdout: "" } }],
    ["the unit isn't loaded", { unit: { status: 0, stdout: "LoadState=not-found\nActiveState=inactive\nNeedDaemonReload=no\n" } }],
    ["the unit is masked (though still running)", { unit: { status: 0, stdout: "LoadState=masked\nActiveState=active\nNeedDaemonReload=no\n" } }],
    ["the unit isn't active", { unit: { status: 0, stdout: "LoadState=loaded\nActiveState=failed\nNeedDaemonReload=no\n" } }],
    ["no unit name in the cgroup (a service, but not which)", { cgroup: "0::/user.slice/user-1000.slice/user@1000.service/app.slice\n" }],
    ["macOS: a parent of 1 without a launchd job (an orphaned hand-start)", { platform: "darwin" as const, ppid: 1, env: { PATH: `${PREFIX}/bin` } }],
    ["macOS: the job named but not running", { platform: "darwin" as const, env: { PATH: `${PREFIX}/bin`, XPC_SERVICE_NAME: "com.agend.fleet" }, launchd: { status: 0, stdout: "state = not running\n" } }],
    ["macOS: launchctl fails", { platform: "darwin" as const, env: { PATH: `${PREFIX}/bin`, XPC_SERVICE_NAME: "com.agend.fleet" }, launchd: { status: 113, stdout: "" } }],
  ] as Array<[string, Opts]>)("unproven service → service-unknown, admin-only, no unattended start: %s", async (_name, o) => {
    const p = await runUpdatePreflight({ localOnly: true }, rig({ notify: true, ...o }).d);
    const p3 = byId(p, "P3") as { code?: string } | undefined;
    // A cgroup without a unit isn't a service by startedByServiceManager at all; everything else is service-unknown.
    expect(["service-unknown", "not-service"]).toContain(p3?.code);
    expect(p.class).toBe("admin-only");
    expect([preflightAllows(p, "press"), preflightAllows(p, "unattended")]).toEqual([true, false]);
  });

  it("a known-good service is self (the controls for the cases above)", async () => {
    const linux = await runUpdatePreflight({ localOnly: true }, rig().d);
    expect([linux.class, byId(linux, "P3")?.ok]).toEqual(["self", true]);
    const mac = await runUpdatePreflight({ localOnly: true }, rig({ platform: "darwin", env: { PATH: `${PREFIX}/bin`, XPC_SERVICE_NAME: "com.agend.fleet" } }).d);
    expect([mac.class, byId(mac, "P3")?.ok]).toEqual(["self", true]);
  });
});

describe("M-3770 P4 and P5: writing the install, and a linked or vendored copy", () => {
  it("an unwritable prefix is admin-only with no press here (sudo in a shell), naming the directory", async () => {
    const p = await runUpdatePreflight({}, rig({ unwritable: [`${PREFIX}/bin`] }).d);
    expect(byId(p, "P4")).toEqual({ id: "P4", ok: false, code: "no-write", detail: { path: `${PREFIX}/bin` } });
    expect(p).toMatchObject({ class: "admin-only", pressHere: false });
  });

  it("a vendored copy inside another project is named as such (and P1 stops it: npm doesn't manage it)", async () => {
    const vendored = "/home/u/proj/node_modules/@songsid/agend";
    const p = await runUpdatePreflight({}, rig({ packageDir: vendored, realPkg: vendored, files: ["/home/u/proj/package.json"] }).d);
    expect(byId(p, "P5")).toEqual({ id: "P5", ok: false, code: "vendored", detail: { path: "/home/u/proj" } });
    expect(byId(p, "P1")).toMatchObject({ ok: false, code: "other-copy" });
    expect(p.class).toBe("stop");
  });

  it("the global entry linked to a development folder is linked (admin-only), a registry install is not", async () => {
    // Node runs a linked package from its real path: the running folder is the development folder the entry links to.
    const linkedRig = rig({ packageDir: "/home/u/src/agend", realPkg: "/home/u/src/agend", symlink: true, linkTarget: "/home/u/src/agend" });
    linkedRig.d.loginPath = vi.fn();
    const p = await runUpdatePreflight({ checkLoginPath: () => true }, linkedRig.d);
    expect(linkedRig.d.loginPath).not.toHaveBeenCalled();
    expect(byId(p, "P1")).toEqual({ id: "P1", ok: true });
    expect(byId(p, "P5")).toEqual({ id: "P5", ok: false, code: "linked", detail: { path: "/home/u/src/agend" } });
    expect(p).toMatchObject({ class: "admin-only", pressHere: true });
    // Prism #4483 (1): a linked install is held to PATH's agend too: another install's agend first on PATH is path-shadow.
    const shadowed = rig({ packageDir: "/home/u/src/agend", realPkg: "/home/u/src/agend", symlink: true, linkTarget: "/home/u/src/agend",
      pathAgend: "/usr/local/bin/agend", pathAgendReal: "/usr/local/lib/node_modules/@songsid/agend/dist/cli.js" });
    const ps = await runUpdatePreflight({}, shadowed.d);
    expect(byId(ps, "P1")).toMatchObject({ ok: false, code: "path-shadow", detail: { path: "/usr/local/bin/agend" } });
    expect([ps.class, preflightAllows(ps, "press")]).toEqual(["stop", false]);
    // A checkout that the global entry does NOT link to stays a checkout (stop).
    const other = rig({ packageDir: "/home/u/src/agend", realPkg: "/home/u/src/agend", symlink: true, linkTarget: "/home/u/src/other" });
    expect(byId(await runUpdatePreflight({}, other.d), "P1")).toEqual({ id: "P1", ok: false, code: "checkout" });
    expect(byId(await runUpdatePreflight({}, rig().d), "P5")).toEqual({ id: "P5", ok: true });
  });
});

describe("M-3770 P7, P9, P10", () => {
  it("P7: only a network failure of npm ping is npm-unreachable (stop); a registry without ping says nothing", async () => {
    const down = await runUpdatePreflight({}, rig({ ping: { status: 1, stderr: "npm error code ENOTFOUND\n" } }).d);
    expect(byId(down, "P7")).toEqual({ id: "P7", ok: false, code: "npm-unreachable" });
    expect(down.class).toBe("stop");
    const noPing = await runUpdatePreflight({}, rig({ ping: { status: 1, stderr: "npm error code E404\n" } }).d);
    expect(byId(noPing, "P7")).toEqual({ id: "P7", ok: true });
    const noConfig = await runUpdatePreflight({}, rig({ registry: false }).d);
    expect(byId(noConfig, "P7")).toBeUndefined();                                 // not checked: absent, never ✓
    // Rig S8 (a dead registry host): npm's own retries would outlast any bound — the update's npm bounds go on the ping,
    // and a ping that never answers is unreachable, not a pass. An npm that could not run says nothing.
    const hung = rig({ ping: { status: null, stderr: "", timedOut: true } });
    expect(byId(await runUpdatePreflight({}, hung.d), "P7")).toEqual({ id: "P7", ok: false, code: "npm-unreachable" });
    expect(hung.pingEnv[0]).toMatchObject({ npm_config_fetch_retries: "1", npm_config_fetch_timeout: "30000" });
    expect(byId(await runUpdatePreflight({}, rig({ ping: { status: null, stderr: "" } }).d), "P7")).toBeUndefined();
  });

  it("M-3805 P7: npm set to skip install scripts is scripts-off (stop), before any ping; worded with the fix", async () => {
    const off = rig({ npmConfig: "; \"user\" config from /home/u/.npmrc\n\nignore-scripts = true\n" });
    const p = await runUpdatePreflight({}, off.d);
    expect(byId(p, "P7")).toEqual({ id: "P7", ok: false, code: "scripts-off" });
    expect(p.class).toBe("stop");
    expect(off.pingEnv).toEqual([]);
    expect(byId(await runUpdatePreflight({}, rig({ npmConfig: "ignore-scripts = false\n" }).d), "P7")).toEqual({ id: "P7", ok: true });
    const tr = (key: string, ...args: string[]) => t(key, ...args);
    expect(preflightRefusal(p, "press", tr)).toContain("npm config delete ignore-scripts");
  });

  it("P9: a container or Windows is stop", async () => {
    expect(byId(await runUpdatePreflight({}, rig({ files: ["/.dockerenv"] }).d), "P9")).toEqual({ id: "P9", ok: false, code: "container" });
    expect(byId(await runUpdatePreflight({}, rig({ initCgroup: "0::/kubepods/besteffort/pod1/abc\n" }).d), "P9")).toMatchObject({ code: "container" });
    const win = await runUpdatePreflight({}, rig({ platform: "win32" }).d);
    expect(byId(win, "P9")).toEqual({ id: "P9", ok: false, code: "windows-runtime" });
    expect(byId(win, "P3")).toBeUndefined();
    expect(win.class).toBe("stop");
  });

  it("P10: a target whose Node this machine can't meet is node-too-old with the two versions; unreadable or no target is absent", async () => {
    const old = await runUpdatePreflight({ target: "2.5.0" }, rig({ node: "20.11.0" }).d);
    expect(byId(old, "P10")).toEqual({ id: "P10", ok: false, code: "node-too-old", detail: { node: "20.11.0", needs: ">=22.14.0" } });
    expect(old.class).toBe("stop");
    expect(byId(await runUpdatePreflight({ target: "2.5.0" }, rig({ view: null }).d), "P10")).toBeUndefined();
    expect(byId(await runUpdatePreflight({}, rig().d), "P10")).toBeUndefined();
    expect(byId(await runUpdatePreflight({ target: "latest" }, rig().d), "P10")).toBeUndefined();
  });

  it("localOnly (a launch's re-proof) asks no network: no npm ping, no npm view", async () => {
    const { d, runs } = rig();
    const p = await runUpdatePreflight({ target: "2.5.0", localOnly: true }, d);
    expect(p.checks.map(c => c.id)).toEqual(["P1", "P2", "P3", "P4", "P5", "P6", "P8", "P9"]);
    expect(runs.filter(r => /^npm (ping|view|config)/.test(r))).toEqual([]);
  });
});

describe("M-3770: the launch's refusal, in words", () => {
  const tr = (key: string, ...args: string[]) => t(key, ...args);
  it("a press is refused by stop or by P4, naming why; unattended is refused by admin-only too", () => {
    setLocale("en");
    try {
      expect(preflightRefusal(summarize([{ id: "P1", ok: false, code: "checkout" }], 1), "press", tr)).toMatch(/^The AgEnD computer can't be updated from here: this AgEnD runs from a source checkout.*It keeps its current version\.$/);
      expect(preflightRefusal(summarize([{ id: "P4", ok: false, code: "no-write", detail: { path: "/usr/local" } }], 1), "press", tr)).toContain("(/usr/local isn't writable): run `sudo agend update`");
      const service = summarize([{ id: "P3", ok: false, code: "linger-off", detail: { user: "u" } }], 1);
      expect(preflightRefusal(service, "press", tr)).toBeNull();
      expect(preflightRefusal(service, "unattended", tr)).toBe("Updates on the AgEnD computer need an admin's own press, so it wasn't started automatically: lingering is off for u, so the service may stop mid-update; turn it on with `loginctl enable-linger u`.");
      expect(preflightRefusal(summarize([{ id: "P10", ok: false, code: "node-too-old", detail: { node: "20.11.0", needs: ">=22.14.0" } }], 1), "press", tr)).toContain("the new version needs Node >=22.14.0; the AgEnD computer has 20.11.0.");
    } finally { setLocale("en"); }
  });

  it("zh-TW words every code (no key falls back to its name)", () => {
    setLocale("zh-TW");
    try {
      const codes = ["checkout", "other-copy", "path-shadow", "unreadable", "not-service", "linger-off", "system-unit-not-root", "unit-reload-pending", "no-write", "linked", "vendored", "npm-unreachable", "scripts-off", "container", "windows-runtime", "node-too-old"];
      for (const code of codes) expect(t(`update.preflight.code.${code}`, "x", "y")).not.toContain("update.preflight");
      expect(preflightRefusal(summarize([{ id: "P9", ok: false, code: "container" }], 1), "press", tr)).toBe("AgEnD 電腦無法從這裡更新：AgEnD 在容器裡執行；請更新映像檔。 目前的版本照常執行。");
    } finally { setLocale("en"); }
  });
});

// Prism #4483 (3): a cached result keeps each row's own age and scope; nothing old is relabelled as fresh.
describe("M-3770: merging a cached pre-flight with a fresher one", () => {
  const full = (at: number, target: string | null, install = AGEND, extra: Array<Record<string, unknown>> = []) => summarize([
    { id: "P1", ok: true }, { id: "P2", ok: true }, { id: "P3", ok: true }, { id: "P4", ok: true }, { id: "P8", ok: true }, { id: "P9", ok: true },
    { id: "P7", ok: true }, ...(target ? [{ id: "P10", ok: false, code: "node-too-old", detail: { node: "20.11.0", needs: ">=22.14.0" } }] : []), ...extra,
  ] as never, at, { target, install });
  const local = (at: number, install: string | null = AGEND) => summarize([{ id: "P1", ok: true }, { id: "P2", ok: true }, { id: "P3", ok: true }, { id: "P4", ok: true }, { id: "P8", ok: true }, { id: "P9", ok: true }], at, { install });

  it("a launch's local re-proof keeps the cached P7/P10 with their own time; the whole is as old as its oldest row", () => {
    const m = mergePreflight(full(100, "2.5.0"), local(500), "2.5.0");
    expect(m.checks.map(c => [c.id, c.checkedAt])).toEqual([["P1", 500], ["P2", 500], ["P3", 500], ["P4", 500], ["P7", 100], ["P8", 500], ["P9", 500], ["P10", 100]]);
    expect(m).toMatchObject({ checkedAt: 100, class: "stop", target: "2.5.0" });
  });

  it("a P10 for another version than the one offered now is dropped, not relabelled; so is P7/P10 of another install", () => {
    const moved = mergePreflight(full(100, "2.5.0"), local(500), "2.6.0");
    expect(moved.checks.map(c => c.id)).not.toContain("P10");
    expect(moved).toMatchObject({ target: null, checkedAt: 100 });                 // P7 still applies (same install)
    const other = mergePreflight(full(100, "2.5.0"), local(500, "/usr/local/bin/agend"), "2.5.0");
    expect(other.checks.map(c => c.id)).toEqual(["P1", "P2", "P3", "P4", "P8", "P9"]);
    expect(other).toMatchObject({ checkedAt: 500, class: "self" });
  });

  it("a newer cached P10 for another version never wins over the fresh one for the version offered now", () => {
    const fresh = summarize([{ id: "P1", ok: true }, { id: "P2", ok: true }, { id: "P3", ok: true }, { id: "P4", ok: true }, { id: "P8", ok: true }, { id: "P9", ok: true }, { id: "P10", ok: true }], 100, { target: "2.6.0", install: AGEND });
    const m = mergePreflight(full(900, "2.5.0"), fresh, "2.6.0");
    expect(m.checks.find(c => c.id === "P10")).toMatchObject({ ok: true, checkedAt: 100 });
    expect(m.target).toBe("2.6.0");
  });

  it("a fresh run's own P10 for a version no longer offered is dropped too", () => {
    const stale = mergePreflight(null, full(100, "2.5.0"), "2.6.0");
    expect(stale.checks.map(c => c.id)).not.toContain("P10");
    expect(stale.target).toBeNull();
    expect(mergePreflight(null, full(100, "2.5.0"), "2.5.0").checks.map(c => c.id)).toContain("P10");
  });

  it("an older run finishing late never overwrites fresher rows (per check, the newer wins)", () => {
    const gate = mergePreflight(full(100, "2.5.0"), local(500), "2.5.0");           // a launch's re-proof at 500
    const lateRefresh = full(300, "2.5.0", AGEND);                                     // a refresh that started earlier
    const m = mergePreflight(gate, lateRefresh, "2.5.0");
    expect(m.checks.find(c => c.id === "P1")?.checkedAt).toBe(500);
    expect(m.checks.find(c => c.id === "P7")?.checkedAt).toBe(300);
  });
});

// Prism #4483 R2: the producer stamps each row when its check finished, not when the whole run ends.
describe("M-3770: a refresh overlapping a launch's re-proof (the real producer, not hand-made rows)", () => {
  it("a refresh that saw P1 pass, then waited on npm ping, never replaces the launch's newer path-shadow refusal", async () => {
    const clock = { t: 100 };
    let release!: () => void;
    const refreshRig = rig({ clock, pingGate: new Promise<void>(r => { release = r; }) });
    const refreshing = runUpdatePreflight({ target: "2.5.0" }, refreshRig.d);        // P1 passes at 100, then waits on the ping
    await vi.waitFor(() => expect(refreshRig.runs.some(r => r.startsWith("npm ping"))).toBe(true));
    clock.t = 110;
    const gate = await runUpdatePreflight({ localOnly: true }, rig({ clock, pathAgend: "/usr/local/bin/agend", pathAgendReal: "/usr/local/lib/node_modules/@songsid/agend/dist/cli.js" }).d);
    let cached = mergePreflight(null, gate, "2.5.0");
    expect(cached.class).toBe("stop");
    clock.t = 200; release();
    const refreshed = await refreshing;
    expect(refreshed.checks.find(c => c.id === "P1")).toMatchObject({ ok: true, checkedAt: 100 });   // when it was seen
    expect(refreshed.checks.find(c => c.id === "P7")).toMatchObject({ ok: true, checkedAt: 200 });
    cached = mergePreflight(cached, refreshed, "2.5.0");
    expect(cached.checks.find(c => c.id === "P1")).toMatchObject({ ok: false, code: "path-shadow", checkedAt: 110 });
    expect(cached.class).toBe("stop");
  });
});

// M-3770 slice 1.3 (design #4480 §4.1 P2, P6, P8): the rest of this computer, on fake probes.
const OTHER = "/opt/other/lib/node_modules/@songsid/agend";
const OTHER_PKG = { [`${OTHER}/package.json`]: JSON.stringify({ name: "@songsid/agend", version: "2.3.9" }) };
const OWN_PKG = { [`${PKG}/package.json`]: JSON.stringify({ name: "@songsid/agend", version: "2.4.0" }) };
const fleetArgv = (pkg: string) => ["/usr/bin/node", `${pkg}/dist/cli.js`, "fleet", "start"];

describe("M-3770 P2: one fleet per install and per home, proven", () => {
  it("this home's fleet.lock must name this process; otherwise unknown-owner (stop)", async () => {
    for (const fleetLockPid of [null, 999]) {
      const p = await runUpdatePreflight({ localOnly: true }, rig({ fleetLockPid }).d);
      expect(byId(p, "P2")).toEqual({ id: "P2", ok: false, code: "unknown-owner", detail: { path: "/home/u/.agend/fleet.lock" } });
      expect(p.class).toBe("stop");
    }
  });

  // S-252: `agend update` with no fleet on this home asks itself. P2 and P3 judge "no fleet" (never the updater's own pid
  // or parent) and say so; every other fleet and service is still judged.
  it("S-252: no fleet on this home — P2 and P3 pass as 'no fleet', other fleets on this home still stop it", async () => {
    const UNIT = { manager: "user" as const, unit: "com.agend.fleet.service" };
    const stopped = { status: 0, stdout: "LoadState=loaded\nActiveState=inactive\nNeedDaemonReload=no\n" };   // no fleet: not active
    for (const fleetLockPid of [null, 999]) {
      const r = rig({ fleetLockPid, cgroup: "0::/user.slice/user-1000.slice/session-3.scope\n", ppid: 777, unit: stopped });
      const p = await runUpdatePreflight({ localOnly: true, noFleet: true, noFleetUnit: UNIT }, r.d);
      expect([byId(p, "P2"), byId(p, "P3"), p.class]).toEqual([{ id: "P2", ok: true, detail: { fleet: "none" } }, { id: "P3", ok: true, detail: { fleet: "none" } }, "self"]);
      expect(r.runs).toContain("systemctl --user show com.agend.fleet.service -p LoadState -p ActiveState -p NeedDaemonReload");
    }
    const shared = await runUpdatePreflight({ localOnly: true, noFleet: true }, rig({ fleetLockPid: null, texts: OTHER_PKG,
      procs: [{ pid: 77, argv: fleetArgv(OTHER), env: { HOME: "/home/u" } }] }).d);
    expect(byId(shared, "P2")).toEqual({ id: "P2", ok: false, code: "shared-home", detail: { path: OTHER, home: "/home/u/.agend" } });
  });

  // Fable #4854 R1: with no fleet, Phase 2 still starts the new generation through the service — the unit half of P3 holds.
  it("S-252: no fleet — a masked, missing, reload-pending or linger-less unit, or none at all, is not self (Phase 1)", async () => {
    const UNIT = { manager: "user" as const, unit: "com.agend.fleet.service" };
    const show = (load: string, reload = "no") => ({ status: 0, stdout: `LoadState=${load}\nActiveState=inactive\nNeedDaemonReload=${reload}\n` });
    const cases: Array<[Parameters<typeof rig>[0], typeof UNIT | null, string]> = [
      [{ unit: show("masked") }, UNIT, "service-unknown"],
      [{ unit: show("not-found") }, UNIT, "service-unknown"],
      [{ unit: show("loaded", "yes") }, UNIT, "unit-reload-pending"],
      [{ unit: { status: 1, stdout: "" } }, UNIT, "service-unknown"],
      [{ unit: show("loaded"), linger: false }, UNIT, "linger-off"],
      [{ unit: show("loaded") }, { manager: "system" as never, unit: "agend.service" }, "system-unit-not-root"],
      [{ unit: show("loaded") }, null, "not-service"],
    ];
    for (const [o, unit, code] of cases) {
      const p = await runUpdatePreflight({ localOnly: true, noFleet: true, noFleetUnit: unit }, rig({ fleetLockPid: null, ...o }).d);
      expect([byId(p, "P3")?.ok, byId(p, "P3")?.code, byId(p, "P3")?.detail?.fleet], `${code} ${JSON.stringify(o)}`).toEqual([false, code, "none"]);
      expect(selectUpdatePhase({ switchedOn: true, runningTx: 1, targetTx: 1, service: "systemd", requestContext: "off", journal: "none", preflightClass: p.class }))
        .toMatchObject({ phase: 1 });
    }
  });

  // S-252 rig: `bash -c "cd ~ && agend fleet start &"` names a fleet in its words but isn't one (the fleet is its own
  // process); the launcher's `agend.cjs` is an entry (the fleet runs as it).
  it("S-252: a shell's -c command line is not a fleet; a fleet run as launcher/agend.cjs is read by its package", async () => {
    const wrapper = await runUpdatePreflight({ localOnly: true }, rig({ procs: [
      { pid: 2084, argv: ["-bash", "-c", "cd ~ && nohup agend fleet start > /tmp/out 2>&1 &"], env: { HOME: "/home/u" } },
      { pid: 2083, argv: ["/bin/sh", "-c", `${AGEND} fleet start`], env: { HOME: "/home/u" } }] }).d);
    expect(byId(wrapper, "P2")).toEqual({ id: "P2", ok: true });
    const viaLauncher = await runUpdatePreflight({ localOnly: true }, rig({ texts: OTHER_PKG,
      procs: [{ pid: 2085, argv: ["/usr/bin/node", `${OTHER}/launcher/agend.cjs`, "fleet", "start"], env: { HOME: "/home/u" } }] }).d);
    expect(byId(viaLauncher, "P2")).toEqual({ id: "P2", ok: false, code: "shared-home", detail: { path: OTHER, home: "/home/u/.agend" } });
  });

  it("another live fleet on this home, or this package with another home, is shared-home (stop)", async () => {
    const onMyHome = await runUpdatePreflight({ localOnly: true }, rig({ texts: OTHER_PKG,
      procs: [{ pid: 77, argv: fleetArgv(OTHER), env: { HOME: "/home/u" } }] }).d);            // no AGEND_HOME: ~/.agend, mine
    expect(byId(onMyHome, "P2")).toEqual({ id: "P2", ok: false, code: "shared-home", detail: { path: OTHER, home: "/home/u/.agend" } });
    expect(onMyHome.class).toBe("stop");
    const myPackage = await runUpdatePreflight({ localOnly: true }, rig({ texts: OWN_PKG,
      procs: [{ pid: 78, argv: fleetArgv(PKG), env: { AGEND_HOME: "/home/u/.agend-test", HOME: "/home/u" } }] }).d);
    expect(byId(myPackage, "P2")).toEqual({ id: "P2", ok: false, code: "shared-home", detail: { path: PKG, home: "/home/u/.agend-test" } });
  });

  it("another install's fleet on its own home is other-install (admin-only), naming it; another user's fleet is not mine to judge", async () => {
    const p = await runUpdatePreflight({ localOnly: true }, rig({ texts: OTHER_PKG,
      procs: [{ pid: 79, argv: fleetArgv(OTHER), env: { AGEND_HOME: "/home/u/.agend-test", HOME: "/home/u" } }] }).d);
    expect(byId(p, "P2")).toEqual({ id: "P2", ok: false, code: "other-install", detail: { path: OTHER, home: "/home/u/.agend-test", count: 1 } });
    expect([p.class, p.pressHere, preflightAllows(p, "unattended")]).toEqual(["admin-only", true, false]);
    const foreign = await runUpdatePreflight({ localOnly: true }, rig({ texts: OTHER_PKG,
      procs: [{ pid: 80, argv: fleetArgv(OTHER), env: { HOME: "/home/v" }, uid: 1001 }] }).d);
    expect(byId(foreign, "P2")).toEqual({ id: "P2", ok: true });
  });

  it("a fleet whose home or package can't be read is unknown-owner (stop)", async () => {
    const p = await runUpdatePreflight({ localOnly: true }, rig({ texts: OTHER_PKG, procs: [{ pid: 81, argv: fleetArgv(OTHER), env: null }] }).d);
    expect(byId(p, "P2")).toEqual({ id: "P2", ok: false, code: "unknown-owner", detail: { path: "pid 81" } });
    const mac = await runUpdatePreflight({ localOnly: true }, rig({ platform: "darwin", env: { PATH: `${PREFIX}/bin`, XPC_SERVICE_NAME: "com.agend.fleet" }, texts: OTHER_PKG }).d);
    expect(byId(mac, "P2")).toEqual({ id: "P2", ok: true });                                 // no other fleet in `ps`
  });

  it("services are a diagnostic: another install's unit on this home is shared-home; on its own home, other-install; my own unit is fine", async () => {
    const unitDir = "/home/u/.config/systemd/user";
    const unit = (body: string) => ({ texts: { ...OTHER_PKG, ...OWN_PKG, [`${unitDir}/x.service`]: `[Service]\n${body}\n` }, dirs: { [unitDir]: ["x.service"] },
      reals: { "/opt/other/bin/agend": `${OTHER}/launcher/agend` } });
    const shared = await runUpdatePreflight({ localOnly: true }, rig(unit("ExecStart=/opt/other/bin/agend fleet start")).d);
    expect(byId(shared, "P2")).toEqual({ id: "P2", ok: false, code: "shared-home", detail: { path: OTHER, home: "/home/u/.agend" } });
    const own = await runUpdatePreflight({ localOnly: true }, rig(unit("Environment=AGEND_HOME=/home/u/.agend-test\nExecStart=/opt/other/bin/agend fleet start")).d);
    expect(byId(own, "P2")).toMatchObject({ ok: false, code: "other-install", detail: { path: OTHER, home: "/home/u/.agend-test" } });
    const mine = await runUpdatePreflight({ localOnly: true }, rig(unit(`ExecStart=${AGEND} fleet start`)).d);
    expect(byId(mine, "P2")).toEqual({ id: "P2", ok: true });
    const myPackageElsewhere = await runUpdatePreflight({ localOnly: true }, rig(unit(`Environment="AGEND_HOME=/srv/agend"\nExecStart=${AGEND} fleet start`)).d);
    expect(byId(myPackageElsewhere, "P2")).toEqual({ id: "P2", ok: false, code: "shared-home", detail: { path: PKG, home: "/srv/agend" } });
  });

  it("M-4012: units rendered by our installer (every program word quoted) are read: a stopped second home on my package is shared-home; another package is disjoint", async () => {
    const unitDir = "/home/u/.config/systemd/user";
    // The real installer template, both program shapes: a named Node + cli.js, and the package's sh launcher.
    const render = (program: { nodePath: string; execPath: string } | { launcherPath: string; execPath: string }, home: string | null) =>
      renderSystemdUnit({ label: "agend", ...program, path: "/usr/bin", workingDirectory: home ?? "/home/u/.agend", logPath: `${home ?? "/home/u/.agend"}/fleet.log`, isRoot: false, ...(home ? { agendHome: home } : {}) });
    const named = { nodePath: "/usr/bin/node", execPath: `${PKG}/dist/cli.js` };
    const launcher = { launcherPath: `${PKG}/launcher/agend`, execPath: `${PKG}/dist/cli.js` };
    const otherNamed = { nodePath: "/usr/bin/node", execPath: `${OTHER}/dist/cli.js` };
    const unit = (text: string) => {
      expect(text).toMatch(/^ExecStart="\//m);                                                   // quoted words: the old split missed these
      return { texts: { ...OTHER_PKG, ...OWN_PKG, [`${unitDir}/agend-two.service`]: text }, dirs: { [unitDir]: ["agend-two.service"] } };
    };
    // No live fleet on the second home (procs: none): only its stopped unit names it.
    for (const program of [named, launcher]) {
      const p = await runUpdatePreflight({ localOnly: true }, rig(unit(render(program, "/home/u/.agend-two"))).d);
      expect(byId(p, "P2")).toEqual({ id: "P2", ok: false, code: "shared-home", detail: { path: PKG, home: "/home/u/.agend-two" } });
      expect(p.class).toBe("stop");
    }
    // A home with a space in it is read back whole from the installer's quoted Environment= line.
    const spaced = await runUpdatePreflight({ localOnly: true }, rig(unit(render(named, "/home/u/agend two"))).d);
    expect(byId(spaced, "P2")).toEqual({ id: "P2", ok: false, code: "shared-home", detail: { path: PKG, home: "/home/u/agend two" } });
    // Control: my own package's unit for this home is fine.
    const mine = await runUpdatePreflight({ localOnly: true }, rig(unit(render(named, null))).d);
    expect(byId(mine, "P2")).toEqual({ id: "P2", ok: true });
    // A disjoint package on its own home is not shared: other-install (admin-only, as any other install), never stop.
    const disjoint = await runUpdatePreflight({ localOnly: true }, rig(unit(render(otherNamed, "/home/u/.agend-other"))).d);
    expect(byId(disjoint, "P2")).toEqual({ id: "P2", ok: false, code: "other-install", detail: { path: OTHER, home: "/home/u/.agend-other", count: 1 } });
    expect(disjoint.class).toBe("admin-only");
  });

  it("another global install in a conventional place is other-install with its version (never proof of disjoint: no self)", async () => {
    const p = await runUpdatePreflight({ localOnly: true }, rig({ texts: { "/usr/local/lib/node_modules/@songsid/agend/package.json": JSON.stringify({ name: "@songsid/agend", version: "2.3.9" }) } }).d);
    // exists() is probe-driven: the rig's files list it.
    expect(byId(p, "P2")).toEqual({ id: "P2", ok: true });                                   // not present in `files`: not found
    const q = await runUpdatePreflight({ localOnly: true }, rig({ files: ["/usr/local/lib/node_modules/@songsid/agend/package.json"],
      texts: { "/usr/local/lib/node_modules/@songsid/agend/package.json": JSON.stringify({ name: "@songsid/agend", version: "2.3.9" }) } }).d);
    expect(byId(q, "P2")).toEqual({ id: "P2", ok: false, code: "other-install", detail: { path: "/usr/local/lib/node_modules/@songsid/agend", version: "2.3.9", count: 1 } });
    expect(q.class).toBe("admin-only");
  });
});

describe("M-3770 P6: room to update", () => {
  it("free space under 3 × the package size in the prefix or the home is low-disk (stop), in readable sizes", async () => {
    const p = await runUpdatePreflight({ localOnly: true }, rig({ duKb: 300_000, free: 210e6 }).d);
    expect(byId(p, "P6")).toEqual({ id: "P6", ok: false, code: "low-disk", detail: { need: "922 MB", have: "210 MB", path: PREFIX } });
    expect(p.class).toBe("stop");
    expect(byId(await runUpdatePreflight({ localOnly: true }, rig({ duKb: 300_000, free: 2e9 }).d), "P6")).toEqual({ id: "P6", ok: true });
  });
  it("a size or a free space that can't be read is absent, never ✓", async () => {
    expect(byId(await runUpdatePreflight({ localOnly: true }, rig({ duKb: null }).d), "P6")).toBeUndefined();
    expect(byId(await runUpdatePreflight({ localOnly: true }, rig({ free: null }).d), "P6")).toBeUndefined();
  });
});

describe("M-3770 P8: nothing else is updating or being tested", () => {
  it("a rehearsal or test marker is rehearsal (stop)", async () => {
    const env = { PATH: `${PREFIX}/bin:/usr/bin`, NOTIFY_SOCKET: "/run/user/1000/systemd/notify" };
    expect(byId(await runUpdatePreflight({ localOnly: true }, rig({ env: { ...env, AGEND_REHEARSAL: "1" } }).d), "P8")).toEqual({ id: "P8", ok: false, code: "rehearsal", detail: { path: "AGEND_REHEARSAL" } });
    expect(byId(await runUpdatePreflight({ localOnly: true }, rig({ env: { ...env, AGEND_E2E: "1" } }).d), "P8")).toMatchObject({ code: "rehearsal", detail: { path: "AGEND_E2E" } });
    const marked = await runUpdatePreflight({ localOnly: true }, rig({ files: ["/home/u/.agend/.no-auto-update"] }).d);
    expect(byId(marked, "P8")).toEqual({ id: "P8", ok: false, code: "rehearsal", detail: { path: "/home/u/.agend/.no-auto-update" } });
    expect(marked.class).toBe("stop");
  });
  it("another live updater's home or prefix lock is update-running; this process's own, or a stale one, is not", async () => {
    const home = "/home/u/.agend/.update.lock", prefix = `${PREFIX}/.agend-install.lock`;
    expect(byId(await runUpdatePreflight({ localOnly: true }, rig({ locks: { [home]: { state: "live", pid: 55 } } }).d), "P8")).toEqual({ id: "P8", ok: false, code: "update-running", detail: { path: home } });
    expect(byId(await runUpdatePreflight({ localOnly: true }, rig({ locks: { [prefix]: { state: "unknown", pid: 56 } } }).d), "P8")).toMatchObject({ code: "update-running", detail: { path: prefix } });
    expect(byId(await runUpdatePreflight({ localOnly: true }, rig({ locks: { [home]: { state: "live", pid: 4321 } } }).d), "P8")).toEqual({ id: "P8", ok: true });
    expect(byId(await runUpdatePreflight({ localOnly: true }, rig({ locks: { [home]: { state: "stale", pid: 57 } } }).d), "P8")).toEqual({ id: "P8", ok: true });
  });
  it("an update in progress counts in a refresh, not in a launch's own re-proof (that marker is the launch's)", async () => {
    expect(byId(await runUpdatePreflight({}, rig({ inProgress: true }).d), "P8")).toMatchObject({ ok: false, code: "update-running" });
    expect(byId(await runUpdatePreflight({ localOnly: true }, rig({ inProgress: true }).d), "P8")).toEqual({ id: "P8", ok: true });
  });
});

describe("M-3770 1.3: the words for P2, P6 and P8", () => {
  const tr = (key: string, ...args: string[]) => t(key, ...args);
  it("en and zh-TW word every new code with its values", () => {
    setLocale("en");
    try {
      expect(preflightRefusal(summarize([{ id: "P6", ok: false, code: "low-disk", detail: { need: "900 MB", have: "210 MB", path: "/home" } }], 1), "press", tr))
        .toBe("The AgEnD computer can't be updated from here: updating needs about 900 MB free on /home; there's 210 MB. It keeps its current version.");
      expect(preflightRefusal(summarize([{ id: "P2", ok: false, code: "shared-home", detail: { path: "/usr/local/lib/node_modules/@songsid/agend", home: "/home/u/.agend" } }], 1), "press", tr))
        .toContain("another AgEnD fleet or service shares this install or this home (/usr/local/lib/node_modules/@songsid/agend, home /home/u/.agend)");
      setLocale("zh-TW");
      for (const code of ["shared-home", "unknown-owner", "other-install", "low-disk", "rehearsal", "update-running"]) {
        expect(t(`update.preflight.code.${code}`, "x", "y", "z")).not.toContain("update.preflight");
      }
    } finally { setLocale("en"); }
  });
});

// Prism #4489: missing identity evidence never becomes permission to update.
describe("M-3770 1.3 review: scans, home identity and unreadable locks", () => {
  it("(1) a failed process scan is unknown-owner, not 'no other fleet'; a successful empty scan passes", async () => {
    const linux = await runUpdatePreflight({ localOnly: true }, rig({ pidsUnlisted: true }).d);
    expect(byId(linux, "P2")).toEqual({ id: "P2", ok: false, code: "unknown-owner", detail: { path: "/proc" } });
    expect(linux.class).toBe("stop");
    const macEnv = { PATH: `${PREFIX}/bin`, XPC_SERVICE_NAME: "com.agend.fleet" };
    const macRig = rig({ platform: "darwin", env: macEnv });
    const run = macRig.d.run;
    macRig.d.run = async (cmd, args, ms, env) => (cmd === "ps" ? { status: 1, stdout: "", stderr: "ps: operation not permitted" } : run(cmd, args, ms, env));
    expect(byId(await runUpdatePreflight({ localOnly: true }, macRig.d), "P2")).toEqual({ id: "P2", ok: false, code: "unknown-owner", detail: { path: "ps" } });
    expect(byId(await runUpdatePreflight({ localOnly: true }, rig({ procs: [] }).d), "P2")).toEqual({ id: "P2", ok: true });
  });

  it("(1) a live process of this user whose command can't be read is unknown-owner; one that's gone, or another user's, is not", async () => {
    expect(byId(await runUpdatePreflight({ localOnly: true }, rig({ procs: [{ pid: 90, argv: null, env: null, uid: 1000 }] }).d), "P2"))
      .toEqual({ id: "P2", ok: false, code: "unknown-owner", detail: { path: "/proc" } });
    const gone = rig({ procs: [{ pid: 91, argv: null, env: null }] });
    gone.d.procUid = async () => "gone";                                                     // proven: the process is gone
    expect(byId(await runUpdatePreflight({ localOnly: true }, gone.d), "P2")).toEqual({ id: "P2", ok: true });
    expect(byId(await runUpdatePreflight({ localOnly: true }, rig({ procs: [{ pid: 92, argv: null, env: null, uid: 0 }] }).d), "P2")).toEqual({ id: "P2", ok: true });
  });

  it("(2) another install's fleet on an alias of this home is shared-home; a genuinely separate home is other-install; an unresolvable one is unknown", async () => {
    const fleet = (home: string) => [{ pid: 93, argv: fleetArgv(OTHER), env: { AGEND_HOME: home, HOME: "/home/u" } }];
    const alias = await runUpdatePreflight({ localOnly: true }, rig({ texts: OTHER_PKG, procs: fleet("/home/u/agend-link"), reals: { "/home/u/agend-link": "/home/u/.agend" } }).d);
    expect(byId(alias, "P2")).toEqual({ id: "P2", ok: false, code: "shared-home", detail: { path: OTHER, home: "/home/u/agend-link" } });
    expect(alias.class).toBe("stop");
    expect(byId(await runUpdatePreflight({ localOnly: true }, rig({ texts: OTHER_PKG, procs: fleet("/srv/agend-b") }).d), "P2")).toMatchObject({ code: "other-install", detail: { home: "/srv/agend-b" } });
    expect(byId(await runUpdatePreflight({ localOnly: true }, rig({ texts: OTHER_PKG, procs: fleet("/srv/gone"), missing: ["/srv/gone"] }).d), "P2"))
      .toEqual({ id: "P2", ok: false, code: "unknown-owner", detail: { path: "/srv/gone" } });
  });

  it("(2) a service's home follows the same identity rule: an alias of this home is shared-home; unresolvable is unknown", async () => {
    const unitDir = "/home/u/.config/systemd/user";
    const unit = (body: string, extra: Partial<Opts> = {}) => rig({ texts: { ...OTHER_PKG, [`${unitDir}/x.service`]: `[Service]\n${body}\n` }, dirs: { [unitDir]: ["x.service"] },
      reals: { "/opt/other/bin/agend": `${OTHER}/launcher/agend`, "/data/agend-alias": "/home/u/.agend" }, ...extra }).d;
    expect(byId(await runUpdatePreflight({ localOnly: true }, unit("Environment=AGEND_HOME=/data/agend-alias\nExecStart=/opt/other/bin/agend fleet start")), "P2"))
      .toEqual({ id: "P2", ok: false, code: "shared-home", detail: { path: OTHER, home: "/data/agend-alias" } });
    expect(byId(await runUpdatePreflight({ localOnly: true }, unit("Environment=AGEND_HOME=/data/never\nExecStart=/opt/other/bin/agend fleet start", { missing: ["/data/never"] })), "P2"))
      .toEqual({ id: "P2", ok: false, code: "unknown-owner", detail: { path: OTHER, home: "/data/never" } });
  });

  it("(3) an unreadable or malformed home or prefix lock blocks as update-running; free, stale and this process's own still pass", async () => {
    const home = "/home/u/.agend/.update.lock", prefix = `${PREFIX}/.agend-install.lock`;
    for (const path of [home, prefix]) {
      const r = rig();
      r.d.lockHolder = p => (p === path ? { state: "unreadable" } : { state: "free" });
      expect(byId(await runUpdatePreflight({ localOnly: true }, r.d), "P8")).toEqual({ id: "P8", ok: false, code: "update-running", detail: { path } });
    }
    expect(byId(await runUpdatePreflight({ localOnly: true }, rig().d), "P8")).toEqual({ id: "P8", ok: true });
    expect(byId(await runUpdatePreflight({ localOnly: true }, rig({ locks: { [home]: { state: "stale", pid: 5 } } }).d), "P8")).toEqual({ id: "P8", ok: true });
    expect(byId(await runUpdatePreflight({ localOnly: true }, rig({ locks: { [home]: { state: "live", pid: 4321 } } }).d), "P8")).toEqual({ id: "P8", ok: true });
  });
});

// Prism #4489 R2: an owner that can't be told is never "gone".
describe("M-3770 1.3 review R2: a process's owner, proven or unknown", () => {
  it("the /proc adapter: ENOENT/ESRCH is gone; permission or I/O failure is unknown (null); a stat is its uid", async () => {
    const fail = (code: string) => procUidBy(async () => { throw Object.assign(new Error(code), { code }); });
    expect(await fail("ENOENT")(1)).toBe("gone");
    expect(await fail("ESRCH")(1)).toBe("gone");
    expect(await fail("EACCES")(1)).toBeNull();
    expect(await fail("EIO")(1)).toBeNull();
    expect(await procUidBy(async () => ({ uid: 1000 }))(1)).toBe(1000);
  });

  it("an unreadable process whose owner is unknown, or a recognised fleet whose owner is unknown, makes the scan incomplete (unknown-owner)", async () => {
    expect(byId(await runUpdatePreflight({ localOnly: true }, rig({ procs: [{ pid: 94, argv: null, env: null, uid: null }] }).d), "P2"))
      .toEqual({ id: "P2", ok: false, code: "unknown-owner", detail: { path: "/proc" } });
    const fleet = await runUpdatePreflight({ localOnly: true }, rig({ texts: OTHER_PKG, procs: [{ pid: 95, argv: fleetArgv(OTHER), env: { HOME: "/home/u" }, uid: null }] }).d);
    expect(byId(fleet, "P2")).toEqual({ id: "P2", ok: false, code: "unknown-owner", detail: { path: "/proc" } });
    expect(fleet.class).toBe("stop");
    // Controls: proven gone and another user's are still skipped, for an unreadable process and a recognised fleet alike.
    expect(byId(await runUpdatePreflight({ localOnly: true }, rig({ texts: OTHER_PKG, procs: [{ pid: 96, argv: fleetArgv(OTHER), env: { HOME: "/home/u" }, uid: "gone" }] }).d), "P2")).toEqual({ id: "P2", ok: true });
    expect(byId(await runUpdatePreflight({ localOnly: true }, rig({ texts: OTHER_PKG, procs: [{ pid: 97, argv: fleetArgv(OTHER), env: { HOME: "/home/v" }, uid: 1001 }] }).d), "P2")).toEqual({ id: "P2", ok: true });
    expect(byId(await runUpdatePreflight({ localOnly: true }, rig({ procs: [{ pid: 98, argv: null, env: null, uid: "gone" }] }).d), "P2")).toEqual({ id: "P2", ok: true });
  });
});

describe("M-3770 2.1a: P8 reads the update attempt journal", () => {
  it("an open, unknown or manual-recovery attempt is update-running, in a launch's re-proof too; none or closing is not", async () => {
    for (const journal of ["open", "unknown", "manual"] as const) {
      expect(byId(await runUpdatePreflight({ localOnly: true }, rig({ journal }).d), "P8")).toEqual({ id: "P8", ok: false, code: "update-running", detail: { path: "/home/u/.agend/.update-journal/current" } });
    }
    for (const journal of ["none", "closing"] as const) expect(byId(await runUpdatePreflight({ localOnly: true }, rig({ journal }).d), "P8")).toEqual({ id: "P8", ok: true });
  });
});
