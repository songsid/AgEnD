// S-496 and S-480 on a real Windows, for native-windows-fleet-check.mjs. Uses the built dist/ and a scratch folder. Prints durations, yes or no, window classes and
// program names; never a command line, an environment value or a window's title.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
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

/**
 * Whether .NET's date from Get-CimInstance keeps all six digits of WMI's text, as `windowsBootTicks` does. A boot time often ends in zeros and cannot show it, so every
 * running process's creation time is reckoned both ways. Only counts are printed.
 */
async function sameConversion(windowsBootTicks) {
  const script = "$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; $text=@{}; Get-WmiObject Win32_Process | Where-Object CreationDate | ForEach-Object { $text[[string]$_.ProcessId]=$_.CreationDate }; "
    + "Get-CimInstance Win32_Process | Where-Object CreationDate | ForEach-Object { $t=$text[[string]$_.ProcessId]; if ($t) { [Console]::WriteLine([string]$_.CreationDate.ToUniversalTime().Ticks + ' ' + $t) } }";
  const asked = spawnSync(powershell, encoded(script), { encoding: "utf8", timeout: 90_000, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  must(asked.status === 0, `the creation times were not read (${asked.error?.code ?? asked.status})`);
  const rows = asked.stdout.split(/\r?\n/).filter(Boolean).map(line => line.split(" ")), fine = rows.filter(([, text]) => !/\.\d{3}000[+-]/.test(text));
  const other = rows.filter(([ticks, text]) => windowsBootTicks(text) !== ticks);
  must(fine.length >= 5, `only ${fine.length} of ${rows.length} creation times have digits below a millisecond, so this proves nothing`);
  // One process id may be given to a new process between the two lists; more than one difference is no accident.
  must(other.length <= 1, `${other.length} of ${rows.length} creation times come out differently`);
  return `${rows.length - other.length} of ${rows.length} creation times are the same both ways, ${fine.length} of them with digits below a millisecond`;
}

let ownAsBefore, bootIsFine;   // this process, as the old way gives it: what the installer's lock must hold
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
      bootIsFine = !/0000$/.test(old.boot);   // ticks: the last digit is always 0, the three before it are the microseconds below a millisecond
      if (pid === process.pid) ownAsBefore = { pid, birth: old.birth, boot: boots.paneSystemBootId(old.boot) };
      must(await boots.readPaneSystemBootId() === now.proof.boot, "the pane's boot value is another one");
    }
    must((await boots.readProcessCommandLine(other.pid))?.includes("setInterval"), "the command line was not read");
  } finally { other.kill(); }
  while (other.exitCode === null && other.signalCode === null) await sleep(50);
  const gone = await observeRuntimeProcess(other.pid);
  must(gone.state === "gone", `an ended process is "${gone.state}"`);
  const conversion = await sameConversion(boots.windowsBootTicks);
  return `answered in ${times.join(" and ")} ms, with the start time and boot value of the old way; an ended process is gone; the boot time has digits below a millisecond here: ${bootIsFine ? "yes" : "no"}; ${conversion}`;
}

/** AgEnD's own installer, from the lock to a Claude Code that starts. It downloads the pinned package from npm's registry. No account, no sign-in. */
export async function installerRunsToItsEnd(scratch) {
  const { installManagedCli, managedCliExecutable, INSTALLABLE_CLIS } = await load("runtime-cli-install.js"), { RUNTIME_INSTALL_LOCK } = await load("runtime-update-lock.js");
  const root = join(scratch, "cli"), owner = join(root, RUNTIME_INSTALL_LOCK, "owner.json"), steps = [], at = Date.now(); mkdirSync(root);
  must(ownAsBefore, "the look was not compared first"); let held;
  const done = await installManagedCli("claude-code", { root, installRoot: root, report: step => {
    if (steps.at(-1) !== step) steps.push(step);
    if (step === "installing") held = JSON.parse(readFileSync(owner, "utf8"));   // while it installs, the lock is there and names this process
  } });
  await done.ended;
  const seconds = Math.round((Date.now() - at) / 1000), pin = INSTALLABLE_CLIS["claude-code"].version;
  must(done.version === pin && steps.at(-1) === "ready", `ended at "${steps.at(-1)}" with version ${done.version}`);
  must(held?.type === "installer" && ["pid", "birth", "boot"].every(key => held[key] === ownAsBefore[key]), "while it installed, the lock did not name this process as the old way would");
  must(managedCliExecutable(root, "claude-code")?.command === done.command, "AgEnD does not find what it installed");
  must(!existsSync(join(root, RUNTIME_INSTALL_LOCK)), "the install lock was left behind");
  const says = spawnSync(done.command, ["--version"], { encoding: "utf8", timeout: 60_000, windowsHide: true, cwd: scratch, env: { ...process.env, CLAUDE_CONFIG_DIR: join(scratch, "claude-config"), DISABLE_AUTOUPDATER: "1" } });
  must(says.status === 0 && says.stdout.includes(pin), `the installed Claude Code does not start (${says.error?.code ?? says.status})`);
  return `Claude Code ${pin} in ${seconds} s: ${steps.join(", ")}; it held the lock with the old way's numbers; what it installed starts`;
}

const OWN = " (the control's own)";
/**
 * Watches for console windows a person would see, every 30 ms, until `stop()`: each new visible top-level window of the console host or Windows Terminal, as
 * "class, program", with a remark when its title held `mark`. A window that was there before does not count. `stop()` fails unless the watch saw the end signal,
 * so a watch that ran out of time, or could not list the windows once, is never "no window".
 */
export async function watchConsoleWindows(scratch, name, { mark = "", limitMs = 12 * 60_000 } = {}) {
  const ready = join(scratch, `${name}.ready`), end = join(scratch, `${name}.end`), seen = join(scratch, `${name}.txt`);
  const script = `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.IO; using System.Runtime.InteropServices; using System.Text; using System.Threading;
public static class Watch {
  delegate bool Each(IntPtr window, IntPtr data);
  [DllImport("user32.dll", SetLastError=true)] static extern bool EnumWindows(Each each, IntPtr data);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int max);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  static Dictionary<IntPtr,string> Now(string mark) {
    var found = new Dictionary<IntPtr,string>();
    // The callback never ends the list early, so "false" is a failure.
    if (!EnumWindows((window, data) => {
      if (!IsWindowVisible(window)) return true;
      var text = new StringBuilder(256); GetClassName(window, text, 256); var kind = text.ToString();
      if (kind != "ConsoleWindowClass" && kind != "CASCADIA_HOSTING_WINDOW_CLASS") return true;
      uint id; GetWindowThreadProcessId(window, out id); string program = "ended";
      try { program = System.Diagnostics.Process.GetProcessById((int)id).ProcessName; } catch { }
      var title = new StringBuilder(1024); GetWindowText(window, title, 1024);
      found[window] = kind + ", " + program + (mark != "" && title.ToString().Contains(mark) ? "${OWN}" : ""); return true;
    }, IntPtr.Zero)) throw new System.ComponentModel.Win32Exception();
    return found;
  }
  public static void Run(string ready, string end, string seen, string mark, int limit) {
    var before = Now(mark); var found = new Dictionary<IntPtr,string>(); File.WriteAllText(ready, "");
    var until = DateTime.UtcNow.AddMilliseconds(limit); bool last;
    do {
      last = File.Exists(end);   // looked at before the windows, so they are listed once more after the end signal
      if (!last && DateTime.UtcNow >= until) throw new TimeoutException("the window watch ran out of time");
      foreach (var one in Now(mark)) if (!before.ContainsKey(one.Key) && (!found.ContainsKey(one.Key) || one.Value.EndsWith("${OWN}"))) found[one.Key] = one.Value;
      if (!last) Thread.Sleep(30);
    } while (!last);
    File.WriteAllLines(seen, found.Values);
  }
}
'@; [Watch]::Run('${ready.replaceAll("'", "''")}', '${end.replaceAll("'", "''")}', '${seen.replaceAll("'", "''")}', '${mark}', ${limitMs})`;
  // This watcher needs Add-Type, so it runs with this machine's whole environment. Its script is a file: it is too long for a command line.
  const file = join(scratch, `${name}.ps1`); writeFileSync(file, "\ufeff" + script);
  const child = spawn(powershell, ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file], { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
  let error = ""; child.stderr.on("data", part => { error += part; });
  const ended = new Promise(done => { child.once("close", done); child.once("error", () => done(null)); });
  for (const until = Date.now() + 60_000; !existsSync(ready); await sleep(50)) must(Date.now() < until && child.exitCode === null, `the window watch did not start: ${error.slice(0, 200)}`);
  return { stop: async () => {
    writeFileSync(end, ""); const code = await ended;
    must(code === 0 && existsSync(seen), `the window watch did not see its end signal (exit ${code}), so it proves nothing: ${error.replace(/\s+/g, " ").slice(0, 200)}`);
    return readFileSync(seen, "utf8").split(/\r?\n/).filter(Boolean);
  } };
}

/**
 * A program without a console, as AgEnD is when the app starts it, starts Node once for 1.5 seconds. That Node names its console with `mark` and leaves the same mark in
 * a file. Fails unless both programs ended with 0 and the mark is there: a child that never ran shows no window either.
 */
const startsNode = async (scratch, hide, mark, code = 0) => {
  const file = join(scratch, `${mark}.ran`);
  const child = `process.title = ${JSON.stringify(mark)}; setTimeout(() => { if (!${code}) require("node:fs").writeFileSync(${JSON.stringify(file)}, ${JSON.stringify(mark)}); process.exit(${code}); }, 1500)`;
  const inner = `const c = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(child)}], { stdio: ["pipe", "pipe", "pipe"], windowsHide: ${hide} }); c.on("error", () => process.exit(9)); c.on("close", code => process.exit(code ?? 8));`;
  const outer = spawn(process.execPath, ["-e", inner], { cwd: scratch, detached: true, stdio: "ignore", windowsHide: true });
  const ended = await new Promise((done, fail) => { outer.once("close", done); outer.once("error", fail); });
  must(ended === 0 && existsSync(file) && readFileSync(file, "utf8") === mark, `the control's own program did not run to its end (${ended})`);
};
const fails = async (work, why) => { try { await work(); } catch (error) { must(why.test(error.message), `it failed for another reason: ${error.message}`); return; } throw new Error(`it did not fail: ${why}`); };
/** Without these controls, "no window seen" would prove nothing. */
export async function theWatchSeesAWindow(scratch) {
  const id = randomBytes(6).toString("hex"), watched = async (name, hide) => {
    const mark = `agend-${name}-${id}`, watch = await watchConsoleWindows(scratch, `watch-${name}`, { mark }); let lines;
    try { await startsNode(scratch, hide, mark); } finally { lines = await watch.stop(); }
    return lines;
  };
  const shown = await watched("shown", false), none = await watched("hidden", true);
  must(shown.some(line => line.endsWith(OWN)), `it did not see the control's own window, so the check of the agent would prove nothing (seen: ${shown.join("; ") || "none"})`);
  must(none.length === 0, `it saw a window with the flag set: ${none.join("; ")}`);
  await fails(() => startsNode(scratch, true, `agend-broken-${id}`, 3), /did not run to its end \(3\)/);
  const short = await watchConsoleWindows(scratch, "watch-short", { limitMs: 1000 }); await sleep(3000);
  await fails(() => short.stop(), /did not see its end signal/);
  return `without the flag: ${shown.join("; ")}; with it: none; a control that fails and a watch that runs out of time both fail`;
}

/**
 * A module to load into a fleet (`--import`) that writes down each program the fleet's process starts without `windowsHide`: the program's file name and the place in
 * dist/ that starts it. No argument, path or environment value. A program that is not on this computer opens no window and is left out.
 */
export function recordUnhiddenStarts(scratch) {
  const module = join(scratch, "unhidden-starts.mjs"), list = join(scratch, "unhidden-starts.txt"); writeFileSync(list, "");
  writeFileSync(module, `import cp from "node:child_process"; import { appendFileSync } from "node:fs"; import { syncBuiltinESMExports } from "node:module"; import { win32 } from "node:path";
const note = file => {
  const at = (new Error().stack ?? "").split("\\n").map(line => /[\\\\/]dist[\\\\/]([\\w./\\\\-]+\\.js:\\d+)/.exec(line)?.[1]).find(place => place && !place.startsWith("child-process.js"));
  appendFileSync(${JSON.stringify(list)}, win32.basename(String(file)) + " from " + (at ?? "somewhere") + "\\n");
};
const spawn = cp.ChildProcess.prototype.spawn;
cp.ChildProcess.prototype.spawn = function (options) { const code = spawn.call(this, options); if (this.pid && !options.windowsHide) note(options.file); return code; };
for (const name of ["spawnSync", "execFileSync", "execSync"]) {
  const original = cp[name];
  cp[name] = (...args) => {
    const hidden = args.some(arg => arg && typeof arg === "object" && !Array.isArray(arg) && arg.windowsHide), file = name === "execSync" ? "a shell" : args[0];
    try { const result = original(...args); if (!hidden && !(name === "spawnSync" && result.error?.code === "ENOENT")) note(file); return result; }
    catch (error) { if (!hidden && error?.code !== "ENOENT") note(file); throw error; }
  };
}
syncBuiltinESMExports();
`.replaceAll("\\\\", "\\"));
  return { module, read: () => [...new Set(readFileSync(list, "utf8").split("\n").filter(Boolean))] };
}
