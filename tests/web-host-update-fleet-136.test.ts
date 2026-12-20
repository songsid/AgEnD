/**
 * AGEND-136 (upstream #3521): FleetManager.startWebInstall(…, "update") — the dashboard's Update is the install's window with the registry's `host.update` command, the
 * newest AUDITED release filled in. Real: the registry's command through unattendedInstallCommand, the fleet-wide login window, the binary probe (a throwaway HOME with a
 * fake `grok` that prints a version) and a login shell. Faked: the tmux window (LoginSession) — its poll's verdicts are fed by hand.
 * - Only an installed CLI that is BEHIND the audited release is updated; installed-and-current, newer, unreadable, not installed, and a CLI that updates itself are refused
 *   before any window opens.
 * - The command carries the audited release (never "latest"); the page is told the version before and the release it goes to; afterwards the binary probe's version.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fakeSessions: Array<{ flow: any; events: any; cancelled: string[]; startGate?: Promise<void> }> = [];
let startGate: Promise<void> | undefined;
vi.mock("../src/login-manager.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/login-manager.js")>();
  class FakeLoginSession {
    state = "starting";
    record: { flow: any; events: any; cancelled: string[] };
    constructor(public flow: any, _tmux: any, public events: any) { this.record = { flow, events, cancelled: [] }; fakeSessions.push(this.record); }
    async start() { if (startGate) await startGate; }
    async cancel(reason = "cancelled") { this.record.cancelled.push(reason); this.state = "done"; }
  }
  return { ...real, LoginSession: FakeLoginSession };
});
vi.mock("../src/tmux-manager.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/tmux-manager.js")>();
  class FakeTmux { constructor() {} static async ensureSession() {} }
  return { ...real, TmuxManager: Object.assign(FakeTmux, { ensureSession: async () => {} }) };
});

import { t } from "../src/locale.js";
import { FleetManager } from "../src/fleet-manager.js";
import { checkBinaryInstalled, BACKEND_INSTALLATION_INFO } from "../src/instance-lifecycle.js";
import type { HostInstallReporter } from "../src/web-host-install.js";
import { binaryProbe } from "../src/binary-probe.js";
import { hostAvailabilityProbes, parseVersion } from "../src/backend-availability.js";

let root: string, home: string, profileBin: string;
const saved = { PATH: process.env.PATH, HOME: process.env.HOME };
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agend-133-"));
  home = join(root, "home");
  profileBin = join(home, ".grok", "bin");
  mkdirSync(profileBin, { recursive: true });
  writeFileSync(join(profileBin, "grok"), "#!/bin/sh\necho grok 0.4.2\n");
  chmodSync(join(profileBin, "grok"), 0o755);
  writeFileSync(join(home, ".bash_profile"), `export PATH="$HOME/.grok/bin:$PATH"\n`);
  process.env.HOME = home;
  process.env.PATH = "/usr/bin:/bin";
  fakeSessions.length = 0; startGate = undefined;
  binaryProbe.invalidate();                      // the PATH lookup is cached across tests (a throwaway HOME each time)
  // AGEND-144 (CI run 42721896278: six failures here, "up_to_date" instead of "started"): the real version probe runs `<cli> --version` inside `unshare -rn` (no network), which a
  // CI runner without unprivileged user namespaces cannot do — the version then reads as unknown and an update is refused. These tests are about the update's admission, not
  // about that probe, so it is replaced: the throwaway fake CLI's own text says its version (nothing is started), the same answer on every machine.
  vi.spyOn(hostAvailabilityProbes, "version").mockImplementation(async (_backend, path) => { try { return parseVersion(readFileSync(path, "utf8").split("\n").filter(l => l.startsWith("echo")).join("\n")); } catch { return null; } });
});
afterEach(() => {
  process.env.PATH = saved.PATH; process.env.HOME = saved.HOME;
  rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function fleet() {
  const fm = new FleetManager(join(root, "data"));
  fm.fleetConfig = { defaults: {}, instances: {} } as any;
  const reporter = () => {
    const progress = vi.fn<(pane: string) => void>(), done = vi.fn<Parameters<HostInstallReporter["done"]>[0] extends infer R ? (result: R) => void : never>();
    return { progress, done } satisfies HostInstallReporter;
  };
  return { fm, reporter };
}


// A unique comment per write: the binary probe caches a reading by the file's size and times, and a rewrite of the same size in the same millisecond would read as the old one.
let writes = 0;
const writeGrok = (version: string) => { writeFileSync(join(profileBin, "grok"), `#!/bin/sh\n# ${++writes} ${Math.random()}\necho "grok ${version} (abc123)"\n`); chmodSync(join(profileBin, "grok"), 0o755); };
const onPath = () => { process.env.PATH = `${profileBin}:/usr/bin:/bin`; };

describe("startWebInstall — update", () => {
  it("an installed CLI behind the audited release: the window runs the registry's update command with the audited release, and the page is told from → to", async () => {
    writeGrok("1.0.70"); onPath();
    const { fm, reporter } = fleet();
    const update = vi.fn<(from: string | null, target: string | null) => void>();
    expect(await fm.startWebInstall("grok", { ...reporter(), update }, undefined, "update")).toEqual({ started: true });
    expect(update).toHaveBeenCalledWith("1.0.70", "1.0.116");
    expect(fakeSessions).toHaveLength(1);
    const { flow } = fakeSessions[0]!;
    expect(flow.backend).toBe("grok");
    expect(flow.command).toContain("agend-install");
    expect(flow.command).toContain("curl -fsSL https://x.ai/cli/install.sh | bash -s 1.0.116");
    expect(flow.command).not.toMatch(/latest/);
    expect((fm as any).loginWindow.heldFor("grok")).toMatchObject({ kind: "install", backend: "grok" });
  });
  it("success: the version afterwards is the binary probe's own, read again; the window is released", async () => {
    writeGrok("1.0.70"); onPath();
    const { fm, reporter } = fleet();
    const r = reporter();
    await fm.startWebInstall("grok", r, undefined, "update");
    writeGrok("1.0.116");                                   // what the installer did
    await fakeSessions[0]!.events.onDone({ ok: true, detail: "clean exit" });
    expect(r.done).toHaveBeenCalledTimes(1);
    expect(r.done.mock.calls[0]![0]).toMatchObject({ ok: true, verified: true, version: "1.0.116" });
    expect((fm as any).loginWindow.isHeld).toBe(false);
    expect((fm as any).activeInstall).toBeNull();
  });
  it("a failed installer is reported with its detail, the version is not claimed, and the window is released", async () => {
    writeGrok("1.0.70"); onPath();
    const { fm, reporter } = fleet();
    const r = reporter();
    await fm.startWebInstall("grok", r, undefined, "update");
    await fakeSessions[0]!.events.onDone({ ok: false, detail: "CLI exited with code 22 — curl failed" });
    expect(r.done.mock.calls[0]![0]).toMatchObject({ ok: false, verified: false, version: null, detail: "CLI exited with code 22 — curl failed" });
    expect((fm as any).loginWindow.isHeld).toBe(false);
  });
  it("cancel reaches the update's window like an install's", async () => {
    writeGrok("1.0.70"); onPath();
    const { fm, reporter } = fleet();
    await fm.startWebInstall("grok", reporter(), undefined, "update");
    await fm.cancelInstallSession();
    expect(fakeSessions[0]!.cancelled).toEqual(["cancelled"]);
  });
  it.each([["1.0.116", "at the audited release"], ["1.0.117", "newer than anything audited"]])("%s (%s): refused as up_to_date, nothing opens, the window is free", async version => {
    writeGrok(version); onPath();
    const { fm, reporter } = fleet();
    const update = vi.fn();
    expect(await fm.startWebInstall("grok", { ...reporter(), update }, undefined, "update")).toEqual({ refused: "up_to_date" });
    expect(update).not.toHaveBeenCalled();
    expect(fakeSessions).toHaveLength(0);
    expect((fm as any).loginWindow.isHeld).toBe(false);
  });
  // AGEND-144 (Prism on #3539, P2-3): a retained version is not an update's authorization.
  it("a version that cannot be read now: refused as version_unreadable — even though the published row still holds the last good number for the same path", async () => {
    writeGrok("1.0.70"); onPath();
    const { fm, reporter } = fleet();
    await fm.backendAvailability.refresh(["grok"], { force: true });
    expect(fm.backendAvailability.get("grok")?.version).toBe("1.0.70");             // what the page's snapshot says
    writeGrok("no version here");                                                    // the binary at the same path is replaced; its version cannot be read
    await fm.backendAvailability.refresh(["grok"], { force: true });
    expect(fm.backendAvailability.get("grok")?.version, "the picker's fail-open snapshot keeps the old number (unchanged behaviour)").toBe("1.0.70");
    const update = vi.fn();
    expect(await fm.startWebInstall("grok", { ...reporter(), update }, undefined, "update")).toEqual({ refused: "version_unreadable" });
    expect(update).not.toHaveBeenCalled();
    expect(fakeSessions).toHaveLength(0);
    expect((fm as any).loginWindow.isHeld).toBe(false);
  });
  it("the positive control: a fresh, successful reading of the executable that resolves now lets the update start, from that version", async () => {
    writeGrok("1.0.70"); onPath();
    const { fm, reporter } = fleet();
    await fm.backendAvailability.refresh(["grok"], { force: true });
    writeGrok("1.0.72");                                                             // replaced in place, readable: the update goes from what is there NOW
    const update = vi.fn<(from: string | null, target: string | null) => void>();
    expect(await fm.startWebInstall("grok", { ...reporter(), update }, undefined, "update")).toEqual({ started: true });
    expect(update).toHaveBeenCalledWith("1.0.72", "1.0.116");
  });
  // AGEND-148 (Prism R3 on #3539, P2-3): the admission decides on the NEWEST observation. The old order read freshVersion, then awaited a forced refresh (a second probe, published) and
  // still decided with the earlier number — a Grok upgraded to 1.0.117 meanwhile was "updated" to the audited 1.0.116.
  it("a newer version observed while the update is prepared is not discarded: 1.0.70 first, 1.0.117 after the refresh — refused as up_to_date, nothing opens", async () => {
    writeGrok("1.0.70"); onPath();
    const { fm, reporter } = fleet();
    const reads = vi.spyOn(hostAvailabilityProbes, "version");
    reads.mockReset();
    reads.mockImplementationOnce(async () => "1.0.70").mockImplementation(async () => "1.0.117");   // time-ordered observations of the one executable
    const update = vi.fn();
    expect(await fm.startWebInstall("grok", { ...reporter(), update }, undefined, "update")).toEqual({ refused: "up_to_date" });
    expect(update).not.toHaveBeenCalled();
    expect(fakeSessions).toHaveLength(0);
    expect((fm as any).loginWindow.isHeld).toBe(false);
  });
  it("the control: the later of the two reads decides in the other direction too (1.0.117 first, then 1.0.70) and the update starts from 1.0.70", async () => {
    writeGrok("1.0.117"); onPath();
    const { fm, reporter } = fleet();
    const reads = vi.spyOn(hostAvailabilityProbes, "version");
    reads.mockReset();
    reads.mockImplementationOnce(async () => "1.0.117").mockImplementation(async () => "1.0.70");
    const update = vi.fn<(from: string | null, target: string | null) => void>();
    expect(await fm.startWebInstall("grok", { ...reporter(), update }, undefined, "update")).toEqual({ started: true });
    expect(update).toHaveBeenCalledWith("1.0.70", "1.0.116");
  });
  it("freshVersion is not a published value: no executable, or no answer, is null; nothing is cached", async () => {
    const { fm } = fleet();
    rmSync(join(profileBin, "grok"));
    expect(await fm.backendAvailability.freshVersion("grok")).toBeNull();
    expect(await fm.backendAvailability.freshVersion("not-a-backend")).toBeNull();
  });
  it("a CLI that sits only in its installer's directory (~/.grok/bin, not on any PATH) is installed: the update starts, as the Accounts page said it could", async () => {
    writeGrok("1.0.70");                                    // in ~/.grok/bin …
    rmSync(join(home, ".bash_profile"));                    // … which no login shell adds to PATH here
    const { fm, reporter } = fleet();
    const update = vi.fn<(from: string | null, target: string | null) => void>();
    expect(await fm.startWebInstall("grok", { ...reporter(), update }, undefined, "update")).toEqual({ started: true });
    expect(update).toHaveBeenCalledWith("1.0.70", "1.0.116");
    expect(fakeSessions).toHaveLength(1);
  });
  it("a CLI that is not installed anywhere is refused as not_installed; one that updates itself with no exception, or that is not a CLI, as unsupported", async () => {
    rmSync(join(profileBin, "grok"));                       // not in the installer's directory, not on any PATH
    const { fm, reporter } = fleet();
    expect(await fm.startWebInstall("grok", reporter(), undefined, "update")).toEqual({ refused: "not_installed" });
    expect(await fm.startWebInstall("antigravity", reporter(), undefined, "update")).toEqual({ refused: "not_installed" });     // AGEND-153: it has an update (the named exception); there is just no copy here
    for (const backend of ["muse", "rm -rf /", "gemini"]) expect(await fm.startWebInstall(backend, reporter(), undefined, "update"), backend).toEqual({ refused: "unsupported" });
    expect(fakeSessions).toHaveLength(0);
    expect((fm as any).loginWindow.isHeld).toBe(false);
  });
  it("one window: an update during an install (or another update) is refused as busy, never queued", async () => {
    writeGrok("1.0.70"); onPath();
    const { fm, reporter } = fleet();
    expect(await fm.startWebInstall("grok", reporter(), undefined, "update")).toEqual({ started: true });
    expect(await fm.startWebInstall("grok", reporter(), undefined, "update")).toEqual({ refused: "busy" });
    expect(await fm.startWebInstall("codex", reporter())).toEqual({ refused: "busy" });
    expect(fakeSessions).toHaveLength(1);
  });
  it("an install is still an install: no update call, no from/to", async () => {
    const { fm, reporter } = fleet();
    const update = vi.fn();
    expect(await fm.startWebInstall("grok", { ...reporter(), update })).toEqual({ started: true });
    expect(update).not.toHaveBeenCalled();
    expect(fakeSessions[0]!.flow.command).toContain("https://x.ai/cli/install.sh | bash");
    expect(fakeSessions[0]!.flow.command).not.toContain("bash -s 1.0.116");
  });
});

describe.skipIf(process.platform === "win32")("M-4436 standalone Codex", () => {
  function copies(version: string) {
    const prefix = join(root, "npm prefix");
    const npmBin = join(prefix, "bin");
    const entry = join(prefix, "lib/node_modules/@openai/codex/bin");
    const codexHome = join(home, ".codex");
    const installed = join(codexHome, "packages/standalone");
    const release = join(installed, "releases", version + "-linux-x86_64");
    const bin = join(home, ".local/bin");
    for (const path of [npmBin, entry, join(release, "bin"), bin]) mkdirSync(path, { recursive: true });
    writeFileSync(join(entry, "codex.js"), "#!/bin/sh\necho codex 0.169.0\n", { mode: 0o755 });
    symlinkSync(join(entry, "codex.js"), join(npmBin, "codex"));
    writeFileSync(join(npmBin, "npm"), '#!/bin/sh\n[ "$1" = "--prefix" ] && [ "$2/bin/npm" -ef "$0" ] && [ "$3 $4 $5 $6" = "--global uninstall --ignore-scripts @openai/codex" ] && rm -- "$2/bin/codex"\n', { mode: 0o755 });
    writeFileSync(join(release, "bin/codex"), `#!/bin/sh\necho codex ${version}\n`, { mode: 0o755 });
    symlinkSync(release, join(installed, "current"));
    const standalone = join(bin, "codex");
    symlinkSync(join(installed, "current/bin/codex"), standalone);
    vi.stubEnv("PATH", `${npmBin}:${saved.PATH}`);
    vi.stubEnv("CODEX_INSTALL_DIR", bin);
    mkdirSync(join(root, "data"), { recursive: true });
    vi.stubEnv("AGEND_FLEET_DATA_DIR", join(root, "data"));
    binaryProbe.invalidate();
    return { standalone, npmBin, codexHome };
  }

  afterEach(() => vi.unstubAllEnvs());

  it("verifies and selects standalone persistently, then removes only the saved npm copy after a separate confirmation", async () => {
    const { SettingsExecution } = await import("../src/settings-transaction.js");
    const { resolveBinary } = await import("../src/backend/types.js");
    const { resolveBackendBinary } = await import("../src/backend-availability.js");
    const { auditedVersion } = await import("../src/cli-audited.js");
    const { standalone, npmBin } = copies(auditedVersion("codex")!);
    const { fm, reporter } = fleet();
    const gate = () => new SettingsExecution({ current: () => true, snapshot: () => null });
    const retire = gate(), select = gate(), early = gate();
    try {
      expect(await resolveBackendBinary("codex")).toBe(join(npmBin, "codex"));
      expect(await fm.startWebInstall("codex", reporter(), early, "remove-npm")).toEqual({ refused: "no_npm_copy" });
      expect(await fm.startWebInstall("codex", reporter(), undefined, "native")).toEqual({ refused: "not_allowed" });
      const results = reporter();
      const path = process.env.PATH;
      expect(await fm.startWebInstall("codex", results, select, "native")).toEqual({ started: true });
      expect(results.done).toHaveBeenCalledWith(expect.objectContaining({ ok: true, verified: true }));
      expect(fakeSessions).toHaveLength(0);
      expect(resolveBinary("codex")).toBe(standalone);
      expect(await resolveBackendBinary("codex")).toBe(standalone);
      expect(process.env.PATH).toBe(path);
      expect(readFileSync(join(npmBin, "codex"), "utf8")).toContain("0.169.0");
      const restarted = fleet().fm;
      vi.spyOn(restarted as any, "otherNpmChanging").mockResolvedValue([]);
      expect(await restarted.startWebInstall("codex", results, retire, "remove-npm")).toEqual({ started: true });
      expect(fakeSessions).toHaveLength(1);
      execFileSync("sh", ["-c", fakeSessions[0]!.flow.command], { env: process.env });
      expect(() => readFileSync(join(npmBin, "codex"))).toThrow();
      expect(readFileSync(standalone, "utf8")).toContain(auditedVersion("codex"));
      await fakeSessions[0]!.events.onDone({ ok: true, detail: "", cleanupFailed: false });
      expect(results.done).toHaveBeenLastCalledWith(expect.objectContaining({ ok: true, verified: true }));
    } finally {
      for (const execution of [retire, select, early]) execution.close();
    }
  });

  it("refuses an unaudited standalone switch and keeps the npm launcher effective", async () => {
    const { SettingsExecution } = await import("../src/settings-transaction.js");
    const { resolveBackendBinary } = await import("../src/backend-availability.js");
    const { npmBin } = copies("9.9.9");
    const { fm, reporter } = fleet();
    const execution = new SettingsExecution({ current: () => true, snapshot: () => null });
    try {
      expect(await fm.startWebInstall("codex", reporter(), execution, "native")).toEqual({ refused: "codex_standalone_unverified" });
      expect(await resolveBackendBinary("codex")).toBe(join(npmBin, "codex"));
      expect(fakeSessions).toHaveLength(0);
    } finally { execution.close(); }
  });

  it("refuses a launcher that escapes the standalone releases directory", async () => {
    const { standaloneCodex } = await import("../src/codex-host-install.js");
    const { standalone, codexHome } = copies("0.177.4");
    const unrelated = join(root, "unrelated", "bin");
    mkdirSync(unrelated, { recursive: true });
    writeFileSync(join(unrelated, "codex"), "#!/bin/sh\necho codex 0.177.4\n", { mode: 0o755 });
    const current = join(codexHome, "packages/standalone/current");
    rmSync(current);
    symlinkSync(join(root, "unrelated"), current);
    expect(await standaloneCodex(standalone)).toBeNull();
  });

  it.each(["standalone target changed", "standalone lost execute permission", "npm target changed"])("refuses retirement if the %s at launch", async change => {
    const { standaloneCodex, retireCodexNpm } = await import("../src/codex-host-install.js");
    const { standalone, npmBin } = copies("0.177.4");
    const selected = (await standaloneCodex(standalone))!;
    const npmBinary = join(npmBin, "codex");
    const command = await retireCodexNpm(npmBinary, selected);
    expect(command).toBeTruthy();
    const replaced = join(root, "other-codex");
    writeFileSync(replaced, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    if (change === "standalone lost execute permission") chmodSync(selected.release, 0o600);
    else {
      const launcher = change === "npm target changed" ? npmBinary : standalone;
      rmSync(launcher);
      symlinkSync(replaced, launcher);
    }
    expect(() => execFileSync("sh", ["-c", command!], { env: process.env })).toThrow();
    expect(readFileSync(npmBinary, "utf8")).toBeTruthy();
  });

  it("fails closed on a corrupt selection even with an executable npm launcher on PATH", async () => {
    const { CODEX_HOST_SELECTION_FILE } = await import("../src/codex-host-selection.js");
    const { resolveBinary } = await import("../src/backend/types.js");
    const { resolveBackendBinary } = await import("../src/backend-availability.js");
    const { npmBin } = copies("0.177.4");
    const npmBinary = join(npmBin, "codex");
    expect(await resolveBackendBinary("codex")).toBe(npmBinary);
    writeFileSync(join(root, "data", CODEX_HOST_SELECTION_FILE), "{");
    expect(await resolveBackendBinary("codex")).toBeNull();
    expect(resolveBinary("codex")).not.toBe(npmBinary);
    expect(existsSync(resolveBinary("codex"))).toBe(false);
  });

  it("rejects a non-version release argument before building an installer command", async () => {
    const { standaloneCodex, standaloneCodexUpdate } = await import("../src/codex-host-install.js");
    const { standalone } = copies("0.177.4");
    const install = (await standaloneCodex(standalone))!;
    expect(standaloneCodexUpdate(install, "latest")).toBeNull();
    expect(standaloneCodexUpdate(install, "0.177.4")).toContain("--release 0.177.4");
  });

  it("refuses retirement while a host Codex agent is running and verifies the npm copy is actually gone afterwards", async () => {
    const { SettingsExecution } = await import("../src/settings-transaction.js");
    const { saveCodexHostSelection } = await import("../src/codex-host-selection.js");
    const { auditedVersion } = await import("../src/cli-audited.js");
    const { standalone, npmBin } = copies(auditedVersion("codex")!);
    saveCodexHostSelection(join(root, "data"), { binary: standalone, npmBinary: join(npmBin, "codex") });
    const { fm, reporter } = fleet();
    const npmBusy = vi.spyOn(fm as any, "otherNpmChanging").mockResolvedValue([]);
    fm.fleetConfig!.instances.worker = { backend: "codex" } as any;
    (fm as any).daemons.set("worker", {});
    const gate = () => new SettingsExecution({ current: () => true, snapshot: () => null });
    const busy = gate(), becameBusy = gate(), retire = gate();
    const report = reporter();
    try {
      expect(await fm.startWebInstall("codex", report, busy, "remove-npm")).toEqual({ refused: "codex_agents_running" });
      expect(fakeSessions).toHaveLength(0);
      expect(npmBusy).not.toHaveBeenCalled();
      (fm as any).daemons.delete("worker");
      npmBusy.mockImplementationOnce(async () => {
        (fm as any).daemons.set("worker", {});
        return [];
      });
      expect(await fm.startWebInstall("codex", report, becameBusy, "remove-npm")).toEqual({ refused: "codex_agents_running" });
      expect(fakeSessions).toHaveLength(0);
      (fm as any).daemons.delete("worker");
      expect(await fm.startWebInstall("codex", report, retire, "remove-npm")).toEqual({ started: true });
      await fakeSessions[0]!.events.onDone({ ok: true, detail: "", cleanupFailed: false });
      expect(report.done).toHaveBeenCalledWith(expect.objectContaining({ ok: false, verified: false }));
      expect(readFileSync(join(npmBin, "codex"), "utf8")).toContain("0.169.0");
    } finally { busy.close(); becameBusy.close(); retire.close(); }
  });

  it("updates the effective standalone copy to the audited version with profile changes confined to scratch", async () => {
    const { saveCodexHostSelection } = await import("../src/codex-host-selection.js");
    const { auditedVersion } = await import("../src/cli-audited.js");
    const { standalone, codexHome, npmBin } = copies("0.169.0");
    const { fm, reporter } = fleet();
    mkdirSync(join(root, "data"), { recursive: true });
    saveCodexHostSelection(join(root, "data"), { binary: standalone, npmBinary: join(npmBin, "codex") });
    writeFileSync(join(home, ".bashrc"), "user profile\n");
    const result = join(root, "invocation");
    vi.stubEnv("INVOCATION", result);
    writeFileSync(join(npmBin, "curl"), [
      "#!/bin/sh",
      '[ "$3" = "-o" ] || exit 1',
      'cat > "$4" <<\'INSTALLER\'',
      'printf "%s\\n" "$1" "$2" "$CODEX_HOME" "$CODEX_INSTALL_DIR" "$(command -v codex)" "$HOME" > "$INVOCATION"',
      'printf "installer profile" > "$HOME/.bashrc"',
      "INSTALLER",
    ].join("\n"), { mode: 0o755 });
    expect(await fm.startWebInstall("codex", reporter(), undefined, "update")).toEqual({ started: true });
    execFileSync("sh", ["-c", fakeSessions[0]!.flow.command], { env: process.env });
    const invocation = readFileSync(result, "utf8").trim().split("\n");
    expect(invocation.slice(0, 5)).toEqual(["--release", auditedVersion("codex"), codexHome, join(home, ".local/bin"), standalone]);
    expect(invocation[5]).not.toBe(home);
    expect(() => readFileSync(join(invocation[5]!, ".bashrc"))).toThrow();
    expect(readFileSync(join(home, ".bashrc"), "utf8")).toBe("user profile\n");
  });
});

describe("OpenCode 2 private host install (#5265)", () => {
  function put(version: string, stub = false) {
    const modules = join(home, ".opencode/agend-v2/node_modules");
    const pkg = join(modules, "@opencode/cli");
    mkdirSync(pkg, { recursive: true });
    mkdirSync(join(modules, ".bin"), { recursive: true });
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@opencode/cli", version }));
    const binary = join(pkg, "opencode.exe");
    writeFileSync(binary, "#!/bin/sh\necho opencode v" + version + "\n#" + (stub ? "" : "x".repeat(5000)), { mode: 0o755 });
    const alias = join(modules, ".bin/opencode2");
    if (!existsSync(alias)) symlinkSync(binary, alias);
  }

  it.each(["install", "update"] as const)("verifies the pinned %s without exposing the other npm alias on PATH", async mode => {
    if (mode === "update") put("2.4.0");
    const { fm, reporter } = fleet();
    const r = reporter(), path = process.env.PATH;
    expect(await fm.startWebInstall("opencode2", r, undefined, mode)).toEqual({ started: true });
    const command = fakeSessions[0]!.flow.command;
    expect(command).toContain('--prefix "$HOME/.opencode/agend-v2"');
    expect(command).toContain("@opencode/cli@2.6.6");
    put("2.6.6");
    await fakeSessions[0]!.events.onDone({ ok: true, detail: "clean exit" });
    expect(r.done.mock.calls[0]![0]).toMatchObject({ verified: true, version: "2.6.6", signIn: false });
    expect(process.env.PATH).toBe(path);
    expect(await fm.isCliInstalledOffLoop("opencode2")).toBe(true);
    expect(await fm.startWebInstall("opencode2", r, undefined, "update")).toEqual({ refused: "up_to_date" });
  });

  it("chat handoff leaves the legacy command first even when npm installs both aliases", async () => {
    const legacy = join(profileBin, "opencode");
    writeFileSync(legacy, "#!/bin/sh\necho 1.19.6\n", { mode: 0o755 });
    onPath();
    const path = process.env.PATH;
    const { fm } = fleet();
    const sendText = vi.fn(async (_chatId: string, _text: string, _options?: unknown) => "message");
    const adapter = { type: "telegram", sendText, editMessage: vi.fn(async () => {}) };
    await fm.startInstallSession("opencode2", { adapter: adapter as any, adapterId: "test", chatId: "test" });
    put("2.6.6");
    symlinkSync("opencode2", join(home, ".opencode/agend-v2/node_modules/.bin/opencode"));
    await fakeSessions[0]!.events.onDone({ ok: true, detail: "clean exit" });
    expect(sendText).toHaveBeenCalledWith("test", t("install.success_no_login", "opencode2"), expect.anything());
    expect(process.env.PATH).toBe(path);
    expect(execFileSync("which", ["opencode"], { encoding: "utf8" }).trim()).toBe(legacy);
  });

  it.each(["install", "update"] as const)("rejects a matching version from an unrelated path after %s", async mode => {
    if (mode === "update") put("2.4.0");
    const { fm, reporter } = fleet();
    const r = reporter();
    expect(await fm.startWebInstall("opencode2", r, undefined, mode)).toEqual({ started: true });
    const read = vi.spyOn(fm.backendAvailability, "freshVersion").mockResolvedValue({
      version: "2.6.6", path: join(home, ".opencode/bin/opencode"),
    });
    await fakeSessions[0]!.events.onDone({ ok: true, detail: "clean exit" });
    expect(read).toHaveBeenCalledWith("opencode2");
    expect(r.done.mock.calls[0]![0]).toMatchObject({ ok: true, verified: false, version: null });
  });

  it.each(["stub", "old"])("does not report success for a %s after npm exits", async kind => {
    const { fm, reporter } = fleet();
    const r = reporter();
    expect(await fm.startWebInstall("opencode2", r)).toEqual({ started: true });
    put(kind === "stub" ? "2.6.6" : "2.4.0", kind === "stub");
    await fakeSessions[0]!.events.onDone({ ok: true, detail: "clean exit" });
    expect(r.done.mock.calls[0]![0].verified).toBe(false);
  });
});
