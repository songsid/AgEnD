// S-602, an extra that was not asked for: does Claude Code, NOT signed in, already report its tools when it starts?
//
//   node claude-start-report.mjs <test folder> <source checkout>
//
// s602-run.mjs decides its pass by Claude Code's own start report, made by a direct start with AgEnD's own arguments
// for a browser. On the PC that start comes after the person's sign-in, so a fault in it would cost their time. Here
// the same start is made with nobody signed in, with the same lines as in s602-run.mjs:
//   - if Claude Code prints its start report anyway, this shows on a real Windows what AgEnD's arguments do: which of
//     the browser's tools it is offered, and whether it shows the browser's server as connected;
//   - if it prints none without an account, this says so, and nothing is learned or lost.
// IT DECIDES NOTHING. It is not the signed-in run and does not stand in for it. Only its safety checks can fail.
// Behind the door is a stand-in, as in s602-run.mjs: no browser. Claude Code's config folder is a new, empty one.
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { holdsLinkQuery, safeText } from "./cut-links.mjs";

const [testArg, srcArg] = process.argv.slice(2);
if (!testArg || !srcArg) { console.error("usage: node claude-start-report.mjs <test folder> <source checkout>"); process.exit(2); }
if (process.platform !== "win32" || process.env.GITHUB_ACTIONS !== "true") { console.error("this check is for GitHub's Windows machine only"); process.exit(2); }
const test = resolve(testArg), src = resolve(srcArg), out = resolve(process.env.OUT ?? "s602-checks");
mkdirSync(out, { recursive: true });
const lines = [];
const say = text => { lines.push(text); console.log(text); };
const checks = [];
const check = (name, ok, info = "") => { checks.push({ name, ok: ok === true, info: String(info) }); say(`${ok === true ? "PASS" : "FAIL"} ${name}${info === "" ? "" : ` (${info})`}`); };
const yesNo = value => (value ? "yes" : "no");

const rules = await import(pathToFileURL(join(src, "dist", "agent-browser-link.js")).href);
const providers = await import(pathToFileURL(join(src, "dist", "windows-cli-providers.js")).href);
const worker = await import(pathToFileURL(join(src, "dist", "windows-cli-worker.js")).href);
const playwrightCli = join(src, "apps", "desktop", "node_modules", "@playwright", "mcp", "cli.js");
const claudeExe = join(test, "data", "appdata", "npm", "node_modules", "@anthropic-ai", "claude-code-win32-x64", "claude.exe");
const folderEnv = JSON.parse(readFileSync(join(test, "desktop.json"), "utf8")).runtime.env;
const SIXTEEN = [...rules.AGENT_BROWSER_TOOLS], NINE = [...rules.AGENT_BROWSER_DENIED_TOOLS];
const scratch = mkdtempSync(join(tmpdir(), "s602-start-"));
const home = join(scratch, "home"), own = join(scratch, "message"), work = join(scratch, "work"), configDir = join(scratch, "claude-config"), agent = "s602-check";
for (const dir of [own, work, configDir]) mkdirSync(dir, { recursive: true });
const hex = randomBytes(16).toString("hex"), secret = randomBytes(32).toString("base64url");
const scrub = text => String(text).split(hex).join("<path>").split(secret).join("<secret>");

// The stand-in door of s602-run.mjs, and the file in the app's form and place.
let asked = 0;
const door = createServer((_request, response) => { asked += 1; response.writeHead(404, { "Content-Length": "0", Connection: "close" }).end(); });
await new Promise((done, fail) => { door.once("error", fail); door.listen(0, "127.0.0.1", done); });
try {
  const file = rules.agentBrowserFile(home, agent);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ browser: { cdpEndpoint: `ws://127.0.0.1:${door.address().port}/${hex}`, cdpHeaders: { Authorization: `Bearer ${secret}` } } }, null, 2)}\n`, { flag: "wx" });
  const link = rules.readAgentBrowserFile(home, agent);
  if (typeof link !== "object") throw new Error("AgEnD does not read the stand-in's file as a browser that is on");
  // From here to the start: the lines of s602-run.mjs, with this script's folders.
  const copy = rules.writeAgentBrowserCopy({ ...link, cli: playwrightCli }, own);
  const launch = { nodePath: process.execPath, cliPath: playwrightCli, playwrightConfigPath: copy.playwrightConfigPath, configPath: join(own, "mcp.json"), serverName: `agend_browser_${randomBytes(6).toString("hex")}`, tools: rules.AGENT_BROWSER_TOOLS, denied: rules.AGENT_BROWSER_DENIED_TOOLS };
  writeFileSync(launch.configPath, JSON.stringify(providers.nativeMcpServerConfig(undefined, launch)), { mode: 0o600, flag: "wx" });
  const built = providers.buildNativeInvocation({ cli: "claude-code", cwd: work, prompt: "Reply with the single word: ok", sandbox: "workspace-write" }, { browser: launch });
  const env = { ...worker.nativeCliEnvironment(folderEnv), CLAUDE_CONFIG_DIR: configDir };
  say(`the arguments AgEnD builds: ${built.args.length}; among them --strict-mcp-config: ${yesNo(built.args.includes("--strict-mcp-config"))}, --mcp-config: ${yesNo(built.args.includes("--mcp-config"))}, --allowedTools: ${yesNo(built.args.includes("--allowedTools"))}, --disallowedTools: ${yesNo(built.args.includes("--disallowedTools"))}`);
  const began = Date.now();
  const ran = spawnSync(claudeExe, built.args, { cwd: work, env, input: built.stdin ?? "", encoding: "utf8", timeout: 180_000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  say(`Claude Code, not signed in, ended with exit code ${ran.status ?? "none"}${ran.error ? ` (${String(ran.error.code ?? ran.error.message).slice(0, 60)})` : ""} after ${Math.round((Date.now() - began) / 1000)} s; the door was asked ${asked} times`);
  // Its events, by kind only; and its start report if there is one.
  let init = null;
  const kinds = [];
  for (const line of String(ran.stdout ?? "").split("\n")) {
    let event = null;
    try { event = JSON.parse(line); } catch { continue; }
    if (event === null || typeof event !== "object") continue;
    kinds.push(`${String(event.type).slice(0, 30)}${event.subtype ? `/${String(event.subtype).slice(0, 40)}` : ""}`);
    if (event.type === "system" && event.subtype === "init" && init === null) init = event;
    if (event.type === "result") say(`its result event: is_error ${String(event.is_error)}; it says: ${safeText(scrub(String(event.result ?? "")).replace(/\s+/g, " ").slice(0, 160))}`);
  }
  say(`the kinds of events it printed: ${kinds.join(", ").slice(0, 600) || "none that can be read"}`);
  if (init === null) {
    say(`RESULT: without an account Claude Code prints NO start report here. Nothing is learned. The last of its error output: ${String(ran.stderr ?? "").split(/\r?\n/).filter(Boolean).slice(-4).map(line => safeText(scrub(line))).join(" / ").slice(-500) || "nothing"}`);
  } else {
    const reported = [...new Set((init.tools ?? []).map(String).filter(name => name.includes("browser_")).map(name => name.replace(/^mcp__agend_browser_[0-9a-f]{12}__/, "")))].sort();
    const missing = SIXTEEN.filter(name => !reported.includes(name)), denied = NINE.filter(name => reported.includes(name)), other = reported.filter(name => !SIXTEEN.includes(name) && !NINE.includes(name));
    const server = (init.mcp_servers ?? []).find(entry => String(entry.name) === launch.serverName);
    say(`RESULT: without an account Claude Code DOES print its start report here (${(init.tools ?? []).length} tools in all).`);
    say(`  tools with browser_ in it: ${reported.length}: ${reported.join(", ").slice(0, 900) || "none"}`);
    say(`  missing of the sixteen: ${missing.join(", ") || "none"}; of the nine denied: ${denied.join(", ") || "none"}; on neither list: ${other.join(", ").slice(0, 300) || "none"}`);
    say(`  its servers: ${(init.mcp_servers ?? []).map(entry => `${String(entry.name).replace(/[0-9a-f]{12}$/, "<id>").slice(0, 60)} ${String(entry.status).slice(0, 30)}`).join(", ") || "none reported"}`);
    say(`  it shows the browser's server as connected: ${server ? yesNo(server.status === "connected") : "it does not name that server"}`);
    say("  This is what a start WITHOUT an account reports. Whether a signed-in start reports the same is what the run on the PC shows.");
  }
  // Afterwards: nobody is signed in, and no sign-in file is in that config folder.
  const status = spawnSync(claudeExe, ["auth", "status"], { env: { ...folderEnv, CLAUDE_CONFIG_DIR: configDir }, cwd: work, encoding: "utf8", timeout: 60_000, windowsHide: true });
  let signedIn = null;
  for (const match of String(status.stdout ?? "").matchAll(/\{[^{}]*\}/g)) { try { const answer = JSON.parse(match[0]); if (typeof answer.loggedIn === "boolean") signedIn = answer.loggedIn; } catch { /* not the answer */ } }
  check("afterwards Claude Code says it is not signed in, and its config folder holds no sign-in file", signedIn === false && !existsSync(join(configDir, ".credentials.json")), `signed in: ${signedIn === null ? "could not be told" : yesNo(signedIn)}`);
} catch (error) { say(`RESULT: the start could not be made (${safeText(scrub(String(error?.message ?? error)).slice(0, 200))}). Nothing is learned.`); }
finally { door.closeAllConnections(); await new Promise(done => door.close(() => done())); try { rmSync(scratch, { recursive: true, force: true }); } catch { /* the machine is thrown away */ } }

const clean = !holdsLinkQuery(lines.join("\n"));
check("nothing of a link's query is in what was printed or kept", clean);
if (clean) writeFileSync(join(out, "claude-start-report.txt"), `${lines.join("\n")}\n`);
const failed = checks.filter(entry => !entry.ok).map(entry => entry.name);
writeFileSync(join(out, "claude-start-report-result.json"), `${JSON.stringify({ ok: failed.length === 0, total: checks.length, failed, checks }, null, 2)}\n`);
process.exit(failed.length === 0 ? 0 : 1);
