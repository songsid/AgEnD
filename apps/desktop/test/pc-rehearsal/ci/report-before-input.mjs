// S-599, a measurement for the guard's design: does Claude Code print its start report BEFORE it has read its input?
//
//   node report-before-input.mjs <test folder> <source checkout>
//
// The guard will read the start report of each message and end the message if it names a browser tool that is not
// allowed. Today AgEnD's worker writes the prompt to Claude Code's input at once. If the report comes before the
// input is read, the worker can hold the prompt back until the report has passed, and "before the model's first
// turn" is then true by construction. If it comes only after the prompt, the guard can only say "at its start".
//
// So: Claude Code 2.1.355 is started as in claude-start-report.mjs (AgEnD's own arguments, a stand-in door, an empty
// config folder, nobody signed in), but NOTHING is written to its input for 10 seconds. Then the prompt is written
// and the input closed, as the worker does it. Recorded: when the start report came, and what came after.
// IT DECIDES NOTHING and only its safety checks can fail. No account, no model turn: Claude Code ends with "Not logged in".
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { holdsLinkQuery, safeText } from "./cut-links.mjs";

const HOLD_MS = 10_000;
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
const scratch = mkdtempSync(join(tmpdir(), "s602-hold-"));
const home = join(scratch, "home"), own = join(scratch, "message"), work = join(scratch, "work"), configDir = join(scratch, "claude-config"), agent = "s602-check";
for (const dir of [own, work, configDir]) mkdirSync(dir, { recursive: true });
const hex = randomBytes(16).toString("hex"), secret = randomBytes(32).toString("base64url");
const scrub = text => String(text).split(hex).join("<path>").split(secret).join("<secret>");

const door = createServer((_request, response) => { response.writeHead(404, { "Content-Length": "0", Connection: "close" }).end(); });
await new Promise((done, fail) => { door.once("error", fail); door.listen(0, "127.0.0.1", done); });
try {
  const file = rules.agentBrowserFile(home, agent);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ browser: { cdpEndpoint: `ws://127.0.0.1:${door.address().port}/${hex}`, cdpHeaders: { Authorization: `Bearer ${secret}` } } }, null, 2)}\n`, { flag: "wx" });
  const link = rules.readAgentBrowserFile(home, agent);
  if (typeof link !== "object") throw new Error("AgEnD does not read the stand-in's file as a browser that is on");
  const copy = rules.writeAgentBrowserCopy({ ...link, cli: playwrightCli }, own);
  const launch = { nodePath: process.execPath, cliPath: playwrightCli, playwrightConfigPath: copy.playwrightConfigPath, configPath: join(own, "mcp.json"), serverName: `agend_browser_${randomBytes(6).toString("hex")}`, tools: rules.AGENT_BROWSER_TOOLS, denied: rules.AGENT_BROWSER_DENIED_TOOLS };
  writeFileSync(launch.configPath, JSON.stringify(providers.nativeMcpServerConfig(undefined, launch)), { mode: 0o600, flag: "wx" });
  const built = providers.buildNativeInvocation({ cli: "claude-code", cwd: work, prompt: "Reply with the single word: ok", sandbox: "workspace-write" }, { browser: launch });
  const env = { ...worker.nativeCliEnvironment(folderEnv), CLAUDE_CONFIG_DIR: configDir };
  say(`AgEnD hands the prompt over on the input: ${yesNo(typeof built.stdin === "string" && built.stdin.length > 0)} (${String(built.stdin ?? "").length} characters); its arguments name --input-format text: ${yesNo(built.args.join(" ").includes("--input-format text"))}`);

  // Started as the worker starts it: pipes, no shell. Nothing is written for the first 10 seconds.
  const began = Date.now(), events = [];
  let buffer = "", errorBytes = 0, errorTail = "", wroteAt = null, exitCode = null, exitedAt = null;
  const child = spawn(claudeExe, built.args, { cwd: work, env, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  child.stdout.setEncoding("utf8").on("data", chunk => {
    buffer += chunk;
    for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
      const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
      let event = null;
      try { event = JSON.parse(line); } catch { events.push({ at: Date.now() - began, kind: "a line that is no event" }); continue; }
      events.push({ at: Date.now() - began, kind: `${String(event?.type).slice(0, 30)}${event?.subtype ? `/${String(event.subtype).slice(0, 40)}` : ""}`, tools: Array.isArray(event?.tools) ? event.tools.length : null });
    }
  });
  child.stderr.setEncoding("utf8").on("data", chunk => { errorBytes += chunk.length; errorTail = (errorTail + chunk).slice(-2000); });
  for (const stream of [child.stdin, child.stdout, child.stderr]) stream.on("error", () => { /* the record says what came */ });
  child.on("error", () => { exitedAt ??= Date.now() - began; });
  const closed = new Promise(done => child.on("close", code => { exitCode = code; exitedAt = Date.now() - began; done(); }));

  await Promise.race([closed, sleep(HOLD_MS)]);
  const reportHeld = events.find(event => event.kind === "system/init");
  const beforeWrite = events.map(event => `${event.kind} at ${event.at} ms`);
  say(`in the first ${HOLD_MS / 1000} s, with nothing written to the input: ${beforeWrite.join(", ") || "no event at all"}; the program had ended by itself: ${yesNo(exitedAt !== null)}`);
  if (exitedAt === null) {
    wroteAt = Date.now() - began;
    await new Promise(done => { try { child.stdin.end(built.stdin ?? "", "utf8", () => done()); } catch { done(); } });
    await Promise.race([closed, sleep(120_000)]);
    if (exitedAt === null) { spawnSync(join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 30_000 }); await Promise.race([closed, sleep(10_000)]); }
  }
  const report = events.find(event => event.kind === "system/init");
  say(`the prompt was written and the input closed at ${wroteAt === null ? "no time: the program had ended" : `${wroteAt} ms`}; the program ended at ${exitedAt === null ? "no time: it was ended here" : `${exitedAt} ms`} with exit code ${exitCode ?? "none"}`);
  say(`all events, in order: ${events.map(event => `${event.kind} at ${event.at} ms${event.tools === null ? "" : ` (${event.tools} tools)`}`).join(", ") || "none"}`);
  if (errorBytes > 0) say(`its error output, ${errorBytes} characters, the last lines: ${errorTail.split(/\r?\n/).filter(Boolean).slice(-3).map(line => safeText(scrub(line))).join(" / ").slice(-400)}`);
  if (reportHeld) say(`RESULT: the start report came ${reportHeld.at} ms after the start, BEFORE anything was written to the input. The worker can hold the prompt back until it has read the report.`);
  else if (report && wroteAt !== null) say(`RESULT: the start report came only AFTER the prompt was written and the input closed: ${report.at - wroteAt} ms after that. Holding the prompt back is not possible this way; the guard can only act "at its start".`);
  else say("RESULT: no start report came at all in this run. Nothing is learned.");

  const status = spawnSync(claudeExe, ["auth", "status"], { env: { ...folderEnv, CLAUDE_CONFIG_DIR: configDir }, cwd: work, encoding: "utf8", timeout: 60_000, windowsHide: true });
  let signedIn = null;
  for (const match of String(status.stdout ?? "").matchAll(/\{[^{}]*\}/g)) { try { const answer = JSON.parse(match[0]); if (typeof answer.loggedIn === "boolean") signedIn = answer.loggedIn; } catch { /* not the answer */ } }
  check("afterwards Claude Code says it is not signed in, and its config folder holds no sign-in file", signedIn === false && !existsSync(join(configDir, ".credentials.json")), `signed in: ${signedIn === null ? "could not be told" : yesNo(signedIn)}`);
} catch (error) { say(`RESULT: the measurement could not be made (${safeText(scrub(String(error?.message ?? error)).slice(0, 200))}). Nothing is learned.`); }
finally { door.closeAllConnections(); await new Promise(done => door.close(() => done())); try { rmSync(scratch, { recursive: true, force: true }); } catch { /* the machine is thrown away */ } }

const clean = !holdsLinkQuery(lines.join("\n"));
check("nothing of a link's query is in what was printed or kept", clean);
if (clean) writeFileSync(join(out, "report-before-input.txt"), `${lines.join("\n")}\n`);
const failed = checks.filter(entry => !entry.ok).map(entry => entry.name);
writeFileSync(join(out, "report-before-input-result.json"), `${JSON.stringify({ ok: failed.length === 0, total: checks.length, failed, checks }, null, 2)}\n`);
process.exit(failed.length === 0 ? 0 : 1);
