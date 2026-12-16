import { doctorProfiles } from "./linux-runtime-profile.js";
import { installedWorker } from "./linux-runtime-binding.js";
import { dirname, basename, join } from "node:path";
import { readFileSync, lstatSync, realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { diagnoseLinux, localHost, probeFleet, systemctl } from "./linux-runtime-host.js";
import { commands, serviceCommand } from "./linux-runtime-service.js";

declare const AGEND_LINUX_VERSION: string;

async function main(args: string[]) {
  const allowRoot = (args[0] === "install" && args.length === 4 || args[0] === "doctor" && args.length <= 3)
    && args.at(-1) === "--allow-root";
  if (allowRoot) args = args.slice(0, -1);
  const [command, profile, digest] = args;
  if (command === "--version" && args.length === 1)
    return { ok: true, platform: "linux", arch: "x64", version: AGEND_LINUX_VERSION };
  const bundle = readFileSync(new URL(import.meta.url));
  if (command === "doctor" && args.length <= 2) {
    const host = localHost();
    if (allowRoot && host.uid !== 0) return { ok: false, error: "invalid-command" };
    const base = diagnoseLinux(host, bundle.length, allowRoot);
    const home = userInfo().homedir;
    const issues: { backend: string; reason: string }[] = base.checks.user ? doctorProfiles(home, host.uid) : [];
    // Only diagnose the profile containing this installed entry. doctor never
    // enrolls a launcher or advances a version, and never scans other homes.
    const dir = dirname(process.argv[1]);
    const root = join(home, ".agend-linux-runtime");
    if (base.checks.user && installedWorker?.diagnose && dirname(dir) === root && /^[a-f0-9]{32}$/.test(basename(dir))) {
      for (const path of [root, dir]) {
        const st = lstatSync(path);
        if (!st.isDirectory() || realpathSync.native(path) !== path || st.uid !== host.uid || (st.mode & 0o077))
          throw Error("unsafe-path");
      }
      issues.push(...installedWorker.diagnose(dir));
    }
    const info = issues.length ? { ...base, ok: false, issues } : base;
    if (!profile) return info;
    const reachable = await probeFleet(profile);
    return { ...info, reachable, ok: info.ok && reachable };
  }
  if (!commands.includes(command) || args.length !== (command === "install" ? 3 : 2))
    return { ok: false, error: "usage", commands: ["--version", "doctor", ...commands] };
  return serviceCommand({ home: userInfo().homedir, node: process.execPath, host: localHost(), manage: systemctl, bundle, worker: installedWorker },
    command, profile, digest, allowRoot);
}

try {
  const result = await main(process.argv.slice(2));
  console.log(JSON.stringify(result));
  if (!result.ok) process.exitCode = 78;
} catch (error) {
  // Never include paths, input, response bodies or systemctl stderr.
  const reason = error instanceof Error ? error.message : "";
  const safe = ["invalid-origin", "invalid-command", "unsupported-user", "digest-mismatch", "unsafe-path",
    "wrong-unit", "installation-mismatch", "unavailable", "start-failed", "stop-unconfirmed", "invalid-path"];
  console.log(JSON.stringify({ ok: false, error: safe.includes(reason) ? reason : "operation-failed" }));
  process.exitCode = 78;
}
