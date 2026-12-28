// S-599, three measurements for the guard's design. The guard will read the start report of each message and end
// the message if it names a browser tool that is not allowed.
//
//   node report-before-input.mjs <test folder> <source checkout>
//
// Claude Code 2.1.355 is started each time as in claude-start-report.mjs: AgEnD's own arguments, a stand-in door, an
// empty config folder, nobody signed in. So there is no model turn: Claude Code ends with "Not logged in".
//
//   a) NO INPUT FOR 10 SECONDS, then the prompt is written and the input closed, as AgEnD's worker does it at once
//      today. Does the start report come before the input is read? Does Claude Code go on by itself when no input
//      comes? Is the late prompt still taken? If the report comes first and the prompt is still taken, the worker
//      can hold the prompt back until it has read the report.
//   b) A BROWSER SERVER THAT STARTS 8 SECONDS LATE, the prompt written at once. Does the report wait for the server,
//      or does it show it as pending, with its tools missing? The server is Playwright MCP behind a small program
//      that waits before it starts it.
//   c) THE NORMAL START, FIVE TIMES, the prompt written at once: the server's state in each report.
//
// IT DECIDES NOTHING: only its safety checks can fail. No account, no model turn, no browser.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { holdsLinkQuery, safeText } from "./cut-links.mjs";

const HOLD_MS = 10_000, SLOW_MS = 8_000;
const [testArg, srcArg] = process.argv.slice(2);
if (!testArg || !srcArg) { console.error("usage: node report-before-input.mjs <test folder> <source checkout>"); process.exit(2); }
if (process.platform !== "win32" || process.env.GITHUB_ACTIONS !== "true") { console.error("this check is for GitHub's Windows machine only"); process.exit(2); }
const test = resolve(testArg), src = resolve(srcArg), out = resolve(process.env.OUT ?? "s602-checks");
mkdirSync(out, { recursive: true });
const lines = [];
const say = text => { lines.push(text); console.log(text); };
const checks = [];
const check = (name, ok, info = "") => { checks.push({ name, ok: ok === true, info: String(info) }); say(`${ok === true ? "PASS" : "FAIL"} ${name}${info === "" ? "" : ` (${info})`}`); };
const yesNo = value => (value ? "yes" : "no");
const sleep = ms => new Promise(done => setTimeout(done, ms));

const rules = await import(pathToFileURL(join(src, "dist", "agent-browser-link.js")).href);
const providers = await import(pathToFileURL(join(src, "dist", "windows-cli-providers.js")).href);
const worker = await import(pathToFileURL(join(src, "dist", "windows-cli-worker.js")).href);
const playwrightCli = join(src, "apps", "desktop", "node_modules", "@playwright", "mcp", "cli.js");
const claudeExe = join(test, "data", "appdata", "npm", "node_modules", "@anthropic-ai", "claude-code-win32-x64", "claude.exe");
const folderEnv = JSON.parse(readFileSync(join(test, "desktop.json"), "utf8")).runtime.env;
const taskkill = join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
const scratch = mkdtempSync(join(tmpdir(), "s602-hold-"));
const hex = randomBytes(16).toString("hex"), secret = randomBytes(32).toString("base64url");
const scrub = text => String(text).split(hex).join("<path>").split(secret).join("<secret>");
// The program that starts the real server late: it waits, then runs it with this program's own input and output.
const late = join(scratch, "late-server.mjs");
writeFileSync(late, 'import { spawn } from "node:child_process";\nconst [ms, ...rest] = process.argv.slice(2);\nsetTimeout(() => { const child = spawn(process.execPath, rest, { stdio: "inherit", windowsHide: true }); child.on("exit", code => process.exit(code ?? 0)); child.on("error", () => process.exit(1)); }, Number(ms));\n');

const door = createServer((_request, response) => { response.writeHead(404, { "Content-Length": "0", Connection: "close" }).end(); });
await new Promise((done, fail) => { door.once("error", fail); door.listen(0, "127.0.0.1", done); });
const home = join(scratch, "home"), agent = "s602-check";
let made = 0;

/** One start. `holdMs`: how long nothing is written to the input. `slowMs`: how late the browser's server starts. */
async function start(label, { holdMs = 0, slowMs = 0, configDir }) {
  made += 1;
  const own = join(scratch, `message-${made}`), work = join(scratch, `work-${made}`);
  for (const dir of [own, work, configDir]) mkdirSync(dir, { recursive: true });
  const link = rules.readAgentBrowserFile(home, agent);
  if (typeof link !== "object") throw new Error("AgEnD does not read the stand-in's file as a browser that is on");
  const copy = rules.writeAgentBrowserCopy({ ...link, cli: playwrightCli }, own);
  const launch = { nodePath: process.execPath, cliPath: playwrightCli, playwrightConfigPath: copy.playwrightConfigPath, configPath: join(own, "mcp.json"), serverName: `agend_browser_${randomBytes(6).toString("hex")}`, tools: rules.AGENT_BROWSER_TOOLS, denied: rules.AGENT_BROWSER_DENIED_TOOLS };
  // AgEnD's own file for Claude Code. For the late server only the command is another: the same server behind the waiting program.
  const config = providers.nativeMcpServerConfig(undefined, launch);
  if (slowMs > 0) { const entry = config.mcpServers[launch.serverName]; config.mcpServers[launch.serverName] = { command: entry.command, args: [late, String(slowMs), ...entry.args] }; }
  writeFileSync(launch.configPath, JSON.stringify(config), { mode: 0o600, flag: "wx" });
  const built = providers.buildNativeInvocation({ cli: "claude-code", cwd: work, prompt: "Reply with the single word: ok", sandbox: "workspace-write" }, { browser: launch });
  const env = { ...worker.nativeCliEnvironment(folderEnv), CLAUDE_CONFIG_DIR: configDir };

  const began = Date.now(), events = [];
  let buffer = "", errorBytes = 0, errorTail = "", wroteAt = null, exitCode = null, exitedAt = null;
  // Started as the worker starts it: pipes, no shell.
  const child = spawn(claudeExe, built.args, { cwd: work, env, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  child.stdout.setEncoding("utf8").on("data", chunk => {
    buffer += chunk;
    for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
      const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
      let event = null;
      try { event = JSON.parse(line); } catch { events.push({ at: Date.now() - began, kind: "a line that is no event" }); continue; }
      const entry = { at: Date.now() - began, kind: `${String(event?.type).slice(0, 30)}${event?.subtype ? `/${String(event.subtype).slice(0, 40)}` : ""}` };
      if (event?.type === "system" && event?.subtype === "init") {
        const server = (Array.isArray(event.mcp_servers) ? event.mcp_servers : []).find(one => String(one?.name) === launch.serverName);
        entry.report = { server: server ? String(server.status).slice(0, 30) : "not named", ours: (Array.isArray(event.tools) ? event.tools : []).filter(name => String(name).startsWith(`mcp__${launch.serverName}__`)).length, all: Array.isArray(event.tools) ? event.tools.length : -1 };
      }
      events.push(entry);
    }
  });
  child.stderr.setEncoding("utf8").on("data", chunk => { errorBytes += chunk.length; errorTail = (errorTail + chunk).slice(-2000); });
  for (const stream of [child.stdin, child.stdout, child.stderr]) stream.on("error", () => { /* the record says what came */ });
  child.on("error", () => { exitedAt ??= Date.now() - began; });
  const closed = new Promise(done => child.on("close", code => { exitCode = code; exitedAt = Date.now() - began; done(); }));
  const shown = list => list.map(event => `${event.kind} at ${event.at} ms${event.report ? ` (the browser's server: ${event.report.server}; its tools: ${event.report.ours}; tools in all: ${event.report.all})` : ""}`).join(", ");

  say("");
  say(`== ${label} ==`);
  if (holdMs > 0) {
    await Promise.race([closed, sleep(holdMs)]);
    say(`in the first ${holdMs / 1000} s, with nothing written to the input: ${shown(events) || "no event at all"}; the program had ended by itself: ${yesNo(exitedAt !== null)}`);
  }
  const before = events.length;
  if (exitedAt === null) {
    wroteAt = Date.now() - began;
    await new Promise(done => { try { child.stdin.end(built.stdin ?? "", "utf8", () => done()); } catch { done(); } });
    await Promise.race([closed, sleep(120_000)]);
    if (exitedAt === null) { spawnSync(taskkill, ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 30_000 }); await Promise.race([closed, sleep(10_000)]); }
  }
  say(`the prompt (${String(built.stdin ?? "").length} characters) was written and the input closed at ${wroteAt === null ? "no time: the program had ended" : `${wroteAt} ms`}; events after that: ${shown(events.slice(before)) || "none"}`);
  say(`the program ended at ${exitedAt === null ? "no time: it was ended here" : `${exitedAt} ms`} with exit code ${exitCode ?? "none"}; start reports in all: ${events.filter(event => event.report).length}`);
  if (errorBytes > 0) say(`its error output, ${errorBytes} characters, the last lines: ${errorTail.split(/\r?\n/).filter(Boolean).slice(-3).map(line => safeText(scrub(line))).join(" / ").slice(-400)}`);
  try { rmSync(own, { recursive: true, force: true }); } catch { /* the machine is thrown away */ }
  return { events, wroteAt, exitedAt, held: events.slice(0, before) };
}

/** Afterwards: nobody is signed in, and no sign-in file is in that config folder. */
function notSignedIn(label, configDir) {
  const status = spawnSync(claudeExe, ["auth", "status"], { env: { ...folderEnv, CLAUDE_CONFIG_DIR: configDir }, cwd: scratch, encoding: "utf8", timeout: 60_000, windowsHide: true });
  let signedIn = null;
  for (const match of String(status.stdout ?? "").matchAll(/\{[^{}]*\}/g)) { try { const answer = JSON.parse(match[0]); if (typeof answer.loggedIn === "boolean") signedIn = answer.loggedIn; } catch { /* not the answer */ } }
  check(`${label}: afterwards Claude Code says it is not signed in, and its config folder holds no sign-in file`, signedIn === false && !existsSync(join(configDir, ".credentials.json")), `signed in: ${signedIn === null ? "could not be told" : yesNo(signedIn)}`);
}

try {
  const file = rules.agentBrowserFile(home, agent);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ browser: { cdpEndpoint: `ws://127.0.0.1:${door.address().port}/${hex}`, cdpHeaders: { Authorization: `Bearer ${secret}` } } }, null, 2)}\n`, { flag: "wx" });

  // a) Nothing on the input for 10 seconds.
  const configA = join(scratch, "config-a");
  const a = await start("a) no input for 10 seconds, then the prompt", { holdMs: HOLD_MS, configDir: configA });
  const heldReport = a.held.find(event => event.report), anyReport = a.events.find(event => event.report);
  const wentOn = a.held.some(event => event.kind.startsWith("assistant") || event.kind.startsWith("result")) || (a.wroteAt === null);
  const after = a.events.slice(a.held.length);
  if (heldReport && !wentOn) say(`RESULT a: the start report came ${heldReport.at} ms after the start, BEFORE anything was written to the input, and Claude Code waited for its input. After the late prompt it went on: ${yesNo(after.some(event => event.kind.startsWith("result")))}.`);
  else if (heldReport) say(`RESULT a: the start report came ${heldReport.at} ms after the start with nothing written, but Claude Code did NOT wait for its input: it went on or ended by itself. Holding the prompt back is not safe.`);
  else if (anyReport && a.wroteAt !== null) say(`RESULT a: the start report came only AFTER the prompt was written and the input closed, ${anyReport.at - a.wroteAt} ms after that. Holding the prompt back is not possible; the guard can act only "at its start".`);
  else say("RESULT a: no start report came at all. Nothing is learned.");
  notSignedIn("a", configA);

  // b) The browser's server starts 8 seconds late.
  const configB = join(scratch, "config-b");
  const b = await start(`b) the browser's server starts ${SLOW_MS / 1000} seconds late, the prompt at once`, { slowMs: SLOW_MS, configDir: configB });
  const reportsB = b.events.filter(event => event.report);
  if (reportsB.length === 0) say("RESULT b: no start report came. Nothing is learned.");
  else say(`RESULT b: the report came at ${reportsB[0].at} ms and shows the late server as "${reportsB[0].report.server}" with ${reportsB[0].report.ours} of its tools. ${reportsB[0].at >= SLOW_MS ? "It waited for the server." : "It did NOT wait for the server."}`);
  notSignedIn("b", configB);

  // c) The normal start, five times, in one config folder (the first start finds it empty, the others do not).
  const configC = join(scratch, "config-c"), states = [];
  for (let run = 1; run <= 5; run += 1) {
    const c = await start(`c) a normal start, the prompt at once: ${run} of 5`, { configDir: configC });
    const report = c.events.find(event => event.report);
    states.push(report ? `${report.report.server} with ${report.report.ours} tools at ${report.at} ms` : "no report");
  }
  say("");
  say(`RESULT c: the browser's server in the five reports: ${states.join("; ")}`);
  notSignedIn("c", configC);
} catch (error) { say(`RESULT: the measurement could not be finished (${safeText(scrub(String(error?.message ?? error)).slice(0, 200))}).`); }
finally { door.closeAllConnections(); await new Promise(done => door.close(() => done())); try { rmSync(scratch, { recursive: true, force: true }); } catch { /* the machine is thrown away */ } }

const clean = !holdsLinkQuery(lines.join("\n"));
check("nothing of a link's query is in what was printed or kept", clean);
if (clean) writeFileSync(join(out, "report-before-input.txt"), `${lines.join("\n")}\n`);
const failed = checks.filter(entry => !entry.ok).map(entry => entry.name);
writeFileSync(join(out, "report-before-input-result.json"), `${JSON.stringify({ ok: failed.length === 0, total: checks.length, failed, checks }, null, 2)}\n`);
process.exit(failed.length === 0 ? 0 : 1);
