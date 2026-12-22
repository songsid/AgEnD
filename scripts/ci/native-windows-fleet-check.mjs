// S-426: does a fleet with no WSL start, serve its dashboard, stop cleanly and start again after being killed?
// Runs the built dist/ on a scratch AgEnD home and port. Output stays in memory until the end: what is printed or saved
// has gone through scrub(), so the web token, the sign-in code and the session cookie never reach a log.
// Usage: OUT=<folder for logs> node scripts/ci/native-windows-fleet-check.mjs
import { spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const cli = resolve("dist/cli.js"), port = 19381, base = `http://127.0.0.1:${port}`;
const out = resolve(process.env.OUT ?? "native-windows-check");
mkdirSync(out, { recursive: true });
const scratch = mkdtempSync(join(tmpdir(), "agend-native-")), home = join(scratch, "home");
mkdirSync(home, { mode: 0o700 });
writeFileSync(join(home, "fleet.yaml"), `health_port: ${port}\ndefaults: {}\ninstances: {}\n`, { mode: 0o600 });

// Loaded into one fleet to hold its start: the web port is never opened, so the start cannot finish before the stop.
const HELD = "[check] start held before the web port", RAN_DRY = "[check] ended with nothing left to do", holdListen = join(scratch, "hold-listen.mjs");
writeFileSync(holdListen, `import net from "node:net";
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function (...args) {
  if (args[0] !== ${port} && args[0]?.port !== ${port}) return listen.apply(this, args);
  console.log(${JSON.stringify(HELD)});
  return this;
};
process.on("beforeExit", () => console.log(${JSON.stringify(RAN_DRY)}));
`);

// An allowlist: nothing else of the runner's environment reaches the fleet.
const keep = ["PATH", "SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "TEMP", "TMP", "USERPROFILE", "HOMEDRIVE", "HOMEPATH",
  "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles", "USERNAME", "HOME", "LANG", "AGEND_TMUX_BIN"];
const env = { AGEND_HOME: home };
for (const [key, value] of Object.entries(process.env)) if (keep.some(k => k.toLowerCase() === key.toLowerCase())) env[key] = value;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const token = () => { try { return hide(readFileSync(join(home, "web.token"), "utf8").trim()); } catch { return ""; } };
const owner = () => { try { return JSON.parse(readFileSync(join(home, "fleet.lock"), "utf8")); } catch { return null; } };
const ask = (path, init = {}) => fetch(base + path, { redirect: "manual", signal: AbortSignal.timeout(5000), ...init });
const appScript = html => /src="(\/assets\/(?:v-[^"\/]+\/)?app\.js)"/.exec(html)?.[1];   // in the dashboard's page (with its version), not in the sign-in page
const live = new Set(), logs = new Map(), secrets = new Set();
const hide = secret => { if (secret?.length >= 8) secrets.add(secret); return secret; };
const scrub = text => { token(); return [...secrets].reduce((clean, secret) => clean.replaceAll(secret, "[removed]"), text); };
function run(name, args, nodeArgs = [], childEnv = env) {
  const child = spawn(process.execPath, [...nodeArgs, cli, ...args], { env: childEnv, cwd: scratch, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let text = "";
  logs.set(name, () => text);
  for (const stream of [child.stdout, child.stderr]) stream.on("data", d => { text += d; });
  live.add(child);
  const ended = new Promise(done => child.once("close", (code, signal) => { live.delete(child); done({ code, signal }); }));
  return { child, ended, text: () => text };
}
// The fleet's own order: it was held, then took the stop, before it said it had started (which it still prints while closing).
const stoppedFirst = text => {
  const held = text.indexOf(HELD), stopping = text.indexOf("Stopping fleet"), started = text.indexOf("Fleet started");
  return held >= 0 && stopping > held && (started < 0 || started > stopping);
};
const within = (promise, ms) => {
  let timer;
  return Promise.race([promise, new Promise(done => { timer = setTimeout(done, ms, null); })]).finally(() => clearTimeout(timer));
};
// Stop as a person would. The shutdown handler exits 0 even after an error, so the log and the files are checked too.
async function stopCleanly(name, childEnv = env) {
  const asked = await within(run(name, ["fleet", "stop", "--yes"], [], childEnv).ended, 100_000), end = await within(fleet.ended, 20_000);
  must(asked?.code === 0 && end?.code === 0, JSON.stringify({ asked, end }));
  must(fleet.text().includes("Stopping fleet"), "the shutdown handler did not run");
  must(!fleet.text().includes(RAN_DRY), "the fleet ended by itself before its shutdown was done");
  must(!/Shutdown error|Uncaught exception|Unhandled rejection/.test(fleet.text()), "the shutdown logged an error");
  const left = readdirSync(home).filter(file => file === "fleet.lock" || file === "fleet.pid" || file.startsWith("host-stop"));
  must(!left.length, `left behind: ${left.join(", ")}`);
}
async function ready(fleet) {
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    if (fleet.child.exitCode !== null) throw new Error(`the fleet exited with ${fleet.child.exitCode}`);
    // A failed start can leave the process running (its handler keeps a fleet alive after an unhandled rejection).
    const failed = /Unhandled rejection[^\n]*/.exec(fleet.text()); if (failed) throw new Error(scrub(failed[0]).slice(0, 300));
    if (fleet.text().includes("Fleet started")) {
      let answer; try { answer = await ask("/health"); } catch { /* not listening yet */ }
      if (answer) {
        const health = await answer.json();
        must(answer.status === 200 && health.status === "ok" && health.startupComplete === true && health.instances?.configured === 0,
          `not healthy: ${answer.status} ${health.status} ${JSON.stringify(health.problems)}`);
        must(owner()?.pid === fleet.child.pid, "fleet.lock belongs to another process");
        return "healthy, empty, holds its lock";
      }
    }
    await sleep(250);
  }
  throw new Error("the fleet was not ready within 60 s");
}
const results = [];
async function step(name, work) {
  const at = Date.now();
  try { results.push({ name, ok: true, detail: scrub((await work()) ?? ""), ms: Date.now() - at }); }
  catch (error) { results.push({ name, ok: false, detail: scrub(String(error.message)), ms: Date.now() - at }); throw error; }
  finally { const r = results.at(-1); console.log(`${r.ok ? "PASS" : "FAIL"} ${name} (${r.ms} ms) ${r.detail}`); }
}
const must = (ok, message) => { if (!ok) throw new Error(message); };

// A session as a browser gets one: a one-time code, exchanged for a cookie.
async function signIn() {
  const issued = await ask("/auth/issue-code", { method: "POST", headers: { "X-Agend-Token": token() } });
  must(issued.ok, `sign-in code refused: ${issued.status}`);
  const code = hide((await issued.json()).code); hide(code.replaceAll("-", ""));
  const login = await ask("/auth/login", { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ code }) });
  must(login.ok, `sign-in refused: ${login.status}`);
  const cookies = login.headers.getSetCookie().map(c => c.split(";")[0]);
  for (const c of cookies) { const value = hide(c.slice(c.indexOf("=") + 1)); hide(decodeURIComponent(value)); }
  return cookies.join("; ");
}

// A stand-in for Codex, installed where npm puts the real one, in a user folder of its own: no real CLI, account or model
// is used. It speaks the few commands and the JSON lines AgEnD uses, and answers with the marker it finds in the message.
function standInCodex() {
  const user = join(scratch, "user"), npm = join(user, "AppData", "Roaming", "npm"), bin = join(npm, "node_modules", "@openai", "codex", "bin");
  mkdirSync(bin, { recursive: true }); mkdirSync(join(user, "AppData", "Local"), { recursive: true });
  writeFileSync(join(npm, "codex.cmd"), '@ECHO off\r\nnode "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n');
  copyFileSync(resolve("scripts/ci/stand-in-codex.cjs"), join(bin, "codex.js"));
  const own = { ...env, USERPROFILE: user, APPDATA: join(user, "AppData", "Roaming"), LOCALAPPDATA: join(user, "AppData", "Local") };
  const path = Object.keys(own).find(key => key.toLowerCase() === "path");
  own[path] = `${npm};${own[path]}`;
  return { own, npm };
}
async function agentAnswers() {
  const { own, npm } = standInCodex();
  writeFileSync(join(home, "fleet.yaml"), `health_port: ${port}\ndefaults: {}\nruntimes:\n  windows_cli: true\ninstances: {}\n`, { mode: 0o600 });
  fleet = run("start-5", ["fleet", "start"], [], own); await ready(fleet);
  const cookie = await signIn();
  const call = async (method, path, body) => {
    const answer = await ask(path, { method, headers: { Cookie: cookie, Origin: base, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(90_000) });
    const value = await answer.json().catch(() => ({}));
    must(answer.ok, `${method} ${path.replace(/[0-9a-f-]{36}/g, "<id>")}: ${answer.status} ${String(value.error ?? "").slice(0, 200)}`);
    return value;
  };
  const found = (await call("POST", "/ui/windows-cli/probe", { force: true })).clis.find(cli => cli.id === "codex");
  must(found?.path?.toLowerCase().startsWith(realpathSync.native(npm).toLowerCase()) || found?.path?.toLowerCase().startsWith(npm.toLowerCase()), "it found another Codex, not the stand-in: stopped before using it");
  must(found.runnable, `the stand-in is not usable: ${found.reason}`);
  const { name } = await call("POST", "/ui/windows-cli/agents", { name: "Check agent", cli: "codex", sandbox: "read-only" });
  const at = `/ui/instances/${encodeURIComponent(name)}`;
  const say = async expected => {
    const requestId = randomUUID(), marker = `marker-${randomBytes(4).toString("hex")}`;
    await call("POST", `${at}/messages`, { requestId, prompt: `Please answer with ${marker}.` });
    const until = Date.now() + 60_000;
    for (;;) {
      const { agent } = await call("GET", at), turn = agent.turns.find(t => t.id === requestId);
      if (turn?.finishedAt) { must(turn.status === "completed" && turn.output.includes(`${expected} ${marker}`), `turn ${turn.status}: ${String(turn.error ?? turn.output).slice(0, 300)}`); return agent.threadId; }
      must(Date.now() < until, `no answer within 60 s (turn ${turn?.status ?? "not started"})`);
      await sleep(250);
    }
  };
  const first = await say("new conversation"), second = await say("same conversation");
  must(first && first === second, "the second message did not continue the first conversation");
  await stopCleanly("stop-4", own);
  return "found, created, answered twice in one conversation";
}

let fleet;
try {
  // Which way of asking Windows about a process is fast here, in the fleet's own environment. Measures; proves nothing else.
  if (process.platform === "win32") await step("process lookups, timed", async () => {
    const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const { windowsCommandLineArgs } = await import(pathToFileURL(resolve("dist/native-windows-host.js")).href);
    const time = (label, args) => {
      const at = Date.now(), r = spawnSync(powershell, args, { env, encoding: "utf8", timeout: 45_000, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      return `${label}: ${Date.now() - at} ms, ${r.error ? r.error.code : `exit ${r.status}`}, ${/node/i.test(r.stdout ?? "") ? "answered" : "no answer"}`;
    };
    const cim = ["-NoProfile", "-NonInteractive", "-Command", `(Get-CimInstance Win32_Process -Filter 'ProcessId=${process.pid}').CommandLine`];
    return [time("start only", ["-NoProfile", "-NonInteractive", "-Command", "'node'"]), time("wmi, as the fleet asks", windowsCommandLineArgs(process.pid)),
      time("Get-CimInstance", cim), time("wmi again", windowsCommandLineArgs(process.pid))].join("; ");
  });
  await step("an empty fleet starts", async () => { fleet = run("start-1", ["fleet", "start"]); return ready(fleet); });
  await step("the dashboard loads after signing in", async () => {
    const before = await ask("/ui", { headers: { Accept: "text/html" } });
    must(!appScript(await before.text()), "the dashboard is served without a sign-in");
    const cookie = await signIn();
    const page = await ask("/ui", { headers: { Accept: "text/html", Cookie: cookie } }), html = await page.text();
    must(page.status === 200 && !!appScript(html), `no dashboard: ${page.status}, ${html.length} bytes`);
    const script = await ask(appScript(html), { headers: { Cookie: cookie } });
    must(script.status === 200 && /javascript/.test(script.headers.get("content-type") ?? ""), `its script did not load: ${script.status}`);
    const api = await ask("/api/fleet", { headers: { Cookie: cookie } });
    must(api.status === 200 && Array.isArray((await api.json()).instances), `its data did not load: ${api.status}`);
    return "page, script and fleet data";
  });
  await step("a second start is refused", async () => {
    const second = run("start-second", ["fleet", "start"]), end = await within(second.ended, 40_000);
    must(end, "the second start did not end"); must(end.code !== 0, "the second start exited with 0");
    must(/already running/i.test(second.text()), "refused for another reason; see start-second.log");
  });
  await step("fleet stop closes it cleanly", () => stopCleanly("stop-1"));
  await step("it starts again after being killed", async () => {
    fleet = run("start-2", ["fleet", "start"]); await ready(fleet);
    const killed = owner(); must(fleet.child.kill("SIGKILL"), "the kill was not sent"); must(await within(fleet.ended, 10_000), "the killed fleet did not end");
    must(owner()?.nonce === killed.nonce, "its lock was not left behind, so this proves nothing");
    fleet = run("start-3", ["fleet", "start"]); return ready(fleet);
  });
  await step("and stops cleanly again", () => stopCleanly("stop-2"));
  await step("a stop during the start works", async () => {
    fleet = run("start-4", ["fleet", "start"], ["--import", pathToFileURL(holdListen).href]);
    const until = Date.now() + 30_000;
    while (!fleet.text().includes(HELD)) { must(Date.now() < until && fleet.child.exitCode === null, "the fleet did not reach its web port"); await sleep(50); }
    await stopCleanly("stop-3");
    must(stoppedFirst(fleet.text()), "the start finished before the stop, so this proves nothing");
    return "stopped while held before its web port opened";
  });
  if (process.platform === "win32") await step("an agent answers through the exec adapter, with a stand-in Codex", agentAnswers);
} catch { process.exitCode = 1; } finally {
  for (const child of live) child.kill("SIGKILL");
  await sleep(500);   // the last output of a killed child
  const save = (file, text) => writeFileSync(join(out, file), scrub(text));
  for (const [name, text] of logs) save(`${name}.log`, text());
  save("result.json", JSON.stringify({ platform: process.platform, node: process.version, results }, null, 2));
  // The fleet's own logs help to explain a failure; the home itself (token, databases) is never uploaded.
  for (const log of ["daemon.log", "fleet.log", "fleet-fatal.log"]) {
    try { save(log, readFileSync(join(home, log), "utf8")); } catch { /* not written */ }
  }
  try { rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { console.log("The scratch home could not be removed."); }
}
