// S-599: the stand-in for Claude Code that the Windows run uses, started here for real with a browser server attached
// (a small one of this test's own, in place of Playwright MCP), and its two pipes given to the very function the
// worker gives a program's pipes to, with the start guard in between.
// The Windows run costs a machine and a review each time. This shows on Linux, before one is spent, that for every
// case of that run the stand-in prints what the case says it prints, in the order the run's checks rely on, and
// that the guard gives the answer the case expects. It does not show the worker: that is the Windows run's part.
import { spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { AGENT_BROWSER_DENIED_TOOLS, AGENT_BROWSER_TOOLS, agentBrowserStartGuard, type AgentBrowserStartEnd } from "../src/agent-browser-link.js";
import { guardProgramOutput } from "../src/windows-cli-worker.js";

const SERVER = "agend_browser_0123456789ab";
const dir = mkdtempSync(join(tmpdir(), "agend-s599-stand-in-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const standInSource = join(__dirname, "..", "apps", "desktop", "test", "e2e", "stand-in-claude-browser.cjs");
// A browser server that offers the 25 names and answers a call, speaking as Playwright MCP does: one JSON message per line.
const server = join(dir, "server.cjs");
writeFileSync(server, `const names = ${JSON.stringify([...AGENT_BROWSER_TOOLS, ...AGENT_BROWSER_DENIED_TOOLS])};
let buffer = "";
process.stdin.setEncoding("utf8").on("data", part => {
  buffer += part;
  for (let at = buffer.indexOf("\\n"); at >= 0; at = buffer.indexOf("\\n")) {
    const line = buffer.slice(0, at); buffer = buffer.slice(at + 1);
    let message; try { message = JSON.parse(line); } catch { continue; }
    if (typeof message.id !== "number") continue;
    const result = message.method === "initialize" ? { protocolVersion: "2025-03-26", capabilities: {}, serverInfo: { name: "fixture", version: "0" } }
      : message.method === "tools/list" ? { tools: names.map(name => ({ name, inputSchema: {} })) }
      : { content: [{ type: "text", text: "called " + message.params.name }] };
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }) + "\\n");
  }
}).on("end", () => process.exit(0));
`);
const playwrightConfig = join(dir, "playwright.json"), attached = join(dir, "mcp-attached.json"), none = join(dir, "mcp-none.json");
writeFileSync(playwrightConfig, JSON.stringify({ browser: { cdpEndpoint: `ws://127.0.0.1:9/${"ab".repeat(16)}`, cdpHeaders: { Authorization: `Bearer ${"A".repeat(43)}` } } }));
writeFileSync(attached, JSON.stringify({ mcpServers: { [SERVER]: { command: process.execPath, args: [server, "--config", playwrightConfig] } } }));
writeFileSync(none, JSON.stringify({ mcpServers: {} }));
const denied = AGENT_BROWSER_DENIED_TOOLS.map(tool => `mcp__${SERVER}__${tool}`).join(",");

interface Ran { output: string; events: Array<{ type?: string; subtype?: string }>; steps: string[]; record: Array<Record<string, any>>; code: number | null;
  /** What the guard said, through `guardProgramOutput`, as the worker would hear it. Null: nothing, the message goes on. */ end: AgentBrowserStartEnd | null;
  /** What was passed on to AgEnD: everything up to an end, and nothing after it. */ passed: string }
/**
 * One message to the stand-in, as AgEnD's worker starts it: with a browser its pipes go through the guard, without
 * one they are passed on unread. Nobody ends the stand-in here, so it runs to its own end; `output` is all it printed.
 */
const run = (message: string, withBrowser = true): Promise<Ran> => new Promise((resolve, reject) => {
  // The stand-in writes its record beside itself. Each start runs from a copy in a new folder of its own, so the
  // record it reads back holds this start's lines and no other's: nothing is looked up by a process id, which the
  // system may give out again.
  const own = mkdtempSync(join(dir, "start-")), standIn = join(own, "stand-in-claude-browser.cjs");
  copyFileSync(standInSource, standIn);
  const marker = `marker-${Math.random().toString(16).slice(2, 10).padEnd(8, "0")}`;
  const child = spawn(process.execPath, [standIn, "--print", "--mcp-config", withBrowser ? attached : none, ...(withBrowser ? ["--disallowedTools", denied] : [])], { cwd: dir, stdio: ["pipe", "pipe", "pipe"] });
  let output = "", passed = "", end: AgentBrowserStartEnd | null = null;
  const limit = setTimeout(() => { child.kill(); reject(new Error(`the stand-in did not end within 20 s for: ${message}`)); }, 20_000);
  guardProgramOutput(child, withBrowser ? agentBrowserStartGuard(SERVER) : undefined, said => { end = said; }, (pipe, chunk) => { if (pipe === "stdout") passed += chunk; });
  child.stdout.on("data", (part: string) => { output += part; });
  child.on("error", reject);
  child.on("close", code => {
    clearTimeout(limit);
    const events = output.split("\n").map(line => { try { return JSON.parse(line) as { type?: string; subtype?: string }; } catch { return null; } }).filter((event): event is { type?: string; subtype?: string } => event !== null && typeof event === "object");
    // This start's record: every line in its own folder's file. It must hold one start, this program's, and one run's lines.
    const record = readFileSync(join(own, "started.jsonl"), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as Record<string, any>);
    const starts = record.filter(line => line.kind === "start");
    if (starts.length !== 1 || starts[0]!.pid !== child.pid || record.some(line => line.run !== starts[0]!.run)) { reject(new Error(`the record of this start is not its own: ${starts.length} starts for: ${message}`)); return; }
    resolve({ output, events, steps: record.map(line => String(line.kind)), record, code, end, passed });
  });
  child.stdin.end(`Please answer with ${marker}. ${message}`);
});
/** What the start guard would say of an output if a browser had been attached: read whole, and then ended. */
const wouldSay = (output: string): AgentBrowserStartEnd | null => { const guard = agentBrowserStartGuard(SERVER); return guard.read(output) ?? guard.end(); };
const kinds = (ran: Ran): string[] => ran.events.map(event => `${event.type}${event.subtype ? `/${event.subtype}` : ""}`);

describe("S-599: the stand-in for Claude Code prints what each case of the Windows run says, and the guard answers as that case expects", () => {
  it("a message with a browser and no word: the report comes first, names exactly the sixteen, and the guard lets it go on", async () => {
    const ran = await run("tabs");
    expect(ran.code).toBe(0);
    expect(kinds(ran)).toEqual(["system/init", "assistant", "result/success"]);
    const report = ran.events[0] as { tools?: string[]; mcp_servers?: unknown };
    expect((report.tools ?? []).filter(name => name.includes("browser_")).sort()).toEqual(AGENT_BROWSER_TOOLS.map(tool => `mcp__${SERVER}__${tool}`).sort());
    expect(report.mcp_servers).toEqual([{ name: SERVER, status: "connected" }]);
    expect(ran.end).toBeNull();
    expect(ran.passed).toBe(ran.output);
    // The record's order, which the run's checks rely on: the server and "opened" before the report, a tool only after it.
    expect(ran.steps).toEqual(["start", "server", "opened", "report", "calling", "call", "end"]);
  });

  const ended: Array<[string, AgentBrowserStartEnd, string[]]> = [
    ["extra", { reason: "tool", tool: "browser_new_thing" }, ["start", "server", "opened", "report"]],
    ["denied", { reason: "tool", tool: "browser_evaluate" }, ["start", "server", "opened", "report"]],
    ["other", { reason: "tool", tool: "mcp__playwright__browser_navigate" }, ["start", "server", "opened", "report"]],
    ["odd", { reason: "tool", tool: "" }, ["start", "server", "opened", "report"]],
    ["pending", { reason: "not-ready" }, ["start", "server", "opened", "report"]],
    ["second", { reason: "tool", tool: "browser_new_thing" }, ["start", "server", "opened", "report", "report"]],
    ["none", { reason: "no-report" }, ["start", "server", "opened", "report", "spoke"]],
  ];
  it.each(ended)("report:%s is a message the guard must end, and everything the run's checks read is written before the stand-in's first tool", async (word, end, before) => {
    // Nobody ends the stand-in here, so it goes on to its tool after its 1.5 seconds: what matters is what came BEFORE that.
    const ran = await run(`report:${word} tabs`);
    expect(ran.end).toEqual(end);
    // From the end on nothing of the output was passed on, though the stand-in went on printing.
    expect(ran.output.length).toBeGreaterThan(ran.passed.length);
    expect(ran.passed).not.toContain("browser tools used");
    const firstTool = ran.steps.indexOf("calling");
    expect(firstTool).toBeGreaterThan(0);
    expect(ran.steps.slice(0, firstTool)).toEqual(before);
    // The 1.5 seconds between the report and the first tool, in which the worker ends a real run.
    const at = (kind: string): number => Number(ran.record.filter(line => line.kind === kind).at(-1)!.atMs);
    expect(Number(ran.record.find(line => line.kind === "calling")!.atMs) - at("report")).toBeGreaterThanOrEqual(1400);
    // What the run compares its own expectation with.
    const report = ran.record.filter(line => line.kind === "report").at(-1)!.report as { variant: string; printed: boolean; second?: boolean };
    expect(report.variant).toBe(word);
    expect(report.printed).toBe(word !== "none");
    if (word === "second") expect(report.second).toBe(true);
    expect(ran.record.find(line => line.kind === "opened")!.browser.opened).toBe(true);
    expect(typeof ran.record.find(line => line.kind === "server")!.serverPid).toBe("number");
  });

  it("report:failed and report:split are messages the guard lets go on", async () => {
    const failed = await run("report:failed");
    expect(failed.end).toBeNull();
    expect(failed.passed).toBe(failed.output);
    expect(kinds(failed)).toEqual(["system/init", "assistant", "result/success"]);
    expect((failed.events[0] as { mcp_servers?: unknown }).mcp_servers).toEqual([{ name: SERVER, status: "failed" }]);
    expect(failed.steps).toEqual(["start", "server", "opened", "report", "end"]);
    const split = await run("report:split tabs");
    expect(split.end).toBeNull();
    expect(split.passed).toBe(split.output);
    expect(split.output.startsWith("Warning: a line that is no event\n")).toBe(true);
    expect(kinds(split)).toEqual(["system/hook_started", "system/init", "assistant", "result/success"]);
    expect(split.steps).toEqual(["start", "server", "opened", "report", "calling", "call", "end"]);
    expect(split.output).toContain("browser tools used: browser_tabs");
  });

  it("without a browser, report:other names a browser tool of another server, as a Playwright added by hand would", async () => {
    const ran = await run("report:other", false);
    expect(kinds(ran)).toEqual(["system/init", "assistant", "result/success"]);
    const report = ran.events[0] as { tools?: string[]; mcp_servers?: unknown };
    expect((report.tools ?? []).filter(name => name.includes("browser_"))).toEqual(["mcp__playwright__browser_navigate"]);
    expect(report.mcp_servers).toEqual([{ name: "playwright", status: "connected" }]);
    expect(ran.steps).toEqual(["start", "report", "end"]);
    // No guard for a message without a browser: nothing is said, and everything is passed on.
    expect(ran.end).toBeNull();
    expect(ran.passed).toBe(ran.output);
    // With a browser attached the same report would end the message: that is why the guard must not run here.
    expect(wouldSay(ran.output)).toEqual({ reason: "tool", tool: "mcp__playwright__browser_navigate" });
  });
});
