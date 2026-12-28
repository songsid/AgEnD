// S-974: the runner of the app's pictures on a real Windows (win-capture.ts). A side branch's tool, never merged.
// Run from the repository's root, after both builds, by the GitHub Windows job only. It assembles one test folder
// with the app's own script, starts the app twice on it (a new person's home, then a home that is ready for a
// first agent), and keeps pictures of the app's own pages, their words and the app's output.
// No account, no real AI tool, no secret: what it keeps is searched for the web token and every sign-in code before
// it ends, and a file that holds one is deleted. The scratch folder is deleted at the end.
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

if (process.platform !== "win32" || process.env.GITHUB_ACTIONS !== "true") { console.error("this run is for GitHub's Windows machine only"); process.exit(2); }
const desktop = resolve("apps/desktop"), cli = resolve("dist/cli.js"), port = 19397;
const out = resolve(process.env.OUT ?? "s974-windows-pictures");
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "logs"), { recursive: true });
const scratch = mkdtempSync(join(tmpdir(), "agend-s974-")), folder = join(scratch, "agend3-test"), priv = join(scratch, "private");
mkdirSync(priv, { recursive: true });
const notes = [];
const note = (name, ok, info) => { notes.push({ name, ok: Boolean(ok), ...(info === undefined ? {} : { info }) }); console.log(`${ok ? "ok  " : "FAIL"} ${name}${info === undefined ? "" : ` ${JSON.stringify(info).slice(0, 700)}`}`); };
const filesUnder = dir => { try { return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)]); } catch { return []; } };
const read = file => { try { return readFileSync(file, "utf8").trim(); } catch { return ""; } };

let exit = 1, folderEnv = null, home = "";
try {
  // The folder, by the same script that prepares a test PC, without a real Claude Code and with the agents' browsers off.
  const made = spawnSync(process.execPath, [join(desktop, "scripts", "make-test-folder.mjs"), folder, "--port", String(port), "--no-claude"], { encoding: "utf8", timeout: 900_000 });
  writeFileSync(join(out, "logs", "make-test-folder.log"), `${made.stdout ?? ""}\n${made.stderr ?? ""}`);
  const configPath = join(folder, "desktop.json");
  home = join(folder, "data", "agend-home");
  try { folderEnv = JSON.parse(readFileSync(configPath, "utf8")).runtime.env; } catch { folderEnv = null; }
  note("the test folder was assembled, with settings that can be read", made.status === 0 && folderEnv !== null && typeof folderEnv === "object", { exit: made.status });
  if (made.status !== 0 || folderEnv === null || typeof folderEnv !== "object") throw new Error("no test folder");

  const electron = join(desktop, "node_modules", "electron", "dist", "electron.exe");
  const testMain = join(desktop, "dist-test", "test", "s974", "win-capture.js");
  note("the app, its capture program and AgEnD are built", existsSync(electron) && existsSync(testMain) && existsSync(cli), { electron: existsSync(electron), testMain: existsSync(testMain), cli: existsSync(cli) });
  const runApp = phase => new Promise(done => {
    const log = [];
    const child = spawn(electron, [testMain], { env: { ...folderEnv, AGEND_DESKTOP_CONFIG: configPath, E2E_PHASE: phase, E2E_OUT: out, E2E_PRIVATE: priv, E2E_SCRATCH: scratch }, stdio: ["ignore", "pipe", "pipe"], windowsHide: false });
    child.stdout.on("data", chunk => log.push(chunk));
    child.stderr.on("data", chunk => log.push(chunk));
    const limit = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, 1_000_000);
    child.once("error", () => { clearTimeout(limit); done({ code: null, log: Buffer.concat(log).toString("utf8") }); });
    child.once("exit", code => { clearTimeout(limit); done({ code, log: Buffer.concat(log).toString("utf8") }); });
  });
  const result = phase => { try { return JSON.parse(readFileSync(join(out, `result-${phase}.json`), "utf8")); } catch { return { ok: false, notes: [], error: "no result file" }; } };
  /** A fleet the app left running is stopped with AgEnD's own command, so that the next phase starts from a stopped one. */
  const stopLeftover = phase => {
    if (!existsSync(join(home, "fleet.lock"))) return;
    const stopped = spawnSync(process.execPath, [cli, "fleet", "stop", "--yes"], { env: folderEnv, timeout: 120_000, stdio: "ignore" });
    note(`after the ${phase} phase a fleet was still there and was stopped with AgEnD's own command`, stopped.status === 0, { exit: stopped.status });
  };

  // ── 1. A new person's home ──
  // A new person has no fleet.yaml at all. Here it holds one line, the port: without it AgEnD would take its default
  // port, which this run must never use. Everything else is as with no file: no agents, and this PC's Windows CLIs off.
  writeFileSync(join(home, "fleet.yaml"), `health_port: ${port}\n`);
  const first = await runApp("new");
  writeFileSync(join(out, "logs", "app-new.log"), first.log);
  const gotNew = result("new");
  note("the new person's home: the app's capture ended by itself", first.code === 0, { exit: first.code, error: gotNew.error, failed: (gotNew.notes ?? []).filter(entry => !entry.ok).map(entry => entry.name) });
  note("the new person's home was still a new person's at the end: no agent, and the switch for this PC's Windows CLIs not written", !/windows_cli:\s*true/.test(read(join(home, "fleet.yaml"))) && !/^instances:\s*\n\s+\S/m.test(read(join(home, "fleet.yaml"))),
    { lines: read(join(home, "fleet.yaml")).split(/\r?\n/).filter(line => !/token|secret|password/i.test(line)).slice(0, 12) });
  stopLeftover("new");

  // ── 2. A home that is ready for a first agent ──
  // The switch on, as our other Windows runs write it, and a stand-in for Claude Code laid out as npm lays out a
  // package whose program is a script, which is how AgEnD finds it as "claude" (as in agent-browser-windows-run.mjs).
  writeFileSync(join(home, "fleet.yaml"), `health_port: ${port}\ndefaults: {}\nruntimes:\n  windows_cli: true\ninstances: {}\n`);
  const npm = join(folderEnv.APPDATA, "npm"), pkg = join(npm, "node_modules", "@anthropic-ai", "claude-code");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(npm, "claude.cmd"), '@ECHO off\r\nnode "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n');
  // The stand-in is the one the agent-browser run uses. Its answer is one sentence a person can read; if its
  // source no longer holds the line this replaces, it is used as it is, and the chat picture is then not waited for.
  const standIn = readFileSync(join(desktop, "test", "e2e", "stand-in-claude-browser.cjs"), "utf8");
  const itsAnswer = 'const text = `${resumed ? "same" : "new"} conversation ${marker}; ${said}`;';
  const readable = standIn.split(itsAnswer).length === 2;
  writeFileSync(join(pkg, "cli.js"), readable ? standIn.replace(itsAnswer, 'const text = "你好！我已經準備好了，可以開始工作。";') : standIn);
  copyFileSync(process.execPath, join(npm, "node.exe"));
  writeFileSync(join(pkg, "started.jsonl"), "");
  note("the stand-in for Claude Code is laid out, with an answer a person can read", readable);
  const second = await runApp("ready");
  writeFileSync(join(out, "logs", "app-ready.log"), second.log);
  const gotReady = result("ready");
  note("the ready home: the app's capture ended by itself", second.code === 0, { exit: second.code, error: gotReady.error, failed: (gotReady.notes ?? []).filter(entry => !entry.ok).map(entry => entry.name) });
  stopLeftover("ready");

  // ── What is kept holds no secret ──
  const secrets = {};
  const token = read(join(home, "web.token"));
  if (token.length >= 16) secrets["the web token"] = token;
  for (const phase of ["new", "ready"]) {
    let codes = [];
    try { codes = JSON.parse(readFileSync(join(priv, `codes-${phase}.json`), "utf8")); } catch { /* no code in that phase */ }
    codes.forEach((code, index) => { if (typeof code === "string" && code.length >= 8) { secrets[`sign-in code ${phase} ${index + 1}`] = code; secrets[`sign-in code ${phase} ${index + 1} without its dash`] = code.replace("-", ""); } });
  }
  note("the secrets to look for are real: the web token and at least one sign-in code", /^[0-9a-f]{48}$/.test(token) && Object.keys(secrets).length >= 3, { token: token.length, secrets: Object.keys(secrets).length });
  const hits = [];
  for (const file of filesUnder(out)) {
    if (file.toLowerCase().endsWith(".png")) continue;   // pictures are taken only when no page shows a secret (win-capture.ts)
    let bytes;
    try { bytes = readFileSync(file); } catch { try { rmSync(file, { force: true }); } catch { /* said below */ } hits.push({ file: file.replace(out, "<kept>"), labels: ["could not be read, so it was deleted"] }); continue; }
    const labels = Object.entries(secrets).filter(([, secret]) => bytes.includes(Buffer.from(secret, "utf8")) || bytes.includes(Buffer.from(secret, "utf16le"))).map(([label]) => label);
    if (labels.length === 0) continue;
    try { rmSync(file, { force: true }); } catch { /* said below either way */ }
    hits.push({ file: file.replace(out, "<kept>"), labels });
  }
  note("no kept file holds the web token or a sign-in code", hits.length === 0, hits.slice(0, 10));
  const pictures = readdirSync(out).filter(name => name.endsWith(".png"));
  note("pictures were taken", pictures.length > 0, { count: pictures.length, names: pictures });
  exit = notes.every(entry => entry.ok) ? 0 : 1;
} catch (error) {
  note("the run came to its end", false, String(error?.message ?? error).slice(0, 400));
} finally {
  if (folderEnv !== null && home !== "" && existsSync(join(home, "fleet.lock"))) { try { spawnSync(process.execPath, [cli, "fleet", "stop", "--yes"], { env: folderEnv, timeout: 60_000, stdio: "ignore" }); } catch { /* nothing to stop */ } }
  writeFileSync(join(out, "result.json"), JSON.stringify({ ok: exit === 0, total: notes.length, failed: notes.filter(entry => !entry.ok).map(entry => entry.name), notes }, null, 2));
  try { rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a file still in use */ }
}
process.exit(exit);
