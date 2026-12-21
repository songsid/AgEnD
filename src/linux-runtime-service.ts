/** Per-user, per-profile lifecycle. The standalone entry supplies the worker
 * only after pairing and target acceptance. No Fleet or CLI state is removed. */
import { createHash } from "node:crypto";
import { closeSync, existsSync, openSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { diagnoseLinux, rootWarning, rootRefusal, type LinuxHost, type UserManager } from "./linux-runtime-host.js";

export interface LinuxServiceEnv {
  home: string;
  node: string;
  host: LinuxHost;
  manage: UserManager;
  bundle: Buffer;
  worker?: {
    diagnose?(dir: string): { backend: string; reason: string }[];
    ready(dir: string): boolean;
    run(dir: string, environment: "native" | "wsl2"): Promise<void>;
    disconnect(dir: string): void;
  };
}

function quote(path: string): string {
  if (!isAbsolute(path) || /[\x00-\x1f\x7f]/.test(path)) throw Error("invalid-path");
  return '"' + path.replace(/[\\"]/g, "\\$&").replaceAll("%", "%%").replaceAll("$", "$$$$") + '"';
}

export function linuxUnit(node: string, entry: string, profile: string, rootConsent = false): string {
  if (!/^[a-f0-9]{32}$/.test(profile)) throw Error("invalid-profile");
  return [
    ...(rootConsent ? ["# --allow-root: " + profile] : []),
    "[Unit]", "Description=AgEnD Linux Runtime", "",
    "[Service]", "Type=exec", "UMask=0077",
    "ExecStart=" + quote(node) + " " + quote(entry) + " run " + profile,
    "Restart=on-failure", "RestartPreventExitStatus=78", "RestartSec=10", "",
    "[Install]", "WantedBy=default.target", "",
  ].join("\n");
}

function owned(path: string, uid: number, directory: boolean, privateOnly = true) {
  const st = lstatSync(path);
  if ((directory ? !st.isDirectory() : !st.isFile() || st.nlink !== 1) ||
      st.uid !== uid || (st.mode & (privateOnly ? 0o077 : 0o022)) !== 0) throw Error("unsafe-path");
}
function dir(path: string, uid: number, create: boolean, privateOnly = true) {
  if (create && !existsSync(path)) mkdirSync(path, { mode: 0o700 });
  owned(path, uid, true, privateOnly);
}

export const commands = ["install", "status", "start", "stop", "run", "disconnect", "uninstall"];
export async function serviceCommand(env: LinuxServiceEnv, command: string, profile: string, digest?: string, allowRoot = false) {
  if (!commands.includes(command) || !/^[a-f0-9]{32}$/.test(profile)) throw Error("invalid-command");
  const { home, node, host, manage, worker, bundle } = env;
  const uid = host.uid;
  const installing = command === "install";
  const asRoot = uid === 0;
  if (allowRoot && (!installing || !asRoot)) throw Error("invalid-command");
  if (asRoot && installing && allowRoot !== true)
    return { ok: false, root: true, error: "unsupported-user", message: rootRefusal, warning: rootWarning };
  if (host.platform !== "linux" || uid < 0 || realpathSync(home) !== home) throw Error("unsupported-user");
  owned(home, uid, true, false);
  const root = join(home, ".agend-linux-runtime");
  const folder = join(root, profile);
  const entry = join(folder, "agend-runtime.mjs");
  const unit = "agend-linux-" + profile + ".service";
  const config = join(home, ".config"), systemd = join(config, "systemd"), units = join(systemd, "user");
  const file = join(units, unit);
  // Root consent survives only in this profile's exact, owner-checked unit.
  // No command after install accepts a flag in place of that check.
  const check = diagnoseLinux(host, bundle.length, asRoot);
  const identity = asRoot ? { root: true, warning: rootWarning } : {};
  if (installing) {
    if (!check.ok) return check;
    if (createHash("sha256").update(bundle).digest("hex") !== digest) throw Error("digest-mismatch");
  }
  dir(root, uid, installing);
  for (const path of [config, systemd, units]) dir(path, uid, installing, false);
  const lock = join(root, profile + ".lock");
  // The foreground worker must be able to enter while systemctl start waits.
  const mutation = command !== "run" && command !== "status";
  if (mutation) mkdirSync(lock, { mode: 0o700 });
  try {
    if (installing) {
      const text = linuxUnit(node, entry, profile, asRoot);
      mkdirSync(folder, { mode: 0o700 });
      const created: string[] = [];
      const create = (path: string, data: string | Buffer) => {
        const fd = openSync(path, "wx", 0o600);
        created.push(path); // Also remove an incomplete file if a write fails.
        try { writeFileSync(fd, data); } finally { closeSync(fd); }
      };
      try {
        create(entry, bundle);
        create(file, text);
        manage("daemon-reload");
        if (manage("show", "--property=FragmentPath", "--value", unit) !== file) throw Error("wrong-unit");
      } catch (error) {
        for (const path of created.reverse()) unlinkSync(path);
        rmdirSync(folder);
        throw error;
      }
      return { ok: true, installed: true, enabled: false, ...identity };
    }
    dir(folder, uid, false);
    owned(entry, uid, false);
    owned(file, uid, false);
    if (readFileSync(file, "utf8") !== linuxUnit(node, entry, profile, asRoot) || !readFileSync(entry).equals(bundle))
      throw Error("installation-mismatch");
    if (command === "run") {
      // A regular file here is an unfinished update. Ordinary service
      // mutations use a directory so systemctl start can still enter.
      try {
        if (!lstatSync(lock).isDirectory()) throw Error("unavailable");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      if (!check.ok || !worker?.ready(folder)) throw Error("unavailable");
      await worker.run(folder, check.environment);
      return { ok: true };
    }
    if (manage("show", "--property=FragmentPath", "--value", unit) !== file) throw Error("wrong-unit");
    const state = () => manage("show", "--property=ActiveState", "--value", unit);
    if (command === "status") return { ok: true, ...identity, active: state() === "active", paired: worker?.ready(folder) ?? false };
    if (command === "start") {
      if (!check.ok || !worker?.ready(folder)) throw Error("unavailable");
      manage("enable", "--now", unit);
      if (state() !== "active") throw Error("start-failed");
      return { ok: true, active: true };
    }
    manage("stop", unit);
    // A non-zero worker exit can leave the stopped unit failed, including exit 78.
    const stopped = state();
    if (stopped === "failed") manage("reset-failed", unit);
    else if (stopped !== "inactive") throw Error("stop-unconfirmed");
    manage("disable", unit);
    if (command === "stop") return { ok: true, active: false };
    worker?.disconnect(folder);
    if (command === "disconnect") return { ok: true, paired: false };
    // No recursive removal. Preserve any unrecognised data in the profile.
    unlinkSync(file);
    unlinkSync(entry);
    try { rmdirSync(folder); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOTEMPTY") throw error;
    }
    manage("daemon-reload");
    return { ok: true, installed: false, retained: existsSync(folder) };
  } finally {
    if (mutation) rmdirSync(lock);
  }
}
