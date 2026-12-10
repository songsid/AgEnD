/** The local Fleet sends one held consent to the Windows selector, after it locks and verifies the operation. */
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { execFile, spawn } from "./child-process.js";
import { localPaneScope } from "./local-pane-launcher.js";
import { nativeCliEnvironment, validWindowsDirectory } from "./windows-cli-worker.js";

const exec = promisify(execFile);
export type LocalPaneSelection = "private" | "restart-required";

export async function chooseLocalPaneRoot(home: string, workspaces: readonly string[], beforeCommit: () => void,
  diagnostic: (detail: string) => void): Promise<LocalPaneSelection> {
  if (workspaces.length > 1024 || workspaces.some(path => !validWindowsDirectory(path))) throw Error("local_pane_workspace_unconfirmed");
  if (process.platform !== "linux" && process.platform !== "win32") throw Error("Local Windows panes require Windows or WSL");
  const native = process.platform === "win32";
  const powershell = native ? join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
    : "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";
  const file = fileURLToPath(new URL("./local-pane-select.ps1", import.meta.url));
  const script = native ? file : String((await exec("wslpath", ["-w", file], { timeout: 5000, maxBuffer: 8192 })).stdout).trim();
  const child = spawn(powershell, [
    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-Scope", localPaneScope(home),
  ], { env: nativeCliEnvironment(), shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  if (!child.stdin || !child.stdout || !child.stderr) { child.kill(); throw Error("Local pane selection transport is unavailable"); }
  let details = "", size = 0, timedOut = false;
  const exit = new Promise<number | null>(resolve => {
    child.once("error", () => resolve(null));
    child.once("close", resolve);
  });
  const timer = setTimeout(() => { timedOut = true; child.kill(); }, 55_000);
  timer.unref();
  child.stdin.on("error", () => {});
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (data: string) => { if (details.length < 8192) details += data.slice(0, 8192 - details.length); });
  child.stdout.on("data", (data: Buffer) => { size += data.length; if (size > 8192) child.kill(); });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const replies = lines[Symbol.asyncIterator]();
  let committed = false, result: LocalPaneSelection | undefined;
  try {
    child.stdin.write(JSON.stringify({ workspaces }) + "\n");
    for await (const line of replies) {
      const value: unknown = JSON.parse(line);
      if (!value || typeof value !== "object" || result) throw Error("Invalid local pane selection reply");
      const row = value as Record<string, unknown>;
      if (row.phase === "prepared" && Object.keys(row).length === 1 && !committed) {
        beforeCommit();
        committed = true;
        child.stdin.end("commit\n");
      } else if (row.phase === "done" && Object.keys(row).length === 2 && (row.state === "private" || row.state === "restart-required")) {
        result = row.state;
        child.stdin.end();
      } else throw Error("Invalid local pane selection reply");
    }
    const code = await exit;
    if (code === 0 && result && !timedOut) return result;
    for (const reason of ["local_pane_workspace_overlap", "local_pane_legacy_busy", "local_pane_legacy_exit_unconfirmed", "local_pane_layout_transition_unconfirmed"]) {
      if (details.includes(reason)) throw Error(reason);
    }
    throw Error("local_pane_selection_unconfirmed");
  } finally {
    clearTimeout(timer);
    child.stdin.destroy(); lines.close();
    child.kill();
    await exit;
    if (details) diagnostic(details.replace(/[\p{Cc}\p{Cf}]+/gu, " ").slice(0, 8192));
  }
}

/** Configure/save is synchronous. A bad or unreachable result never publishes a workspace. */
export function assertLocalPaneWorkspaces(workspaces: readonly string[]): void {
  if (!workspaces.length) return;
  if (workspaces.length > 1024 || workspaces.some(path => !validWindowsDirectory(path))) throw Error("local_pane_workspace_unconfirmed");
  try {
    const native = process.platform === "win32";
    const executable = native ? join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
      : "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe";
    const file = fileURLToPath(new URL("./local-pane-workspaces.ps1", import.meta.url));
    const script = native ? file : execFileSync("wslpath", ["-w", file], { encoding: "utf8", timeout: 5000, maxBuffer: 8192 }).trim();
    const output = execFileSync(executable, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script], {
      env: nativeCliEnvironment(), input: JSON.stringify({ workspaces }) + "\n", encoding: "utf8", timeout: 20_000,
      maxBuffer: 8192, windowsHide: true, stdio: ["pipe", "pipe", "pipe"],
    });
    if (output.trim() !== "local_pane_workspaces_ok") throw Error("Workspace proof was not returned");
  } catch (error) {
    const stderr = (error as { stderr?: unknown })?.stderr;
    if (String(stderr).includes("local_pane_workspace_overlap")) throw Error("local_pane_workspace_overlap");
    throw Error("local_pane_workspace_unconfirmed");
  }
}
