// The desktop app on a real Windows (S-447): Start, the dashboard signed in, the app closed with AgEnD left running,
// the app opened again, Stop. Run from the repository's root, after both builds, by the GitHub Windows job only.
// It starts a scratch fleet in a folder of its own and stops it; nothing it prints holds the web token or a sign-in
// code, and what it keeps (logs, results, pictures) is searched for both before it ends.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { madeByTheMachine } from "./outside-names.mjs";

const desktop = resolve("apps/desktop"), cli = resolve("dist/cli.js"), port = 19391, base = `http://127.0.0.1:${port}`;
const out = resolve(process.env.OUT ?? "desktop-windows-check");
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "logs"), { recursive: true });
// One folder for everything the app, AgEnD and Claude Code write, assembled by the same script that prepares the test
// PC (scripts/make-test-folder.mjs): its layout, its scripts and its pinned Claude Code are what is tried here.
const scratch = mkdtempSync(join(tmpdir(), "agend-desktop-")), folder = join(scratch, "agend3-test"), priv = join(scratch, "private");
mkdirSync(priv, { recursive: true });
const withClaude = process.env.E2E_CLAUDE !== "0";
// ── Nothing may appear outside the test folder ──
// The names directly in the person's profile, in both application-data folders and in the real temp folder are
// listed now, before anything of AgEnD or the app has run, and again at the end. The folders are this job's real
// ones, not the test folder's stand-ins for them.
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
  writeFileSync(join(out, "result.json"), JSON.stringify({ ok: false, total: 1, failed: ["the test folder was assembled, with settings that can be read"], checks: [{ name: "the test folder was assembled, with settings that can be read", ok: false, info: { exit: made.status } }] }, null, 2));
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

function runApp(phase) {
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
    const codes = ["start", "reopen"].flatMap(phase => { try { return JSON.parse(readFileSync(join(priv, `codes-${phase}.json`), "utf8")); } catch { return []; } });
    codes.forEach((code, index) => { if (typeof code === "string" && code.length >= 8) { secrets[`sign-in code ${index + 1}`] = code; secrets[`sign-in code ${index + 1} without its dash`] = code.replace("-", ""); } });
    // The secret of each agent browser's door that the run turned on: the test main noted it in its private folder.
    let doors = [];
    try { doors = JSON.parse(readFileSync(join(priv, "browser-secrets.json"), "utf8")); } catch { /* no browser was turned on */ }
    doors.forEach((secret, index) => { if (typeof secret === "string" && secret.length >= 16) secrets[`the secret of agent browser ${index + 1}'s door`] = secret; });
    check("the secrets to look for are real: the web token and at least one sign-in code", /^[0-9a-f]{48}$/.test(token) && codes.length >= 1, { token: token.length, codes: codes.length });
    const hits = [];
    // Everything that is kept, and everything the app itself wrote. The fleet's own folder is not searched: its
    // web.token file is the token, and its database may rightly hold what belongs to it.
    for (const file of [...filesUnder(out), ...filesUnder(join(folder, "data", "appdata")), ...filesUnder(join(folder, "data", "localappdata")), ...filesUnder(join(folder, "data", "temp"))]) {
      let bytes;
      try { bytes = readFileSync(file); } catch {
        // What cannot be read cannot be shown to be clean. A kept file like that is not kept.
        if (file.startsWith(out)) { try { rmSync(file, { force: true }); } catch { /* reported below */ } hits.push({ file: file.replace(out, "<kept>"), labels: ["could not be read, so it was deleted"] }); }
        continue;
      }
      const labels = Object.entries(secrets).filter(([, secret]) => bytes.includes(Buffer.from(secret, "utf8")) || bytes.includes(Buffer.from(secret, "utf16le"))).map(([label]) => label);
      if (labels.length === 0) continue;
      hits.push({ file: file.replace(scratch, "<scratch>").replace(out, "<kept>"), labels });
      // A kept file with a secret in it is not kept.
      if (file.startsWith(out)) { try { rmSync(file, { force: true }); } catch { /* reported below either way */ } }
    }
    // The app's own data folder, now that it is inside the test folder: looked at for the first time in this run, so
    // what is found is recorded and named, and does not fail the run yet. (Chromium keeps a session's files there.)
    const inAppData = [];
    for (const file of filesUnder(join(folder, "data", "app"))) {
      let bytes;
      try { bytes = readFileSync(file); } catch { continue; }
      const labels = Object.entries(secrets).filter(([, secret]) => bytes.includes(Buffer.from(secret, "utf8")) || bytes.includes(Buffer.from(secret, "utf16le"))).map(([label]) => label);
      if (labels.length > 0) inAppData.push({ file: file.replace(scratch, "<scratch>"), labels });
    }
    console.log(`info: the app's own data folder: ${inAppData.length} file(s) hold a secret${inAppData.length > 0 ? `: ${JSON.stringify(inAppData.slice(0, 10))}` : ""}`);
    const stillKept = hits.filter(hit => hit.file.startsWith("<kept>")).filter(hit => existsSync(hit.file.replace("<kept>", out)));
    check("no token and no sign-in code is in any log, result or picture that is kept, or in anything the app wrote", hits.length === 0, hits.slice(0, 5));
    check("a kept file that held a secret was deleted before the upload", stillKept.length === 0, stillKept.slice(0, 5));
    if (hits.length > 0) exit = 1;
  } catch (err) {
    // The search itself failed: nothing is known to be clean, so nothing is kept but the result written below.
    for (const file of filesUnder(out)) { try { rmSync(file, { force: true }); } catch { /* it stays, and the job says that it failed */ } }
    check("the search for secrets in what is kept could be done", false, "the search failed, so everything that was kept has been deleted");
    exit = 1;
  }
  // ── Nothing new outside the test folder ──
  try {
    lookOutside("the end of the run");
    // What the machine itself made, shown by this same run (outside-names.mjs: one narrow case), is known. All else fails.
    let taskLines = [];
    if (appearedOutside.length > 0 && process.platform === "win32") {
      const listed = spawnSync("schtasks", ["/query", "/v", "/fo", "csv"], { encoding: "utf8", timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
      taskLines = String(listed.stdout ?? "").split(/\r?\n/);
    }
    const judged = appearedOutside.map(entry => ({ ...entry, madeByTheMachine: madeByTheMachine(entry, taskLines) }));
    const notKnown = judged.filter(entry => entry.madeByTheMachine === null);
    check("nothing new appeared outside the test folder that is not the machine's own doing: not in the profile folder, not in either application-data folder, not in the real temp folder", notKnown.length === 0, notKnown.slice(0, 20));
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
  const failed = checks.filter(entry => !entry.ok).map(entry => entry.name);
  // The result repeats the checks from memory, so it is searched like any kept file before it is written: a secret
  // found in it is cut out, and the run has failed.
  let resultText = JSON.stringify({ ok: exit === 0, total: checks.length, failed, checks }, null, 2);
  const leaked = Object.entries(secrets).filter(([, secret]) => resultText.includes(secret)).map(([label]) => label);
  if (leaked.length > 0) {
    for (const [, secret] of Object.entries(secrets)) resultText = resultText.replaceAll(secret, "[removed]");
    resultText = resultText.replace('"ok": true', '"ok": false');
    exit = 1;
    console.log(`FAIL the result itself held ${leaked.join(", ")}; it was cut out`);
  }
  writeFileSync(join(out, "result.json"), resultText);
  console.log(exit === 0 ? `${checks.length} of ${checks.length} checks passed` : `${checks.length - failed.length} of ${checks.length} checks passed; FAILED: ${failed.join(" | ")}`);
  try { rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a file still in use */ }
}
process.exit(exit);
