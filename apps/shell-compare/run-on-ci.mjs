// S-449: starts a scratch AgEnD on the GitHub Windows machine, takes one picture of each shell, and measures them.
// Nothing real is used: a new AgEnD home, no agent, no account. The web token and the codes are never printed, and every
// saved text goes through scrub(). Usage (repository root): OUT=<folder> node apps/shell-compare/run-on-ci.mjs
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { cleaner, keepResults } from "./keep.mjs";
import { confirmRoot, shellReady, startShell, stopShell } from "./measure.mjs";

if (process.platform !== "win32" || !process.env.CI) { console.error("This script runs only on the CI machine."); process.exit(2); }
const out = resolve(process.env.OUT ?? "shell-compare-out"), here = resolve("apps/shell-compare"), cli = resolve("dist/cli.js"), port = 19481;
const scratch = mkdtempSync(join(tmpdir(), "agend-compare-fleet-")), home = join(scratch, "home");
mkdirSync(home);
const work = join(scratch, "work");      // everything is written here; keepResults() decides what reaches `out`
mkdirSync(work);
writeFileSync(join(home, "fleet.yaml"), `health_port: ${port}\ndefaults: {}\ninstances: {}\n`);

// An allowlist: nothing else of the runner's environment reaches AgEnD or a shell.
const keep = ["PATH", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA",
  "PROGRAMDATA", "ALLUSERSPROFILE", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432", "COMMONPROGRAMFILES", "COMMONPROGRAMFILES(X86)", "USERNAME", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS"];
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => keep.includes(key.toUpperCase()))), AGEND_HOME: home, COMPARE_PORT: String(port) };
const sleep = ms => new Promise(done => setTimeout(done, ms));
const token = () => { try { return readFileSync(join(home, "web.token"), "utf8").trim(); } catch { return ""; } };
const scrub = text => cleaner(token())(text);

/** The one file in `folder` that ends with `end`; anything else than exactly one is an error. */
function only(folder, end) {
  const found = readdirSync(folder).filter(name => name.endsWith(end));
  if (found.length !== 1) throw new Error(`expected one ${end} in ${folder}, found ${found.length}`);
  return join(folder, found[0]);
}
const shells = [
  { name: "electron-bare", exe: join(here, "electron-bare", "dist", "win-unpacked", "AgEnD shell comparison (Electron).exe"), installer: only(join(here, "electron-bare", "dist"), ".exe"), installed: join(here, "electron-bare", "dist", "win-unpacked") },
  { name: "tauri", exe: join(here, "tauri", "target", "release", "agend-shell-tauri.exe"), installer: only(join(here, "tauri", "target", "release", "bundle", "nsis"), ".exe"), installed: join(here, "tauri", "target", "release", "agend-shell-tauri.exe") },
];
for (const shell of shells) if (!existsSync(shell.exe)) throw new Error(`${shell.name} was not built`);

function picture(file) {
  const script = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $b=[Windows.Forms.Screen]::PrimaryScreen.Bounds
$i=New-Object Drawing.Bitmap $b.Width,$b.Height; $g=[Drawing.Graphics]::FromImage($i); $g.CopyFromScreen($b.Location,[Drawing.Point]::Empty,$b.Size); $i.Save('${file.replaceAll("'", "''")}')`;
  const ran = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { env, timeout: 60_000, windowsHide: true, stdio: "ignore" });
  if (ran.status !== 0 || !existsSync(file)) throw new Error(`the picture ${file.split("\\").at(-1)} was not taken`);
}

// The Tauri shell uses the WebView2 that is on the machine, and its installer brings none: which one is part of the result.
const webview = spawnSync("reg.exe", ["query", "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}", "/v", "pv"], { env, encoding: "utf8", windowsHide: true });
const webviewVersion = /pv\s+REG_SZ\s+([0-9.]+)/.exec(webview.stdout ?? "")?.[1];
if (!webviewVersion) throw new Error("WebView2 is not installed on this machine");
console.log(`WebView2 ${webviewVersion}`);
writeFileSync(join(work, "machine.json"), JSON.stringify({ webview2: webviewVersion, electron: "45.8.2", tauri: "2.13.1" }, null, 2));

let fleetText = "";
const fleet = spawn(process.execPath, [cli, "fleet", "start"], { env, cwd: scratch, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
for (const stream of [fleet.stdout, fleet.stderr]) stream.on("data", part => { fleetText += part; });
try {
  for (let i = 0; ; i++) {
    const health = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(3000) }).then(answer => answer.json()).catch(() => null);
    if (health?.startupComplete === true) break;
    if (i > 240 || fleet.exitCode !== null) throw new Error("AgEnD did not start");
    await sleep(250);
  }
  const list = join(scratch, "shells.json");
  writeFileSync(list, JSON.stringify(shells));
  const ran = spawnSync(process.execPath, [join(here, "measure.mjs"), work, list, "5", "30"], { env, encoding: "utf8", timeout: 25 * 60_000 });
  console.log(scrub(`${ran.stdout}${ran.stderr}`));
  // The pictures come last: a shell started for its picture first would have warmed the machine up for itself.
  if (ran.status !== 0) throw new Error("the measurement failed; no pictures are taken");
  for (const shell of shells) {
    const run = startShell(shell, join(scratch, `${shell.name}-picture`), env);
    let failure = null;
    try {
      await shellReady(run);
      await sleep(3000);
      confirmRoot(run);                              // the shell is there before its picture...
      picture(join(work, `${shell.name}.png`));
      confirmRoot(run);                              // ...and the same one is there after it
    } catch (error) { failure = error; }
    try { await stopShell(run); } catch (error) { failure ??= error; }
    if (failure) { rmSync(join(work, `${shell.name}.png`), { force: true }); throw failure; }
  }
} catch (error) { console.error(`FAIL ${scrub(String(error.message))}`); process.exitCode = 1; } finally {
  // Three steps that do not depend on each other: AgEnD ends, the results are cleaned and kept, the scratch folder goes.
  try {
    spawnSync("taskkill.exe", ["/PID", String(fleet.pid), "/T", "/F"], { env, stdio: "ignore", windowsHide: true, timeout: 20_000 });
    for (let tries = 0; tries < 20 && fleet.exitCode === null && fleet.signalCode === null; tries++) await sleep(250);
  } catch { process.exitCode = 1; }
  try {
    writeFileSync(join(work, "fleet.log"), fleetText);
    const refused = keepResults(work, out, cleaner(token()));
    if (refused.length > 0) { console.log(`not kept: ${refused.join(", ")}`); process.exitCode = 1; }
  } catch { console.log("the results could not be kept"); process.exitCode = 1; }
  try { rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { console.log("The scratch AgEnD folder could not be removed."); }
}
if (process.exitCode) process.exit(process.exitCode);   // whatever is still open must not keep the job waiting
