/** Local checks for the standalone Linux package. No Fleet or Windows dependencies. */
import { execFileSync } from "node:child_process";
import { readFileSync, statfsSync } from "node:fs";
import { get } from "node:https";
import { release, userInfo } from "node:os";

export interface LinuxHost {
  platform: string;
  arch: string;
  node: string;
  glibc: string | undefined;
  kernel: string;
  osRelease: string;
  uid: number;
  systemd: boolean;
  userManager: boolean;
  freeBytes: number;
}

export const rootWarning = "Agents on this computer will run their commands as root and can change anything on it.";
export const rootRefusal = "Running as root requires an explicit choice. To allow it, add --allow-root to install.";

export function diagnoseLinux(h: LinuxHost, packageBytes: number, allowRoot = false) {
  const field = (name: string) => h.osRelease.split("\n").find(l => l.startsWith(name + "="))
    ?.slice(name.length + 1).replace(/^["']|["']$/g, "");
  const distro = field("ID"), version = field("VERSION_ID");
  const wsl = /microsoft|wsl/i.test(h.kernel);
  const environment: "wsl2" | "native" = wsl ? "wsl2" : "native";
  const [major, minor] = h.node.split(".").map(Number);
  const checks = {
    platform: h.platform === "linux" && h.arch === "x64",
    distribution: wsl
      ? /wsl2/i.test(h.kernel) && (distro === "ubuntu" || distro === "debian")
      : distro === "ubuntu" && (version === "22.04" || version === "24.04"),
    glibc: !!h.glibc,
    node: major >= 24 || (major === 23 && minor >= 6) || (major === 22 && minor >= 14),
    user: h.uid > 0 || (h.uid === 0 && allowRoot === true),
    systemd: h.systemd,
    userManager: h.userManager,
    space: h.freeBytes >= packageBytes + 1024 * 1024,
  };
  return { ok: Object.values(checks).every(Boolean), environment, checks,
    ...(h.uid === 0 ? { root: true, warning: rootWarning, ...(!checks.user ? { message: rootRefusal } : {}) } : {}) };
}

export type UserManager = (...args: string[]) => string;
export const systemctl: UserManager = (...args) => execFileSync("/usr/bin/systemctl", ["--user", ...args], {
  encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15_000, maxBuffer: 64 * 1024,
}).trim();

function read(path: string): string {
  try { return readFileSync(path, "utf8").trim(); } catch { return ""; }
}

export function localHost(): LinuxHost {
  const { uid, homedir } = userInfo();
  let glibc: string | undefined;
  let userManager = false, freeBytes = 0;
  if (process.platform === "linux" && uid >= 0) {
    try {
      const version = execFileSync("/usr/bin/getconf", ["GNU_LIBC_VERSION"], { encoding: "utf8", timeout: 2000, stdio: "pipe" });
      glibc = /^glibc (\d+\.\d+)/.exec(version)?.[1];
    } catch { /* unsupported libc */ }
    try { userManager = !!systemctl("show", "--property=Version", "--value"); } catch { /* diagnosed below */ }
    try { const fs = statfsSync(homedir); freeBytes = fs.bavail * fs.bsize; } catch { /* unavailable home */ }
  }
  return {
    platform: process.platform, arch: process.arch, node: process.versions.node, uid,
    glibc, kernel: release(), osRelease: read("/etc/os-release"),
    systemd: read("/proc/1/comm") === "systemd", userManager, freeBytes,
  };
}

/** Optional reachability check from the target itself. Never follow redirects
 * or send pairing material. A response proves TLS reachability only. */
export function probeFleet(origin: string, request = get): Promise<boolean> {
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash)
    throw Error("invalid-origin");
  return new Promise(resolve => {
    const req = request(url, { method: "HEAD", agent: false, rejectUnauthorized: true }, res => {
      res.destroy();
      finish(true);
    });
    const timer = setTimeout(() => finish(false), 5000);
    function finish(ok: boolean) {
      clearTimeout(timer);
      resolve(ok);
      req.destroy();
    }
    req.on("error", () => finish(false));
  });
}
