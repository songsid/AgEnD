// S-467: a stand-in for Claude Code in the Windows check of "an agent uses its agent browser". It is not Claude Code:
// no account, no model, no network beyond this computer.
//
// It answers the commands AgEnD's Windows worker uses (--version, --help, auth status, --print), and for each message
// it writes down, beside itself in started.jsonl, what a real Claude Code would have been started with:
//   - its arguments, its working folder, and the names of any PLAYWRIGHT* variables it was given
//   - the MCP file AgEnD named, and the Playwright config that file's browser server names, with the door's secret
//     and the door's path cut out before anything is written
// When that MCP file names a browser server (agend_browser_*), it starts the server exactly as named, as Claude Code
// would (same program, arguments and working folder, its own environment), and uses it as the message says:
//   browse:<url>          browser_navigate, then browser_snapshot
//   tabs                  browser_tabs, list
//   shot:<file name>      browser_take_screenshot with that file name
// What the tools answered goes into started.jsonl and, in short, into the stand-in's own answer.
// It decides nothing about which tools are allowed: that is Claude Code's part, by the arguments recorded here.
"use strict";
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { appendFileSync, readFileSync } = require("node:fs");
const { join } = require("node:path");

const args = process.argv.slice(2);
const line = event => process.stdout.write(JSON.stringify(event) + "\n");
const record = entry => { try { appendFileSync(join(__dirname, "started.jsonl"), JSON.stringify(entry) + "\n"); } catch { /* the check then sees no record, and says so */ } };
const valueOf = flag => { const at = args.indexOf(flag); return at >= 0 ? args[at + 1] : undefined; };
/** The door's secret and its path never reach a record: what stays is the shape. */
const cut = text => String(text).replace(/Bearer [A-Za-z0-9_-]{20,}/g, "Bearer [cut]").replace(/(ws:\/\/127\.0\.0\.1:\d+\/)[0-9a-f]{32}/g, "$1[cut]");

/** A small MCP client over the server's standard input and output: one JSON message per line. */
function startServer(entry) {
  const child = spawn(entry.command, entry.args, { cwd: process.cwd(), env: process.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const pending = new Map();
  let buffer = "", nextId = 1, stderr = "";
  child.stdout.on("data", chunk => {
    buffer += chunk.toString("utf8");
    for (;;) {
      const end = buffer.indexOf("\n");
      if (end < 0) break;
      const text = buffer.slice(0, end).trim(); buffer = buffer.slice(end + 1);
      if (!text) continue;
      let message; try { message = JSON.parse(text); } catch { continue; }
      const waiting = pending.get(message.id);
      if (waiting) { pending.delete(message.id); waiting(message); }
    }
  });
  child.stderr.on("data", chunk => { stderr = (stderr + chunk.toString("utf8")).slice(-1500); });
  child.once("exit", () => { for (const waiting of pending.values()) waiting({ error: { message: "the server exited" } }); pending.clear(); });
  child.once("error", error => { for (const waiting of pending.values()) waiting({ error: { message: String(error.code ?? error.message) } }); pending.clear(); });
  const send = message => { try { child.stdin.write(JSON.stringify(message) + "\n"); } catch { /* it ended */ } };
  const request = (method, params, ms) => new Promise(done => {
    const id = nextId++;
    const limit = setTimeout(() => { pending.delete(id); done({ error: { message: `no answer within ${ms} ms` } }); }, ms);
    pending.set(id, message => { clearTimeout(limit); done(message); });
    send({ jsonrpc: "2.0", id, method, params });
  });
  /** A tool's answer as text, and whether the tool called it an error. */
  const call = async (name, toolArgs, ms = 40_000) => {
    const began = Date.now(), answer = await request("tools/call", { name, arguments: toolArgs }, ms);
    const text = answer.error ? String(answer.error.message) : (answer.result?.content ?? []).filter(part => part.type === "text").map(part => part.text).join("\n");
    return { tool: name, error: Boolean(answer.error) || answer.result?.isError === true, ms: Date.now() - began, text: cut(text).slice(0, 1500) };
  };
  return {
    pid: child.pid,
    async open() {
      const hello = await request("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "agend-stand-in-claude", version: "0" } }, 30_000);
      if (hello.error) return { ok: false, why: String(hello.error.message), stderr: cut(stderr) };
      send({ jsonrpc: "2.0", method: "notifications/initialized", params: {} });
      const listed = await request("tools/list", {}, 30_000);
      return { ok: !listed.error, tools: (listed.result?.tools ?? []).map(tool => tool.name) };
    },
    call,
    close() { try { child.stdin.end(); } catch { /* gone */ } setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, 3000).unref(); return new Promise(done => { child.once("exit", done); setTimeout(done, 5000).unref(); }); },
  };
}

if (args.includes("--version")) console.log("2.1.355 (Claude Code)");
else if (args.includes("--help")) {
  // The flags AgEnD looks for in the real help text before it calls the CLI usable and able to take its tools.
  console.log("stand-in: --print --output-format --input-format --permission-prompts --permission-mode --tools --strict-mcp-config --mcp-config --allowedTools --setting-sources --settings --resume");
} else if (args.includes("auth") && args.includes("status")) console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai" }));
else if (args.includes("--print")) {
  const resumed = valueOf("--resume") ?? null;
  let message = "";
  process.stdin.setEncoding("utf8").on("data", part => { message += part; }).on("end", async () => {
    // Looked at before anything is cut: does an argument hold the door's address or its secret?
    const entry = { args: args.map(cut), secretInArguments: /Bearer [A-Za-z0-9_-]{20,}|ws:\/\//.test(args.join(" ")), cwd: process.cwd(), playwrightVariables: Object.keys(process.env).filter(name => /^playwright/i.test(name)).sort(), browserSentence: /turned your agent browser on/.test(message), mcp: null, playwrightConfig: null, browser: null };
    let said = "no browser tools in this turn";
    try {
      const mcpFile = valueOf("--mcp-config");
      const config = mcpFile && !mcpFile.trim().startsWith("{") ? JSON.parse(readFileSync(mcpFile, "utf8")) : { mcpServers: {} };
      entry.mcp = { file: mcpFile ?? null, servers: Object.fromEntries(Object.entries(config.mcpServers ?? {}).map(([name, server]) => [name, { command: server.command, args: (server.args ?? []).map(cut), keys: Object.keys(server).sort() }])) };
      const browserName = Object.keys(config.mcpServers ?? {}).find(name => name.startsWith("agend_browser_"));
      if (browserName) {
        const server = config.mcpServers[browserName], playwrightFile = server.args[server.args.indexOf("--config") + 1];
        // Kept: the keys and the shape. Cut: the secret and the door's path.
        entry.playwrightConfig = { file: playwrightFile, content: JSON.parse(cut(readFileSync(playwrightFile, "utf8"))) };
        const client = startServer(server), opened = await client.open();
        entry.browser = { server: browserName, opened: opened.ok, why: opened.why, toolsOffered: opened.tools?.length ?? 0, offersCodeTool: opened.tools?.includes("browser_run_code_unsafe") ?? null, calls: [] };
        if (opened.ok) {
          const url = /browse:(http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9/_?=&.-]*)/.exec(message)?.[1];
          if (url) { entry.browser.calls.push(await client.call("browser_navigate", { url })); entry.browser.calls.push(await client.call("browser_snapshot", {})); }
          if (/\btabs\b/.test(message)) entry.browser.calls.push(await client.call("browser_tabs", { action: "list" }));
          for (const found of message.matchAll(/shot:(\S+)/g)) entry.browser.calls.push(await client.call("browser_take_screenshot", { filename: found[1] }));
          const marks = [...new Set(entry.browser.calls.flatMap(call => call.text.match(/PAGE-MARK-[A-Z0-9]+/g) ?? []))];
          said = `browser tools used: ${entry.browser.calls.map(call => `${call.tool}${call.error ? " (error)" : ""}`).join(", ") || "none"}; seen: ${marks.join(" ") || "nothing"}`;
        } else said = `the browser's server did not open: ${opened.why}`;
        await client.close();
      }
    } catch (error) { entry.failed = cut(String(error?.message ?? error)).slice(0, 400); said = `the stand-in failed: ${entry.failed}`; }
    record(entry);
    const marker = message.match(/marker-[0-9a-f]{8}/g)?.at(-1) ?? "no marker";
    const session_id = resumed ?? randomUUID(), text = `${resumed ? "same" : "new"} conversation ${marker}; ${said}`;
    line({ type: "system", subtype: "init", session_id });
    line({ type: "assistant", session_id, message: { role: "assistant", content: [{ type: "text", text }] } });
    line({ type: "result", subtype: "success", is_error: false, result: text, session_id });
  });
} else { console.error("stand-in: unknown command"); process.exitCode = 2; }
