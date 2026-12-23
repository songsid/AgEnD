// S-496 and S-480 on a real Windows, for native-windows-fleet-check.mjs. Uses the built dist/ and a scratch folder. Prints durations, yes or no, window classes and
// program names; never a command line, an environment value or a window's title.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const must = (ok, message) => { if (!ok) throw new Error(message); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const load = file => import(pathToFileURL(resolve("dist", file)).href);
const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const encoded = script => ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];
const idle = () => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });

/** The question as it was asked before S-496, word for word: what a record written by an older AgEnD holds, and (for the boot value) what install.ps1 writes. */
const oldLook = pid => `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; $p=Get-Process -Id ${pid} -ErrorAction Stop; $o=Get-CimInstance Win32_OperatingSystem -ErrorAction Stop; `
  + "[Console]::Write((@{birth=[string]$p.StartTime.ToUniversalTime().Ticks;boot=[string]$o.LastBootUpTime.ToUniversalTime().Ticks}|ConvertTo-Json -Compress))";

export async function lookIsQuickAndTheSame() {
  const { observeRuntimeProcess } = await load("runtime-update-lock.js"), boots = await load("runtime-pane-boot.js"), other = idle(), times = [];
  try {
    await sleep(500);
    for (const pid of [process.pid, other.pid]) {
      const at = Date.now(), now = await observeRuntimeProcess(pid); times.push(Date.now() - at);
      must(now.state === "alive", `the look answered "${now.state}" after ${times.at(-1)} ms`);
      // Asked with this machine's whole environment, in which the old way is quick here.
      const asked = spawnSync(powershell, encoded(oldLook(pid)), { encoding: "utf8", timeout: 90_000, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      must(asked.status === 0, `the old way did not answer (${asked.error?.code ?? asked.status})`);
      const old = JSON.parse(asked.stdout.trim());
      must(now.proof.birth === old.birth, "the start time is not the one the old way gives");
      must(now.proof.boot === boots.paneSystemBootId(old.boot), "the boot value is not the one the old way gives");
      must(await boots.readPaneSystemBootId() === now.proof.boot, "the pane's boot value is another one");
    }
    must((await boots.readProcessCommandLine(other.pid))?.includes("setInterval"), "the command line was not read");
  } finally { other.kill(); }
  while (other.exitCode === null && other.signalCode === null) await sleep(50);
  const gone = await observeRuntimeProcess(other.pid);
  must(gone.state === "gone", `an ended process is "${gone.state}"`);
  return `answered in ${times.join(" and ")} ms, with the start time and boot value of the old way; an ended process is gone`;
}

/** AgEnD's own installer, from the lock to a Claude Code that starts. It downloads the pinned package from npm's registry. No account, no sign-in. */
export async function installerRunsToItsEnd(scratch) {
  const { installManagedCli, managedCliExecutable, INSTALLABLE_CLIS } = await load("runtime-cli-install.js"), { RUNTIME_INSTALL_LOCK } = await load("runtime-update-lock.js");
  const root = join(scratch, "cli"), steps = [], at = Date.now(); mkdirSync(root);
  const done = await installManagedCli("claude-code", { root, installRoot: root, report: step => { if (steps.at(-1) !== step) steps.push(step); } });
  await done.ended;
  const seconds = Math.round((Date.now() - at) / 1000), pin = INSTALLABLE_CLIS["claude-code"].version;
  must(done.version === pin && steps.at(-1) === "ready", `ended at "${steps.at(-1)}" with version ${done.version}`);
  must(managedCliExecutable(root, "claude-code")?.command === done.command, "AgEnD does not find what it installed");
  must(!existsSync(join(root, RUNTIME_INSTALL_LOCK)), "the install lock was left behind");
  const says = spawnSync(done.command, ["--version"], { encoding: "utf8", timeout: 60_000, windowsHide: true, cwd: scratch, env: { ...process.env, CLAUDE_CONFIG_DIR: join(scratch, "claude-config"), DISABLE_AUTOUPDATER: "1" } });
  must(says.status === 0 && says.stdout.includes(pin), `the installed Claude Code does not start (${says.error?.code ?? says.status})`);
  return `Claude Code ${pin} in ${seconds} s: ${steps.join(", ")}; it starts`;
}

/**
 * Watches for console windows a person would see, every 30 ms, until `stop()`: each new visible top-level window of the console host or Windows Terminal, as
 * "class, program". A window that was there before does not count.
 */
export async function watchConsoleWindows(scratch, name) {
  const ready = join(scratch, `${name}.ready`), end = join(scratch, `${name}.end`), seen = join(scratch, `${name}.txt`);
  const script = `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.IO; using System.Runtime.InteropServices; using System.Text; using System.Threading;
public static class Watch {
  delegate bool Each(IntPtr window, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr data);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int max);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  static Dictionary<IntPtr,string> Now() {
    var found = new Dictionary<IntPtr,string>();
    EnumWindows((window, data) => {
      if (!IsWindowVisible(window)) return true;
      var text = new StringBuilder(256); GetClassName(window, text, 256); var kind = text.ToString();
      if (kind != "ConsoleWindowClass" && kind != "CASCADIA_HOSTING_WINDOW_CLASS") return true;
      uint id; GetWindowThreadProcessId(window, out id); string program = "ended";
      try { program = System.Diagnostics.Process.GetProcessById((int)id).ProcessName; } catch { }
      found[window] = kind + ", " + program; return true;
    }, IntPtr.Zero);
    return found;
  }
  public static void Run(string ready, string end, string seen) {
    var before = Now(); var found = new Dictionary<IntPtr,string>(); File.WriteAllText(ready, "");
    var until = DateTime.UtcNow.AddMinutes(5);
    while (!File.Exists(end) && DateTime.UtcNow < until) {
      foreach (var one in Now()) if (!before.ContainsKey(one.Key) && !found.ContainsKey(one.Key)) found[one.Key] = one.Value;
      Thread.Sleep(30);
    }
    File.WriteAllLines(seen, found.Values);
  }
}
'@; [Watch]::Run('${ready.replaceAll("'", "''")}', '${end.replaceAll("'", "''")}', '${seen.replaceAll("'", "''")}')`;
  // This watcher needs Add-Type, so it runs with this machine's whole environment. Its script is a file: it is too long for a command line.
  const file = join(scratch, `${name}.ps1`); writeFileSync(file, "\ufeff" + script);
  const child = spawn(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  let error = ""; child.stderr.on("data", part => { error += part; });
  const ended = new Promise(done => { child.once("close", done); child.once("error", done); });
  for (const until = Date.now() + 60_000; !existsSync(ready); await sleep(50)) must(Date.now() < until && child.exitCode === null, `the window watch did not start: ${error.slice(0, 200)}`);
  return { stop: async () => { writeFileSync(end, ""); await ended; must(existsSync(seen), "the window watch did not end well"); return readFileSync(seen, "utf8").split(/\r?\n/).filter(Boolean); } };
}

/** A program without a console, as AgEnD is when the app starts it, starts Node once for a second. */
const startsNode = async (scratch, hide) => {
  const inner = `const c = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 1500)"], { stdio: ["pipe", "pipe", "pipe"], windowsHide: ${hide} }); c.on("close", () => process.exit(0));`;
  const outer = spawn(process.execPath, ["-e", inner], { cwd: scratch, detached: true, stdio: "ignore", windowsHide: true });
  await new Promise((done, fail) => { outer.once("close", done); outer.once("error", fail); });
};
/** Without this control, "no window seen" would prove nothing. */
export async function theWatchSeesAWindow(scratch) {
  const open = await watchConsoleWindows(scratch, "watch-control"); let shown;
  try { await startsNode(scratch, false); } finally { shown = await open.stop(); }
  const hidden = await watchConsoleWindows(scratch, "watch-hidden"); let none;
  try { await startsNode(scratch, true); } finally { none = await hidden.stop(); }
  must(shown.length > 0, "it saw no window where one must be, so the check of the agent would prove nothing");
  must(none.length === 0, `it saw a window with the flag set: ${none.join("; ")}`);
  return `without the flag: ${shown.join("; ")}; with it: none`;
}
