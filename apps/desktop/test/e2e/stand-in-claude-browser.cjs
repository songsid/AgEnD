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
// The record is written as the message goes, one line per step with the message's own id (`run`): "start" before the
// server is started, "opened" when it answered, one "call" after each tool, "end" last. A message that is ended from
// outside, or whose tool never answers, then still shows how far it came. Each tool gets 12 seconds.
// One thing is added to the server's environment that Claude Code would not add: DEBUG=pw:api, so that the server's
// own error output says what it was doing when a tool does not answer. Its last lines are kept, cut like the rest.
// It decides nothing about which tools are allowed: that is Claude Code's part, by the arguments recorded here.
//
// S-599: like Claude Code, it prints its START REPORT first (the `system`/`init` event), after its servers have
// answered and before it uses any tool: the tools it would show its model (the browser server's own, without the
// ones named in --disallowedTools, as `mcp__<server>__<tool>`) and each server with its state. AgEnD's worker reads
// that report and ends the message at its start when it must. A word in the message makes the report a wrong one:
//   report:extra     a tool of the browser's server that is on neither of AgEnD's lists
//   report:denied    one of the nine denied tools, as if the flag had been ignored
//   report:other     a browser tool of another server (also with the browser off: a Playwright added by hand)
//   report:odd       a tool whose name holds characters that are not shown to a person
//   report:pending   the browser's server shown as still starting
//   report:failed    the browser's server shown as failed, with none of its tools
//   report:none      no report at all
//   report:second    a good report, and a second one with a tool too many
//   report:split     a good report in two pieces, after two lines that are no report
//   report:last      a good report, and as the very last thing printed, with no line end after it, a second one
//                    with a tool too many; then it closes its output and goes on running, as a program can
// After a report it waits 1.5 seconds before its first tool, only when such a word was given: a real Claude Code
// needs its model's answer before any tool, and this leaves the worker the least time a model would.
"use strict";
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const CALL_MS = 12_000;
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
  const child = spawn(entry.command, entry.args, { cwd: process.cwd(), env: { ...process.env, DEBUG: "pw:api" }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const pending = new Map();
  let buffer = "", nextId = 1, stderr = "", exited = null;
  const began = Date.now();
  child.stdin.on("error", () => { /* the server ended: the calls say so */ });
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
  child.stderr.on("data", chunk => { stderr = (stderr + chunk.toString("utf8")).slice(-4000); });
  child.once("exit", (code, signal) => { exited = { code, signal, afterMs: Date.now() - began }; for (const waiting of pending.values()) waiting({ error: { message: "the server exited" } }); pending.clear(); });
  child.once("error", error => { for (const waiting of pending.values()) waiting({ error: { message: String(error.code ?? error.message) } }); pending.clear(); });
  const send = message => { try { child.stdin.write(JSON.stringify(message) + "\n"); } catch { /* it ended */ } };
  const request = (method, params, ms) => new Promise(done => {
    if (exited !== null) { done({ error: { message: "the server has exited" } }); return; }
    const id = nextId++;
    const limit = setTimeout(() => { pending.delete(id); done({ error: { message: `no answer within ${ms} ms` } }); }, ms);
    pending.set(id, message => { clearTimeout(limit); done(message); });
    send({ jsonrpc: "2.0", id, method, params });
  });
  /** A tool's answer as text, and whether the tool called it an error. */
  const call = async (name, toolArgs, ms = CALL_MS) => {
    const began = Date.now(), answer = await request("tools/call", { name, arguments: toolArgs }, ms);
    const text = answer.error ? String(answer.error.message) : (answer.result?.content ?? []).filter(part => part.type === "text").map(part => part.text).join("\n");
    const failed = Boolean(answer.error) || answer.result?.isError === true;
    // With a tool that failed or did not answer: what the server said last on its error output.
    return { tool: name, error: failed, ms: Date.now() - began, text: cut(text).slice(0, 1500), ...(failed ? { serverSaid: cut(stderr).slice(-1500) } : {}) };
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
    state: () => ({ exited, saidLast: cut(stderr).slice(-2500) }),
    // A server that has ended already has nothing to wait for. These timers keep the stand-in alive: without that it
    // would end by itself, with no answer and no record, while it waits for a server that is gone.
    close() { if (exited !== null) return Promise.resolve(); try { child.stdin.end(); } catch { /* gone */ } const kill = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, 3000); return new Promise(done => { const limit = setTimeout(done, 5000); child.once("exit", () => { clearTimeout(kill); clearTimeout(limit); done(); }); }); },
  };
}

if (args.includes("--version")) console.log("2.1.355 (Claude Code)");
else if (args.includes("--help")) {
  // The flags AgEnD looks for in the real help text before it calls the CLI usable and able to take its tools.
  console.log("stand-in: --print --output-format --input-format --permission-prompts --permission-mode --tools --strict-mcp-config --mcp-config --allowedTools --disallowedTools --setting-sources --settings --resume");
} else if (args.includes("auth") && args.includes("status")) console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai" }));
else if (args.includes("--print")) {
  const resumed = valueOf("--resume") ?? null;
  let message = "";
  process.stdin.setEncoding("utf8").on("data", part => { message += part; }).on("end", async () => {
    // Looked at before anything is cut: does an argument hold the door's address or its secret?
    const run = randomUUID(), began = Date.now(), session_id = resumed ?? randomUUID();
    const variant = /\breport:([a-z]+)\b/.exec(message)?.[1] ?? "";
    const pause = ms => new Promise(done => setTimeout(done, ms));
    /** The start report, as Claude Code prints it. `own`: the browser server's name and what it offered, or null. */
    const report = async own => {
      const deniedAt = args.indexOf("--disallowedTools"), denied = deniedAt < 0 ? [] : String(args[deniedAt + 1]).split(",");
      let tools = ["Read", "Glob", "Grep", "Edit", "Write", "Bash"], servers = [];
      if (own !== null) {
        tools = [...tools, ...own.tools.map(name => `mcp__${own.name}__${name}`).filter(name => !denied.includes(name))];
        servers = [{ name: own.name, status: own.ok ? "connected" : "failed" }];
        if (variant === "extra") tools.push(`mcp__${own.name}__browser_new_thing`);
        if (variant === "denied") tools.push(`mcp__${own.name}__browser_evaluate`);
        if (variant === "odd") tools.push(`mcp__${own.name}__browser_<b>&x y`);
        if (variant === "pending") servers[0].status = "pending";
        if (variant === "failed") { servers[0].status = "failed"; tools = tools.filter(name => !name.startsWith(`mcp__${own.name}__`)); }
      }
      if (variant === "other") { tools.push("mcp__playwright__browser_navigate"); servers.push({ name: "playwright", status: "connected" }); }
      const event = JSON.stringify({ type: "system", subtype: "init", session_id, tools, mcp_servers: servers });
      // What this report holds, for the run's own checks: each browser tool in it that is not one of the browser
      // server's allowed ones (that server's id cut), and each server with its state.
      const shape = (names, printed) => ({ variant, printed, tools: names.length,
        ownTools: own === null ? 0 : names.filter(name => name.startsWith(`mcp__${own.name}__`)).length,
        notAllowed: names.filter(name => name.includes("__browser_") && (own === null || !name.startsWith(`mcp__${own.name}__`) || denied.includes(name) || !own.tools.includes(name.slice(`mcp__${own.name}__`.length)))).map(name => (own === null ? name : name.replace(own.name, "<own>")).slice(0, 80)),
        servers: servers.map(server => `${server.name.replace(/[0-9a-f]{12}$/, "<id>")} ${server.status}`) });
      step("report", { report: shape(tools, variant !== "none") });
      // No report: like a Claude Code that prints none, it speaks first (a real one prints the model's message,
      // with the tool it asks for, before that tool runs), and only then goes on to its tools.
      if (variant === "none") { step("spoke", {}); line({ type: "assistant", session_id, message: { role: "assistant", content: [{ type: "text", text: "(no start report was printed)" }] } }); await pause(1500); return; }
      if (variant === "split") {
        process.stdout.write('Warning: a line that is no event\n{"type":"system","subtype":"hook_started"}\n' + event.slice(0, 40));
        await pause(200);
        process.stdout.write(event.slice(40) + "\n");
      } else process.stdout.write(event + "\n");
      if (variant === "last") {
        // The last bytes of the output, with no line end, and then the output is closed. The stand-in stays: a
        // program that has closed its output need not be ending, and this one goes on to ask for a tool below.
        const more = [...tools, `mcp__${own?.name ?? "x"}__browser_new_thing`];
        step("report", { report: { ...shape(more, true), last: true } });
        await pause(300);
        process.stdout.write(JSON.stringify({ type: "system", subtype: "init", session_id, tools: more, mcp_servers: servers }));
        process.stdout.end();
        step("closed", {});
      }
      if (variant === "second") { await pause(300); const more = [...tools, `mcp__${own?.name ?? "x"}__browser_new_thing`]; step("report", { report: { ...shape(more, true), second: true } }); line({ type: "system", subtype: "init", session_id, tools: more, mcp_servers: servers }); }
      // The least time a model takes before it can ask for a tool.
      if (variant !== "") await pause(1500);
    };
    const step = (kind, value) => record({ run, kind, atMs: Date.now() - began, ...value });
    const entry = { args: args.map(cut), secretInArguments: /Bearer [A-Za-z0-9_-]{20,}|ws:\/\//.test(args.join(" ")), cwd: process.cwd(), playwrightVariables: Object.keys(process.env).filter(name => /^playwright/i.test(name)).sort(), browserSentence: /turned your agent browser on/.test(message), mcp: null, playwrightConfig: null, browser: null };
    let said = "no browser tools in this turn", client = null;
    try {
      const mcpFile = valueOf("--mcp-config");
      const config = mcpFile && !mcpFile.trim().startsWith("{") ? JSON.parse(readFileSync(mcpFile, "utf8")) : { mcpServers: {} };
      entry.mcp = { file: mcpFile ?? null, servers: Object.fromEntries(Object.entries(config.mcpServers ?? {}).map(([name, server]) => [name, { command: server.command, args: (server.args ?? []).map(cut), keys: Object.keys(server).sort() }])) };
      const browserName = Object.keys(config.mcpServers ?? {}).find(name => name.startsWith("agend_browser_"));
      if (browserName) {
        const server = config.mcpServers[browserName], playwrightFile = server.args[server.args.indexOf("--config") + 1];
        // Kept: the keys and the shape. Cut: the secret and the door's path.
        entry.playwrightConfig = { file: playwrightFile, content: JSON.parse(cut(readFileSync(playwrightFile, "utf8"))) };
      }
      // Written before anything is started: a message that never ends still shows what it was started with.
      step("start", { entry, pid: process.pid });
      if (!browserName) await report(null);
      if (browserName) {
        client = startServer(config.mcpServers[browserName]);
        const opened = await client.open(), calls = [];
        step("server", { serverPid: client.pid ?? null });
        // Written before the report is printed: a stand-in that is ended for its report still shows that its server had opened.
        step("opened", { browser: { server: browserName, opened: opened.ok, why: opened.why, toolsOffered: opened.tools?.length ?? 0, toolNames: (opened.tools ?? []).slice(0, 200).map(name => String(name).slice(0, 80)), offersCodeTool: opened.tools?.includes("browser_run_code_unsafe") ?? null } });
        if (opened.ok) {
          // "calling" is written before the tool is asked for, "call" when it has answered: a stand-in that is ended
          // while a tool runs then still shows that it had asked for one.
          const use = async (name, toolArgs) => { step("calling", { tool: name }); const done = await client.call(name, toolArgs); calls.push(done); step("call", { call: done }); };
          const url = /browse:(http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9/_?=&.-]*)/.exec(message)?.[1];
          if (url) { await use("browser_navigate", { url }); await use("browser_snapshot", {}); }
          if (/\btabs\b/.test(message)) await use("browser_tabs", { action: "list" });
          for (const found of message.matchAll(/shot:(\S+)/g)) await use("browser_take_screenshot", { filename: found[1] });
          const marks = [...new Set(calls.flatMap(call => call.text.match(/PAGE-MARK-[A-Z0-9]+/g) ?? []))];
          said = `browser tools used: ${calls.map(call => `${call.tool}${call.error ? " (error)" : ""}`).join(", ") || "none"}; seen: ${marks.join(" ") || "nothing"}`;
        } else said = `the browser's server did not open: ${opened.why}`;
        await client.close();
      }
    } catch (error) { entry.failed = cut(String(error?.message ?? error)).slice(0, 400); said = `the stand-in failed: ${entry.failed}`; step("failed", { failed: entry.failed }); }
    step("end", { said, server: client?.state() ?? null });
    // A stand-in that failed does not give the message's marker back: its failure must not read as an answer.
    const marker = entry.failed ? "no marker, the stand-in failed" : message.match(/marker-[0-9a-f]{8}/g)?.at(-1) ?? "no marker";
    const text = `${resumed ? "same" : "new"} conversation ${marker}; ${said}`;
    // report:last: the output is closed already; a stand-in that got this far was not ended, and says nothing more.
    if (variant === "last") return;
    line({ type: "assistant", session_id, message: { role: "assistant", content: [{ type: "text", text }] } });
    line({ type: "result", subtype: "success", is_error: false, result: text, session_id });
  });
} else { console.error("stand-in: unknown command"); process.exitCode = 2; }
