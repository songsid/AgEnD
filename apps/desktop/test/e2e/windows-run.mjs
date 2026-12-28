// The desktop app on a real Windows (S-447): Start, the dashboard signed in, the app closed with AgEnD left running,
// the app opened again, Stop. Run from the repository's root, after both builds, by the GitHub Windows job only.
// It starts a scratch fleet in a folder of its own and stops it; nothing it prints holds the web token or a sign-in
// code, and what it keeps (logs, results, pictures) is searched for both before it ends.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { madeByTheMachine } from "./outside-names.mjs";
import { listed, mustHaveNoted, publish, resultTextOf, secretsIn, secretsOfPhases } from "./kept-files.mjs";
import { BROWSERS, LOOK_COMMAND, addressed, holdsSignInAddress, namesOf, readLook, stillThere } from "./sign-in-run-checks.mjs";

const desktop = resolve("apps/desktop"), cli = resolve("dist/cli.js"), port = 19391, base = `http://127.0.0.1:${port}`;
// What is uploaded. Nothing is written into it but at the very end, by `publish`, one checked file at a time: a run
// that is cut off, or a file or folder that cannot be read, uploads nothing unchecked. It starts empty.
const upload = resolve(process.env.OUT ?? "desktop-windows-check");
rmSync(upload, { recursive: true, force: true });
mkdirSync(upload, { recursive: true });
// One folder for everything the app, AgEnD and Claude Code write, assembled by the same script that prepares the test
// PC (scripts/make-test-folder.mjs): its layout, its scripts and its pinned Claude Code are what is tried here.
const scratch = mkdtempSync(join(tmpdir(), "agend-desktop-")), folder = join(scratch, "agend3-test"), priv = join(scratch, "private");
mkdirSync(priv, { recursive: true });
// Where everything this run keeps is collected first: logs, results and pictures. It is inside the scratch folder,
// outside what is uploaded.
const out = join(scratch, "kept");
mkdirSync(join(out, "logs"), { recursive: true });
const withClaude = process.env.E2E_CLAUDE !== "0";
// ── Nothing may appear outside the test folder ──
// The names directly in the person's profile, in both application-data folders and in the real temp folder are
// listed now, before anything of AgEnD or the app has run, and again after every step up to the sign-in from the
// folder (S-481). That sign-in opens the machine's own browser, which writes there as it should; from then on only
// names of ours are judged. The folders are this job's real ones, not the test folder's stand-ins for them.
const outside = { profile: process.env.USERPROFILE ?? process.env.HOME ?? "", appData: process.env.APPDATA ?? "", localAppData: process.env.LOCALAPPDATA ?? "", temp: tmpdir() };
const namesIn = dir => { try { return dir === "" ? [] : readdirSync(dir); } catch { return []; } };
const namesBefore = Object.fromEntries(Object.entries(outside).map(([where, dir]) => [where, new Set(namesIn(dir))]));
/**
 * What may appear there without being the app's doing. One thing only: this run's own scratch folder in the real
 * temp folder, which holds the test folder and is deleted at the end. Anything else is named and fails the run.
 */
const expectedOutside = (where, name) => where === "temp" && join(tmpdir(), name) === scratch;
/**
 * The names are looked at after every step, so that a new one is known by the step it first showed after. For each:
 * when the system says it was created, and the names directly inside it. (The third Windows run found a "Mozilla"
 * folder in both application-data folders and could not say what made it.)
 */
const appearedOutside = [];
const lookOutside = step => {
  for (const [where, dir] of Object.entries(outside)) for (const name of namesIn(dir)) {
    if (namesBefore[where].has(name) || expectedOutside(where, name) || appearedOutside.some(entry => entry.where === where && entry.name === name)) continue;
    let created = "";
    try { created = statSync(join(dir, name)).birthtime.toISOString(); } catch { /* gone again, or not readable */ }
    appearedOutside.push({ where, name, firstSeenAfter: step, seenAt: new Date().toISOString(), created, holds: namesIn(join(dir, name)).slice(0, 30) });
  }
};
const made = spawnSync(process.execPath, [join(desktop, "scripts", "make-test-folder.mjs"), folder, "--port", String(port), "--agent-browser", "on", ...(withClaude ? [] : ["--no-claude"])], { encoding: "utf8", timeout: 900_000 });
writeFileSync(join(out, "logs", "make-test-folder.log"), `${made.stdout ?? ""}\n${made.stderr ?? ""}`);
const madeFacts = (() => { try { return JSON.parse(String(made.stdout ?? "").trim().split(/\r?\n/).pop()); } catch { return null; } })();
const home = join(folder, "data", "agend-home"), configPath = join(folder, "desktop.json");
// The environment for everything this run starts is the folder's own, read from its settings. Without them the run
// stops here: it never goes on with the job's whole environment in their place.
let folderEnv;
try {
  folderEnv = JSON.parse(readFileSync(configPath, "utf8")).runtime.env;
  if (typeof folderEnv !== "object" || folderEnv === null) throw new Error("no environment in the settings");
} catch {
  writeFileSync(join(upload, "result.json"), JSON.stringify({ ok: false, total: 1, failed: ["the test folder was assembled, with settings that can be read"], checks: [{ name: "the test folder was assembled, with settings that can be read", ok: false, info: { exit: made.status } }] }, null, 2));
  console.log("FAIL the test folder was assembled, with settings that can be read");
  try { rmSync(scratch, { recursive: true, force: true }); } catch { /* nothing to remove */ }
  process.exit(1);
}

const electron = join(desktop, "node_modules", "electron", "dist", process.platform === "win32" ? "electron.exe" : "electron");
const testMain = join(desktop, "dist-test", "test", "e2e", "win-harness.js");
const sleep = ms => new Promise(r => setTimeout(r, ms));
const checks = [];
const check = (name, ok, info) => { checks.push({ name, ok, ...(info === undefined ? {} : { info }) }); console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && info !== undefined ? ` ${JSON.stringify(info)}` : ""}`); };
const read = file => { try { return readFileSync(file, "utf8").trim(); } catch { return ""; } };
const lock = () => { try { return JSON.parse(readFileSync(join(home, "fleet.lock"), "utf8")); } catch { return null; } };
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const health = async () => { try { const answer = await fetch(`${base}/health`, { signal: AbortSignal.timeout(4000) }); return { answering: true, ...(await answer.json()) }; } catch { return { answering: false }; } };
const filesUnder = dir => { try { return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)]); } catch { return []; } };
/**
 * S-481: every program that runs right now, or null when the list is not whole (sign-in-run-checks.mjs says what a
 * row holds and when a list counts). `needles`: the test folder under both of its spellings, joined by `|`; they go
 * in through a variable, so that this look does not name the folder in its own command line.
 */
const look = needles => {
  const asked = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", LOOK_COMMAND], { encoding: "utf8", timeout: 120_000, env: { ...process.env, E2E_NEEDLES: needles }, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  return readLook(asked.status, asked.stdout);
};
/**
 * Ends the tree of a child this run started, and says whether that worked. The short wait lets Node hear of an exit
 * that happened while a look kept it busy; a child whose exit Node has not heard of still holds its number, so the
 * number named here is that child's and nobody else's. The outcome of taskkill is read, and the child's end awaited.
 */
const endTree = async child => {
  await sleep(100);
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return true;
  const gone = new Promise(done => child.once("exit", () => done(true)));
  const killed = spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { timeout: 30_000, stdio: "ignore", windowsHide: true });
  return killed.status === 0 && await Promise.race([gone, sleep(15_000).then(() => false)]);
};
/** Set when a sign-in started from the folder opened a browser: the folder is then deleted, at the very end, with that browser still open. */
let browserFromSignIn = null;
/** Set before that sign-in: from then on a browser of the machine runs with its own profile, so only names of ours outside the folder are judged. */
let outsideClosed = false;

/** The phases of the app's test that were started, in their order: each must leave a record of its secrets. */
const phasesRun = [];
function runApp(phase) {
  phasesRun.push(phase);
  return new Promise(resolveRun => {
    const log = [];
    const child = spawn(electron, [testMain], { env: { ...folderEnv, AGEND_DESKTOP_CONFIG: configPath, E2E_PHASE: phase, E2E_OUT: out, E2E_PRIVATE: priv, E2E_SCRATCH: scratch, E2E_RUNTIME_CARD: withClaude ? "1" : "0", E2E_AGENT_BROWSER: process.env.E2E_AGENT_BROWSER ?? "1" }, stdio: ["ignore", "pipe", "pipe"], windowsHide: false });
    child.stdout.on("data", chunk => log.push(chunk));
    child.stderr.on("data", chunk => log.push(chunk));
    const limit = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, 600_000);
    child.once("error", () => { clearTimeout(limit); resolveRun({ code: null, log: Buffer.concat(log).toString("utf8") }); });
    child.once("exit", code => { clearTimeout(limit); resolveRun({ code, log: Buffer.concat(log).toString("utf8") }); });
  });
}
const result = phase => { try { return JSON.parse(readFileSync(join(out, `result-${phase}.json`), "utf8")); } catch { return { ok: false, checks: [], error: "no result file" }; } };
const take = (phase, label) => {
  const got = result(phase);
  for (const entry of got.checks) checks.push({ ...entry, name: `[${label}] ${entry.name}` });
  return got;
};

let exit = 1;
const secrets = {};
/** The dashboard's session values. Looked for in what is kept, not in what the app wrote: the app's own cookie file rightly holds them. */
const sessionSecrets = {};
/**
 * Set when every secret to look for is known (kept-files.mjs): the web token is real, and every phase that ran left a
 * record of its own that is whole and fits what that phase says it issued. Without that nothing that was kept can be
 * shown to be clean, and nothing of it is uploaded.
 */
let secretsKnown = false;
/** AgEnD's own logs and the output of the start command, copied to what is kept. Also after a failure: then above all. */
function keepLogs() {
  for (const file of filesUnder(join(home, "logs"))) { try { writeFileSync(join(out, "logs", `agend-${file.split(/[\\/]/).pop()}`), readFileSync(file)); } catch { /* a log in use */ } }
  for (const file of [...filesUnder(join(folder, "data", "app", "logs")), ...filesUnder(join(folder, "data", "appdata"))].filter(name => name.endsWith(".log"))) { try { writeFileSync(join(out, "logs", `app-${file.split(/[\\/]/).pop()}`), readFileSync(file)); } catch { /* a log in use */ } }
  try { writeFileSync(join(out, "logs", "files-in-agend-home.txt"), readdirSync(home).join("\n")); } catch { /* no folder */ }
}
try {
  check("the app and AgEnD are built", existsSync(electron) && existsSync(testMain) && existsSync(cli), { electron: existsSync(electron), testMain: existsSync(testMain), cli: existsSync(cli) });
  const headNow = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).stdout?.trim();
  check("the folder records the commit it was made from, and it is this checkout's own", madeFacts?.commit === headNow && /^[0-9a-f]{40}$/.test(String(headNow)) && read(join(folder, "commit.txt")) === headNow && !existsSync(join(folder, "credential-names.cmd")),
    { recorded: String(madeFacts?.commit).slice(0, 12), head: String(headNow).slice(0, 12) });
  check("the test folder was assembled by its script: settings, start-app.cmd and, with Claude Code, its sign-in and sign-out scripts", made.status === 0 && madeFacts !== null && existsSync(configPath)
    && existsSync(join(folder, "start-app.cmd")) && (!withClaude || (existsSync(join(folder, "sign-in-claude.cmd")) && existsSync(join(folder, "sign-out.cmd")))), { exit: made.status, facts: madeFacts });
  // The plugin's entry in the build the folder script made: every file it imports by a relative path must be there,
  // seen from where the entry itself is (a copy of the server in the plugin's folder would look for them beside itself).
  const pluginEntry = join(resolve("."), "dist", "plugin", "agend", "server.js");
  const pluginImports = [...read(pluginEntry).matchAll(/^import\s+(?:[^"']*?\sfrom\s+)?["'](\.{1,2}\/[^"']+)["']/gm)].map(found => found[1]);
  check("the plugin's entry finds every file it imports", pluginImports.length > 0 && pluginImports.every(spec => existsSync(resolve(join(pluginEntry, ".."), spec))),
    { imports: pluginImports.length, missing: pluginImports.filter(spec => !existsSync(resolve(join(pluginEntry, ".."), spec))).slice(0, 6) });
  check("the folder keeps a record of the built files it was made with", existsSync(join(folder, "build-record.json")) && existsSync(join(folder, "tools", "build-record.mjs")) && existsSync(join(folder, "tools", "verify-build.mjs")));
  lookOutside("the folder script (build, Claude Code unpacked)");
  if (withClaude) {
    // No account anywhere near this job: the pinned Claude Code is installed in the folder, its real program is
    // there, and asked for its status it says that nobody is signed in. Only that one word is printed.
    check("Claude Code, pinned, is installed inside the folder with its platform's own program", madeFacts?.claudeProgramFound === true, madeFacts);
    const claudeExe = filesUnder(join(folder, "data", "appdata", "npm")).filter(file => /[\\/]claude(\.exe)?$/.test(file)).find(file => { try { return statSync(file).size > 10 * 1024 * 1024; } catch { return false; } });
    const status = claudeExe ? spawnSync(process.execPath, [join(folder, "tools", "claude-session.mjs"), "status", claudeExe, join(folder, "data")], { encoding: "utf8", env: folderEnv, timeout: 60_000 }) : null;
    check("asked for its sign-in status, it says in one line that nobody is signed in", status !== null && status.status === 1 && String(status.stdout).includes("Not signed in.") && String(status.stdout).includes("尚未登入。"), { exit: status?.status, said: String(status?.stdout ?? "").trim().slice(0, 80) });
  }
  lookOutside("Claude Code asked for its status");

  // ── 1. Start, the dashboard signed in, and the window closed with the fleet running ──
  const first = await runApp("start");
  lookOutside("the app's first run (first page, Start, dashboard, Runtime card, window closed)");
  writeFileSync(join(out, "logs", "app-start.log"), first.log);
  const started = take("start", "start");
  check("first run of the app: every check passed and the app quit by itself", started.ok === true && first.code === 0, { exit: first.code, error: started.error, failed: started.checks.filter(entry => !entry.ok).map(entry => entry.name) });
  await sleep(3000);
  const owner = lock(), after = await health();
  check("AgEnD keeps running after the app was closed: the same process holds its lock and it still answers", owner !== null && alive(owner.pid) && after.answering && after.startupComplete === true, { lock: owner !== null, answering: after.answering });
  const fleetPid = owner?.pid ?? 0;

  // ── 1b. An agent's browser is on and the app is ended hard, as a crash or the Task Manager would end it ──
  if ((process.env.E2E_AGENT_BROWSER ?? "1") === "1") {
    const killNote = join(priv, "kill-me.json");
    const pending = runApp("kill");
    let note = null;
    for (let i = 0; i < 300 && note === null; i += 1) { await sleep(1000); try { note = JSON.parse(readFileSync(killNote, "utf8")); } catch { /* not yet */ } }
    // The processes whose command line names this agent's profile: its browser and that browser's helpers.
    // Whatever the program is called. On Windows the command lines come from the system's own list of processes.
    const browsersOf = profile => {
      if (process.platform !== "win32") return readdirSync("/proc").filter(entry => /^[0-9]+$/.test(entry)).filter(entry => { try { return readFileSync(`/proc/${entry}/cmdline`, "latin1").includes(profile); } catch { return false; } });
      const asked = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { $_.CommandLine }"], { encoding: "utf8", timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
      if (asked.status !== 0) throw new Error("the list of processes could not be read");
      return String(asked.stdout ?? "").split(/\r?\n/).filter(line => line.toLowerCase().includes(profile.toLowerCase()));
    };
    if (note === null) check("the app turned an agent's browser on and waited to be ended", false, "it never said that it was ready");
    else {
      const whileOn = browsersOf(note.profile).length;
      // Hard: no chance to clean up. On Windows the helper process is ended without a word as well.
      if (process.platform === "win32") spawnSync("taskkill", ["/F", "/PID", String(note.pid)], { timeout: 30_000, stdio: "ignore" });
      else { try { process.kill(note.pid, "SIGKILL"); } catch { /* gone */ } }
      let left = whileOn;
      for (let i = 0; i < 30 && left > 0; i += 1) { await sleep(1000); left = browsersOf(note.profile).length; }
      check("with a browser on, the app was ended hard: within 30 seconds no browser with that agent's profile is left", whileOn > 0 && left === 0, { whileOn, left });
      const stillUp = await health();
      check("ending the app hard leaves AgEnD running", stillUp.answering && stillUp.startupComplete === true, { answering: stillUp.answering });
      console.log(`info: the config file of the ended app is ${existsSync(note.config) ? "still there, with a secret that opens nothing any more; the next start must delete it" : "gone"}`);
    }
    const ended = await pending;
    writeFileSync(join(out, "logs", "app-kill.log"), ended.log);
    lookOutside("an agent's browser on, and the app ended hard");
  }

  // ── 2. A new app finds it, opens the dashboard without a new code, and stops it ──
  const second = await runApp("reopen");
  writeFileSync(join(out, "logs", "app-reopen.log"), second.log);
  const reopened = take("reopen", "reopen");
  check("second run of the app: every check passed and the app quit by itself", reopened.ok === true && second.code === 0, { exit: second.code, error: reopened.error, failed: reopened.checks.filter(entry => !entry.ok).map(entry => entry.name) });
  await sleep(2000);
  check("after Stop: nothing answers on the fleet's address, its process is gone, and its lock is released", !(await health()).answering && fleetPid > 1 && !alive(fleetPid) && lock() === null, { answering: (await health()).answering, lock: lock() !== null });

  lookOutside("the app's second run (found the fleet, the agent's browser on and off, Stop)");
  // ── The scripts a person will double-click: tried here once, as far as that needs no account ──
  if (process.platform === "win32" && process.env.GITHUB_ACTIONS === "true") {
    const cmd = process.env.ComSpec ?? "cmd.exe";
    if (withClaude) {
      // sign-out.cmd: it signs out (nobody is signed in), shows the status and whether a sign-in is left in the
      // folder (by the presence of one file), and ends with the step that is the person's own. Windows' credential
      // store is not looked at by anything here. Its `pause` gets no keyboard and goes on.
      const signOut = spawnSync(cmd, ["/d", "/c", join(folder, "sign-out.cmd")], { encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "pipe"] });
      lookOutside("sign-out.cmd");
      const said = String(signOut.stdout ?? "");
      writeFileSync(join(out, "logs", "sign-out-cmd.log"), `${said}\n${signOut.stderr ?? ""}`);
      check("sign-out.cmd runs to its end without an account: nobody is signed in, no sign-in is left in the folder, and its last step is the browser",
        signOut.status === 0 && said.includes("Not signed in.") && said.includes("No sign-in is left in the test folder.") && said.includes("Done. You can close this window. We delete the test folder.")
          && said.includes("Last step: in the browser you used to sign in, sign out of claude.ai.") && said.includes("If it was a private window, just close it.")
          && said.includes("尚未登入。") && said.includes("測試資料夾裡已沒有登入資料。") && said.includes("完成了，可以關閉這個視窗。測試資料夾由我們刪除。") && said.includes("最後一步：請到剛才登入時使用的瀏覽器，登出 claude.ai。")
          && !/cmdkey|credential store|認證管理員/i.test(said), { exit: signOut.status, lines: said.split(/\r?\n/).filter(Boolean).slice(0, 12) });
    }
    // start-app.cmd: it sets the folder's environment and starts the real app (not the test main). That the app's
    // own program is running is all that is asked of it here; then it is ended. The fleet is stopped and stays so.
    const running = () => { const list = spawnSync("tasklist", ["/FI", "IMAGENAME eq electron.exe", "/FO", "CSV", "/NH"], { encoding: "utf8", timeout: 20_000 }); return String(list.stdout ?? "").toLowerCase().split("electron.exe").length - 1; };
    const before = running();
    const started = spawnSync(cmd, ["/d", "/c", join(folder, "start-app.cmd")], { encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] });
    let seen = 0;
    for (let i = 0; i < 30 && seen === 0; i += 1) { await sleep(1000); seen = running(); }
    await sleep(5000);
    const fleetAfter = await health();
    spawnSync("taskkill", ["/F", "/T", "/IM", "electron.exe"], { timeout: 30_000, stdio: "ignore" });
    await sleep(2000);
    lookOutside("start-app.cmd (the real app, then ended)");
    check("start-app.cmd starts the app's own program from the folder, and starts no fleet by itself", before === 0 && started.status === 0 && seen > 0 && !fleetAfter.answering, { before, exit: started.status, processes: seen, fleetAnswering: fleetAfter.answering });
    check("the app that start-app.cmd started was ended again", running() === 0, { left: running() });
    // The checkout is built again after the folder was made (here: one file more in the app's build). The folder
    // would now run something other than its commit.txt says, so start-app.cmd must refuse and start nothing.
    const addedLater = join(desktop, "dist", "added-after-the-folder-was-made.txt");
    writeFileSync(addedLater, "not part of the build this folder was made with\n");
    const refusedStart = spawnSync(cmd, ["/d", "/c", join(folder, "start-app.cmd")], { encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] });
    await sleep(4000);
    const startedAnyway = running();
    rmSync(addedLater, { force: true });
    if (startedAnyway > 0) { spawnSync("taskkill", ["/F", "/T", "/IM", "electron.exe"], { timeout: 30_000, stdio: "ignore" }); await sleep(2000); }
    check("start-app.cmd starts nothing when the built files changed after the folder was made, and says why", refusedStart.status === 1 && startedAnyway === 0 && /built again after the folder was made/.test(`${refusedStart.stdout ?? ""}${refusedStart.stderr ?? ""}`),
      { exit: refusedStart.status, processes: startedAnyway });
    const acceptedAgain = spawnSync(process.execPath, [join(folder, "tools", "verify-build.mjs"), join(folder, "build-record.json")], { encoding: "utf8", timeout: 120_000 });
    check("and with that file gone again the folder's record fits its build once more", acceptedAgain.status === 0, { exit: acceptedAgain.status });

    // ── S-481: a sign-in from the folder opens the machine's browser with the machine's own folders ──
    // No account and nobody at the keyboard: the sign-in is started, a browser comes, and what was started is ended.
    // Nothing a child writes is read here (Claude Code prints its sign-in address): its output goes to a console
    // nobody sees, or to pipes that are emptied without a look.
    if (withClaude) {
      const tool = await import(pathToFileURL(join(folder, "tools", "sign-in-browser.mjs")).href);
      const opener = join(folder, "tools", "open-sign-in.cmd"), text = name => readFileSync(join(folder, name), "utf8");
      const claudeProgram = filesUnder(join(folder, "data", "appdata", "npm")).filter(file => /[\\/]claude(\.exe)?$/.test(file)).find(file => { try { return statSync(file).size > 10 * 1024 * 1024; } catch { return false; } });
      const envCmd = text("env.cmd"), setNames = [...envCmd.matchAll(/^(?:if not defined \S+ )?set "([^=]+)=/gm)].map(found => found[1]);
      check("env.cmd keeps the person's own four folders before it changes them, one line each and only once, and every name it sets is one the browser's start knows",
        tool.RESTORED.every(name => envCmd.includes(`if not defined ${tool.keptAs(name)} set "${tool.keptAs(name)}=%${name}%"\r\n`) && envCmd.indexOf(`set "${tool.keptAs(name)}=`) < envCmd.indexOf(`\r\nset "${name}=`))
          && setNames.length > 12 && tool.unclassified(setNames).length === 0, { names: setNames.length, unknown: tool.unclassified(setNames) });
      check("BROWSER is set by the sign-in script only, inside setlocal, and the opener's command file is its two fixed lines", text("sign-in-claude.cmd").startsWith(`@echo off\r\nsetlocal DisableDelayedExpansion\r\ncall "%~dp0env.cmd"\r\nset "BROWSER=${opener}"\r\n`)
        && ["env.cmd", "start-app.cmd", "sign-out.cmd"].every(name => !/set "BROWSER=/i.test(text(name))) && text(join("tools", "open-sign-in.cmd")) === '@echo off\r\n"%~dp0..\\node\\node.exe" "%~dp0open-sign-in.mjs" %*\r\n');
      // The script's own first lines, without its sign-in and its pause, called from a prompt that has a BROWSER of
      // its own: afterwards that prompt has its BROWSER and its APPDATA as before, and none of the kept names.
      const scopeProbe = join(folder, "sign-in-scope-probe.cmd"), scopeDriver = join(scratch, "scope.cmd"), scopeSaid = join(scratch, "scope.txt");
      writeFileSync(scopeProbe, text("sign-in-claude.cmd").split("\r\n").filter(line => !line.includes("claude-session.mjs") && line !== "pause").join("\r\n"));
      writeFileSync(scopeDriver, ["@echo off", 'set "BROWSER=the-persons-own"', `call "${scopeProbe}"`, `> "${scopeSaid}" echo %BROWSER%`, `if defined ${tool.keptAs("APPDATA")} >> "${scopeSaid}" echo a kept name is left`, `if not "%APPDATA%"=="${process.env.APPDATA}" >> "${scopeSaid}" echo APPDATA is changed`, ""].join("\r\n"));
      spawnSync(cmd, ["/d", "/c", scopeDriver], { timeout: 60_000, stdio: "ignore", windowsHide: true });
      rmSync(scopeProbe, { force: true });
      check("called from a command prompt that is already open, the sign-in script leaves that prompt's own variables as they were, a BROWSER of the person's included", read(scopeSaid) === "the-persons-own", { said: read(scopeSaid).split(/\r?\n/).length });

      // The opener, started the way Claude Code starts a .cmd (through cmd, the address in quotation marks), with
      // what must be refused. Made-up addresses that lead nowhere. It must end with 3 and say nothing at all.
      const own = Object.fromEntries(tool.RESTORED.map(name => [tool.keptAs(name), process.env[name] ?? ""]));
      const asClaudeCode = { ...folderEnv, AGEND_DESKTOP_CONFIG: configPath, BROWSER: opener, ...own };
      const throughCmd = (address, env) => { const ran = spawnSync(cmd, ["/d", "/s", "/c", `""${opener}" "${address}""`], { env, cwd: folder, encoding: "utf8", timeout: 60_000, windowsVerbatimArguments: true, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }); return { exit: ran.status, silent: `${ran.stdout ?? ""}${ran.stderr ?? ""}` === "" }; };
      const madeUp = "https://claude.com/cai/oauth/authorize?code=true&client_id=made-up&state=made-up";
      // The folder under both of its spellings (GitHub's machine names its temp folder by a short name), and a
      // junction outside the folder that leads into it.
      const really = (() => { try { return realpathSync.native(folder); } catch { return folder; } })(), needles = [...new Set([folder, really])].join("|");
      const junction = join(scratch, "leads-into-the-folder");
      symlinkSync(join(folder, "data", "localappdata"), junction, "junction");
      const beforeRefusals = addressed(look(needles));
      const refusals = {
        "another host": throughCmd("https://example.invalid/cai/oauth/authorize?code=true&state=made-up", asClaudeCode),
        "http": throughCmd("http://claude.com/cai/oauth/authorize?code=true&state=made-up", asClaudeCode),
        "the person's own folders were not kept": throughCmd(madeUp, { ...folderEnv, AGEND_DESKTOP_CONFIG: configPath, BROWSER: opener }),
        "a kept folder that is the test folder's own": throughCmd(madeUp, { ...asClaudeCode, [tool.keptAs("LOCALAPPDATA")]: join(folder, "data", "localappdata") }),
        "a kept folder that is the test folder's own, under its other spelling": throughCmd(madeUp, { ...asClaudeCode, [tool.keptAs("TEMP")]: join(really, "data", "temp") }),
        "a kept folder that is a junction into the test folder": throughCmd(madeUp, { ...asClaudeCode, [tool.keptAs("LOCALAPPDATA")]: junction }),
        "a kept folder with no drive": throughCmd(madeUp, { ...asClaudeCode, [tool.keptAs("APPDATA")]: String(process.env.APPDATA ?? "").replace(/^[A-Za-z]:/, "") }),
      };
      try { rmdirSync(junction); } catch { /* the scratch folder is deleted at the end */ }
      await sleep(3000);
      const afterRefusals = addressed(look(needles));
      check("the opener refuses what is not Claude's sign-in address, and any address when a kept folder is missing, the folder's own, a junction into it, or without a drive: exit 3 and not a word. A look before and one after find no browser that holds one of the made-up addresses (a hand-over to a browser that was already open is not looked for)",
        Object.values(refusals).every(one => one.exit === 3 && one.silent) && beforeRefusals !== null && beforeRefusals.length === 0 && afterRefusals !== null && afterRefusals.length === 0, { refusals, twoSpellings: really !== folder, before: namesOf(beforeRefusals), after: namesOf(afterRefusals) });

      // What does Claude Code do when the program in BROWSER ends with an error? If it then opened a browser its
      // own way, every refusal above would bring the browser back into the folder. Measured with a stand-in that
      // only notes that it was called and ends with 3. Pipes here, not a console; they are emptied and never read.
      const standIn = join(scratch, "ends-with-an-error.cmd"), standInCalled = join(scratch, "ends-with-an-error.called");
      writeFileSync(standIn, `@echo off\r\necho called> "${standInCalled}"\r\nexit /b 3\r\n`);
      let ownWay = null, standInEnded = false;
      if (claudeProgram) {
        const asked = spawn(claudeProgram, ["auth", "login", "--claudeai"], { env: { ...asClaudeCode, BROWSER: standIn }, cwd: folder, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
        try {
          asked.on("error", () => { /* the check below says what came */ });
          for (const stream of [asked.stdout, asked.stderr]) { stream?.on("error", () => { /* the same */ }); stream?.resume(); }
          for (let i = 0; i < 40 && !existsSync(standInCalled); i += 1) await sleep(1000);
          await sleep(8000);
          ownWay = addressed(look(needles));
        } finally { standInEnded = await endTree(asked); }
      }
      check("when the program in BROWSER ends with an error, Claude Code opens no browser its own way, so the opener's refusal may end with an error: 8 seconds after the stand-in was called, a look finds no browser that holds a Claude address (Claude Code started with pipes here)",
        existsSync(standInCalled) && ownWay !== null && ownWay.length === 0 && standInEnded, { standInCalled: existsSync(standInCalled), browsers: namesOf(ownWay), ended: standInEnded });

      if (ownWay === null || ownWay.length > 0) console.log("info: the sign-in from the folder was not tried after that: whether a browser already runs with the folder's own environment is not known, or one does, and nothing after it could be told apart");
      else {
        // A console of its own for the script, so that Claude Code has a terminal as on a person's PC. `start` opens
        // a new console for what it starts, and that program's input and output are then the console's own handles,
        // which it may read and write (Microsoft, "Console Handles"). `/wait` keeps this run's own cmd alive above
        // it: one tree, ended as one. What is printed goes to that console's window and nowhere else.
        // Why not a redirection: the first Windows run handed a console on with `<CONIN$ >CONOUT$`, and the probe
        // found a terminal for its input and none for its output. Documented: GetConsoleMode needs a handle that
        // may be read. A READING, not documented and not measured: that cmd opens the target of `>` for writing
        // only, and that a program takes a handle for a terminal only when it can ask its mode.
        const probe = join(scratch, "console-probe.mjs"), probed = join(scratch, "console-probe.json");
        writeFileSync(probe, 'import { writeFileSync } from "node:fs";\nwriteFileSync(process.argv[2], JSON.stringify({ input: process.stdin.isTTY === true, output: process.stdout.isTTY === true }));\n');
        const inConsole = line => ["/d", "/s", "/c", `"start "" /wait /min ${line}"`];
        spawnSync(cmd, inConsole(`"${process.execPath}" "${probe}" "${probed}"`), { timeout: 60_000, windowsVerbatimArguments: true, windowsHide: true, stdio: "ignore" });
        // What the program had for its input and its output is a fact of this run: recorded, and not judged. Only
        // this is checked: the probe answered, and its answer can be read. That also shows that the console came up.
        let terminal = null;
        try { const answer = JSON.parse(readFileSync(probed, "utf8")); if (typeof answer?.input === "boolean" && typeof answer?.output === "boolean") terminal = { inputIsATerminal: answer.input, outputIsATerminal: answer.output }; } catch { /* no answer: the check says so */ }
        check("the probe of the console this run makes answered, and its answer can be read", terminal !== null, terminal);
        console.log(`info: a program started in that console has a terminal for its input: ${terminal === null ? "not known" : terminal.inputIsATerminal ? "yes" : "no"}; for its output: ${terminal === null ? "not known" : terminal.outputIsATerminal ? "yes" : "no"}`);

        lookOutside("everything before the sign-in from the folder");
        outsideClosed = true;
        const outsideAtSignIn = Object.fromEntries(Object.entries(outside).map(([where, dir]) => [where, new Set(namesIn(dir))]));
        const filesBefore = new Set(filesUnder(join(folder, "data"))), startedAt = Date.now();
        // Started INSIDE the folder, as a double-click starts it: everything below it has the folder as its working folder.
        const attempt = async file => {
          const child = spawn(cmd, inConsole(`"${cmd}" /d /c "${file}"`), { env: process.env, cwd: folder, windowsVerbatimArguments: true, windowsHide: true, stdio: "ignore" });
          child.on("error", () => { /* reported by the check */ });
          for (let i = 0; i < 15 && child.exitCode === null; i += 1) { await sleep(3000); const now = addressed(look(needles)); if (now === null || now.length > 0) return { child, came: now }; }
          return { child, came: [] };
        };
        // First the folder's own script. It runs `claude auth login` with no method named. Should Claude Code wait
        // for a key there, nobody presses one, and the same steps are tried with the method named.
        let by = "the folder's own sign-in-claude.cmd", tried = await attempt(join(folder, "sign-in-claude.cmd"));
        try {
          if (tried.came !== null && tried.came.length === 0 && claudeProgram && await endTree(tried.child)) {
            const withMethod = join(scratch, "sign-in-with-the-method.cmd");
            writeFileSync(withMethod, ["@echo off", "setlocal DisableDelayedExpansion", `call "${join(folder, "env.cmd")}"`, `set "BROWSER=${opener}"`, `"${claudeProgram}" auth login --claudeai`, ""].join("\r\n"));
            by = "the script's own steps with the sign-in method named (--claudeai), because its own start opened no browser while nobody pressed a key";
            tried = await attempt(withMethod);
          }
          console.log(`info: the sign-in was started by ${by}`);
          check("a sign-in started inside the folder opens the machine's browser through the folder's opener: a browser runs that holds a Claude address", tried.came !== null && tried.came.length > 0, { by, browsers: namesOf(tried.came), terminal: terminal ?? "not known" });
          if (tried.came !== null && tried.came.length > 0) {
            // Where each browser keeps its data when it is the machine's own: looked at by the time it was last written.
            const homes = { "msedge.exe": join(outside.localAppData, "Microsoft", "Edge", "User Data"), "chrome.exe": join(outside.localAppData, "Google", "Chrome", "User Data"), "brave.exe": join(outside.localAppData, "BraveSoftware"), "firefox.exe": join(outside.appData, "Mozilla", "Firefox") };
            const written = dir => [dir, join(dir, "Local State"), join(dir, "Default"), join(dir, "profiles.ini")].some(path => { try { return statSync(path).mtimeMs >= startedAt - 2000; } catch { return false; } });
            const kinds = [...new Set(tried.came.map(row => row.name))];
            for (let i = 0; i < 10 && !kinds.every(name => written(homes[name])); i += 1) await sleep(2000);
            const now = look(needles), ofBrowsers = now === null ? null : now.filter(row => BROWSERS.includes(row.name));
            const newInFolder = filesUnder(join(folder, "data")).filter(file => !filesBefore.has(file)).map(file => file.slice(folder.length + 1)), traces = tool.browserTraces(newInFolder);
            check("that browser keeps its data in the machine's own profile", kinds.every(name => written(homes[name])), { browsers: kinds });
            check("nothing of a browser is new in the folder, and no browser's command line names the folder under either of its spellings", ofBrowsers !== null && ofBrowsers.every(row => row.flags !== "u" && !row.flags.includes("n")) && traces.length === 0
              && tool.browserTraces([join("data", "localappdata", "Microsoft", "Edge", "User Data", "made-up")]).length === 1, { listOfProgramsWhole: now !== null, newFilesInTheFolder: newInFolder.length, ofABrowser: traces.slice(0, 5) });
            // The browser that is followed to the folder's end: the one that held the address then and still does now.
            const stayed = stillThere(tried.came, now) ?? [];
            if (stayed.length > 0) browserFromSignIn = { rows: stayed, needles };
          }
        } finally {
          // The tree of the cmd this run started. The browser is left: nothing proves it to be this run's, and the machine is thrown away.
          check("what this run started for the sign-in was ended again", await endTree(tried.child));
          await sleep(3000);
        }
        const ours = Object.entries(outside).flatMap(([where, dir]) => namesIn(dir).filter(name => !outsideAtSignIn[where].has(name) && /agend|claude|anthropic/i.test(name)).map(name => `${where}: ${name}`));
        check("during the sign-in from the folder nothing of ours appeared outside it: no new name with agend, claude or anthropic in the profile, either application-data folder or the real temp folder", ours.length === 0, ours.slice(0, 10));
      }
    }
  } else {
    console.log("info: start-app.cmd and sign-out.cmd were not executed: only the GitHub Windows job does that (it ends every electron.exe afterwards)");
  }
  // S-483: the notice about a new web sign-in takes its name from the same label as this line of AgEnD's log.
  const signedInAs = [...(read(join(home, "daemon.log")) ?? "").matchAll(/INFO: Web sign-in\r?\n(?: {4}.*\r?\n)*? {4}label: "([^"]*)"/g)].map(found => found[1]);
  check("AgEnD names the app's sign-in after the desktop app, not after a browser", signedInAs.length > 0 && signedInAs.every(name => name === "AgEnD Desktop on Windows"), { signedInAs });
  check("the pictures were taken", ["w0-first-page-app.png", "w0-wsl-chosen-app.png", "w1-stopped-app.png", "w2-running-app.png", "w2-running-dashboard.png", "w3-reopened-dashboard.png", "w4-stopped-app.png", ...(withClaude ? ["w5-runtime-card-dashboard.png"] : []), ...((process.env.E2E_AGENT_BROWSER ?? "1") === "1" ? ["w6-agent-browser-on-app.png"] : [])].every(name => existsSync(join(out, name))), readdirSync(out).filter(name => name.endsWith(".png")));
  exit = checks.every(entry => entry.ok) ? 0 : 1;
} catch (err) {
  check("the run reached its end", false, String(err?.message ?? err).slice(0, 300));
} finally {
  // ── Nothing kept holds the token or a code. Here, so that it is done whatever happened above, and after the logs
  // were copied: what has a hit is deleted before anything can be uploaded. ──
  try {
    try { keepLogs(); } catch { /* nothing to keep */ }
    const token = read(join(home, "web.token"));
    if (token.length >= 16) secrets["the web token"] = token;
    // Each phase's own record of the secrets it made or saw (win-harness.ts writes it when the phase begins, and
    // again at once for each one), held against what that phase must have noted (kept-files.mjs, one table).
    const phases = secretsOfPhases(phasesRun, phase => readFileSync(join(priv, `secrets-${phase}.json`), "utf8"), result, existsSync(join(priv, "kill-me.json")), mustHaveNoted((process.env.E2E_AGENT_BROWSER ?? "1") === "1"));
    Object.assign(secrets, phases.secrets);
    Object.assign(sessionSecrets, phases.sessions);
    secretsKnown = /^[0-9a-f]{48}$/.test(token) && phases.codes >= 1 && phases.known;
    check("the secrets to look for are all known: the web token, and for every phase that ran a record of its own that holds what that phase must have noted", secretsKnown, { token: token.length, codes: phases.codes, phases: phases.phases });
    const hits = [];
    // Everything the app itself wrote. (What is kept is searched at the very end, file by file, as it is copied to
    // what is uploaded.) The fleet's own folder is not searched: its web.token file is the token, and its database
    // may rightly hold what belongs to it.
    for (const file of [...filesUnder(join(folder, "data", "appdata")), ...filesUnder(join(folder, "data", "localappdata")), ...filesUnder(join(folder, "data", "temp"))]) {
      let bytes;
      try { bytes = readFileSync(file); } catch { continue; }
      const labels = secretsIn(bytes, secrets);
      if (labels.length > 0) hits.push({ file: file.replace(scratch, "<scratch>"), labels });
    }
    // The app's own data folder, now that it is inside the test folder: looked at for the first time in this run, so
    // what is found is recorded and named, and does not fail the run yet. (Chromium keeps a session's files there.)
    const inAppData = [];
    for (const file of filesUnder(join(folder, "data", "app"))) {
      let bytes;
      try { bytes = readFileSync(file); } catch { continue; }
      const labels = secretsIn(bytes, secrets);
      if (labels.length > 0) inAppData.push({ file: file.replace(scratch, "<scratch>"), labels });
    }
    console.log(`info: the app's own data folder: ${inAppData.length} file(s) hold a secret${inAppData.length > 0 ? `: ${JSON.stringify(inAppData.slice(0, 10))}` : ""}`);
    check("the search for a sign-in address finds a made-up one as UTF-8 and as UTF-16, and a value of one, and not the fleet's own address", holdsSignInAddress(Buffer.from("see https" + "://claude.com/cai/oauth/authorize?x", "utf8")) && holdsSignInAddress(Buffer.from("see https" + "://claude.ai/oauth", "utf16le"))
      && holdsSignInAddress(Buffer.from("x&state" + "=made-up-made-up", "utf8")) && holdsSignInAddress(Buffer.from("https" + "://claude.ai/s/made-up_made-up-0123", "utf8")) && holdsSignInAddress(Buffer.from("next=https%3a%2f%2f" + "claude.com%2Fx", "utf8"))
      && !holdsSignInAddress(Buffer.from(`${base}/ui exit code=0 state=connected-and-running https://claude.com/claude-code`, "utf8")));
    check("no token and no sign-in code is in anything the app wrote", hits.length === 0, hits.slice(0, 5));
    if (hits.length > 0) exit = 1;
  } catch (err) {
    // The search itself failed: the secrets to look for are not known, so nothing that was kept is uploaded.
    secretsKnown = false;
    check("the search for secrets in what the app wrote could be done", false, "the search failed, so nothing that was kept is uploaded but the result");
    exit = 1;
  }
  // ── Nothing new outside the test folder ──
  try {
    if (!outsideClosed) lookOutside("the end of the run");
    // What the machine itself made, shown by this same run (outside-names.mjs: one narrow case), is known. All else fails.
    let taskLines = [];
    if (appearedOutside.length > 0 && process.platform === "win32") {
      const listed = spawnSync("schtasks", ["/query", "/v", "/fo", "csv"], { encoding: "utf8", timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
      taskLines = String(listed.stdout ?? "").split(/\r?\n/);
    }
    const judged = appearedOutside.map(entry => ({ ...entry, madeByTheMachine: madeByTheMachine(entry, taskLines) }));
    const notKnown = judged.filter(entry => entry.madeByTheMachine === null);
    check(`nothing new appeared outside the test folder that is not the machine's own doing: not in the profile folder, not in either application-data folder, not in the real temp folder${outsideClosed ? " (through the step before the sign-in from the folder; after it the machine's own browser writes there)" : ""}`, notKnown.length === 0, notKnown.slice(0, 20));
    if (judged.length > notKnown.length) console.log(`info: put down to the machine itself, by a task of its own that ran when the folder was made: ${JSON.stringify(judged.filter(entry => entry.madeByTheMachine !== null).map(entry => ({ where: entry.where, name: entry.name, created: entry.created, task: entry.madeByTheMachine })))}`);
    if (appearedOutside.length > 0 && process.platform === "win32") {
      // To find what made it: the scheduled tasks and running programs that name the same thing. Read only.
      const words = [...new Set(appearedOutside.map(entry => entry.name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ")[0]).filter(word => word.length >= 4))];
      if (words.includes("mozilla")) words.push("firefox");
      const about = text => words.some(word => text.toLowerCase().includes(word));
      const tasks = { stdout: taskLines.join("\n") };
      const programs = spawnSync("tasklist", ["/v", "/fo", "csv"], { encoding: "utf8", timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
      // These lines repeat what the machine says about other programs (command lines among it), so they pass the
      // same search as every kept file before they are printed: a secret found in one is cut out, and the run fails.
      const info = text => {
        const held = Object.entries(secrets).filter(([, secret]) => text.includes(secret)).map(([label]) => label);
        console.log(`info: ${held.reduce((clean, label) => clean.replaceAll(secrets[label], "[removed]"), text)}`);
        if (held.length > 0) check("a line about what appeared outside the folder held no secret", false, { held });
      };
      info(`what appeared outside the test folder: ${JSON.stringify(appearedOutside)}`);
      info(`scheduled tasks that name ${JSON.stringify(words)}: ${JSON.stringify(String(tasks.stdout ?? "").split(/\r?\n/).filter(about).map(line => line.slice(0, 700)).slice(0, 12))}`);
      info(`running programs that name them: ${JSON.stringify(String(programs.stdout ?? "").split(/\r?\n/).filter(about).map(line => line.slice(0, 300)).slice(0, 12))}`);
    }
  } catch (err) {
    check("the folders outside the test folder could be listed", false, String(err?.message ?? err).slice(0, 200));
  }
  if (!checks.every(entry => entry.ok)) exit = 1;
  // Whatever happened: no scratch fleet is left behind.
  if ((await health()).answering || lock() !== null) spawnSync(process.execPath, [cli, "fleet", "stop", "--yes"], { env: folderEnv, timeout: 60_000, stdio: "ignore" });
  await sleep(1500);
  const left = lock();
  if (left !== null && alive(left.pid)) { try { process.kill(left.pid); } catch { /* gone */ } }
  // S-481: the thing that went wrong on a person's PC. The browser that the sign-in opened is still open, and the
  // whole test folder is deleted now. Everything above that needed the folder is done. "Still open" is that one
  // browser, by its number and the time it was made, and not any browser of the same name.
  if (browserFromSignIn !== null) {
    let deleted = false;
    for (let i = 0; i < 8 && !deleted; i += 1) {
      try { rmSync(folder, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 }); } catch { /* something still holds a file: tried again, and reported */ }
      deleted = !existsSync(folder);
      if (!deleted) await sleep(1500);
    }
    const stillOpen = stillThere(browserFromSignIn.rows, look(browserFromSignIn.needles));
    check("the test folder can be deleted while the browser that the sign-in opened is still open: the same process, by its number and the time it was made", deleted && stillOpen !== null && stillOpen.length > 0, { deleted, theSameBrowserStillOpen: stillOpen === null ? "not known" : stillOpen.length, followed: browserFromSignIn.rows.length });
  } else if (outsideClosed) check("the test folder can be deleted while the browser that the sign-in opened is still open: the same process, by its number and the time it was made", false, "no browser from the sign-in could be followed");
  if (!checks.every(entry => entry.ok)) exit = 1;
  // ── Only checked files reach the upload folder. Here, after everything else, so that every kept file is there. ──
  const published = secretsKnown ? publish(out, upload, { ...secrets, ...sessionSecrets }) : { hits: [{ file: "<kept>", labels: ["the secrets to look for are not known, so nothing that was kept is uploaded"] }], copied: 0 };
  let inUpload = -1;
  try { inUpload = listed(upload).length; } catch { /* reported as -1 */ }
  check("only checked files are uploaded: every log, result and picture that was kept could be read, holds no token, no sign-in code and no sign-in address, and the upload folder holds these files and no other", published.hits.length === 0 && published.copied > 0 && inUpload === published.copied, { copied: published.copied, inTheUploadFolder: inUpload, notUploaded: published.hits.slice(0, 5) });
  if (!checks.every(entry => entry.ok)) exit = 1;
  const failed = checks.filter(entry => !entry.ok).map(entry => entry.name);
  // The result repeats the checks from memory, so it is searched like any kept file before it is written: a secret
  // found in it is cut out, and the run has failed.
  let resultText = resultTextOf(secretsKnown, exit, checks, failed);
  if (holdsSignInAddress(Buffer.from(resultText, "utf8"))) { resultText = JSON.stringify({ ok: false, total: checks.length, failed: ["the result itself held a sign-in address or a value of one; its details were left out"], checks: checks.map(entry => ({ name: entry.name, ok: entry.ok })) }, null, 2); exit = 1; console.log("FAIL the result itself held a sign-in address or a value of one; its details were left out"); }
  const leaked = Object.entries({ ...secrets, ...sessionSecrets }).filter(([, secret]) => resultText.includes(secret)).map(([label]) => label);
  if (leaked.length > 0) {
    for (const [, secret] of Object.entries({ ...secrets, ...sessionSecrets })) resultText = resultText.replaceAll(secret, "[removed]");
    resultText = resultText.replace('"ok": true', '"ok": false');
    exit = 1;
    console.log(`FAIL the result itself held ${leaked.join(", ")}; it was cut out`);
  }
  // The result was searched above, as text; it is the one file written to the upload folder directly.
  writeFileSync(join(upload, "result.json"), resultText);
  console.log(exit === 0 ? `${checks.length} of ${checks.length} checks passed` : `${checks.length - failed.length} of ${checks.length} checks passed; FAILED: ${failed.join(" | ")}`);
  try { rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a file still in use */ }
}
process.exit(exit);
