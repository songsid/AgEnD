// S-449: compares shells that open the same signed-in dashboard: cold start, idle memory, installer size. Windows only.
// Usage: node measure.mjs <out folder> <shells.json> [runs] [idle seconds]
//   shells.json: [{ "name": "...", "exe": "...", "args": [], "env": {}, "installer": "..." }]
// The fleet already runs (AGEND_HOME, COMPARE_PORT), so its own start is no part of the result. The shells take turns,
// each run in a new order, so that a machine that gets faster or slower does not favour one of them.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const sleep = ms => new Promise(done => setTimeout(done, ms));

/** The processes below `root`, itself included, from a flat list. A list can hold a stale parent id: a parent is older than its child. */
export function processTree(root, rows) {
  const byId = new Map(rows.map(row => [row.pid, row])), found = new Set(byId.has(root) ? [root] : []);
  for (let grew = true; grew;) {
    grew = false;
    for (const row of rows) {
      const parent = byId.get(row.parent);
      if (found.has(row.pid) || !parent || !found.has(row.parent) || row.started < parent.started) continue;
      found.add(row.pid); grew = true;
    }
  }
  return rows.filter(row => found.has(row.pid));
}
export function median(values) {
  const sorted = [...values].sort((a, b) => a - b), half = sorted.length >> 1;
  return sorted.length === 0 ? null : sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}
/**
 * Whether a command line names this profile folder. Only the last three parts of the path are compared (the scratch
 * folder's random name, the run, "profile"): Windows can write the part before them in two ways, as RUNNER~1 or in full.
 */
export function namesProfile(command, profile) {
  const mark = profile.toLowerCase().split(/[\\/]+/).filter(Boolean).slice(-3).join("\\"), text = (command ?? "").toLowerCase().replaceAll("/", "\\");
  for (let at = text.indexOf(mark); at !== -1; at = text.indexOf(mark, at + 1)) {
    const before = text[at - 1], after = text[at + mark.length];
    if ((before === undefined || before === "\\") && (after === undefined || /[\\"'\s]/.test(after))) return true;
  }
  return false;
}
/**
 * Every process that belongs to a shell: the ones below its root, and the ones started with its own profile folder.
 * WebView2 groups its processes by that folder, so one that has lost its parent is still found.
 */
export function shellProcesses(root, profile, rows) {
  const roots = [root, ...rows.filter(row => namesProfile(row.command, profile)).map(row => row.pid)];
  const mine = new Set(roots.flatMap(pid => processTree(pid, rows)).map(row => row.pid));
  return rows.filter(row => mine.has(row.pid));
}
/** What is wrong with a sample, or null: a shell that shows a page has a root, a browser process and a renderer, all with memory. */
export function sampleProblem(root, started, sample) {
  const first = sample.find(row => row.pid === root);
  if (!first) return "the shell's own process is gone";
  if (started !== null && first.started !== started) return "another process has the shell's process id";
  if (!sample.some(row => /--type=renderer\b/.test(row.command ?? ""))) return "no renderer process was found";
  if (sample.some(row => !(row.own > 0) || !(row.commit > 0))) return "a process has no memory reading";
  return null;
}
export const summary = values => ({ median: median(values), min: Math.min(...values), max: Math.max(...values), runs: values.length });

/**
 * Every process, with its memory when that is asked for. Searching Win32_Process took 23 to 27 s on this machine type,
 * whatever asked for it. Asking for one process by its id takes a fraction of a second (AgEnD's native-windows-host.ts does
 * the same), so the ids come from .NET and each process is asked for by itself. One that ended meanwhile is left out;
 * any other error ends the list, so that it is never silently incomplete.
 * - privateMiB: the private working set, which Task Manager shows as "Memory": RAM that only this process uses. Memory
 *   that processes share is in neither figure.
 * - commitMiB: private bytes, in RAM or paged out. Both come from one query, so they fit each other.
 * The command lines stay in this process: only the kind of a process (its --type) is kept.
 */
function processes(timeout = 60_000, memory = false) {
  const script = `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'
$m=@{}; ${memory ? "foreach($p in ([wmisearcher]'SELECT IDProcess,WorkingSetPrivate,PrivateBytes FROM Win32_PerfRawData_PerfProc_Process').Get()){$m[[string]$p.IDProcess]=@([double]$p.WorkingSetPrivate,[double]$p.PrivateBytes)}" : ""}
$rows=foreach($q in [Diagnostics.Process]::GetProcesses()){ if($q.Id -eq 0){continue}
 $p=[wmi]::new("Win32_Process.Handle='$($q.Id)'"); try{$p.Get()}catch{ if($_.Exception.GetBaseException().ErrorCode -eq 'NotFound'){continue}; throw }
 $v=$m[[string]$p.ProcessId]
 [pscustomobject]@{pid=[int64]$p.ProcessId;parent=[int64]$p.ParentProcessId;name=$p.Name;command=$p.CommandLine;started=[string]$p.CreationDate;own=$(if($v){$v[0]});commit=$(if($v){$v[1]})}}
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); [Console]::Write((ConvertTo-Json -Compress @($rows)))`;
  const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const ran = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    { encoding: "utf8", timeout, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  if (ran.status !== 0) throw new Error(`the process list ${memory ? "with" : "without"} memory failed after at most ${Math.round(timeout / 1000)} s: ${ran.error?.code ?? ran.status}`);
  // Not the parser's own message: it quotes the text, and the text holds command lines.
  try { return JSON.parse(ran.stdout); } catch { throw new Error("the process list could not be read"); }
}
/** The app's own files, unpacked: a file, or a folder with everything in it. Without the uninstaller, the profile, and what is shared, such as WebView2. */
export function sizeOf(path) {
  const info = lstatSync(path);
  return info.isDirectory() ? readdirSync(path).reduce((sum, name) => sum + sizeOf(join(path, name)), 0) : info.size;
}
/** The shells are compared only when every one showed the same page size: a larger window needs more memory. */
export function pageProblem(results) {
  const sizes = new Set(Object.values(results).flat().map(result => result.page));
  return sizes.size > 1 ? `the windows had different sizes: ${[...sizes].join(", ")}` : null;
}
const mib = bytes => Math.round(bytes / 1024 / 1024 * 10) / 10;

/** Starts a shell with a profile and a report file of its own. `ended` is null while it runs. */
export function startShell(shell, folder, env = process.env, signIn = true) {
  mkdirSync(folder, { recursive: true });
  const report = join(folder, "ready.txt"), profile = join(folder, "profile");
  rmSync(report, { force: true });                 // of an earlier start with the same profile
  const at = Date.now();
  const child = spawn(shell.exe, shell.args ?? [], { env: { ...env, ...shell.env, COMPARE_REPORT: report, COMPARE_PROFILE: profile, COMPARE_SIGNIN: signIn ? "yes" : "no" }, stdio: "ignore" });
  const run = { name: shell.name, child, report, profile, at, ended: null, started: null };
  child.once("exit", code => { run.ended = code ?? -1; }); child.once("error", error => { run.ended = error.code ?? "error"; });
  return run;
}
/** Waits for the signed-in dashboard; the answer is what the page reported. */
export async function shellReady(run, ms = 60_000) {
  while (!existsSync(run.report)) {
    if (run.ended !== null) throw new Error(`${run.name} ended before its dashboard was shown (${run.ended})`);
    if (Date.now() - run.at > ms) throw new Error(`${run.name} showed no dashboard within ${ms / 1000} s`);
    await sleep(25);
  }
  await sleep(50);   // the file is written in one go; let that end
  const said = /^AGEND-READY ([0-9]+) ([0-9]+x[0-9]+@[0-9.]+)$/.exec(readFileSync(run.report, "utf8").trim()), startMs = Number(said?.[1]) - run.at;
  if (!Number.isFinite(startMs) || startMs <= 0) throw new Error(`${run.name} reported no usable time`);
  return { startMs, page: said[2] };
}
/**
 * The shell's own process, from a fresh process list: noted at the first call, and at every later one it must still be
 * the same. `run.ended` alone is not enough: Node reports an exit only when this script is idle again, and not while
 * another program is waited for.
 */
export function confirmRoot(run, deps = { processes }) {
  if (run.ended !== null) throw new Error(`${run.name} has ended (${run.ended})`);   // its id may be another program's by now
  const root = deps.processes().find(row => row.pid === run.child.pid);
  if (!root) throw new Error(`${run.name}: its own process is gone`);
  if (run.started !== null && root.started !== run.started) throw new Error(`${run.name}: another process has its process id`);
  run.started = root.started;
}
/**
 * Ends a shell and proves it: its own process has exited, and none with its profile is left. Only processes that are
 * surely its own are ended: the child while it runs and is the one that was started, and any that name its profile.
 * Fails when `ms` have passed, so that a shell that stays can neither slow the next one down nor hang the job.
 */
export async function stopShell(run, deps = { processes, kill }, ms = 90_000) {
  const until = Date.now() + ms, rest = most => Math.max(1, Math.min(most, until - Date.now()));
  let left = [];
  while (Date.now() < until) {
    const rows = deps.processes(rest(45_000)), root = rows.find(row => row.pid === run.child.pid);
    if (Date.now() < until && run.ended === null && root && (run.started === null || root.started === run.started)) deps.kill(root.pid, rest(10_000));
    left = rows.filter(row => namesProfile(row.command, run.profile));
    if (run.ended !== null) for (const row of left) if (Date.now() < until) deps.kill(row.pid, rest(10_000));
    if (run.ended !== null && left.length === 0) return;
    await sleep(rest(1000));
  }
  run.child.unref();
  throw new Error(`${run.name} did not end: ${run.ended === null ? "its own process still runs" : `${left.length} of its processes are left`}`);
}
/**
 * Closes a shell's window as a person does, and waits until the shell and every process with its profile have ended by
 * themselves: only then has the browser engine surely written its profile. Fails after `ms`; stopShell() then cleans up.
 */
export async function closeShell(run, deps = { processes, close }, ms = 90_000) {
  const until = Date.now() + ms, rest = most => Math.max(1, Math.min(most, until - Date.now()));
  if (run.ended !== null) throw new Error(`${run.name} ended before its window was closed (${run.ended})`);
  deps.close(run.child.pid, rest(10_000));
  while (Date.now() < until) {
    await sleep(rest(500));
    if (run.ended !== null && !deps.processes(rest(45_000)).some(row => namesProfile(row.command, run.profile))) {
      if (run.ended !== 0) throw new Error(`${run.name} did not end normally (${run.ended})`);
      return;
    }
  }
  throw new Error(`${run.name} did not close by itself`);
}
/** taskkill without /F asks the program's windows to close (WM_CLOSE), as the X button does. */
function close(pid, timeout) {
  spawnSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"), ["/PID", String(pid)], { windowsHide: true, stdio: "ignore", timeout });
}
function kill(pid, timeout) {
  spawnSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout });
}

/**
 * Asks for the process list until it comes, before any shell is started: the first request has taken more than a minute
 * on the test machine. Answers with the time each try took.
 */
export function warmUp(ask, tries = 3) {
  const took = [];
  for (;;) {
    const begin = Date.now();
    try { ask(); took.push(Date.now() - begin); return took; } catch (error) {
      took.push(Date.now() - begin);
      if (took.length >= tries) throw new Error(`${error.message}, ${tries} times (${took.join(", ")} ms)`);
    }
  }
}
async function once(shell, folder, idleSeconds, { signIn = true, closeNormally = false, memory = true } = {}) {
  const run = startShell(shell, folder, process.env, signIn);
  let result, failure = null, closed = false;
  try {
    const { startMs, page } = await shellReady(run), readyAt = Date.now();
    confirmRoot(run);                                // takes a varying time, which is part of the idle time
    await sleep(Math.max(0, readyAt + idleSeconds * 1000 - Date.now()));
    const idleMs = Date.now() - readyAt;             // what it really was before the first question about memory
    let sample = [], problem = null;
    for (let tries = 0; memory && tries < 3; tries++) {        // a process that starts between the two queries has no memory reading yet
      if (run.ended !== null) throw new Error(`${run.name} ended while it was idle (${run.ended})`);
      sample = shellProcesses(run.child.pid, run.profile, processes(60_000, true));
      problem = sampleProblem(run.child.pid, run.started, sample);
      if (problem === null) break;
      await sleep(1000);
    }
    if (problem !== null) throw new Error(`${run.name}: ${problem}`);
    const kind = row => /--type=([\w-]+)/.exec(row.command ?? "")?.[1] ?? "main";
    result = !memory ? { startMs, page } : { startMs, page, idleMs, processes: sample.length, privateMiB: mib(sample.reduce((sum, row) => sum + row.own, 0)), commitMiB: mib(sample.reduce((sum, row) => sum + row.commit, 0)),
      each: sample.map(row => ({ name: row.name, kind: kind(row), privateMiB: mib(row.own), commitMiB: mib(row.commit) })) };
    if (closeNormally) { await closeShell(run); closed = true; }
  } catch (error) { failure = error; }
  // closeShell() has already proved that nothing is left.
  if (!closed) try { await stopShell(run); } catch (error) { failure ??= error; }
  if (failure) throw failure;
  return result;
}

async function main() {
  const [outArg, shellsArg, runsArg = "5", idleArg = "30"] = process.argv.slice(2);
  if (process.platform !== "win32" || !outArg || !shellsArg) { console.error("usage (Windows): node measure.mjs <out> <shells.json> [runs] [idle seconds]"); process.exit(2); }
  const out = resolve(outArg), shells = JSON.parse(readFileSync(shellsArg, "utf8")), runs = Number(runsArg), idle = Number(idleArg);
  mkdirSync(out, { recursive: true });
  const scratch = mkdtempSync(join(tmpdir(), "agend-compare-")), results = Object.fromEntries(shells.map(shell => [shell.name, []])), reopened = Object.fromEntries(shells.map(shell => [shell.name, []]));
  let failed = null;
  try {
    for (const memory of [false, true]) console.log(`the process list ${memory ? "with" : "without"} memory came after ${warmUp(() => processes(120_000, memory)).join(" + ")} ms`);
    // Run 0 is each shell's first start on this machine: reported by itself, not part of the median. The other runs have a
    // new profile each, but Windows has the program's files in its cache: "fresh profile, warm cache", not a cold start.
    for (let run = 0; run <= runs; run++) {
      const order = shells.map((_, index) => shells[(index + run) % shells.length]);
      for (const shell of order) {
        const result = await once(shell, join(scratch, `${shell.name}-${run}`.replace(/[^\w.-]/g, "_")), idle);
        results[shell.name].push(result);
        console.log(`${shell.name} run ${run}: start ${result.startMs} ms, ${result.privateMiB} MiB in ${result.processes} processes, page ${result.page}`);
      }
      const problem = pageProblem(results);
      if (problem !== null) throw new Error(problem);
    }
    // The second series: opening the app again, as a person does. One profile per shell is kept, and the window is closed
    // normally each time. Run 0 creates the profile and signs in; it is not part of the median. The later ones get no
    // sign-in code and open the dashboard directly, so a session that was lost fails instead of being timed.
    for (let run = 0; run <= runs; run++) {
      const order = shells.map((_, index) => shells[(index + run) % shells.length]);
      for (const shell of order) {
        const { startMs, page } = await once(shell, join(scratch, `${shell.name}-kept`.replace(/[^\w.-]/g, "_")), 10, { signIn: run === 0, closeNormally: true, memory: false });
        reopened[shell.name].push({ startMs, page });
        console.log(`${shell.name} reopened ${run}: start ${startMs} ms, page ${page}`);
      }
      const problem = pageProblem({ first: Object.values(results).flat(), again: Object.values(reopened).flat() });
      if (problem !== null) throw new Error(problem);
    }
  } catch (error) { failed = error.message; console.error(`FAIL ${failed}`); process.exitCode = 1; }
  const table = shells.map(shell => {
    const [first, ...rest] = results[shell.name], again = reopened[shell.name].slice(1);
    return { name: shell.name, installerMiB: shell.installer && existsSync(shell.installer) ? mib(statSync(shell.installer).size) : null, appFilesMiB: shell.appFiles ? mib(sizeOf(shell.appFiles)) : null, firstStartMs: first?.startMs ?? null,
      ...(rest.length ? { startMs: summary(rest.map(r => r.startMs)), privateMiB: summary(rest.map(r => r.privateMiB)), commitMiB: summary(rest.map(r => r.commitMiB)), page: [...new Set(rest.map(r => r.page))] } : {}),
      ...(again.length ? { reopenMs: summary(again.map(r => r.startMs)) } : {}) };
  });
  writeFileSync(join(out, "comparison.json"), JSON.stringify({ node: process.version, runs, idleSeconds: idle, failed, table, raw: results, reopened }, null, 2));
  try { rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { console.log("The scratch profiles could not be removed."); }
  if (failed !== null) process.exit(1);   // a shell that would not end must not keep this script waiting
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
