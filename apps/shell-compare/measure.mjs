// S-449: compares shells that open the same signed-in dashboard: cold start, idle memory, installer size. Windows only.
// Usage: node measure.mjs <out folder> <shells.json> [runs] [idle seconds]
//   shells.json: [{ "name": "...", "exe": "...", "args": [], "env": {}, "installer": "..." }]
// The fleet already runs (AGEND_HOME, COMPARE_PORT), so its own start is no part of the result. The shells take turns,
// each run in a new order, so that a machine that gets faster or slower does not favour one of them.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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
const profileMark = folder => folder.toLowerCase();
/**
 * Every process that belongs to a shell: the ones below its root, and the ones started with its own profile folder.
 * WebView2 groups its processes by that folder, so one that has lost its parent is still found.
 */
export function shellProcesses(root, profile, rows) {
  const roots = [root, ...rows.filter(row => (row.command ?? "").toLowerCase().includes(profileMark(profile))).map(row => row.pid)];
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
 * Every process with its memory. [wmisearcher] and not Get-CimInstance, which takes about 30 s on this machine type.
 * - privateMiB: the private working set, which Task Manager shows as "Memory": RAM that only this process uses. Memory
 *   that processes share is in neither figure.
 * - commitMiB: private bytes, in RAM or paged out. Both come from one query, so they fit each other.
 * The command lines stay in this process: only the kind of a process (its --type) is kept.
 */
function processes() {
  const script = `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'
$m=@{}; foreach($p in ([wmisearcher]'SELECT IDProcess,WorkingSetPrivate,PrivateBytes FROM Win32_PerfRawData_PerfProc_Process').Get()){$m[[string]$p.IDProcess]=@([double]$p.WorkingSetPrivate,[double]$p.PrivateBytes)}
$rows=foreach($p in ([wmisearcher]'SELECT ProcessId,ParentProcessId,Name,CommandLine,CreationDate FROM Win32_Process').Get()){ $v=$m[[string]$p.ProcessId]
 [pscustomobject]@{pid=[int64]$p.ProcessId;parent=[int64]$p.ParentProcessId;name=$p.Name;command=$p.CommandLine;started=[string]$p.CreationDate;own=$(if($v){$v[0]});commit=$(if($v){$v[1]})}}
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); [Console]::Write((ConvertTo-Json -Compress @($rows)))`;
  const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const ran = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
    { encoding: "utf8", timeout: 60_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  if (ran.status !== 0) throw new Error(`the process list failed: ${ran.error?.code ?? ran.status}`);
  return JSON.parse(ran.stdout);
}
const mib = bytes => Math.round(bytes / 1024 / 1024 * 10) / 10;

async function once(shell, folder, idleSeconds) {
  mkdirSync(folder, { recursive: true });
  const report = join(folder, "ready.txt"), profile = join(folder, "profile");
  const at = Date.now();
  const child = spawn(shell.exe, shell.args ?? [], { env: { ...process.env, ...shell.env, COMPARE_REPORT: report, COMPARE_PROFILE: profile }, stdio: "ignore" });
  let ended = null, started = null; child.once("exit", code => { ended = code ?? -1; }); child.once("error", error => { ended = error.code; });
  try {
    while (!existsSync(report)) {
      if (ended !== null) throw new Error(`${shell.name} ended before its dashboard was shown (${ended})`);
      if (Date.now() - at > 60_000) throw new Error(`${shell.name} showed no dashboard within 60 s`);
      await sleep(25);
    }
    await sleep(50);   // the file is written in one go; let that end
    const said = /^AGEND-READY ([0-9]+) ([0-9]+x[0-9]+@[0-9.]+)$/.exec(readFileSync(report, "utf8").trim()), startMs = Number(said?.[1]) - at;
    if (!Number.isFinite(startMs) || startMs <= 0) throw new Error(`${shell.name} reported no usable time`);
    started = processes().find(row => row.pid === child.pid)?.started ?? null;
    if (started === null) throw new Error(`${shell.name}: its own process was not found`);
    await sleep(idleSeconds * 1000);
    let sample = [], problem = null;
    for (let tries = 0; tries < 3; tries++) {        // a process that starts between the two queries has no memory reading yet
      if (ended !== null) throw new Error(`${shell.name} ended while it was idle (${ended})`);
      sample = shellProcesses(child.pid, profile, processes());
      problem = sampleProblem(child.pid, started, sample);
      if (problem === null) break;
      await sleep(1000);
    }
    if (problem !== null) throw new Error(`${shell.name}: ${problem}`);
    const kind = row => /--type=([\w-]+)/.exec(row.command ?? "")?.[1] ?? "main";
    return { startMs, page: said[2], processes: sample.length, privateMiB: mib(sample.reduce((sum, row) => sum + row.own, 0)), commitMiB: mib(sample.reduce((sum, row) => sum + row.commit, 0)),
      each: sample.map(row => ({ name: row.name, kind: kind(row), privateMiB: mib(row.own), commitMiB: mib(row.commit) })) };
  } finally {
    spawnSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    let left = [];
    for (let tries = 0; tries < 10; tries++) {
      await sleep(1000);
      left = processes().filter(row => (row.command ?? "").toLowerCase().includes(profileMark(profile)));
      if (left.length === 0) break;
    }
    // A shell that is still there would be measured with the next one's start.
    if (left.length > 0) { process.exitCode = 1; throw new Error(`${shell.name}: ${left.length} of its processes did not end`); }
  }
}

async function main() {
  const [outArg, shellsArg, runsArg = "5", idleArg = "30"] = process.argv.slice(2);
  if (process.platform !== "win32" || !outArg || !shellsArg) { console.error("usage (Windows): node measure.mjs <out> <shells.json> [runs] [idle seconds]"); process.exit(2); }
  const out = resolve(outArg), shells = JSON.parse(readFileSync(shellsArg, "utf8")), runs = Number(runsArg), idle = Number(idleArg);
  mkdirSync(out, { recursive: true });
  const scratch = mkdtempSync(join(tmpdir(), "agend-compare-")), results = Object.fromEntries(shells.map(shell => [shell.name, []]));
  let failed = null;
  try {
    // Run 0 is each shell's first start on this machine: reported by itself, not part of the median. The other runs have a
    // new profile each, but Windows has the program's files in its cache: "fresh profile, warm cache", not a cold start.
    for (let run = 0; run <= runs; run++) {
      const order = shells.map((_, index) => shells[(index + run) % shells.length]);
      for (const shell of order) {
        const result = await once(shell, join(scratch, `${shell.name}-${run}`.replace(/[^\w.-]/g, "_")), idle);
        results[shell.name].push(result);
        console.log(`${shell.name} run ${run}: start ${result.startMs} ms, ${result.privateMiB} MiB in ${result.processes} processes, page ${result.page}`);
      }
    }
  } catch (error) { failed = error.message; console.error(`FAIL ${failed}`); process.exitCode = 1; }
  const table = shells.map(shell => {
    const [first, ...rest] = results[shell.name];
    return { name: shell.name, installerMiB: shell.installer && existsSync(shell.installer) ? mib(statSync(shell.installer).size) : null, firstStartMs: first?.startMs ?? null,
      ...(rest.length ? { startMs: summary(rest.map(r => r.startMs)), privateMiB: summary(rest.map(r => r.privateMiB)), commitMiB: summary(rest.map(r => r.commitMiB)), page: [...new Set(rest.map(r => r.page))] } : {}) };
  });
  writeFileSync(join(out, "comparison.json"), JSON.stringify({ node: process.version, runs, idleSeconds: idle, failed, table, raw: results }, null, 2));
  try { rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { console.log("The scratch profiles could not be removed."); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
