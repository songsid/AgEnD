import { profileIssue, profileDiagnostic } from "./linux-runtime-profile.js";
/** Target side only. The local operator supplies this allowlist. Never populate
 * it from a Fleet request. A workspace is a launch location, not a sandbox. */
import { execFile } from "./child-process.js";
import { accessSync, constants, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { nativeProvider, parseNativeAuthResult, type NativeSandbox } from "./windows-cli-providers.js";
import { linuxMachineId } from "./linux-runtime-identity.js";
import { localLabel, validInventory, type LinuxBackend, type LinuxInventory } from "./linux-runtime-inventory.js";

interface Account {
  backend: LinuxBackend;
  name: string;
  executable: string;
  /** Selected absolute path, retained locally alongside the canonical executable. */
  launcher?: string;
  profile: string;
  writable?: boolean;
}
export interface LinuxPolicy {
  machineId: string;
  home: string;
  accounts: Account[];
  roots: { id: string; path: string; writable?: boolean }[];
}
export interface LinuxSelection {
  backend: LinuxBackend;
  name: string;
  agentId: string;
  permission?: NativeSandbox;
  workspace: { kind: "private" } | { kind: "project"; root: string; relative: string };
}

function directory(path: string, privateOnly = false) {
  const st = lstatSync(path);
  if (!isAbsolute(path) || path === "/" || realpathSync.native(path) !== path || !st.isDirectory() ||
      st.uid !== process.getuid?.() || (st.mode & (privateOnly ? 0o077 : 0o022))) throw Error("unsafe-directory");
  accessSync(path, constants.R_OK | constants.X_OK);
  return path;
}

function executable(path: string) {
  const st = lstatSync(path);
  if (!isAbsolute(path) || realpathSync.native(path) !== path || !st.isFile() ||
      (st.uid !== 0 && st.uid !== process.getuid?.()) || (st.mode & 0o022)) throw Error("unsafe-cli");
  accessSync(path, constants.X_OK);
  return path;
}

function resolveLauncher(path: string) {
  if (!isAbsolute(path)) throw Error("unsafe-cli");
  return realpathSync.native(path);
}

/** Explicit target-local enrollment only. Persist the returned account. Never
 * resolve a fresh pin on service startup, reconnect or a Fleet request. */
export function enrollLinuxAccount(account: Omit<Account, "launcher">): Account {
  const launcher = account.executable;
  return { ...account, launcher, executable: executable(resolveLauncher(launcher)) };
}

function launcherIssue(account: Account) {
  if (account.launcher !== undefined) {
    try {
      if (resolveLauncher(account.launcher) !== account.executable) return "rebind-required";
    } catch { return "rebind-required"; }
  }
  try { executable(account.executable); } catch { return "cli-unavailable"; }
}

function profileEnv(home: string, account: Account) {
  const key = account.backend === "codex" ? "CODEX_HOME" : "CLAUDE_CONFIG_DIR";
  return { HOME: directory(home), [key]: account.profile };
}

type Status = Pick<LinuxInventory["accounts"][number], "status" | "reason" | "hint">;
function status(home: string, account: Account, signal?: AbortSignal): Promise<Status> {
  const reason = launcherIssue(account);
  if (reason) return Promise.resolve({ status: "missing", reason });
  const issue = profileIssue(account.backend, account.profile, process.getuid!());
  if (issue) return Promise.resolve({ status: "unknown", ...profileDiagnostic(issue) });
  return new Promise(resolve => {
    try {
      const args = nativeProvider(account.backend).authProbe;
      if (!args) return resolve({ status: "unknown", reason: "status-unknown" });
      execFile(account.executable, args, {
        cwd: home, signal, env: { ...profileEnv(home, account), PATH: "/usr/local/bin:/usr/bin:/bin" },
        timeout: 5000, killSignal: "SIGKILL", maxBuffer: 64 * 1024, encoding: "utf8",
      }, (error, stdout, stderr) => {
        const changed = launcherIssue(account);
        if (changed) return resolve({ status: "missing", reason: changed });
        const ok = !error;
        const login = parseNativeAuthResult(account.backend, ok,
          account.backend === "codex" ? stdout + "\n" + stderr : stdout);
        resolve(ok && login === true ? { status: "ready" } : login === false
          ? { status: "signed-out", reason: "signed-out" } : { status: "unknown", reason: "status-unknown" });
      });
    } catch { resolve({ status: "unknown", reason: "status-unknown" }); }
  });
}

function catalog(policy: LinuxPolicy) {
  const inventory: LinuxInventory = {
    accounts: policy.accounts.map(({ backend, name, writable }) => ({ backend, name, writable: writable ?? false, status: "unknown" })),
    roots: policy.roots.map(({ id, writable }) => ({ id, writable: writable ?? false })),
  };
  if (!linuxMachineId(policy.machineId) || !validInventory(inventory)) throw Error("invalid-policy");
  return inventory;
}

export async function linuxInventory(policy: LinuxPolicy, signal?: AbortSignal) {
  policy = structuredClone(policy);
  const inventory = catalog(policy);
  for (const [i, account] of policy.accounts.entries()) {
    signal?.throwIfAborted();
    Object.assign(inventory.accounts[i], await status(policy.home, account, signal));
  }
  return inventory;
}

function privateDir(path: string) {
  try { mkdirSync(path, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  return directory(path, true);
}

function workspace(policy: LinuxPolicy, request: LinuxSelection, write: boolean) {
  const choice = request.workspace;
  if (choice.kind === "private" && Object.keys(choice).length === 1) {
    const base = privateDir(join(directory(policy.home), ".agend-linux-workspaces"));
    const pairing = privateDir(join(base, policy.machineId));
    return privateDir(join(pairing, request.agentId));
  }
  if (choice.kind !== "project" || !localLabel(choice.root) || typeof choice.relative !== "string" ||
      choice.relative.length > 1024 || /[\\\x00-\x1f\x7f]/.test(choice.relative)) throw Error();
  const root = policy.roots.find(item => item.id === choice.root);
  if (!root || (write && root.writable !== true)) throw Error();
  let path = directory(root.path);
  for (const part of choice.relative === "" ? [] : choice.relative.split("/")) {
    if (!part || part === "." || part === "..") throw Error();
    path = directory(join(path, part));
  }
  return path;
}

/** Call again immediately before dispatch. This result stays on the target. */
export async function linuxReadiness(policy: LinuxPolicy, request: LinuxSelection) {
  // Keep selection and consent stable across the asynchronous status check.
  request = structuredClone(request);
  policy = structuredClone(policy);
  catalog(policy);
  if (!linuxMachineId(request.agentId)) throw Error("invalid-agent");
  const account = policy.accounts.find(a => a.backend === request.backend && a.name === request.name);
  if (!account) throw Error("unknown-account");
  const permission = request.permission === undefined ? "read-only" : request.permission;
  const provider = nativeProvider(account.backend);
  if (!provider.supports.execution || !(permission === "read-only" ? provider.readOnlySupport :
    permission === "workspace-write" && account.writable === true)) throw Error("unsupported-permission");
  const choice = request.workspace;
  if (choice?.kind === "project" && permission === "workspace-write" &&
      !policy.roots.some(r => r.id === choice.root && r.writable === true))
    throw Error("unsupported-permission");
  const state = await status(policy.home, account);
  if (state.status !== "ready") throw Error(state.reason === "rebind-required" ? state.reason : state.status);
  const changed = launcherIssue(account);
  if (changed) throw Error(changed);
  try {
    if (profileIssue(account.backend, account.profile, process.getuid!())) throw Error("unsafe-profile");
    const env = profileEnv(policy.home, account);
    const binary = account.executable;
    const cwd = workspace(policy, request, permission === "workspace-write");
    if (permission === "workspace-write") accessSync(cwd, constants.W_OK);
    return { binary, env, cwd, permission };
  } catch { throw Error("location-unavailable"); }
}
