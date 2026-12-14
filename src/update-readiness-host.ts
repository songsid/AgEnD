/**
 * M-3770 slice 1.3 (design #4480 §4.1 P2, P6, P8; §4.2): the pre-flight checks about the rest of this computer.
 *   - P2  one fleet per install and per home, proven: this home's live fleet is this process (its fleet.lock), no other
 *         live fleet uses this home or this package with another home. Other AgEnD services (systemd units, launchd
 *         plists) and the conventional global roots are scanned as a DIAGNOSTIC: what they show can make the machine
 *         stop or admin-only, never prove it disjoint (so never self on their word).
 *   - P6  room to update: free space in the install prefix and the home of at least 3 × the package size (Phase 1 takes
 *         no snapshot, so none is counted).
 *   - P8  nothing else is updating or being tested: a rehearsal/test marker (AGEND_REHEARSAL=1, AGEND_E2E=1 in the
 *         fleet's environment, `<home>/.no-auto-update`), another live updater's home or prefix lock, or (outside a
 *         launch's own re-proof) an update in progress.
 * Every probe is bounded and read-only; a check that can't be evaluated is absent, never passing.
 */
import { timingSafeEqual } from "node:crypto";
import { basename, join, resolve } from "node:path";
import type { PreflightCheck } from "./update-readiness.js";
import { serviceDefinitionAgendHome, systemdWords } from "./service-installer.js";
import { isOwnLaunchMarker } from "./update-selection-preflight.js";

export interface HostDeps {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  uid: number;
  user: string;
  /** This process (the fleet, when run in it). */
  pid: number;
  /** This user's home directory (for the conventional install and service places). */
  homeDir: string;
  exists(path: string): Promise<boolean>;
  realpath(path: string): Promise<string>;
  readText(path: string): Promise<string | null>;
  listDir(path: string): Promise<string[]>;
  run(command: string, args: string[], timeoutMs: number): Promise<{ status: number | null; stdout: string; stderr: string; timedOut?: boolean }>;
  /** Linux: the pids in /proc; null when /proc can't be listed (an incomplete scan, never "no other fleet"). */
  listPids(): Promise<number[] | null>;
  /** Linux: a process's argv, environment and owner (null: gone or unreadable). */
  procArgv(pid: number): Promise<string[] | null>;
  procEnv(pid: number): Promise<Record<string, string> | null>;
  /** A process's owner: its uid, "gone" (proven: no such process), or null (unknown: permission, I/O). */
  procUid(pid: number): Promise<number | "gone" | null>;
  /** Bytes free to this user on the filesystem holding `path` (statfs), or null. */
  freeBytes(path: string): Promise<number | null>;
  /** Who holds an owned lock file (home-update-lock.ts lockHolderAt). */
  lockHolder(path: string): { state: "free" | "unreadable" } | { state: "live" | "stale" | "unknown"; record: { pid: number; token?: string } };
  /** An AgEnD update in progress for this home (its progress marker). */
  updateInProgress(home: string): boolean;
  /** The in-progress marker's identity (null: none or unreadable) — which launch it is, and whose (S-252). */
  updateMarker?(home: string): import("./update-selection-preflight.js").LaunchMarker | null;
  /** M-3770 2.1a: the update attempt journal's state for this home (update-journal.ts readCurrent). */
  journalState(home: string): "none" | "open" | "unknown" | "manual" | "closing";
}

const same = (a: string, b: string) => resolve(a) === resolve(b);

/** A home's identity: its real path (a symlinked alias is the same home), or null when it can't be resolved. */
async function canonicalHome(d: HostDeps, home: string): Promise<string | null> {
  try { return await d.realpath(home); } catch { return null; }
}
const FLEET_START = /\b(?:agend|(?:cli|daemon-entry)\.(?:js|ts))\b.*\bfleet\s+start\b/;
/** An AgEnD entry an argv word names: a bin link, `dist/cli.js`, or the launcher's `agend.cjs` (S-252 rig: the fleet runs as it). */
const FLEET_ENTRY = /(?:^|\/)(?:cli\.js|agend|agend\.cjs)$/;
/**
 * S-252 rig: a shell running a command line (`bash -c "cd ~ && agend fleet start &"`) is not a fleet, though its words
 * name one; the fleet it started is its own process. Only `<shell> -c …` is skipped: a launcher run by a shell
 * (`sh …/launcher/agend fleet start`) is still counted.
 */
function shellCommandLine(argv: string[]): boolean {
  return argv.length >= 2 && /^-?(?:sh|bash|zsh|dash|ksh|fish)$/.test(basename(argv[0]!)) && argv[1] === "-c";
}

/** The AgEnD package directory a path leads to (a bin link, `dist/cli.js`, a launcher), by its package.json; or null. */
async function packageOf(d: HostDeps, path: string): Promise<{ dir: string; version: string | null } | null> {
  let real: string;
  try { real = await d.realpath(path); } catch { return null; }
  let dir = real;
  for (let up = 0; up < 4; up++) {
    const text = await d.readText(join(dir, "package.json"));
    if (text) {
      try {
        const pkg = JSON.parse(text) as { name?: unknown; version?: unknown };
        if (pkg.name === "@songsid/agend") return { dir, version: typeof pkg.version === "string" ? pkg.version : null };
      } catch { /* not this one */ }
    }
    const parent = join(dir, "..");
    if (resolve(parent) === resolve(dir)) break;
    dir = resolve(parent);
  }
  return null;
}

interface Other { package: string; home: string | null; version?: string | null; via: "fleet" | "service" | "install" }

/**
 * Live fleets of this user other than this process: their package and home (Linux /proc; macOS `ps`, no home).
 * `complete: false` when the scan itself failed, or a live process of this user can't be read: then nothing proves
 * that no other fleet shares this install or home (Prism #4489 1).
 */
async function liveFleets(d: HostDeps): Promise<{ complete: boolean; fleets: Array<{ pid: number; package: string | null; home: string | null }> }> {
  const fleets: Array<{ pid: number; package: string | null; home: string | null }> = [];
  if (d.platform === "linux") {
    const pids = await d.listPids();
    if (pids === null) return { complete: false, fleets };
    for (const pid of pids) {
      if (pid === d.pid) continue;
      const argv = await d.procArgv(pid);
      if (!argv) {
        // Proven gone, or another user's: skipped. This user's and unreadable, or an owner that can't be told: a doubt.
        const uid = await d.procUid(pid);
        if (uid === "gone" || (typeof uid === "number" && uid !== d.uid)) continue;
        return { complete: false, fleets };
      }
      if (!FLEET_START.test(argv.join(" ")) || shellCommandLine(argv)) continue;
      const owner = await d.procUid(pid);
      if (owner === "gone" || (typeof owner === "number" && owner !== d.uid)) continue;   // gone, or another user's state
      if (owner === null) return { complete: false, fleets };                // a fleet whose owner can't be told (Prism #4489 R2)
      const entry = argv.find(a => FLEET_ENTRY.test(a) && a.startsWith("/")) ?? null;
      const pkg = entry ? await packageOf(d, entry) : null;
      const env = await d.procEnv(pid);
      const home = env ? (env.AGEND_HOME || (env.HOME ? join(env.HOME, ".agend") : null)) : null;
      fleets.push({ pid, package: pkg?.dir ?? null, home });
    }
    return { complete: true, fleets };
  }
  if (d.platform === "darwin") {
    const ps = await d.run("ps", ["-axww", "-o", "pid=,uid=,command="], 5000);
    if (ps.status !== 0) return { complete: false, fleets };
    for (const line of ps.stdout.split("\n")) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
      if (!m || Number(m[1]) === d.pid || Number(m[2]) !== d.uid || !FLEET_START.test(m[3]!) || shellCommandLine(m[3]!.split(/\s+/))) continue;
      const entry = m[3]!.split(/\s+/).find(a => FLEET_ENTRY.test(a) && a.startsWith("/")) ?? null;
      fleets.push({ pid: Number(m[1]), package: entry ? (await packageOf(d, entry))?.dir ?? null : null, home: null });   // macOS: no other process's environment
    }
    return { complete: true, fleets };
  }
  return { complete: false, fleets };
}

/** AgEnD services defined for this user: what each runs, for which home (null: unknown). */
async function services(d: HostDeps): Promise<Array<{ name: string; package: string | null; home: string | null }>> {
  const out: Array<{ name: string; package: string | null; home: string | null }> = [];
  const defaultHome = join(d.homeDir, ".agend");
  if (d.platform === "linux") {
    for (const [dir, system] of [[join(d.homeDir, ".config", "systemd", "user"), false], ["/etc/systemd/system", true]] as const) {
      for (const file of await d.listDir(dir)) {
        if (!file.endsWith(".service")) continue;
        const text = await d.readText(join(dir, file));
        if (!text || !/agend/i.test(text)) continue;
        // M-4012: split as systemd does. Our installer quotes every program word (`"/usr/bin/node" "/…/cli.js"`), so a
        // whitespace split left each word starting with a quote and a stopped unit of ours was never matched.
        const exec = /^\s*ExecStart\s*=\s*(.+)$/m.exec(text)?.[1] ?? "";
        let pkg: string | null = null;
        for (const token of systemdWords(exec.replace(/^[-@+!:]+/, ""))) {
          if (!token.startsWith("/")) continue;
          const found = await packageOf(d, token);
          if (found) { pkg = found.dir; break; }
        }
        if (!pkg) continue;                                                // not an AgEnD fleet's unit
        // The installer's own quoted line, read back exactly (a home with a space or `%` in it); else the plain form.
        const envHome = serviceDefinitionAgendHome(text) ?? /AGEND_HOME=([^\s"]+)/.exec(text)?.[1] ?? null;
        const user = /^\s*User\s*=\s*(\S+)/m.exec(text)?.[1] ?? null;
        const home = envHome ?? (!system ? defaultHome : user === d.user ? defaultHome : user === null && d.uid === 0 ? defaultHome : null);
        out.push({ name: file, package: pkg, home });
      }
    }
  } else if (d.platform === "darwin") {
    const dir = join(d.homeDir, "Library", "LaunchAgents");
    for (const file of await d.listDir(dir)) {
      if (!file.endsWith(".plist")) continue;
      const text = await d.readText(join(dir, file));
      if (!text || !/agend/i.test(text)) continue;
      let pkg: string | null = null;
      for (const m of text.matchAll(/<string>([^<]+)<\/string>/g)) {
        if (!m[1]!.startsWith("/")) continue;
        const found = await packageOf(d, m[1]!);
        if (found) { pkg = found.dir; break; }
      }
      if (!pkg) continue;
      out.push({ name: file, package: pkg, home: /<key>AGEND_HOME<\/key>\s*<string>([^<]+)<\/string>/.exec(text)?.[1] ?? defaultHome });
    }
  }
  return out;
}

/** The conventional places a global AgEnD install lives (a diagnostic list, never complete). */
async function globalRoots(d: HostDeps): Promise<string[]> {
  const roots = ["/usr/local/lib/node_modules", "/usr/lib/node_modules", "/opt/homebrew/lib/node_modules",
    join(d.homeDir, ".npm-global", "lib", "node_modules"), join(d.homeDir, ".local", "lib", "node_modules")];
  const nvm = join(d.homeDir, ".nvm", "versions", "node");
  for (const v of await d.listDir(nvm)) roots.push(join(nvm, v, "lib", "node_modules"));
  const fnm = join(d.homeDir, ".local", "share", "fnm", "node-versions");
  for (const v of await d.listDir(fnm)) roots.push(join(fnm, v, "installation", "lib", "node_modules"));
  return roots.map(r => join(r, "@songsid", "agend"));
}

/**
 * P2. `home`: this fleet's AgEnD home; `ownPackage`: the realpath of the package this fleet runs (null: not proven by P1,
 * and then nothing here can be proven either). `noFleet` (S-252): no fleet runs on this home (`agend update` proved
 * fleet.lock's holder gone or absent) — nothing has to be this process, but every other fleet and service is judged
 * the same; a pass says so (`detail.fleet: "none"`).
 */
export async function checkSharing(d: HostDeps, home: string, ownPackage: string | null, noFleet = false): Promise<PreflightCheck> {
  // This home's live fleet is this process: its fleet.lock names this pid.
  const lockText = await d.readText(join(home, "fleet.lock"));
  let lockPid: number | null = null;
  try { const r = lockText ? JSON.parse(lockText) as { pid?: unknown } : null; lockPid = typeof r?.pid === "number" ? r.pid : null; } catch { lockPid = null; }
  const ownHome = await canonicalHome(d, home);
  if ((!noFleet && lockPid !== d.pid) || ownPackage === null || ownHome === null) return { id: "P2", ok: false, code: "unknown-owner", detail: { path: join(home, "fleet.lock") } };
  const others: Other[] = [];
  const scan = await liveFleets(d);
  if (!scan.complete) return { id: "P2", ok: false, code: "unknown-owner", detail: { path: d.platform === "darwin" ? "ps" : "/proc" } };
  for (const f of scan.fleets) {
    if (f.package === null || f.home === null) return { id: "P2", ok: false, code: "unknown-owner", detail: { path: `pid ${f.pid}` } };
    const fHome = await canonicalHome(d, f.home);                             // Prism #4489 2: an alias of this home is this home
    if (fHome === null) return { id: "P2", ok: false, code: "unknown-owner", detail: { path: f.home } };
    if (fHome === ownHome) return { id: "P2", ok: false, code: "shared-home", detail: { path: f.package, home: f.home } };
    if (same(f.package, ownPackage)) return { id: "P2", ok: false, code: "shared-home", detail: { path: f.package, home: f.home } };
    others.push({ package: f.package, home: f.home, via: "fleet" });
  }
  for (const s of await services(d)) {
    if (s.package === null) continue;
    const mine = same(s.package, ownPackage);
    // A service's home is judged the same way; one that can't be resolved (never created, unreadable) stays unknown.
    const sHome = s.home === null ? null : await canonicalHome(d, s.home);
    if (sHome === null) {
      if (s.home !== null && same(s.home, home)) return { id: "P2", ok: false, code: mine ? "unknown-owner" : "shared-home", detail: { path: s.package, home: s.home } };
      return { id: "P2", ok: false, code: "unknown-owner", detail: { path: s.package, ...(s.home ? { home: s.home } : {}) } };
    }
    if (sHome === ownHome && !mine) return { id: "P2", ok: false, code: "shared-home", detail: { path: s.package, home: s.home! } };
    if (mine && sHome !== ownHome) return { id: "P2", ok: false, code: "shared-home", detail: { path: s.package, home: s.home! } };
    if (!mine) others.push({ package: s.package, home: s.home, via: "service" });
  }
  for (const candidate of await globalRoots(d)) {
    if (!await d.exists(join(candidate, "package.json"))) continue;
    const found = await packageOf(d, candidate);
    if (!found || same(found.dir, ownPackage) || others.some(o => same(o.package, found.dir))) continue;
    others.push({ package: found.dir, home: null, version: found.version, via: "install" });
  }
  if (others.length) {
    const first = others[0]!;
    return { id: "P2", ok: false, code: "other-install", detail: {
      path: first.package, ...(first.home ? { home: first.home } : {}), ...(first.version ? { version: first.version } : {}), count: others.length } };
  }
  return noFleet ? { id: "P2", ok: true, detail: { fleet: "none" } } : { id: "P2", ok: true };
}

const fmtBytes = (n: number): string => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.ceil(n / 1e6)} MB`);

/** P6: free space in the prefix and the home of at least 3 × the package size. Unmeasurable: absent. */
export async function checkSpace(d: HostDeps, home: string, install: { prefix: string; packageDir: string } | null): Promise<PreflightCheck | null> {
  if (!install) return null;
  const du = await d.run("du", ["-sk", install.packageDir], 20_000);
  const kb = du.status === 0 ? Number(/^(\d+)/.exec(du.stdout.trim())?.[1]) : NaN;
  if (!Number.isFinite(kb) || kb <= 0) return null;
  const need = kb * 1024 * 3;
  for (const path of [install.prefix, home]) {
    const have = await d.freeBytes(path);
    if (have === null) return null;
    if (have < need) return { id: "P6", ok: false, code: "low-disk", detail: { need: fmtBytes(need), have: fmtBytes(have), path } };
  }
  return { id: "P6", ok: true };
}

/** Constant-time equality of two lock tokens; false when either is missing or not a lock token. */
function sameToken(a: string | undefined, b: string | undefined): boolean {
  if (typeof a !== "string" || typeof b !== "string" || !/^[0-9a-f]{32,}$/.test(a) || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/** P8: a rehearsal or test marker, or another live update. `localOnly`: a launch's own re-proof (its own marker is not another update). */
/**
 * `ownLaunch` (S-252): the `startedAt` of the marker the fleet wrote for the launch asking now (a web press or a claimed
 * idle update writes it before spawning its updater). That one marker is not another update; any other marker, a held
 * lock or an unresolved journal still is.
 */
export async function checkQuiet(d: HostDeps, home: string, install: { prefix: string } | null, localOnly: boolean, ownLaunch?: number,
  /** Prism #5177: the home update lock's token the asking updater presented — its own lock, held since it began, isn't another update. */
  ownHomeLock?: string): Promise<PreflightCheck> {
  if (d.env.AGEND_REHEARSAL === "1" || d.env.AGEND_E2E === "1") return { id: "P8", ok: false, code: "rehearsal", detail: { path: d.env.AGEND_REHEARSAL === "1" ? "AGEND_REHEARSAL" : "AGEND_E2E" } };
  const marker = join(home, ".no-auto-update");
  if (await d.exists(marker)) return { id: "P8", ok: false, code: "rehearsal", detail: { path: marker } };
  for (const path of [join(home, ".update.lock"), ...(install ? [join(install.prefix, ".agend-install.lock")] : [])]) {
    const holder = d.lockHolder(path);
    // A lock that exists but can't be read or parsed (also between its creation and its record being written) is
    // another updater as far as anyone can tell (Prism #4489 3). Only a fleet start's admission fails open on it.
    if (holder.state === "unreadable") return { id: "P8", ok: false, code: "update-running", detail: { path } };
    // The asking updater's own home lock (it presents the token only its holder can read; live, and the same token) is not
    // another update. Any other holder of either lock still is.
    const askers = path === join(home, ".update.lock") && holder.state === "live" && sameToken(holder.record.token, ownHomeLock);
    if ((holder.state === "live" || holder.state === "unknown") && holder.record.pid !== d.pid && !askers) return { id: "P8", ok: false, code: "update-running", detail: { path } };
  }
  // M-3770 2.1a: an open, unknown or manual-recovery attempt in the journal is another update as far as anyone can tell.
  const journal = d.journalState(home);
  if (journal === "open" || journal === "unknown" || journal === "manual") return { id: "P8", ok: false, code: "update-running", detail: { path: join(home, ".update-journal", "current") } };
  // S-252: the fleet's own launch's marker — its startedAt, still the fleet's (d.pid) and "preparing" — is not another update.
  const ownMarker = ownLaunch !== undefined && !!d.updateMarker && isOwnLaunchMarker(d.updateMarker(home), ownLaunch, d.pid);
  if (!localOnly && !ownMarker && d.updateInProgress(home)) return { id: "P8", ok: false, code: "update-running", detail: { path: join(home, "update-in-progress.json") } };
  return { id: "P8", ok: true };
}

/** The owner of `/proc/<pid>` by `stat`: its uid; "gone" only for a proven absence (ENOENT, ESRCH); null for anything else. */
export function procUidBy(statOf: (path: string) => Promise<{ uid: number }>): (pid: number) => Promise<number | "gone" | null> {
  return async pid => {
    try { return (await statOf(`/proc/${pid}`)).uid; }
    catch (err) { const code = (err as NodeJS.ErrnoException).code; return code === "ENOENT" || code === "ESRCH" ? "gone" : null; }
  };
}
