/** Version checks shared by setup and launch. No imports from the fleet lifecycle. */
import { spawnProbeCommand, PROBE_DEADLINE_MS, type ProbeChild } from "./binary-probe.js";
import { parseVersion, staticBackendVersion, STATIC_VERSION_FILES } from "./backend-version-static.js";

/** Run one probe child and read its first output line within the deadline; undefined when there is no answer. */
export async function answer(child: ProbeChild, deadlineMs = PROBE_DEADLINE_MS): Promise<string | null | undefined> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([child.answer, new Promise<undefined>(r => { timer = setTimeout(() => { child.kill(); r(undefined); }, deadlineMs); })]);
  } catch { return undefined; }
  finally { if (timer) clearTimeout(timer); }
}

/** Whether `systemd-run --user --scope` works here (Linux with a user manager); learned once. */
let scopeWorks: Promise<boolean | undefined> | null = null;
function canScope(): Promise<boolean | undefined> {
  if (process.platform !== "linux") return Promise.resolve(false);
  return scopeWorks ??= answer(spawnProbeCommand("systemd-run", ["--user", "--scope", "-q", "-p", "MemoryMax=64M", "--", "echo", "ok"]), 5000).then(a => {
    if (a !== undefined) return a === "ok";
    scopeWorks = null; // A missed deadline says nothing about host capabilities.
    return undefined;
  });
}
/** The cap a `--version` run gets: no CLI started for a probe can take the fleet's memory (one OOM took a fleet down). */
export const VERSION_PROBE_MEMORY = "512M";

/** Whether `unshare -rn` works here (a user and a network namespace, so a CLI runs with no network); learned once. */
let netlessWorks: Promise<boolean | undefined> | null = null;
function canRunNetless(): Promise<boolean | undefined> {
  if (process.platform !== "linux") return Promise.resolve(false);
  return netlessWorks ??= answer(spawnProbeCommand("unshare", ["-rn", "--", "echo", "ok"]), 3000).then(a => {
    if (a !== undefined) return a === "ok";
    netlessWorks = null; // A missed deadline says nothing about host capabilities.
    return undefined;
  });
}
/** Each CLI's own "do not update" switches, set for a `--version` run (belt and braces: there is no network anyway). */
export const NO_UPDATE_ENV: Readonly<Record<string, string>> = {
  DISABLE_AUTOUPDATER: "1", OPENCODE_DISABLE_AUTOUPDATE: "1", NO_UPDATE_NOTIFIER: "1", CI: "1",
};

export async function offlineVersionLine(path: string, requireScope: boolean) {
  const netless = await canRunNetless();
  if (!netless) return netless === undefined ? undefined : null;
  const argv = ["unshare", "-rn", "--", "env", ...Object.entries(NO_UPDATE_ENV).map(([k, v]) => `${k}=${v}`), path, "--version"];
  const scoped = await canScope();
  // OpenCode 2 probes can land on the shared 1.x binary. Never run it uncapped.
  if (requireScope && !scoped) return scoped === undefined ? undefined : null;
  const child = scoped
    ? spawnProbeCommand("systemd-run", ["--user", "--scope", "-q", "-p", `MemoryMax=${VERSION_PROBE_MEMORY}`, "--", ...argv])
    : spawnProbeCommand(argv[0]!, argv.slice(1));
  return answer(child, 5000);
}

export async function probeOfflineVersion(backend: string, path: string): Promise<string | null> {
  const known = await staticBackendVersion(backend, path);
  if (known || STATIC_VERSION_FILES[backend]) return known;
  const line = await offlineVersionLine(path, false);
  return parseVersion(line);
}
