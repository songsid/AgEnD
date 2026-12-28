// S-602: does the pinned Playwright MCP name its tools with nothing behind the door?
//
//   node playwright-tool-list.mjs <source checkout>
//
// The server is started twice, each time by the command AgEnD gives Claude Code (nativeMcpServerConfig) with
// AgEnD's own copy of the config (writeAgentBrowserCopy), made from a file in the app's form:
//   A. the file points at a closed port on 127.0.0.1;
//   B. it points at a stand-in door as s602-run.mjs opens one: a listener that answers every request with an
//      empty 404 and does nothing else.
// Each time: the handshake, then the tool list. Expected both times: exactly AgEnD's sixteen allowed names and its
// nine denied ones, 25 in all. In B it is also counted how often the door was asked meanwhile (expected: never),
// and one tool is called, to see what a call does with nothing behind the door (expected: an error, soon).
// No Claude Code, no account, no browser. Nothing here is secret: the door's address and its random secret open nothing.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const src = resolve(process.argv[2] ?? "."), out = resolve(process.env.OUT ?? "s602-checks");
mkdirSync(out, { recursive: true });
const checks = [];
const check = (name, ok, info = "") => { checks.push({ name, ok: ok === true, info: String(info) }); console.log(`${ok === true ? "PASS" : "FAIL"} ${name}${info === "" ? "" : ` (${info})`}`); };
const sleep = ms => new Promise(done => setTimeout(done, ms));
const rules = await import(pathToFileURL(join(src, "dist", "agent-browser-link.js")).href);
const providers = await import(pathToFileURL(join(src, "dist", "windows-cli-providers.js")).href);
const playwrightCli = join(src, "apps", "desktop", "node_modules", "@playwright", "mcp", "cli.js");
const expected = [...rules.AGENT_BROWSER_TOOLS, ...rules.AGENT_BROWSER_DENIED_TOOLS].sort();
check("AgEnD's two lists are sixteen and nine names, 25 different ones", rules.AGENT_BROWSER_TOOLS.length === 16 && rules.AGENT_BROWSER_DENIED_TOOLS.length === 9 && new Set(expected).size === 25);
const scratch = mkdtempSync(join(tmpdir(), "s602-tools-"));

/** A port on 127.0.0.1 that nothing listens on: one that was just given out and closed again. */
const closedPort = () => new Promise((done, fail) => { const probe = net.createServer(); probe.once("error", fail); probe.listen(0, "127.0.0.1", () => { const { port } = probe.address(); probe.close(() => done(port)); }); });
/** The stand-in door of s602-run.mjs, and a count of the requests it got. */
const standIn = () => new Promise((done, fail) => {
  const door = { asked: 0, port: 0, close: () => new Promise(closed => { server.closeAllConnections(); server.close(() => closed()); }) };
  const server = createServer((_request, response) => { door.asked += 1; response.writeHead(404, { "Content-Length": "0", Connection: "close" }).end(); });
  server.once("error", fail);
  server.listen(0, "127.0.0.1", () => { door.port = server.address().port; done(door); });
});

/** Playwright MCP as a child process speaking JSON-RPC, one message per line. */
function client(command, args, cwd) {
  const child = spawn(command, args, { cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const waiting = new Map();
  let buffer = "", next = 1, errorTail = "", gone = false;
  child.stdout.on("data", chunk => {
    buffer += chunk.toString("utf8");
    for (let at = buffer.indexOf("\n"); at >= 0; at = buffer.indexOf("\n")) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      let message = null;
      try { message = JSON.parse(line); } catch { continue; }
      const asked = typeof message?.id === "number" ? waiting.get(message.id) : undefined;
      if (asked === undefined) continue;
      waiting.delete(message.id);
      asked(message);
    }
  });
  child.stderr.on("data", chunk => { errorTail = (errorTail + chunk.toString("utf8")).slice(-1500); });
  for (const stream of [child.stdin, child.stdout, child.stderr]) stream.on("error", () => { /* the request below says what is missing */ });
  child.on("error", () => { gone = true; });
  child.on("exit", () => { gone = true; for (const asked of waiting.values()) asked({ error: { message: "the server ended" } }); waiting.clear(); });
  const send = message => { try { child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`); } catch { /* ended */ } };
  return {
    errorTail: () => errorTail,
    notify: (method, params) => send({ method, params }),
    /** The answer's `result`, or an Error: the server's own refusal, its end, or no answer in time. */
    request: (method, params, ms) => new Promise(done => {
      if (gone) { done(new Error("the server is not running")); return; }
      const id = next++;
      const limit = setTimeout(() => { waiting.delete(id); done(new Error(`no answer to ${method} within ${ms} ms`)); }, ms);
      waiting.set(id, message => { clearTimeout(limit); done(message.error !== undefined ? new Error(String(message.error.message ?? "refused")) : message.result); });
      send({ id, method, params });
    }),
    end: async () => {
      try { child.stdin.end(); } catch { /* closed */ }
      for (let look = 0; look < 25 && !gone; look += 1) await sleep(200);
      if (!gone) spawnSync(join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 30_000 });
    },
  };
}

async function oneCase(label, port, door) {
  const home = join(scratch, label, "home"), own = join(scratch, label, "message"), agent = "s602-check";
  const hex = randomBytes(16).toString("hex"), secret = randomBytes(32).toString("base64url");
  const scrub = text => String(text).split(hex).join("<path>").split(secret).join("<secret>");
  // The file, in the app's form and place, written as the stand-in of s602-run.mjs writes it.
  const file = rules.agentBrowserFile(home, agent);
  mkdirSync(dirname(file), { recursive: true });
  mkdirSync(own, { recursive: true });
  writeFileSync(file, `${JSON.stringify({ browser: { cdpEndpoint: `ws://127.0.0.1:${port}/${hex}`, cdpHeaders: { Authorization: `Bearer ${secret}` } } }, null, 2)}\n`, { flag: "wx" });
  const link = rules.readAgentBrowserFile(home, agent);
  check(`${label}: AgEnD reads the file as a browser that is on`, typeof link === "object");
  if (typeof link !== "object") return;
  // AgEnD's one question to the door, which decides whether it attaches a browser's tools at all.
  const answers = await rules.agentBrowserDoorAnswers(link.endpoint);
  if (door === null) check(`${label}: AgEnD's question to a closed port is answered: no (so AgEnD itself would attach nothing here)`, answers === false);
  else check(`${label}: the stand-in door answers AgEnD's one question as the app's door does`, answers === true);
  const askedBefore = door?.asked ?? 0;
  // From the link to the command: AgEnD's own copy of the config, and the command AgEnD puts into Claude Code's file.
  const copy = rules.writeAgentBrowserCopy({ ...link, cli: playwrightCli }, own);
  const launch = { nodePath: process.execPath, cliPath: playwrightCli, playwrightConfigPath: copy.playwrightConfigPath, configPath: join(own, "mcp.json"), serverName: `agend_browser_${randomBytes(6).toString("hex")}`, tools: rules.AGENT_BROWSER_TOOLS, denied: rules.AGENT_BROWSER_DENIED_TOOLS };
  const server = providers.nativeMcpServerConfig(undefined, launch).mcpServers[launch.serverName];
  const mcp = client(server.command, server.args, own);
  try {
    const began = Date.now();
    const hello = await mcp.request("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "agend-s602-check", version: "0" } }, 60_000);
    check(`${label}: the server answers the handshake`, !(hello instanceof Error), hello instanceof Error ? `${hello.message}; the last of its error output: ${scrub(mcp.errorTail()).replace(/\s+/g, " ").slice(-300)}` : `${Date.now() - began} ms, server ${String(hello?.serverInfo?.name ?? "?").slice(0, 40)} ${String(hello?.serverInfo?.version ?? "?").slice(0, 40)}`);
    if (hello instanceof Error) return;
    mcp.notify("notifications/initialized", {});
    const asked = Date.now();
    const listed = await mcp.request("tools/list", {}, 60_000);
    const names = listed instanceof Error ? [] : (listed?.tools ?? []).map(tool => String(tool.name)).sort();
    const missing = expected.filter(name => !names.includes(name)), extra = names.filter(name => !expected.includes(name));
    check(`${label}: the server names its tools with nothing behind the door`, !(listed instanceof Error) && names.length > 0, listed instanceof Error ? listed.message : `${names.length} names after ${Date.now() - asked} ms`);
    check(`${label}: they are exactly AgEnD's sixteen and nine`, !(listed instanceof Error) && missing.length === 0 && extra.length === 0, `missing: ${missing.join(", ") || "none"}; not on AgEnD's lists: ${extra.join(", ").slice(0, 400) || "none"}`);
    console.log(`  ${label}: the names: ${names.join(", ").slice(0, 1500)}`);
    if (door === null) return;
    check(`${label}: the door was not asked during the handshake and the tool list`, door.asked === askedBefore, `asked ${door.asked - askedBefore} times`);
    // One call, of a tool that changes nothing: what happens with nothing behind the door.
    const called = Date.now();
    const answer = await mcp.request("tools/call", { name: "browser_tabs", arguments: { action: "list" } }, 60_000);
    const took = Date.now() - called, text = answer instanceof Error ? answer.message : (answer?.content ?? []).map(part => String(part?.text ?? "")).join(" ");
    check(`${label}: a tool call with nothing behind the door ends as an error within 30 s`, (answer instanceof Error || answer?.isError === true) && took < 30_000 && !/no answer to tools\/call/.test(text),
      `${took} ms; the door was asked ${door.asked - askedBefore} times; it says: ${scrub(text).replace(/\s+/g, " ").slice(0, 300)}`);
  } finally { await mcp.end(); }
}

try {
  await oneCase("A, a closed port", await closedPort(), null);
  const door = await standIn();
  try { await oneCase("B, the stand-in door", door.port, door); } finally { await door.close(); }
} catch (error) { check("the check ran to its end", false, String(error?.message ?? error).slice(0, 300)); }
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* the machine is thrown away */ }
const failed = checks.filter(entry => !entry.ok).map(entry => entry.name);
writeFileSync(join(out, "tool-list-result.json"), `${JSON.stringify({ ok: failed.length === 0, total: checks.length, failed, checks }, null, 2)}\n`);
console.log(failed.length === 0 ? `the tool list check passed: ${checks.length} of ${checks.length}` : `the tool list check FAILED: ${failed.length} of ${checks.length}`);
process.exit(failed.length === 0 ? 0 : 1);
