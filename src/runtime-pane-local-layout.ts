/** Windows-only reader for the ACL-verified local pane selector and startup reservation. */
import { execFile } from "./child-process.js";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { nativeCliEnvironment, validWindowsDirectory } from "./windows-cli-worker.js";

const exec = promisify(execFile);
const id = /^[a-f0-9]{32}$/;
export type LocalPaneLayout = { layout: "legacy" } | { layout: "private"; generation: string; state: string };
export interface LocalPaneStartup { scope: string; generation: string; operation: string }

export async function readLocalPaneLayout(scope: string): Promise<LocalPaneLayout> {
  return localPaneLayout("Read", scope);
}

export async function updateLocalPaneStartup(action: "ReserveStart" | "ValidateStart" | "MountStart" | "ReleaseStart", proof: LocalPaneStartup, childPid?: number) {
  const value = await localPaneLayout(action, proof.scope, proof, childPid);
  if (value.layout !== "private" || value.generation !== proof.generation) throw Error("Local pane startup selection changed");
  return value;
}

async function localPaneLayout(action: string, scope: string, proof?: LocalPaneStartup, childPid?: number): Promise<LocalPaneLayout> {
  if (process.platform !== "win32" || !/^[a-f0-9]{64}$/.test(scope)
      || proof && (!id.test(proof.generation) || !id.test(proof.operation))) throw Error("Invalid local pane layout request");
  const powershell = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const script = fileURLToPath(new URL("./local-pane-layout.ps1", import.meta.url));
  const { stdout } = await exec(powershell, [
    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Scope", scope, "-Action", action,
    ...(proof ? ["-Generation", proof.generation, "-Operation", proof.operation] : []),
    ...(childPid ? ["-ChildPid", String(childPid)] : []),
  ], { env: nativeCliEnvironment(), encoding: "utf8", timeout: 75_000, maxBuffer: 8192, windowsHide: true, shell: false });
  const value: unknown = JSON.parse(String(stdout).trim());
  if (!value || typeof value !== "object") throw Error("Local pane layout is unconfirmed");
  const row = value as Record<string, unknown>;
  const keys = Object.keys(row).sort().join(",");
  if (row.layout === "legacy" && keys === "layout") return { layout: "legacy" };
  if (row.layout !== "private" || keys !== "generation,layout,state" || typeof row.generation !== "string"
      || !id.test(row.generation) || !validWindowsDirectory(row.state)) throw Error("Local pane layout is unconfirmed");
  return { layout: "private", generation: row.generation, state: row.state };
}
