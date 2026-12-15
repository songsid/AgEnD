import { installedWorker } from "./linux-runtime-binding.js";
import { readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { diagnoseLinux, localHost, probeFleet, systemctl } from "./linux-runtime-host.js";
import { commands, serviceCommand } from "./linux-runtime-service.js";

declare const AGEND_LINUX_VERSION: string;

async function main(args: string[]) {
  const [command, profile, digest] = args;
  if (command === "--version" && args.length === 1)
    return { ok: true, platform: "linux", arch: "x64", version: AGEND_LINUX_VERSION };
  const bundle = readFileSync(new URL(import.meta.url));
  if (command === "doctor" && args.length <= 2) {
    const info = diagnoseLinux(localHost(), bundle.length);
    if (!profile) return info;
    const reachable = await probeFleet(profile);
    return { ...info, reachable, ok: info.ok && reachable };
  }
  if (!commands.includes(command) || args.length !== (command === "install" ? 3 : 2))
    return { ok: false, error: "usage", commands: ["--version", "doctor", ...commands] };
  return serviceCommand({ home: userInfo().homedir, node: process.execPath, host: localHost(), manage: systemctl, bundle, worker: installedWorker },
    command, profile, digest);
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
