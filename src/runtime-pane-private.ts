/** Private local pane-host discovery. Never contains a provider or machine credential. */
import { chmodSync, lstatSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { execFile } from "./child-process.js";
import { execFileSync } from "node:child_process";
import { atomicWriteFileSync } from "./atomic-write.js";
import { nativeCliEnvironment } from "./windows-cli-worker.js";
export interface PaneHostDescriptor { version: 1; scope: string; hostBootId: string; pid: number; port: number; token: string; systemBootId?: string }
export async function protectPaneDirectory(directory: string): Promise<void> {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || process.getuid && stat.uid !== process.getuid()) throw Error("Pane host directory is not owned");
  if (process.platform === "win32") await promisify(execFile)(join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), [
    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", fileURLToPath(new URL("./runtime-pane-private.ps1", import.meta.url)), "-Directory", directory,
  ], { env: nativeCliEnvironment(), windowsHide: true, timeout: 30_000, maxBuffer: 4096 });
  else chmodSync(directory, 0o700);
}
export class LocalPanePrivacyRefusal extends Error {
  constructor(readonly details: { depth: number; mask: number; sid: string }) {
    super("local_pane_profile_privacy");
  }
}
export async function verifyLocalPaneAncestors(directory: string): Promise<void> {
  try {
    await promisify(execFile)(join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
      fileURLToPath(new URL("./runtime-pane-private.ps1", import.meta.url)), "-Directory", directory, "-RuntimeProfile", "-LocalPanePreflight",
    ], { env: nativeCliEnvironment(), windowsHide: true, timeout: 30_000, maxBuffer: 4096 });
  } catch (error) {
    const failure = error as { code?: unknown; stdout?: unknown } | null;
    const match = failure?.code === 1 && /^AGEND_LOCAL_PANE_PROFILE_PRIVACY (\d{1,4}) (\d{1,10}) (S-1(?:-\d{1,10}){1,15})$/.exec(String(failure.stdout).trim());
    if (match) throw new LocalPanePrivacyRefusal({ depth: Number(match[1]), mask: Number(match[2]), sid: match[3] });
    throw error;
  }
}
const ancestorAclRights = [
  [0x00000002, "WriteData (WD)"],
  [0x00000010, "WriteExtendedAttributes (WEA)"],
  [0x00000040, "DeleteChild (DC)"],
  [0x00000100, "WriteAttributes (WA)"],
  [0x00010000, "Delete (DE)"],
  [0x00040000, "WriteDac (WDAC)"],
  [0x00080000, "WriteOwner (WO)"],
  [0x10000000, "GenericAll (GA)"],
  [0x40000000, "GenericWrite (GW)"],
] as const;
const ancestorAclMask = ancestorAclRights.reduce((mask, [bit]) => mask | bit, 0);

function aclPrincipal(encoded: string | undefined): string | undefined {
  if (!encoded) return;
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.toString("base64") !== encoded) return;
  const account = bytes.toString("utf8");
  if (account.length === 0 || account.length > 256 || /[\p{C}\uFFFD]/u.test(account)) return;
  return account;
}

function profileAclDiagnostic(error: unknown, directory: string): string | undefined {
  const failure = error as { status?: number; stdout?: Buffer } | null;
  if (failure?.status !== 1 || !Buffer.isBuffer(failure.stdout)) return;
  const line = failure.stdout.toString("utf8").trim();
  const nextStep = "Retry with --profile pointing to a new private folder.\n請使用 --profile 指定新的私人資料夾，再試一次。";
  const profile = /^AGEND_RUNTIME_PROFILE_PRINCIPAL ([A-Za-z0-9+/=]{4,1024})$/.exec(line);
  if (profile) {
    const account = aclPrincipal(profile[1]);
    if (!account) return;
    return `Windows account "${account}" has permissions that prevent a private Runtime profile.\nWindows 帳號「${account}」的權限使 Runtime 無法使用私人設定檔。\n${nextStep}`;
  }
  const match = /^AGEND_RUNTIME_ANCESTOR_ACL (\d{1,4}) (\d{1,10})(?: ([A-Za-z0-9+/=]{4,1024}))?$/.exec(line);
  if (!match) return;
  const account = aclPrincipal(match[3]);
  if (match[3] && !account) return;
  const mask = Number(match[2]);
  if (mask === 0 || mask > ancestorAclMask || (mask & ancestorAclMask) !== mask) return;
  let ancestor = resolve(directory);
  for (let depth = Number(match[1]); depth > 0; depth--) {
    const parent = dirname(ancestor);
    if (parent === ancestor) return;
    ancestor = parent;
  }
  const rights = ancestorAclRights.filter(([bit]) => mask & bit).map(([, name]) => name).join(", ");
  const principal = account ? `"${account}"` : "another Windows account";
  return `Windows ACL at "${ancestor}" grants ${rights} to ${principal}.\nWindows 資料夾「${ancestor}」的權限允許${account ? `「${account}」` : "其他帳號"}修改此位置。\n${nextStep}`;
}
/** Verify existing profiles without rewriting their ACLs; Windows creates new directories private from the outset. */
export function protectRuntimeProfileDirectorySync(directory: string): void {
  let before: ReturnType<typeof lstatSync> | undefined;
  try { before = lstatSync(directory); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  if (before && (!before.isDirectory() || before.isSymbolicLink())) throw Error("Runtime profile privacy requires a real directory");
  try {
    execFileSync(join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", fileURLToPath(new URL("./runtime-pane-private.ps1", import.meta.url)), "-Directory", resolve(directory), "-RuntimeProfile",
    ], { env: nativeCliEnvironment(), windowsHide: true, timeout: 30_000, maxBuffer: 4096, stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    throw Error(profileAclDiagnostic(error, directory) ?? "Runtime profile privacy could not be confirmed within the bounded check. Retry with --profile pointing to a new private folder.\n無法確認 Runtime 設定檔的隱私權限。請使用 --profile 指定新的私人資料夾，再試一次。");
  }
  const after = lstatSync(directory);
  if (!after.isDirectory() || after.isSymbolicLink() || before && (before.dev !== after.dev || before.ino !== after.ino || before.ctimeMs !== after.ctimeMs)) throw Error("Runtime profile directory changed during the privacy check; no state was read");
}
export function readPaneHostDescriptor(directory: string, scope: string): PaneHostDescriptor | null {
  const path = join(directory, "host.json");
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096 || process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077)) throw Error("Pane host descriptor is not private");
    const value = JSON.parse(readFileSync(path, "utf8"));
    if (value?.version !== 1 || value.scope !== scope || !/^[a-f0-9-]{36}$/i.test(value.hostBootId)
      || !Number.isSafeInteger(value.pid) || value.pid < 1 || !Number.isSafeInteger(value.port) || value.port < 1 || value.port > 65535
      || value.systemBootId !== undefined && (typeof value.systemBootId !== "string" || !/^[a-f0-9]{64}$/.test(value.systemBootId))
      || typeof value.token !== "string" || !/^[a-f0-9]{64}$/.test(value.token)) throw Error("Pane host descriptor scope is invalid");
    return value;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}
export function savePaneHostDescriptor(directory: string, value: PaneHostDescriptor): void {
  atomicWriteFileSync(join(directory, "host.json"), JSON.stringify(value), { mode: 0o600 });
}
/** Called under the host's profile lock, after its listener has closed. Never remove another boot's discovery. */
export function removePaneHostDescriptor(directory: string, value: PaneHostDescriptor): void {
  const current = readPaneHostDescriptor(directory, value.scope);
  if (!current || current.hostBootId !== value.hostBootId || current.pid !== value.pid || current.token !== value.token) throw Error("Pane host discovery changed during shutdown");
  unlinkSync(join(directory, "host.json"));
}
