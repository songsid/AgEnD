// S-426: does a fleet with no WSL start, serve its dashboard, stop cleanly and start again after being killed?
// Runs the built dist/ on a scratch AgEnD home and port. Output stays in memory until the end: what is printed or saved
// has gone through scrub(), so the web token, the sign-in code and the session cookie never reach a log.
// Usage: OUT=<folder for logs> node scripts/ci/native-windows-fleet-check.mjs
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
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

// A session as a browser gets one: a one-time code, exchanged for a cookie and the CSRF value every write must carry.
async function signIn() {
  const issued = await ask("/auth/issue-code", { method: "POST", headers: { "X-Agend-Token": token() } });
  must(issued.ok, `sign-in code refused: ${issued.status}`);
  const code = hide((await issued.json()).code); hide(code.replaceAll("-", ""));
  const login = await ask("/auth/login", { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ code }) });
  must(login.ok, `sign-in refused: ${login.status}`);
  const cookies = login.headers.getSetCookie().map(c => c.split(";")[0]);
  for (const c of cookies) { const value = hide(c.slice(c.indexOf("=") + 1)); hide(decodeURIComponent(value)); }
  const csrf = hide((await login.json()).csrf); must(csrf, "the sign-in gave no CSRF value");
  return { cookie: cookies.join("; "), csrf };
}

// A stand-in for Codex, installed where npm puts the real one, in a user folder of its own: no real CLI, account or model
// is used. It speaks the few commands and the JSON lines AgEnD uses, and answers with the marker it finds in the message.
function standInCodex() {
  const user = join(scratch, "user"), npm = join(user, "AppData", "Roaming", "npm"), bin = join(npm, "node_modules", "@openai", "codex", "bin");
  mkdirSync(bin, { recursive: true }); mkdirSync(join(user, "AppData", "Local"), { recursive: true });
  writeFileSync(join(npm, "codex.cmd"), '@ECHO off\r\nnode "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n');
  copyFileSync(resolve("scripts/ci/stand-in-codex.cjs"), join(bin, "codex.js"));
  // AgEnD asks every AI CLI it finds for its version, so nothing else may be findable: PATH is this folder and Windows, and
  // every folder of the person is the scratch one. Node's own folder can hold globally installed CLIs, so node.exe is copied
  // beside the shim, where AgEnD looks first.
  copyFileSync(process.execPath, join(npm, "node.exe"));
  const windows = process.env.SystemRoot ?? "C:\\Windows", personal = ["path", "home", "homedrive", "homepath", "userprofile", "appdata", "localappdata"];
  const own = Object.fromEntries(Object.entries(env).filter(([key]) => !personal.includes(key.toLowerCase())));
  Object.assign(own, { USERPROFILE: user, HOME: user, HOMEDRIVE: user.slice(0, 2), HOMEPATH: user.slice(2),
    APPDATA: join(user, "AppData", "Roaming"), LOCALAPPDATA: join(user, "AppData", "Local"),
    PATH: [npm, join(windows, "System32"), windows].join(";") });
  return { own, npm };
}
async function agentAnswers() {
  const { own, npm } = standInCodex();
  writeFileSync(join(home, "fleet.yaml"), `health_port: ${port}\ndefaults: {}\nruntimes:\n  windows_cli: true\ninstances: {}\n`, { mode: 0o600 });
  fleet = run("start-5", ["fleet", "start"], [], own); await ready(fleet);
  const { cookie, csrf } = await signIn();
  const call = async (method, path, body, ms = 60_000) => {
    const answer = await ask(path, { method, headers: { Cookie: cookie, ...(body ? { Origin: base, "X-Agend-CSRF": csrf, "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(Math.max(1, ms)) });
    const value = await answer.json().catch(() => ({}));
    must(answer.ok, `${method} ${path.replace(/[0-9a-f-]{36}/g, "<id>")}: ${answer.status} ${scrub(String(value.error ?? "")).slice(0, 200)}`);
    return value;
  };
  const { clis } = await call("POST", "/ui/windows-cli/probe", { force: true }), found = clis.find(cli => cli.id === "codex");
  must(clis.every(cli => cli.id === "codex" || !cli.path), "it found another AI CLI on this computer");
  const real = path => { try { return realpathSync.native(path).toLowerCase(); } catch { return null; } };
  // Both sides are resolved, and a path that cannot be resolved is no match: two failures must not count as "the same".
  const foundReal = found?.path ? real(found.path) : null;
  must(foundReal !== null && foundReal === real(join(npm, "codex.cmd")), "it found another Codex, not the stand-in");
  must(found.runnable, `the stand-in is not usable: ${found.reason}`);
  const { name } = await call("POST", "/ui/windows-cli/agents", { name: "Check agent", cli: "codex", sandbox: "read-only" });
  const at = `/ui/instances/${encodeURIComponent(name)}`;
  const say = async expected => {
    const requestId = randomUUID(), marker = `marker-${randomBytes(4).toString("hex")}`;
    const until = Date.now() + 60_000, left = () => until - Date.now();   // one limit for sending and answering
    await call("POST", `${at}/messages`, { requestId, prompt: `Please answer with ${marker}.` }, left());
    for (;;) {
      const { agent } = await call("GET", at, undefined, left()), turn = agent.turns.find(t => t.id === requestId);
      must(left() > 0, `no answer within 60 s (turn ${turn?.status ?? "not started"})`);
      if (turn?.finishedAt) { must(turn.status === "completed" && turn.output.includes(`${expected} ${marker}`), `turn ${turn.status}: ${scrub(String(turn.error ?? turn.output)).slice(0, 300)}`); return agent.threadId; }
      await sleep(250);
    }
  };
  const first = await say("new conversation"), second = await say("same conversation");
  must(first && first === second, "the second message did not continue the first conversation");
  await stopCleanly("stop-4", own);
  return "found, created, answered twice in one conversation";
}

// S-447: the same for Claude Code, which is what a person's agent uses on the test PC, laid out as on that PC: a profile
// folder that must stay as it is, and beside it a test folder that holds everything (Claude Code where npm puts it, its
// configuration, the application data, temp, and a work folder for the agent). A stand-in for Claude Code takes the real
// one's place. The agent is created with the call the dashboard's "new agent" form makes (POST /ui/instances with runtime
// "windows", no adapter, which is exec, and "Directory" filled in). The stand-in writes down what it was started with:
// that is the command line a real Claude Code would get. No account and no model is used anywhere.
function standInClaude() {
  const profile = join(scratch, "profile"), test = join(scratch, "agend3-test", "test"), data = join(test, "data");
  const npm = join(data, "appdata", "npm"), pkg = join(npm, "node_modules", "@anthropic-ai", "claude-code");
  for (const dir of [profile, pkg, join(data, "localappdata"), join(data, "temp"), join(data, "claude"), join(test, "work"), join(test, "work-edit")]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(npm, "claude.cmd"), '@ECHO off\r\nnode "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n');
  copyFileSync(resolve("scripts/ci/stand-in-claude.cjs"), join(pkg, "cli.js"));
  copyFileSync(process.execPath, join(npm, "node.exe"));
  const windows = process.env.SystemRoot ?? "C:\\Windows", personal = ["path", "home", "homedrive", "homepath", "userprofile", "appdata", "localappdata", "temp", "tmp"];
  const own = Object.fromEntries(Object.entries(env).filter(([key]) => !personal.includes(key.toLowerCase())));
  // As the test folder's own environment: the real profile, and everything else inside the folder.
  Object.assign(own, { USERPROFILE: profile, APPDATA: join(data, "appdata"), LOCALAPPDATA: join(data, "localappdata"), TEMP: join(data, "temp"), TMP: join(data, "temp"),
    CLAUDE_CONFIG_DIR: join(data, "claude"), PATH: [npm, join(windows, "System32"), windows, join(windows, "System32", "WindowsPowerShell", "v1.0")].join(";") });
  return { own, npm, profile, test, data, beside: pkg, startedWith: join(pkg, "started-with.jsonl") };
}
/** Every file and folder under a folder, as paths from it. A folder that is not there has none. */
const under = dir => { try { return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? [`${entry.name}\\`, ...under(join(dir, entry.name)).map(inner => `${entry.name}\\${inner}`)] : [entry.name]); } catch { return []; } };
let claude = null;
async function claudeFound() {
  const made = standInClaude(), { own, npm } = made;
  writeFileSync(join(home, "fleet.yaml"), `health_port: ${port}\ndefaults: {}\nruntimes:\n  windows_cli: true\ninstances: {}\n`, { mode: 0o600 });
  fleet = run("start-6", ["fleet", "start"], [], own); await ready(fleet);
  const { cookie, csrf } = await signIn();
  const call = async (method, path, body, ms = 60_000) => {
    const answer = await ask(path, { method, headers: { Cookie: cookie, ...(body ? { Origin: base, "X-Agend-CSRF": csrf, "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(Math.max(1, ms)) });
    const value = await answer.json().catch(() => ({}));
    must(answer.ok, `${method} ${path.replace(/[0-9a-f-]{36}/g, "<id>")}: ${answer.status} ${scrub(String(value.error ?? "")).slice(0, 300)}`);
    return value;
  };
  const { clis } = await call("POST", "/ui/windows-cli/probe", { force: true }), found = clis.find(cli => cli.id === "claude-code");
  must(clis.every(cli => cli.id === "claude-code" || !cli.path), "it found another AI CLI on this computer");
  const real = path => { try { return realpathSync.native(path).toLowerCase(); } catch { return null; } };
  const foundReal = found?.path ? real(found.path) : null;
  must(foundReal !== null && foundReal === real(join(npm, "claude.cmd")), "it found another Claude Code, not the stand-in");
  must(found.runnable, `the stand-in is not usable: ${found.reason}`);
  claude = { ...made, call, commandLines: {}, agents: {} };
  must(under(claude.profile).length === 0, `the profile folder is not empty after the start and the look for CLIs: ${under(claude.profile).slice(0, 8).join(", ")}`);
  return `found as usable: version ${found.version}, signed in ${found.authenticated}, read-only ${found.readOnlySupport}, pane label ${found.paneVerification ?? "none"}; the profile folder is still empty`;
}
const shownArgs = args => args.map(arg => arg.replaceAll(scratch, "<scratch>").replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<id>")).join(" ");
/** The form's body for a Windows agent on "Run once per message (default)": no native_adapter at all, and "Directory" when it is filled in. */
const formBody = (name, sandbox, directory) => ({ runtime: "windows", topic_name: name, backend: "claude-code", ...(directory ? { directory } : {}), description: "", systemPrompt: "", sandbox });
/**
 * Makes an agent as the form does, and follows the request as the dashboard's page does: the server answers 202 with a
 * pending change also when it confirms the change by itself, and the page then reads that change until it is final. It
 * must become "applied" without any further request from here: then a person needs no confirmation.
 */
async function createAsTheForm(body) {
  const first = await claude.call("POST", "/ui/instances", body);
  if (typeof first.name === "string" && first.name) return { name: first.name, how: "answered with the agent at once" };
  const id = first.pending_change?.id;
  must(first.result === "pending_confirmation" && typeof id === "string" && id, `the create call gave neither an agent nor a pending change: ${Object.keys(first).join(",")}`);
  const firstState = first.pending_change.state, until = Date.now() + 60_000;
  const facts = view => JSON.stringify({ state: view.state, can_self_confirm: view.can_self_confirm, totp: view.totp, reason_code: view.outcome?.reason_code, message: view.outcome?.message, detail: view.outcome?.detail });
  let view = first.pending_change;
  while (view.state === "pending" || view.state === "applying") {
    must(Date.now() < until, `the change was not final after 60 s, so a person would have to confirm it: ${facts(view)}`);
    await sleep(250);
    view = await claude.call("GET", `/api/settings/pending/${encodeURIComponent(id)}`);
  }
  must(view.state === "applied", `the change ended as ${facts(view)}`);
  const name = view.outcome?.result?.name;
  must(typeof name === "string" && name, `the applied change named no agent: ${Object.keys(view.outcome?.result ?? {}).join(",")}`);
  return { name, how: `202 with a pending change in state "${firstState}", then "applied" with no further request` };
}
/** One message to an agent, whatever comes of it: how the turn ended and what the chat has to show for it. */
async function turnOf(name, prompt = "Please answer with one word.") {
  const at = `/ui/instances/${encodeURIComponent(name)}`, requestId = randomUUID(), until = Date.now() + 90_000, left = () => until - Date.now();
  try { await claude.call("POST", `${at}/messages`, { requestId, prompt }, left()); } catch (error) { return { accepted: false, said: `the message was not accepted: ${String(error.message)}` }; }
  for (;;) {
    const { agent } = await claude.call("GET", at, undefined, left()), turn = agent.turns.find(t => t.id === requestId);
    must(left() > 0, `the turn did not end within 90 s (${turn?.status ?? "not started"})`);
    if (turn?.finishedAt) return { accepted: true, status: turn.status, output: String(turn.output ?? ""), threadId: agent.threadId,
      said: `turn ${turn.status}; error: ${JSON.stringify(scrub(String(turn.error ?? "")).slice(0, 400))}; output: ${JSON.stringify(scrub(String(turn.output ?? "")).slice(0, 400))}` };
    await sleep(250);
  }
}
/** One agent, made as the form makes it with "Directory" filled in, answers twice in one conversation, and nothing appears in the profile folder. */
async function claudeAgentAnswers(sandbox, work) {
  const { call, startedWith } = claude, directory = join(claude.test, work);
  const before = existsSync(startedWith) ? readFileSync(startedWith, "utf8").split("\n").filter(Boolean).length : 0;
  const { name, how } = await createAsTheForm(formBody(`Claude ${sandbox}`, sandbox, directory));
  // How the fleet's own configuration records it: "native_adapter" is written only for a persistent terminal.
  const recorded = /native_adapter:\s*(\w+)/.exec(readFileSync(join(home, "fleet.yaml"), "utf8").split(/^ {2}(?=\S)/m).find(part => part.startsWith(`${name}:`) || part.startsWith(`"${name}":`)) ?? "")?.[1];
  must(recorded !== "pane", "the agent was made as a persistent terminal, not as the form's default");
  const say = async expected => {
    const marker = `marker-${randomBytes(4).toString("hex")}`, turn = await turnOf(name, `Please answer with ${marker}.`);
    must(turn.accepted && turn.status === "completed" && turn.output.includes(`${expected} ${marker}`), turn.said);
    return turn.threadId;
  };
  const first = await say("new conversation"), second = await say("same conversation");
  must(first && first === second, "the second message did not continue the first conversation");
  // The command lines of the two messages (the questions for version, help and sign-in are left out).
  const started = readFileSync(startedWith, "utf8").split("\n").filter(Boolean).slice(before).map(text => JSON.parse(text)).filter(args => args.includes("--print"));
  must(started.length === 2, `the stand-in was started ${started.length} times for two messages`);
  must(started[1].includes("--resume") && !started[0].includes("--resume"), "the second message did not resume the first, or the first resumed something");
  claude.commandLines[sandbox] = started; claude.agents[sandbox] = name;
  // Nothing may appear in the profile folder: with "Directory" filled in, AgEnD makes no workspace of its own there.
  must(under(claude.profile).length === 0, `something appeared in the profile folder: ${under(claude.profile).slice(0, 8).join(", ")}`);
  return `created by POST /ui/instances (${how}) with Directory <test>\\${work}, adapter in fleet.yaml: ${recorded ?? "not written, which means exec"}; answered twice in one conversation; the profile folder is still empty. `
    + `First message: claude ${shownArgs(started[0])} || second message: claude ${shownArgs(started[1])} || in the work folder afterwards: ${under(directory).slice(0, 12).join(", ") || "nothing"}`;
}

// The real, pinned Claude Code is started with exactly those arguments, in the agent's work folder, with no account and
// the test folder's own (empty) configuration folder. It must end by itself within 60 s and say that nobody is signed in:
// then it understood every argument. "Unknown option", a help text or a hang is a fault. Nothing can reach a model: there
// is no sign-in and no key. Afterwards: what it wrote, and where.
// The archive is the one the test folder's script pins (apps/desktop/scripts/make-test-folder.mjs): same name, same SHA-512.
const REAL_CLAUDE = { file: "claude-code-win32-x64-2.1.355.tgz", from: "https://registry.npmjs.org/@anthropic-ai/claude-code-win32-x64/-/claude-code-win32-x64-2.1.355.tgz",
  sha512: "at4E9QCpyNIKHVGQaMSfF/vRqMBvYmGGJvbS3QCBhNERi7WD8ACch9WwEgA2im2AQBnBM/UJ+8gC/aQT1yETkA==" };
const filesIn = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? filesIn(join(dir, entry.name)) : [join(dir, entry.name)]);
async function realClaudeTakesThem() {
  const dir = join(scratch, "real-claude"), archive = join(dir, REAL_CLAUDE.file), unpacked = join(dir, "unpacked");
  mkdirSync(unpacked, { recursive: true });
  const answer = await fetch(REAL_CLAUDE.from, { redirect: "error", signal: AbortSignal.timeout(300_000) });
  must(answer.ok, `the archive could not be downloaded: ${answer.status}`);
  const bytes = Buffer.from(await answer.arrayBuffer());
  must(createHash("sha512").update(bytes).digest("base64") === REAL_CLAUDE.sha512, "the archive is not the pinned one; nothing was unpacked or started");
  writeFileSync(archive, bytes);
  const tar = spawnSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-xzf", archive, "-C", unpacked], { timeout: 300_000, windowsHide: true, stdio: "ignore" });
  must(tar.status === 0, `the archive could not be unpacked: ${tar.status}`);
  const exe = filesIn(unpacked).filter(file => /\.exe$/i.test(file)).map(file => ({ file, size: statSync(file).size })).sort((a, b) => b.size - a.size)[0];
  must(exe && exe.size > 10 * 1024 * 1024, "the archive holds no program of the expected size");
  // The one value that is replaced: the path of AgEnD's own tools file, which AgEnD removes after each message. An empty one stands in.
  const emptyTools = join(dir, "no-tools.json");
  writeFileSync(emptyTools, '{"mcpServers":{}}');
  // What AgEnD hands a CLI of the fleet's own environment: the same folders as the stand-in had.
  const noAccount = { ...claude.own, DISABLE_AUTOUPDATER: "1" };
  delete noAccount.AGEND_HOME;
  const config = claude.own.CLAUDE_CONFIG_DIR, configBefore = under(config), report = [];
  for (const [sandbox, work] of [["read-only", "work"], ["workspace-write", "work-edit"]]) for (const [index, recorded] of claude.commandLines[sandbox].entries()) {
    const args = recorded.map((arg, at) => (recorded[at - 1] === "--mcp-config" ? emptyTools : arg));
    const at = Date.now();
    const ran = spawnSync(exe.file, args, { input: "Please answer with one word.", env: noAccount, cwd: join(claude.test, work), encoding: "utf8", timeout: 60_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
    const said = `${ran.stdout ?? ""}\n${ran.stderr ?? ""}`, which = `${sandbox}, ${index === 0 ? "first" : "second"} message`;
    must(!ran.error && ran.status !== null, `${which}: it did not end within 60 s (${ran.error?.code ?? "no exit code"})`);
    must(!/unknown option|unknown argument|error: option|Usage: claude/i.test(said), `${which}: it did not understand its arguments: ${scrub(said).slice(0, 400)}`);
    const notSignedIn = /log ?in|logged in|sign(ed)? ?in|authenticat|api key|credential/i.test(said), noSuchConversation = /no conversation found/i.test(said);
    // A resumed conversation that does not exist in the empty folder may be refused before the sign-in is looked at.
    must(notSignedIn || (index === 1 && noSuchConversation), `${which}: it did not say that nobody is signed in: ${scrub(said).slice(0, 400)}`);
    if (sandbox === "read-only" && index === 0) claude.realAnswer = { lines: String(ran.stdout ?? "").split(/\r?\n/).filter(Boolean), code: ran.status };
    report.push(`${which}: exit code ${ran.status} after ${Date.now() - at} ms, ${notSignedIn ? "says that nobody is signed in" : "says that the conversation does not exist"}: ${scrub(said).replace(/\s+/g, " ").trim().slice(0, 260)}`);
  }
  // What it wrote, and where: the work folders, its configuration folder, the folder's application data, and the profile folder.
  const wrote = { "work folder": under(join(claude.test, "work")), "work-edit folder": under(join(claude.test, "work-edit")), "configuration folder (new)": under(config).filter(name => !configBefore.includes(name)),
    "local application data of the folder": under(join(claude.data, "localappdata")), "profile folder": under(claude.profile) };
  must(wrote["profile folder"].length === 0, `the real Claude Code wrote into the profile folder: ${wrote["profile folder"].slice(0, 8).join(", ")}`);
  return `${REAL_CLAUDE.file}, ${exe.size} bytes, SHA-512 as pinned. ${report.join(" || ")} || what it wrote: ${Object.entries(wrote).map(([where, names]) => `${where}: ${names.slice(0, 14).join(", ") || "nothing"}`).join("; ")}`;
}
// The sign-in can run out between creating the agent and a message. The stand-in then answers a message with exactly
// what the real Claude Code printed above with no sign-in. What the turn says is what the chat has to show.
async function signInRanOut() {
  must(claude.realAnswer, "the real Claude Code's answer without a sign-in was not kept");
  writeFileSync(join(claude.beside, "replay.json"), JSON.stringify(claude.realAnswer));
  const seen = await turnOf(claude.agents["read-only"]);
  rmSync(join(claude.beside, "replay.json"), { force: true });
  return `with Claude Code's own answer for "not signed in" (${claude.realAnswer.lines.length} lines, exit code ${claude.realAnswer.code}): ${seen.said}`;
}
// What a person can get wrong in the form's "Directory": left empty, and a folder that does not exist.
async function directoryMistakes() {
  const empty = await createAsTheForm(formBody("Claude no directory", "read-only", ""));
  const inProfile = under(claude.profile);
  let mistyped, turn = "no message was sent";
  try { const made = await createAsTheForm(formBody("Claude mistyped", "read-only", join(claude.test, "wrok"))); mistyped = `created ${made.name}`; turn = (await turnOf(made.name)).said; }
  catch (error) { mistyped = `refused: ${String(error.message)}`; }
  must(inProfile.some(name => name.toLowerCase().startsWith(".agend")), "with an empty Directory nothing appeared in the profile folder: the reading of the code was wrong");
  return `Directory left empty: created ${empty.name}, and in the profile folder appeared: ${inProfile.slice(0, 6).join(", ")}. A folder that does not exist: ${mistyped}; its first message: ${turn}`;
}
// Claude Code says "not signed in" when it is asked: what the Runtime card says, whether an agent can be created, and what a message to an existing agent gives.
async function saysNotSignedIn() {
  writeFileSync(join(claude.beside, "signed-out"), "");
  const { clis } = await claude.call("POST", "/ui/windows-cli/probe", { force: true }), found = clis.find(cli => cli.id === "claude-code");
  let created;
  try { const made = await createAsTheForm(formBody("Claude signed out", "read-only", join(claude.test, "work"))); created = `created ${made.name}`; }
  catch (error) { created = `refused: ${String(error.message)}`; }
  const seen = await turnOf(claude.agents["read-only"]);
  must(found?.authenticated === false && found.runnable === false, `the card does not say "not signed in": signed in ${found?.authenticated}, usable ${found?.runnable}`);
  return `the card: usable ${found.runnable}, reason ${JSON.stringify(found.reason ?? "")}. A new agent: ${created}. A message to the agent that exists: ${seen.said}`;
}

let fleet;
try {
  // CLAUDE_ONLY=1 leaves out the steps before the Claude Code ones: they need nothing from them (their fleet is started anew).
  if (process.env.CLAUDE_ONLY !== "1") {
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
  // S-444: the fleet shows a program on this computer who it is. The asker has only this folder's files and the port.
  await step("the fleet proves who it is", async () => {
    const { FLEET_IDENTITY_PATH, newFleetIdentityChallenge, verifyFleetIdentityProof } = await import(pathToFileURL(resolve("dist/fleet-identity-proof.js")).href);
    const json = { "Content-Type": "application/json" }, challenge = newFleetIdentityChallenge(), lock = owner();
    must(lock?.pid === fleet.child.pid && typeof lock.nonce === "string", "fleet.lock does not name the fleet");
    const answer = await ask(FLEET_IDENTITY_PATH, { method: "POST", headers: json, body: JSON.stringify({ challenge }) });
    must(answer.status === 200, `no proof: ${answer.status}`);
    const body = await answer.json(), facts = { port, challenge, nonce: lock.nonce, pid: lock.pid };
    must(Object.keys(body).join() === "proof", "the answer holds more than the proof");
    must(verifyFleetIdentityProof(token(), facts, body.proof), "the proof does not fit this folder's token, lock and port");
    must(!verifyFleetIdentityProof(token(), { ...facts, nonce: randomBytes(16).toString("hex") }, body.proof), "the proof also fits another lock record");
    must(!verifyFleetIdentityProof(token(), { ...facts, pid: lock.pid + 1 }, body.proof) && !verifyFleetIdentityProof(token(), { ...facts, port: port + 1 }, body.proof), "the proof also fits another process or port");
    // A request that did not come straight from this computer gets what an unknown path gets, and no proof.
    const text = async response => `${response.status} ${await response.text()}`;
    const unknown = await text(await ask("/auth/no-such-thing", { method: "POST", headers: json, body: "{}" }));
    const forwarded = await text(await ask(FLEET_IDENTITY_PATH, { method: "POST", headers: { ...json, "X-Forwarded-For": "203.0.113.9" }, body: JSON.stringify({ challenge }) }));
    must(forwarded === unknown && unknown.startsWith("404 "), `a forwarded request was answered differently from an unknown path: ${forwarded.slice(0, 3)} against ${unknown.slice(0, 3)}`);
    return "a right answer verifies; a wrong nonce, process or port does not; a forwarded request gets the unknown path's answer";
  });
  await step("the dashboard loads after signing in", async () => {
    const before = await ask("/ui", { headers: { Accept: "text/html" } });
    must(!appScript(await before.text()), "the dashboard is served without a sign-in");
    const { cookie } = await signIn();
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
  }
  if (process.platform === "win32") {
    await step("a stand-in Claude Code is found and usable, laid out as on the test PC", claudeFound);
    await step("a Claude Code agent made as the dashboard makes it, Directory filled in, read-only: it answers twice and the profile folder stays empty", () => claudeAgentAnswers("read-only", "work"));
    await step("the same with file access", () => claudeAgentAnswers("workspace-write", "work-edit"));
    await step("the real Claude Code 2.1.355 understands those arguments, says that nobody is signed in, and writes nothing into the profile folder", realClaudeTakesThem);
    await step("recorded: what a message gives when the sign-in has run out", signInRanOut);
    await step("recorded: Directory left empty, and a folder that does not exist", directoryMistakes);
    await step("recorded: what happens when Claude Code says it is not signed in", saysNotSignedIn);
    await step("and the fleet stops cleanly after them", () => stopCleanly("stop-5", claude.own));
  }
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
