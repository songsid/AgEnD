import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AGENT_BROWSER_DENIED_TOOLS, AGENT_BROWSER_REPORT_LINE_LIMIT, agentBrowserDetection, agentBrowserRefusal, agentBrowserStartEndText, agentBrowserStartGuard, agentBrowserStartReport, detectionRow, isAgentBrowserStartEnd,
  AGENT_BROWSER_CONTEXT, AGENT_BROWSER_CONTEXT_NOT_STARTED_BY_APP, AGENT_BROWSER_MCP_CLI_ENV, AGENT_BROWSER_TOOLS,
  agentBrowserCli, agentBrowserDoorAnswers, agentBrowserFile, agentBrowserForMessage, agentMayHaveBrowser, checkedPlaywrightConfig,
  agentBrowserDoorOrCancelled, agentBrowserSentenceText, foldersTouch, insideFolder, isAgentBrowserSentence, parseAgentBrowserFile, readAgentBrowserFile, realThroughAncestors, removeAgentBrowserOutput,
  validAgentBrowserName, validateNativeBrowserRequest, writeAgentBrowserCopy,
} from "../src/agent-browser-link.js";
import { buildNativeInvocation, nativeMcpServerConfig, type NativeBrowserLaunch, type NativeMcpLaunch } from "../src/windows-cli-providers.js";
import { endOwnedProcessTree, guardProgramOutput, nativeCliEnvironment, nativeTaskEndIsKnown, probeNativeClis, type TreeKill } from "../src/windows-cli-worker.js";
import { spawn, type ChildProcess } from "node:child_process";
import { nativeInstanceName } from "../src/native-instance-registry.js";

const ENDPOINT = `ws://127.0.0.1:41234/${"ab".repeat(16)}`;
const AUTHORIZATION = `Bearer ${"A".repeat(43)}`;
const file = (browser: unknown, more: Record<string, unknown> = {}): string => JSON.stringify({ browser, ...more });
const GOOD = file({ cdpEndpoint: ENDPOINT, cdpHeaders: { Authorization: AUTHORIZATION } });
const CLI = "C:\\Apps\\AgEnD\\node_modules\\@playwright\\mcp\\cli.js";
const WORK = "C:\\Users\\ann\\work\\game";
const isFile = (path: string): boolean => path === CLI;

describe("S-467: the desktop app's file, read as data", () => {
  it("is a link only when it is exactly what the app writes", () => {
    expect(parseAgentBrowserFile(GOOD)).toEqual({ endpoint: ENDPOINT, authorization: AUTHORIZATION });
  });

  it("is no browser at all when it holds anything more: a program to start, a remote endpoint, an init script, another header", () => {
    const base = { cdpEndpoint: ENDPOINT, cdpHeaders: { Authorization: AUTHORIZATION } };
    const more: Array<[string, string]> = [
      ["a program to start", file({ ...base, launchOptions: { executablePath: "C:\\Windows\\System32\\calc.exe" } })],
      ["a browser name", file({ ...base, browserName: "chromium" })],
      ["a remote endpoint, which Playwright MCP prefers over the CDP address", file({ ...base, remoteEndpoint: "ws://evil.example/" })],
      ["an init script", file({ ...base, initScript: ["C:\\x.js"] })],
      ["another header", file({ cdpEndpoint: ENDPOINT, cdpHeaders: { Authorization: AUTHORIZATION, Cookie: "x" } })],
      ["a key beside browser", file(base, { allowUnrestrictedFileAccess: true })],
      ["capabilities", file(base, { capabilities: ["core", "devtools"] })],
      ["an output folder", file(base, { outputDir: "C:\\Users\\ann" })],
    ];
    for (const [what, text] of more) expect(parseAgentBrowserFile(text), what).toBeNull();
  });

  it("refuses an address that is not this computer's loopback door, and a secret of another shape", () => {
    const bad = ["ws://localhost:41234/" + "ab".repeat(16), "ws://127.0.0.1.evil.example:41234/" + "ab".repeat(16), "ws://192.168.1.5:41234/" + "ab".repeat(16), "wss://127.0.0.1:41234/" + "ab".repeat(16),
      "http://127.0.0.1:41234/" + "ab".repeat(16), "ws://127.0.0.1:0/" + "ab".repeat(16), "ws://127.0.0.1:70000/" + "ab".repeat(16), "ws://127.0.0.1:41234/", "ws://127.0.0.1:41234/" + "ab".repeat(16) + "?x=1",
      "ws://user:pw@127.0.0.1:41234/" + "ab".repeat(16), `${ENDPOINT}\n`, 41234, null];
    for (const cdpEndpoint of bad) expect(parseAgentBrowserFile(file({ cdpEndpoint, cdpHeaders: { Authorization: AUTHORIZATION } })), String(cdpEndpoint)).toBeNull();
    for (const Authorization of ["Bearer short", `Basic ${"A".repeat(43)}`, `Bearer ${"A".repeat(43)}\r\nX: y`, "", 5]) expect(parseAgentBrowserFile(file({ cdpEndpoint: ENDPOINT, cdpHeaders: { Authorization } })), String(Authorization)).toBeNull();
    for (const text of ["", "{", "[]", "null", JSON.stringify({ browser: [] }), `${" ".repeat(5000)}${GOOD}`]) expect(parseAgentBrowserFile(text)).toBeNull();
  });

  it("is looked for under the agent's own name in AgEnD's home, and a missing file is 'off'", () => {
    const home = "/scratch/home", seen: string[] = [];
    const read = (path: string): string => { seen.push(path); if (path === agentBrowserFile(home, "scout")) return GOOD; if (path.includes("broken")) return "{"; if (path.includes("locked")) throw Object.assign(new Error("EACCES"), { code: "EACCES" }); throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); };
    expect(readAgentBrowserFile(home, "scout", read)).toEqual({ endpoint: ENDPOINT, authorization: AUTHORIZATION });
    expect(readAgentBrowserFile(home, "mapper", read)).toBe("off");
    expect(readAgentBrowserFile(home, "broken", read)).toBe("unusable");
    expect(readAgentBrowserFile(home, "locked", read)).toBe("unusable");
    // A name that could leave the folder is never looked up.
    const before = seen.length;
    for (const name of ["../scout", "a/b", "a\\b", "..", "", ".hidden", "x".repeat(65)]) { expect(validAgentBrowserName(name), name).toBe(false); expect(readAgentBrowserFile(home, name, read)).toBe("off"); }
    expect(seen.length).toBe(before);
  });
});

describe("S-467: the program that is run never comes from the file", () => {
  it("comes from the variable: an absolute path to an existing cli.js, outside the agent's work folder", () => {
    expect(agentBrowserCli({ [AGENT_BROWSER_MCP_CLI_ENV]: CLI }, WORK, isFile)).toBe(CLI);
    expect(agentBrowserCli({}, WORK, isFile)).toBeNull();
    for (const path of ["", "node_modules\\@playwright\\mcp\\cli.js", "C:\\Apps\\AgEnD\\evil.js", "C:\\Apps\\AgEnD\\cli.js.exe", `${CLI}"`, `${CLI}\n`, "C:\\missing\\cli.js"])
      expect(agentBrowserCli({ [AGENT_BROWSER_MCP_CLI_ENV]: path }, WORK, isFile), path).toBeNull();
  });

  it("is refused when it lies inside the agent's work folder, where that agent could rewrite it", () => {
    for (const inside of [`${WORK}\\cli.js`, `${WORK}\\node_modules\\@playwright\\mcp\\cli.js`, "c:\\users\\ANN\\work\\game\\tools\\cli.js", "C:/Users/ann/work/game/cli.js"])
      expect(agentBrowserCli({ [AGENT_BROWSER_MCP_CLI_ENV]: inside }, WORK, () => true), inside).toBeNull();
    // A folder whose name merely begins like the work folder is not inside it.
    expect(agentBrowserCli({ [AGENT_BROWSER_MCP_CLI_ENV]: "C:\\Users\\ann\\work\\game-tools\\cli.js" }, WORK, () => true)).not.toBeNull();
    expect(insideFolder("/home/ann/work", "/home/ann/work/x/cli.js")).toBe(true);
    expect(insideFolder("/home/ann/work", "/home/ann/workshop/cli.js")).toBe(false);
  });

  it("is checked again by the worker, with the link, and nothing else may ride along", () => {
    const request = { endpoint: ENDPOINT, authorization: AUTHORIZATION, cli: CLI };
    expect(validateNativeBrowserRequest(request, WORK, isFile)).toEqual(request);
    for (const bad of [{ ...request, cli: `${WORK}\\cli.js` }, { ...request, endpoint: "ws://evil.example/x" }, { ...request, executablePath: "calc.exe" }, { endpoint: ENDPOINT, authorization: AUTHORIZATION }, null, "x"])
      expect(() => validateNativeBrowserRequest(bad, WORK, () => true)).toThrow("Invalid agent browser request");
  });
});

describe("S-467: what Playwright MCP is given", () => {
  it("is AgEnD's own config: the door, a short limit to reach it, an output folder, and nothing else", () => {
    expect(checkedPlaywrightConfig({ endpoint: ENDPOINT, authorization: AUTHORIZATION }, "C:\\Temp\\x\\browser-output")).toEqual({
      browser: { cdpEndpoint: ENDPOINT, cdpHeaders: { Authorization: AUTHORIZATION }, cdpTimeout: 5000 }, outputDir: "C:\\Temp\\x\\browser-output" });
    expect(() => checkedPlaywrightConfig({ endpoint: "ws://evil.example/x", authorization: AUTHORIZATION }, "C:\\Temp")).toThrow();
    // As the worker calls it: with its whole checked request, which also names the program. (The first Windows run
    // failed here: the request was refused as "not a link" for having that third value.) Nothing of it but the two values reaches the file.
    const request = validateNativeBrowserRequest({ endpoint: ENDPOINT, authorization: AUTHORIZATION, cli: CLI }, WORK, isFile);
    const written = checkedPlaywrightConfig(request, "C:\\Temp\\x\\browser-output");
    expect(written).toEqual({ browser: { cdpEndpoint: ENDPOINT, cdpHeaders: { Authorization: AUTHORIZATION }, cdpTimeout: 5000 }, outputDir: "C:\\Temp\\x\\browser-output" });
    expect(JSON.stringify(written)).not.toContain("cli.js");
  });

  it("the worker's own way, from its checked request to the file on disk: the copy holds the door and nothing of the request beyond it", () => {
    const temp = mkdtempSync(join(tmpdir(), "agend-s467-test-"));
    try {
      // What reaches the worker, checked as the worker checks it: three values, the program among them.
      const request = validateNativeBrowserRequest({ endpoint: ENDPOINT, authorization: AUTHORIZATION, cli: CLI }, WORK, isFile);
      const made = writeAgentBrowserCopy(request, temp);
      expect(made).toEqual({ playwrightConfigPath: join(temp, "playwright.json"), outputDir: join(temp, "browser-output") });
      expect(JSON.parse(readFileSync(made.playwrightConfigPath, "utf8"))).toEqual({ browser: { cdpEndpoint: ENDPOINT, cdpHeaders: { Authorization: AUTHORIZATION }, cdpTimeout: 5000 }, outputDir: made.outputDir });
      expect(readFileSync(made.playwrightConfigPath, "utf8")).not.toContain("cli.js");
      expect(statSync(made.outputDir).isDirectory()).toBe(true);
      if (process.platform !== "win32") { expect(statSync(made.playwrightConfigPath).mode & 0o777).toBe(0o600); expect(statSync(made.outputDir).mode & 0o777).toBe(0o700); }
      expect(readdirSync(temp).sort()).toEqual(["browser-output", "playwright.json"]);
      // Never over what is there: a second message cannot reuse a folder, and a file put in its place is not written over.
      expect(() => writeAgentBrowserCopy(request, temp)).toThrow();
      // A request that is not a door on this computer writes no config.
      const other = mkdtempSync(join(tmpdir(), "agend-s467-test-"));
      try {
        expect(() => writeAgentBrowserCopy({ endpoint: "ws://evil.example/x", authorization: AUTHORIZATION, cli: CLI }, other)).toThrow("Invalid agent browser link");
        expect(readdirSync(other)).toEqual(["browser-output"]);
      } finally { rmSync(other, { recursive: true, force: true }); }
    } finally { rmSync(temp, { recursive: true, force: true }); }
  });

  it("names the other nine tools the pinned server offers as denied: the two lists share nothing and make 25", () => {
    expect(AGENT_BROWSER_DENIED_TOOLS).toHaveLength(9);
    expect(new Set([...AGENT_BROWSER_TOOLS, ...AGENT_BROWSER_DENIED_TOOLS]).size).toBe(25);
    for (const worst of ["browser_run_code_unsafe", "browser_evaluate", "browser_file_upload", "browser_drop"]) expect(AGENT_BROWSER_DENIED_TOOLS, worst).toContain(worst);
    expect(Object.isFrozen(AGENT_BROWSER_DENIED_TOOLS)).toBe(true);
  });

  it("allows sixteen tools by name, and none that runs code, sends a file by its path, or reaches cookies and storage", () => {
    expect(AGENT_BROWSER_TOOLS).toHaveLength(16);
    expect(new Set(AGENT_BROWSER_TOOLS).size).toBe(16);
    for (const refused of ["browser_run_code_unsafe", "browser_evaluate", "browser_file_upload", "browser_drop", "browser_drag", "browser_cookie_get", "browser_cookie_set", "browser_set_storage_state", "browser_storage_state",
      "browser_localstorage_get", "browser_route", "browser_pdf_save", "browser_start_tracing", "browser_start_video", "browser_network_state_set", "browser_install"]) expect(AGENT_BROWSER_TOOLS, refused).not.toContain(refused);
  });

  it("none of Playwright MCP's own PLAYWRIGHT_MCP_ variables reaches the CLI's environment, and so not its servers", () => {
    const env = nativeCliEnvironment({ PATH: "C:\\Windows", PLAYWRIGHT_MCP_ALLOW_UNRESTRICTED_FILE_ACCESS: "1", PLAYWRIGHT_MCP_EXECUTABLE_PATH: "C:\\evil.exe", PLAYWRIGHT_MCP_CDP_ENDPOINT: "ws://evil.example/",
      PLAYWRIGHT_MCP_INIT_SCRIPT: "C:\\x.js", playwright_mcp_config: "C:\\x.json", PLAYWRIGHT_BROWSERS_PATH: "C:\\b", NODE_OPTIONS: "--require C:\\x.js", [AGENT_BROWSER_MCP_CLI_ENV]: CLI });
    expect(Object.keys(env).filter(name => /playwright|node_options|agend_agent_browser/i.test(name))).toEqual([]);
    expect(env.PATH).toBe("C:\\Windows");
  });
});

describe("S-467: Claude Code's arguments with a browser", () => {
  const configPath = "C:\\Temp\\agend-windows-cli-x\\mcp.json";
  const mcp: NativeMcpLaunch = { nodePath: "C:\\AgEnD\\node.exe", helperPath: "C:\\AgEnD\\dist\\windows-native-mcp.js", connectionPath: "C:\\Temp\\agend-windows-cli-x\\connection.json", configPath, tools: ["reply", "query_task"], serverName: "agend_native_0123456789ab" };
  const browser: NativeBrowserLaunch = { nodePath: "C:\\AgEnD\\node.exe", cliPath: CLI, playwrightConfigPath: "C:\\Temp\\agend-windows-cli-x\\playwright.json", configPath, serverName: "agend_browser_ba9876543210", tools: AGENT_BROWSER_TOOLS, denied: AGENT_BROWSER_DENIED_TOOLS };
  const task = { cli: "claude-code", cwd: WORK, prompt: "open the page", sandbox: "workspace-write" } as const;
  const valueOf = (args: string[], flag: string): string => args[args.indexOf(flag) + 1]!;

  it("names both servers in one MCP file; the browser's entry holds a path and no address or secret", () => {
    const config = nativeMcpServerConfig(mcp, browser);
    expect(config).toEqual({ mcpServers: {
      agend_native_0123456789ab: { command: mcp.nodePath, args: [mcp.helperPath, "--connection-file", mcp.connectionPath] },
      agend_browser_ba9876543210: { command: browser.nodePath, args: [CLI, "--config", browser.playwrightConfigPath] } } });
    expect(JSON.stringify(config)).not.toMatch(/ws:\/\/|Bearer/);
    expect(nativeMcpServerConfig(undefined, browser)).toEqual({ mcpServers: { agend_browser_ba9876543210: { command: browser.nodePath, args: [CLI, "--config", browser.playwrightConfigPath] } } });
    expect(nativeMcpServerConfig(mcp)).toEqual({ mcpServers: { agend_native_0123456789ab: { command: mcp.nodePath, args: [mcp.helperPath, "--connection-file", mcp.connectionPath] } } });
  });

  it("allows exactly AgEnD's tools and the sixteen browser tools, makes only AgEnD's MCP file count, and puts no secret in an argument", () => {
    const { args } = buildNativeInvocation(task, { mcp, browser });
    expect(valueOf(args, "--mcp-config")).toBe(configPath);
    expect(args.filter(arg => arg === "--mcp-config")).toHaveLength(1);
    expect(args).toContain("--strict-mcp-config");
    expect(valueOf(args, "--setting-sources")).toBe("");
    expect(valueOf(args, "--permission-prompts")).toBe("none");
    const allowed = valueOf(args, "--allowedTools").split(",");
    expect(allowed).toEqual(["mcp__agend_native_0123456789ab__reply", "mcp__agend_native_0123456789ab__query_task", ...AGENT_BROWSER_TOOLS.map(tool => `mcp__agend_browser_ba9876543210__${tool}`)]);
    for (const refused of ["browser_run_code_unsafe", "browser_evaluate", "browser_file_upload"]) expect(allowed.some(name => name.endsWith(`__${refused}`)), refused).toBe(false);
    expect(allowed.some(name => name.includes("*") || name === "mcp__agend_browser_ba9876543210")).toBe(false);
    expect(args.join(" ")).not.toMatch(/ws:\/\/|Bearer|127\.0\.0\.1/);
    // The server's other nine tools are denied by name, which takes them out of what the model is shown.
    const denied = valueOf(args, "--disallowedTools").split(",");
    expect(denied).toEqual(AGENT_BROWSER_DENIED_TOOLS.map(tool => `mcp__agend_browser_ba9876543210__${tool}`));
    for (const worst of ["browser_run_code_unsafe", "browser_evaluate", "browser_file_upload"]) expect(denied, worst).toContain(`mcp__agend_browser_ba9876543210__${worst}`);
    expect(denied.some(name => allowed.includes(name) || name.includes("*") || name.includes("agend_native"))).toBe(false);
    // Without AgEnD's own tools the browser still gets the file and the names.
    const alone = buildNativeInvocation(task, { browser }).args;
    expect(valueOf(alone, "--mcp-config")).toBe(configPath);
    expect(valueOf(alone, "--allowedTools").split(",")).toHaveLength(16);
  });

  it("without a browser the arguments are what they were: not strict, only AgEnD's tools, and nothing denied", () => {
    const { args } = buildNativeInvocation(task, { mcp });
    expect(args).not.toContain("--strict-mcp-config");
    expect(args).not.toContain("--disallowedTools");
    // A launch that names no denied tools (one made before this existed) gets none either, and still its sixteen.
    const { denied: _none, ...plain } = browser;
    expect(buildNativeInvocation(task, { mcp, browser: plain }).args).not.toContain("--disallowedTools");
    expect(valueOf(args, "--allowedTools")).toBe("mcp__agend_native_0123456789ab__reply,mcp__agend_native_0123456789ab__query_task");
  });

  it("is refused for a read-only agent, for a launch that names another program or server, and for tools of another shape", () => {
    expect(() => buildNativeInvocation({ ...task, sandbox: "read-only" }, { mcp, browser })).toThrow("workspace-write");
    for (const bad of [{ ...browser, cliPath: "C:\\x\\evil.js" }, { ...browser, nodePath: "C:\\x\\calc.exe" }, { ...browser, serverName: "agend_native_0123456789ab" }, { ...browser, serverName: "playwright" },
      { ...browser, tools: ["reply"] }, { ...browser, tools: [] }, { ...browser, denied: ["reply"] }, { ...browser, denied: ["browser_click"] }, { ...browser, denied: ["browser_x,mcp__agend_native_0123456789ab__reply"] }, { ...browser, playwrightConfigPath: "relative.json" }, { ...browser, cliPath: `${CLI}" --evil` }])
      expect(() => buildNativeInvocation(task, { mcp, browser: bad })).toThrow("Invalid agent browser launch");
    expect(() => buildNativeInvocation(task, { mcp, browser: { ...browser, configPath: "C:\\Temp\\other\\mcp.json" } })).toThrow("Invalid agent browser launch");
  });
});

describe("S-467: which agents, and what a message gets", () => {
  const agent = { cli: "claude-code", sandbox: "workspace-write", cwd: WORK };
  const home = "C:\\Users\\ann\\.agend";
  const withFile = (text: string | null) => (path: string): string => { if (text !== null && path === agentBrowserFile(home, "scout")) return text; throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); };
  const started = { [AGENT_BROWSER_MCP_CLI_ENV]: CLI };
  /** Every place is where it says it is, unless a test says otherwise. */
  const real = (path: string): string => path;
  const ON = { sentence: "fixed", context: AGENT_BROWSER_CONTEXT, browser: { endpoint: ENDPOINT, authorization: AUTHORIZATION, cli: CLI } };
  const forMessage = (over: Partial<Parameters<typeof agentBrowserForMessage>[0]> = {}, deps: Parameters<typeof agentBrowserForMessage>[1] = {}) =>
    agentBrowserForMessage({ home, name: "scout", agent, env: started, ...over }, { read: withFile(GOOD), isFile, real, ...deps });

  it("only an agent of this computer with Claude Code and file access workspace-write may have one", () => {
    expect(agentMayHaveBrowser(agent)).toBe(true);
    for (const other of [{ ...agent, sandbox: "read-only" }, { ...agent, cli: "codex" }, { ...agent, machineId: "11111111-2222-3333-4444-555555555555" }]) expect(agentMayHaveBrowser(other)).toBe(false);
  });

  it("with the browser on: the link, the program from the variable, and the fixed sentence", () => {
    expect(forMessage()).toEqual(ON);
  });

  it("with it off, or with a file that is not what the app writes: the same sentence and no browser", () => {
    expect(forMessage({}, { read: withFile(null) })).toEqual({ sentence: "fixed", context: AGENT_BROWSER_CONTEXT });
    expect(forMessage({}, { read: withFile(file({ cdpEndpoint: ENDPOINT, cdpHeaders: { Authorization: AUTHORIZATION }, launchOptions: { executablePath: "calc.exe" } })) })).toEqual({ sentence: "fixed", context: AGENT_BROWSER_CONTEXT });
  });

  it("an agent that may not have one gets nothing, whatever file is there: the file alone gives no browser", () => {
    for (const other of [{ ...agent, sandbox: "read-only" }, { ...agent, cli: "codex" }, { ...agent, machineId: "11111111-2222-3333-4444-555555555555" }]) expect(forMessage({ agent: other })).toEqual({});
    expect(forMessage({ home: undefined })).toEqual({});
    expect(forMessage({ name: "../scout" })).toEqual({});
  });

  it("an agent whose work folder touches the folder these files are kept in gets no browser: it could write its own file", () => {
    // The folder itself, a folder that contains it (AgEnD's home, the profile, the drive), and a folder inside it.
    for (const cwd of [home, "C:\\Users\\ann", "C:\\", `${home}\\agent-browsers`, "c:\\users\\ANN\\.agend", `${home}\\agent-browsers\\scout`, `${home}\\agent-browsers\\scout\\deeper`, `${home}\\agent-browsers\\mapper`])
      expect(forMessage({ agent: { ...agent, cwd } }), cwd).toEqual({});
    // A work folder inside AgEnD's home but beside that folder is fine: the default work folder is one.
    expect(forMessage({ agent: { ...agent, cwd: `${home}\\workspaces\\scout` } })).toEqual(ON);
    expect(forMessage({ agent: { ...agent, cwd: `${home}\\agent-browsers-notes` } })).toEqual(ON);
  });

  it("a work folder that is a link into that folder is seen for what it is; a place that cannot be looked at is not trusted", () => {
    // WORK is a link (a junction) to the agent's own subfolder of the kept files.
    const linked = (path: string): string => path.toLowerCase() === WORK.toLowerCase() ? `${home}\\agent-browsers\\scout` : path;
    expect(forMessage({}, { real: linked })).toEqual({});
    // The work folder cannot be looked at (no right, a loop of links): nobody knows where it is, so no browser.
    const denied = (path: string): string => { if (path.toLowerCase().startsWith(WORK.toLowerCase())) throw Object.assign(new Error("EACCES"), { code: "EACCES" }); return path; };
    expect(forMessage({}, { real: denied })).toEqual({});
    expect(foldersTouch(WORK, `${home}\\agent-browsers`, denied)).toBe(true);
    // Why, in the rule's own words: "not known" is told apart from "overlaps", so that a person is told what is true.
    const why = (cwd: string, real: (path: string) => string) => agentBrowserRefusal({ home, name: "scout", agent: { ...agent, cwd }, others: ["scout"] }, real);
    expect([why(WORK, denied), why(WORK, linked), why(home, denied), why(`${home}\\agent-browsers\\scout`, real), why(WORK, real)]).toEqual(["place-unknown", "work-folder", "work-folder", "work-folder", null]);
    expect(foldersTouch(WORK, `${home}\\agent-browsers`, real)).toBe(false);
  });

  it("the program's place is compared as resolved too: a work folder reached under another name is the same folder", () => {
    // The variable names cli.js under a short or linked name of the agent's own work folder.
    const alias = "C:\\Tools\\pw\\cli.js", linked = (path: string): string => path === alias ? `${WORK}\\tools\\cli.js` : path;
    expect(agentBrowserCli({ [AGENT_BROWSER_MCP_CLI_ENV]: alias }, WORK, () => true, real)).toBe(alias);
    expect(agentBrowserCli({ [AGENT_BROWSER_MCP_CLI_ENV]: alias }, WORK, () => true, linked)).toBeNull();
    const unknown = (): string => { throw Object.assign(new Error("ELOOP"), { code: "ELOOP" }); };
    expect(agentBrowserCli({ [AGENT_BROWSER_MCP_CLI_ENV]: alias }, WORK, () => true, unknown)).toBeNull();
    expect(() => validateNativeBrowserRequest({ endpoint: ENDPOINT, authorization: AUTHORIZATION, cli: alias }, WORK, () => true, linked)).toThrow("Invalid agent browser request");
  });

  it("where a path really is: the part that is not there yet is appended as written; any other failure means 'not known'", () => {
    // Paths of the system the test runs on: the function splits a path as that system does.
    const notThere = (path: string): Error => Object.assign(new Error(`ENOENT ${path}`), { code: "ENOENT" });
    const kept = join(sep, "home", "ann", ".agend", "agent-browsers", "new", "x"), moved = join(sep, "moved", ".agend");
    expect(realThroughAncestors(kept, path => { if (path === join(sep, "home", "ann", ".agend")) return moved; throw notThere(path); })).toBe(join(moved, "agent-browsers", "new", "x"));
    // A folder on the way that may not be looked at, while the folder above it is there: the place is not known.
    // (Taking the rest as written from the folder above would give an answer here, and a wrong one.)
    expect(realThroughAncestors(kept, path => { if (path === join(sep, "home", "ann")) throw Object.assign(new Error("EACCES"), { code: "EACCES" }); if (path === join(sep, "home")) return path; throw notThere(path); })).toBeNull();
    expect(realThroughAncestors(join(sep, "nothing", "here"), path => { throw notThere(path); })).toBeNull();
    expect(realThroughAncestors(kept, () => { throw new Error("no code at all"); })).toBeNull();
  });

  it("inside a folder is decided by whole steps: a child that is only named like 'up' is inside", () => {
    expect(insideFolder("C:\\work", "C:\\work\\..reports\\cli.js")).toBe(true);
    expect(insideFolder("C:\\work", "C:\\work\\..\\reports\\cli.js")).toBe(false);
    expect(insideFolder("C:\\work", "C:\\work\\...\\x")).toBe(true);
    expect(insideFolder("C:\\work", "D:\\work\\x")).toBe(false);
    expect(insideFolder("/home/ann/work", "/home/ann/work/..reports/x")).toBe(true);
    expect(insideFolder("/home/ann/work", "/home/ann/x")).toBe(false);
    expect(insideFolder("/home/ann/work", "/home/ann/work")).toBe(true);
    // So a program under such a child of the work folder is refused like any other inside it.
    expect(agentBrowserCli({ [AGENT_BROWSER_MCP_CLI_ENV]: `${WORK}\\..tools\\cli.js` }, WORK, () => true, real)).toBeNull();
  });

  it("two agents whose names differ only in capital letters share one folder on Windows: neither gets a browser", () => {
    expect(forMessage({ others: ["scout", "Scout", "mapper"] })).toEqual({});
    expect(forMessage({ name: "Scout", others: ["scout", "Scout", "mapper"] }, { read: () => GOOD })).toEqual({});
    expect(forMessage({ others: ["scout", "mapper", "scout2"] })).toEqual(ON);
    expect(forMessage({ others: [] })).toEqual(ON);
  });

  it("a Windows agent's name is made from its id, never from what the person called it: a Chinese name gets a browser like any other", () => {
    // The person names the agent 小幫手 in the form. The instance, and so the folder, is windows-<id>.
    const name = nativeInstanceName("0A1B2C3D-1111-2222-3333-444455556666");
    expect(name).toBe("windows-0a1b2c3d-1111-2222-3333-444455556666");
    expect(validAgentBrowserName(name)).toBe(true);
    expect(forMessage({ name, others: [name, "windows-ffffffff-1111-2222-3333-444455556666"] }, { read: () => GOOD }).browser).toBeDefined();
    // Names AgEnD makes are lower case, so no two of them differ only in capital letters.
    expect(name).toBe(name.toLowerCase());
  });

  it("an AgEnD that was not told where the browser's tools are: no browser; with a file there the agent is told why, without one nothing changes", () => {
    expect(forMessage({ env: {} })).toEqual({ sentence: "not-told", context: AGENT_BROWSER_CONTEXT_NOT_STARTED_BY_APP });
    expect(forMessage({ env: {} }, { read: withFile(null) })).toEqual({});
    // The sentences are fixed: no path, address or secret.
    for (const sentence of [AGENT_BROWSER_CONTEXT, AGENT_BROWSER_CONTEXT_NOT_STARTED_BY_APP]) { expect(sentence).not.toMatch(/ws:|Bearer|[A-Z]:\\|127\.0/); expect(sentence.length).toBeLessThan(400); }
    // What a run on Windows showed: the page of the message before is gone. The agent is told, so that it does not promise to go on where it was.
    expect(AGENT_BROWSER_CONTEXT).toMatch(/Each message starts on an empty page.*open it again\.$/);
    expect([agentBrowserSentenceText("fixed"), agentBrowserSentenceText("not-told"), agentBrowserSentenceText(null), agentBrowserSentenceText(undefined)]).toEqual([AGENT_BROWSER_CONTEXT, AGENT_BROWSER_CONTEXT_NOT_STARTED_BY_APP, undefined, undefined]);
    expect([isAgentBrowserSentence("fixed"), isAgentBrowserSentence("not-told"), isAgentBrowserSentence("none"), isAgentBrowserSentence(undefined)]).toEqual([true, true, false, false]);
    // A word stands for its exact wording for good: messages are saved with the word, and are sent again as the text
    // it stands for. If this fails, do not change the number: give the new wording a new word and keep the old one.
    const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
    expect({ fixed: sha(agentBrowserSentenceText("fixed")!), "not-told": sha(agentBrowserSentenceText("not-told")!) }).toEqual({ fixed: "0da1e2e18bda664566fab0dca2750b51f0cc9348c9114bb76b24fc7146cfa1bd", "not-told": "f681c20946be7277bf49e4e8c013b103f18531ab951feb152e7518be92216be7" });
  });

  it("a message that was sent before gets the sentence it got then, whatever would be chosen now", () => {
    // Then: nothing (also what a message saved before this existed means). Now: the browser is on. Still nothing, and no browser without its sentence.
    expect(forMessage({ replayed: null })).toEqual({});
    expect(forMessage({ replayed: null, env: {} })).toEqual({});
    // Then: the fixed sentence. Now: the program is gone, the agent's work folder moved, another agent got a like name. Still that sentence.
    expect(forMessage({ replayed: "fixed", env: {} })).toEqual({ sentence: "fixed", context: AGENT_BROWSER_CONTEXT });
    expect(forMessage({ replayed: "fixed", agent: { ...agent, cwd: home } })).toEqual({ sentence: "fixed", context: AGENT_BROWSER_CONTEXT });
    expect(forMessage({ replayed: "fixed", others: ["scout", "Scout"] })).toEqual({ sentence: "fixed", context: AGENT_BROWSER_CONTEXT });
    expect(forMessage({ replayed: "fixed" })).toEqual(ON);
    // Then: "not told". Now: AgEnD was told and the browser is on. Still "not told", and no browser.
    expect(forMessage({ replayed: "not-told" })).toEqual({ sentence: "not-told", context: AGENT_BROWSER_CONTEXT_NOT_STARTED_BY_APP });
    // A new message (nothing saved) is decided as of now.
    expect(forMessage({ replayed: undefined })).toEqual(ON);
  });
});

describe("S-467: the worker's wait for the door, and its clean-up", () => {
  it("a task cancelled before or during the wait ends as cancelled, whatever the door says", async () => {
    let cancelled = false, asked = 0;
    const held: Array<(there: boolean) => void> = [];
    const answers = (): Promise<boolean> => { asked += 1; return new Promise(resolve => { held.push(resolve); }); };
    // The door's answer is held; the task is cancelled meanwhile; then the door answers "yes".
    const waiting = agentBrowserDoorOrCancelled(ENDPOINT, () => cancelled, answers);
    cancelled = true;
    held[0]!(true);
    expect(await waiting).toBe("cancelled");
    // Cancelled before the wait: the door is not even asked.
    expect(await agentBrowserDoorOrCancelled(ENDPOINT, () => true, answers)).toBe("cancelled");
    expect(asked).toBe(1);
    // Not cancelled: the door decides.
    expect(await agentBrowserDoorOrCancelled(ENDPOINT, () => false, async () => true)).toBe("attach");
    expect(await agentBrowserDoorOrCancelled(ENDPOINT, () => false, async () => false)).toBe("none");
  });

  it("the output folder is removed; a file held for a moment is tried again, a lasting hold is reported and never thrown", () => {
    const busy = (): Error => Object.assign(new Error("EBUSY"), { code: "EBUSY" });
    const pauses: number[] = [];
    let calls = 0;
    // Released after one failure.
    expect(removeAgentBrowserOutput("C:\\Temp\\x\\browser-output", () => { calls += 1; if (calls === 1) throw busy(); }, ms => { pauses.push(ms); })).toBe(true);
    expect([calls, pauses]).toEqual([2, [150]]);
    // Held for good: five tries, four pauses, and "no".
    calls = 0; pauses.length = 0;
    expect(removeAgentBrowserOutput("C:\\Temp\\x\\browser-output", () => { calls += 1; throw busy(); }, ms => { pauses.push(ms); })).toBe(false);
    expect([calls, pauses]).toEqual([5, [150, 300, 450, 600]]);
    // A failure that does not pass by itself is not tried again.
    calls = 0;
    expect(removeAgentBrowserOutput("C:\\Temp\\x\\browser-output", () => { calls += 1; throw Object.assign(new Error("EINVAL"), { code: "EINVAL" }); }, () => { /* no pause */ })).toBe(false);
    expect(calls).toBe(1);
    // The real removal, on a real folder with a file in it.
    const temp = mkdtempSync(join(tmpdir(), "agend-s467-test-"));
    try {
      const made = writeAgentBrowserCopy(validateNativeBrowserRequest({ endpoint: ENDPOINT, authorization: AUTHORIZATION, cli: CLI }, WORK, isFile), temp);
      expect(removeAgentBrowserOutput(made.outputDir)).toBe(true);
      expect(readdirSync(temp)).toEqual(["playwright.json"]);
    } finally { rmSync(temp, { recursive: true, force: true }); }
  });
});

describe("S-467: what the kept detection says about a browser for Claude Code: one reading, for AgEnD and for the panel", () => {
  /** A Claude Code row as a detection writes it, with what a test changes in it. */
  const row = (over: Record<string, unknown> = {}, supports: Record<string, unknown> = {}): Record<string, unknown> =>
    ({ id: "claude-code", path: "C:\\claude.cmd", version: "2.1.355", authenticated: true, runnable: true, readOnlySupport: true, supports: { execution: true, resume: true, model: true, mcp: true, denyTools: true, ...supports }, models: [], ...over });
  const kept = (rows: unknown[], over: Record<string, unknown> = {}): Record<string, unknown> => ({ home: "C:\\Users\\ann", probedAt: 1_800_000_000_000, clis: rows, ...over });
  const says = (value: unknown) => agentBrowserDetection(value);

  it("yes only for a Claude Code that could run, is not signed out, and whose help named every flag the browser needs", () => {
    expect(says(kept([{ id: "codex", runnable: true, supports: { mcp: true } }, row()]))).toBe("yes");
    // Not asked whether it is signed in (null) is not "signed out".
    expect(says(kept([row({ authenticated: null })]))).toBe("yes");
    expect(says(kept([row({ authenticated: false })]))).toBe("sign-in");
    // Signed out comes first, whatever else the row says: the person signs in before anything else helps.
    expect(says(kept([row({ authenticated: false, runnable: false }, { denyTools: false })]))).toBe("sign-in");
    // Could not run at the last detection: its help or version gave nothing usable.
    expect(says(kept([row({ runnable: false, reason: "The Windows CLI help check returned no usable output" }, { execution: false, mcp: false, denyTools: undefined })]))).toBe("check-failed");
    for (const runnable of [undefined, null, "true", 1]) expect(says(kept([row({ runnable })])), String(runnable)).toBe("check-failed");
    // It could run and its help was read, but a flag is missing.
    expect(says(kept([row({}, { denyTools: false })]))).toBe("too-old");
    expect(says(kept([row({}, { mcp: false })]))).toBe("too-old");
    // It could run, but nothing is said about the flag: a detection from before it was looked at.
    for (const denyTools of [undefined, null, "true", 1]) expect(says(kept([row({}, { denyTools })])), String(denyTools)).toBe("not-checked");
    for (const supports of [undefined, null, "yes", 5]) expect(says(kept([row({ supports })])), String(supports)).toBe("not-checked");
  });

  it("not checked for anything that is not a detection as AgEnD keeps one: each field of the envelope, the row, another shape", () => {
    // The envelope, as AgEnD checks it after a restart (it throws such a file away): each field left out or of another type.
    for (const over of [{ home: undefined }, { probedAt: undefined }, { clis: undefined }, { home: 5 }, { probedAt: "1" }, { probedAt: null }, { clis: {} }, { clis: "claude-code" }])
      expect(says(kept([row()], over)), JSON.stringify(over)).toBe("not-checked");
    for (const other of [null, undefined, "", "yes", 5, true, [], [kept([row()])], {}]) expect(says(other), JSON.stringify(other)).toBe("not-checked");
    // No row for Claude Code, or rows that are no rows.
    expect(says(kept([]))).toBe("not-checked");
    expect(says(kept([{ id: "codex", runnable: true, supports: { mcp: true, denyTools: true } }, null, "claude-code", 5]))).toBe("not-checked");
    // The first row for Claude Code is the one that counts, as for AgEnD's own lookup.
    expect(says(kept([row({ authenticated: false }), row()]))).toBe("sign-in");
  });

  it("real detections go through it: a help check that failed says nothing about the flag, also when part of the help came back", async () => {
    const HELP = "Usage: claude --print --output-format --input-format --permission-prompts --permission-mode --tools --strict-mcp-config --mcp-config --allowedTools --setting-sources --settings --resume";
    const detect = async (help: { ok: boolean; text: string }, signedIn = true): Promise<{ answer: string; supports: Record<string, unknown> }> => {
      const found = await probeNativeClis({
        find: async id => id === "claude-code" ? { path: "C:\\CLI\\claude.exe", command: "C:\\CLI\\claude.exe", args: [] } : null,
        run: async (_entry, args) => args.includes("--version") ? { ok: true, text: "2.1.355 (Claude Code)" } : args.includes("status") ? { ok: true, text: JSON.stringify({ loggedIn: signedIn }) } : help,
      });
      // As AgEnD keeps it: the detection's own fields and the time it was made.
      return { answer: says({ ...found, probedAt: 1_800_000_000_000 }), supports: found.clis.find(entry => entry.id === "claude-code")!.supports as Record<string, unknown> };
    };
    expect(await detect({ ok: true, text: `${HELP} --disallowedTools` })).toMatchObject({ answer: "yes", supports: { denyTools: true } });
    expect(await detect({ ok: true, text: HELP })).toMatchObject({ answer: "too-old", supports: { denyTools: false } });
    expect((await detect({ ok: true, text: `${HELP} --disallowedTools` }, false)).answer).toBe("sign-in");
    // The help check failed (a timeout, a crash). Nothing came back, or only a part did, the flag's name among it.
    for (const help of [{ ok: false, text: "" }, { ok: false, text: `${HELP} --disallowedTools` }, { ok: false, text: "--disallowedTools" }, { ok: true, text: "" }, { ok: true, text: "   " }]) {
      const failed = await detect(help);
      expect(failed.answer, JSON.stringify(help)).toBe("check-failed");
      expect(Object.hasOwn(failed.supports, "denyTools"), JSON.stringify(help)).toBe(false);
    }
  });
});

describe("S-467: is the door there?", () => {
  const listen = (handler: Parameters<typeof createServer>[1]): Promise<{ server: Server; endpoint: string }> => new Promise(resolve => {
    const server = createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve({ server, endpoint: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/${"ab".repeat(16)}` }));
  });
  const close = (server: Server): Promise<void> => new Promise(resolve => { server.closeAllConnections(); server.close(() => resolve()); });

  it("yes for an empty 404 to a plain request, which carries no secret", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const { server, endpoint } = await listen((req, res) => { seen.push({ ...req.headers, url: req.url }); res.writeHead(404, { "Content-Length": "0", Connection: "close" }).end(); });
    try {
      expect(await agentBrowserDoorAnswers(endpoint)).toBe(true);
      expect(seen).toHaveLength(1);
      expect(Object.keys(seen[0]!).map(name => name.toLowerCase())).not.toContain("authorization");
      expect(seen[0]!.url).toBe("/");            // not the door's own path either
    } finally { await close(server); }
  });

  it("no for another program on that port, for silence, and for nothing listening; always within its limit", async () => {
    const page = await listen((_req, res) => { res.writeHead(200, { "Content-Type": "text/plain" }).end("hello"); });
    const wordy = await listen((_req, res) => { res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found"); });
    const silent = await listen(() => { /* never answers */ });
    try {
      expect(await agentBrowserDoorAnswers(page.endpoint)).toBe(false);
      expect(await agentBrowserDoorAnswers(wordy.endpoint)).toBe(false);
      const began = Date.now();
      expect(await agentBrowserDoorAnswers(silent.endpoint, 150)).toBe(false);
      expect(Date.now() - began).toBeLessThan(1500);
    } finally { await close(page.server); await close(wordy.server); await close(silent.server); }
    expect(await agentBrowserDoorAnswers(page.endpoint)).toBe(false);          // nothing listens there any more
    expect(await agentBrowserDoorAnswers("ws://evil.example:80/x")).toBe(false);
  });
});

describe("S-599: one way to find a row in the kept detection, and \"too old\" only for an explicit no", () => {
  const row = (over: Record<string, unknown> = {}, supports: Record<string, unknown> = {}): Record<string, unknown> =>
    ({ id: "claude-code", path: "C:\\claude.cmd", version: "2.1.355", authenticated: true, runnable: true, readOnlySupport: true, supports: { execution: true, resume: true, model: true, mcp: true, denyTools: true, ...supports }, models: [], ...over });
  const kept = (rows: unknown[]): Record<string, unknown> => ({ home: "C:\\Users\\ann", probedAt: 1_800_000_000_000, clis: rows });

  it("an entry that is no object is passed over, wherever it stands, and the first row of that CLI counts", () => {
    expect(detectionRow([null, 5, "claude-code", [], row()], "claude-code")).toEqual(row());
    expect(detectionRow([null, { id: "codex" }], "claude-code")).toBeUndefined();
    expect(detectionRow([], "claude-code")).toBeUndefined();
    expect(detectionRow([row({ authenticated: false }), row()], "claude-code")).toMatchObject({ authenticated: false });
    // The reading uses the same finder: such an entry before Claude Code's row changes nothing.
    expect(agentBrowserDetection(kept([null, 5, row()]))).toBe("yes");
    expect(agentBrowserDetection(kept([null, row({ authenticated: false })]))).toBe("sign-in");
  });

  it("a flag that is missing or is no yes-or-no means \"detect again\"; only an explicit false means \"too old\"", () => {
    for (const mcp of [undefined, null, "true", "false", 1, 0, {}]) expect(agentBrowserDetection(kept([row({}, { mcp })])), String(mcp)).toBe("not-checked");
    expect(agentBrowserDetection(kept([row({}, { mcp: false })]))).toBe("too-old");
    expect(agentBrowserDetection(kept([row({}, { denyTools: false })]))).toBe("too-old");
    // An explicit no on one flag is enough, whatever the other says.
    expect(agentBrowserDetection(kept([row({}, { mcp: undefined, denyTools: false })]))).toBe("too-old");
    expect(agentBrowserDetection(kept([row({}, { mcp: false, denyTools: undefined })]))).toBe("too-old");
    // And a yes needs both said outright.
    expect(agentBrowserDetection(kept([row()]))).toBe("yes");
  });
});

describe("S-599: the guard that reads Claude Code's start report, for a message whose agent browser is on", () => {
  const SERVER = "agend_browser_0123456789ab", own = (tool: string): string => `mcp__${SERVER}__${tool}`;
  const sixteen = AGENT_BROWSER_TOOLS.map(own);
  /** A start report as Claude Code 2.1.355 prints it (run 52231425515): its tools, and each server with its state. */
  const report = (tools: unknown = ["Read", "Bash", ...sixteen], servers: unknown = [{ name: SERVER, status: "connected" }]): Record<string, unknown> =>
    ({ type: "system", subtype: "init", session_id: "s", tools, mcp_servers: servers });
  const judge = (value: unknown) => agentBrowserStartReport(value, SERVER);

  it("exactly the sixteen, with the server connected, lets the message go on", () => {
    expect(judge(report())).toBeNull();
    // Fewer than sixteen is no violation: nothing is offered that is not allowed.
    expect(judge(report(["Read", ...sixteen.slice(0, 3)]))).toBeNull();
  });

  it("a tool of the browser's server that is not one of the sixteen ends the message: a denied one, and one on neither list", () => {
    for (const denied of AGENT_BROWSER_DENIED_TOOLS) expect(judge(report([...sixteen, own(denied)])), denied).toEqual({ reason: "tool", tool: denied });
    expect(judge(report([...sixteen, own("browser_new_thing")]))).toEqual({ reason: "tool", tool: "browser_new_thing" });
    // Also a tool of that server that is no browser_ name at all.
    expect(judge(report([own("shell")]))).toEqual({ reason: "tool", tool: "shell" });
  });

  it("a browser tool of any other server ends the message too; another server's other tools do not", () => {
    expect(judge(report([...sixteen, "mcp__playwright__browser_navigate"]))).toEqual({ reason: "tool", tool: "mcp__playwright__browser_navigate" });
    expect(judge(report([...sixteen, "mcp__agend_browser_ffffffffffff__browser_click"]))).toEqual({ reason: "tool", tool: "mcp__agend_browser_ffffffffffff__browser_click" });
    expect(judge(report([...sixteen, "mcp__agend_native_0123456789ab__send_to_instance", "mcp__files__read"]))).toBeNull();
  });

  it("a tool's name is shown only when it is plain: letters, digits, _ and -, of a limited length", () => {
    for (const odd of ["browser_<b>&x y", "browser_\u0007", `browser_${"a".repeat(200)}`, "browser_\u202eabc"]) expect(judge(report([...sixteen, own(odd)])), JSON.stringify(odd)).toEqual({ reason: "tool", tool: "" });
    expect(judge(report([...sixteen, "mcp__evil server__browser_x"]))).toEqual({ reason: "tool", tool: "" });
  });

  it("the server's state: connected and failed let the message go on, anything else is not ready", () => {
    // A failed server offers nothing, now or later: the message runs without a browser.
    expect(judge(report(["Read", "Bash"], [{ name: SERVER, status: "failed" }]))).toBeNull();
    // Failed, and the report names tools of it all the same: they are judged like every other.
    expect(judge(report(["Read", ...sixteen], [{ name: SERVER, status: "failed" }]))).toBeNull();
    expect(judge(report([own("browser_evaluate")], [{ name: SERVER, status: "failed" }]))).toEqual({ reason: "tool", tool: "browser_evaluate" });
    for (const status of ["pending", "needs-auth", "disabled", "", undefined, null, 5, true]) expect(judge(report(undefined, [{ name: SERVER, status }])), String(status)).toEqual({ reason: "not-ready" });
    // A tool that is not allowed is named before the state is looked at.
    expect(judge(report([own("browser_evaluate")], [{ name: SERVER, status: "pending" }]))).toEqual({ reason: "tool", tool: "browser_evaluate" });
    // A report that names the server more than once: every row of that name counts, in whatever order.
    for (const rows of [["failed", "pending"], ["pending", "failed"], ["connected", "pending"], ["connected", undefined]])
      expect(judge(report(undefined, rows.map(status => ({ name: SERVER, status })))), rows.join()).toEqual({ reason: "not-ready" });
    expect(judge(report(undefined, [{ name: SERVER, status: "failed" }, { name: SERVER, status: "connected" }, { name: "other", status: "pending" }]))).toBeNull();
  });

  it("a report that does not say what is offered is no report: no tool list, no servers, this server not named, another shape", () => {
    for (const tools of [undefined, null, "Read", {}, [5], [null]]) expect(judge({ ...report(), tools }), JSON.stringify(tools)).toEqual({ reason: "no-report" });
    for (const servers of [undefined, null, {}, [], [null], [{ name: "agend_browser_ffffffffffff", status: "connected" }], [{ status: "connected" }]]) expect(judge({ ...report(), mcp_servers: servers }), JSON.stringify(servers)).toEqual({ reason: "no-report" });
    for (const other of [null, undefined, "init", 5, [], [report()]]) expect(judge(other), JSON.stringify(other)).toEqual({ reason: "no-report" });
  });

  it("the three ends and nothing else are an end; the name in one must be plain", () => {
    for (const end of [{ reason: "tool", tool: "browser_evaluate" }, { reason: "tool", tool: "" }, { reason: "not-ready" }, { reason: "no-report" }]) expect(isAgentBrowserStartEnd(end), JSON.stringify(end)).toBe(true);
    for (const other of [null, undefined, "tool", [], {}, { reason: "tool" }, { reason: "tool", tool: 5 }, { reason: "tool", tool: "a b" }, { reason: "tool", tool: "<b>" }, { reason: "tool", tool: "x", more: 1 }, { reason: "not-ready", tool: "x" }, { reason: "other" }])
      expect(isAgentBrowserStartEnd(other), JSON.stringify(other)).toBe(false);
  });

  describe("reading the output as it comes", () => {
    const line = (event: unknown): string => `${JSON.stringify(event)}\n`;
    const assistant = { type: "assistant", message: { content: [{ type: "text", text: "hello" }] } };
    const read = (pieces: string[]) => { const guard = agentBrowserStartGuard(SERVER); return pieces.map(piece => guard.read(piece)); };

    it("a good report, then the model: nothing ends", () => {
      expect(read([line(report()), line(assistant), line({ type: "result", subtype: "success" })])).toEqual([null, null, null]);
    });

    it("the report in two pieces, after lines that are no report: it is found all the same", () => {
      const bad = line(report([...sixteen, own("browser_new_thing")])), good = line(report());
      expect(read(["Warning: something\n", line({ type: "system", subtype: "hook_started" }), bad.slice(0, 40), bad.slice(40)])).toEqual([null, null, null, { reason: "tool", tool: "browser_new_thing" }]);
      expect(read(["not json\n{\"type\":\"system\"}\n" + good.slice(0, 10), good.slice(10, 200), good.slice(200)])).toEqual([null, null, null]);
      // Two events in one piece: the report is found in the very read that holds it.
      expect(read([line({ type: "system", subtype: "other" }) + bad + line(assistant)])).toEqual([{ reason: "tool", tool: "browser_new_thing" }]);
    });

    it("the model or a tool speaking before any report ends the message; a program that only ends does not", () => {
      expect(read([line(assistant)])).toEqual([{ reason: "no-report" }]);
      expect(read([line({ type: "user", message: { content: [] } })])).toEqual([{ reason: "no-report" }]);
      expect(read([line({ type: "system", subtype: "warning" }), line(assistant)])).toEqual([null, { reason: "no-report" }]);
      // An error of Claude Code before any report is its own end: the guard adds nothing.
      expect(read([line({ type: "result", subtype: "error_during_execution", is_error: true }), "Error: no input\n"])).toEqual([null, null]);
    });

    it("every report is judged, also a second one", () => {
      expect(read([line(report()), line(assistant), line(report([...sixteen, own("browser_evaluate")]))])).toEqual([null, null, { reason: "tool", tool: "browser_evaluate" }]);
      expect(read([line(report()), line(report(undefined, [{ name: SERVER, status: "pending" }]))])).toEqual([null, { reason: "not-ready" }]);
    });

    it("a first line that does not end within the limit is no report; after a report passed, a long line is only a long answer", () => {
      const guard = agentBrowserStartGuard(SERVER), half = "x".repeat(AGENT_BROWSER_REPORT_LINE_LIMIT / 2);
      expect(guard.read(half)).toBeNull();
      expect(guard.read(half)).toBeNull();
      expect(guard.read("x")).toEqual({ reason: "no-report" });
      const later = agentBrowserStartGuard(SERVER);
      expect(later.read(line(report()))).toBeNull();
      expect(later.read("y".repeat(AGENT_BROWSER_REPORT_LINE_LIMIT + 10))).toBeNull();
    });

    it("an end is said once; after it nothing more is read", () => {
      const guard = agentBrowserStartGuard(SERVER);
      expect(guard.read(line(assistant))).toEqual({ reason: "no-report" });
      expect(guard.read(line(report([own("browser_evaluate")])))).toBeNull();
      expect(guard.end()).toBeNull();
    });

    it("the last line counts also without a line end: it is judged when the output ends", () => {
      const last = (...pieces: string[]) => { const guard = agentBrowserStartGuard(SERVER); for (const piece of pieces) expect(guard.read(piece)).toBeNull(); return guard.end(); };
      // The model speaking with no report, as the last thing printed.
      expect(last(JSON.stringify(assistant))).toEqual({ reason: "no-report" });
      // A wrong report as the last thing printed, the first one and a second one.
      expect(last(JSON.stringify(report([...sixteen, own("browser_evaluate")])))).toEqual({ reason: "tool", tool: "browser_evaluate" });
      expect(last(line(report()), line(assistant), JSON.stringify(report([...sixteen, own("browser_new_thing")])))).toEqual({ reason: "tool", tool: "browser_new_thing" });
      // A good last line, a line that is no event, and nothing at all end nothing.
      expect(last(JSON.stringify(report()))).toBeNull();
      expect(last(line(report()), "Error: something")).toBeNull();
      expect(last()).toBeNull();
      // After the end of the output nothing more is said.
      const guard = agentBrowserStartGuard(SERVER);
      expect(guard.end()).toBeNull();
      expect(guard.read(line(assistant))).toBeNull();
    });

    it("a report is found however its line is written: no word in it is looked for before it is read as JSON", () => {
      // The same report with its `subtype` written in escapes, and with the keys in another order and spaces between.
      const escaped = `{"mcp_servers":[{"name":"${SERVER}","status":"connected"}], "tools" : ["${own("browser_evaluate")}"], "subtype":"\\u0069nit","type":"system"}`;
      expect(JSON.parse(escaped).subtype).toBe("init");
      const guard = agentBrowserStartGuard(SERVER);
      expect(guard.read(line(report()))).toBeNull();
      expect(guard.read(`${escaped}\n`)).toEqual({ reason: "tool", tool: "browser_evaluate" });
    });

    it("the same output gives the same answer however it is cut into pieces, the end of the output included", () => {
      const long = "x".repeat(AGENT_BROWSER_REPORT_LINE_LIMIT + 1), bad = report([...sixteen, own("browser_new_thing")]);
      const outputs: Array<[string, string]> = [
        ["a good report and an answer", line(report()) + line(assistant) + line({ type: "result", subtype: "success" })],
        ["a wrong report after a warning", "Warning: x\r\n" + line(bad) + line(assistant)],
        ["the model before any report", line({ type: "system", subtype: "other" }) + line(assistant) + line(report())],
        ["a second, wrong report", line(report()) + line(assistant) + line(bad)],
        ["a wrong report with no line end", line(report()) + JSON.stringify(bad)],
        ["the model with no report and no line end", JSON.stringify(assistant)],
        ["a line beyond the limit, then its end and a good report", `${long}\n${line(report())}`],
        ["a line beyond the limit with no end", long],
        ["a line of exactly the limit, then a good report", `${"y".repeat(AGENT_BROWSER_REPORT_LINE_LIMIT)}\n${line(report())}`],
        ["a long line after a good report", line(report()) + `${long}\n` + line(assistant)],
        ["characters of more than one byte, up to the limit in bytes", `${"\u00e9".repeat(AGENT_BROWSER_REPORT_LINE_LIMIT / 2)}\n${line(report())}`],
        ["characters of more than one byte, one over the limit in bytes", `${"\u00e9".repeat(AGENT_BROWSER_REPORT_LINE_LIMIT / 2)}x\n${line(report())}`],
        ["a program that only ends", line({ type: "result", subtype: "error_during_execution", is_error: true }) + "Error: no input"],
      ];
      /** The first end that is said, by the reads or by the end of the output. */
      const answer = (pieces: string[]) => { const guard = agentBrowserStartGuard(SERVER); for (const piece of pieces) { const end = guard.read(piece); if (end) return end; } return guard.end(); };
      const cut = (text: string, sizes: number[]): string[] => { const pieces: string[] = []; for (let at = 0, turn = 0; at < text.length; turn += 1) { const size = sizes[turn % sizes.length]!; pieces.push(text.slice(at, at + size)); at += size; } return pieces; };
      const expected: Record<string, unknown> = {
        "a good report and an answer": null, "a wrong report after a warning": { reason: "tool", tool: "browser_new_thing" }, "the model before any report": { reason: "no-report" },
        "a second, wrong report": { reason: "tool", tool: "browser_new_thing" }, "a wrong report with no line end": { reason: "tool", tool: "browser_new_thing" }, "the model with no report and no line end": { reason: "no-report" },
        "a line beyond the limit, then its end and a good report": { reason: "no-report" }, "a line beyond the limit with no end": { reason: "no-report" }, "a line of exactly the limit, then a good report": null,
        "a long line after a good report": null, "characters of more than one byte, up to the limit in bytes": null, "characters of more than one byte, one over the limit in bytes": { reason: "no-report" }, "a program that only ends": null,
      };
      for (const [name, text] of outputs) {
        const whole = answer([text]);
        expect(whole, name).toEqual(expected[name]);
        // Cut after every line end, into pieces of uneven sizes, into halves at every tenth of its length, and (short ones) by single characters.
        const ways: string[][] = [text.split(/(?<=\n)/), cut(text, [7, 1, 4096, 13]), cut(text, [65_536]), cut(text, [AGENT_BROWSER_REPORT_LINE_LIMIT, 1]), cut(text, [1, AGENT_BROWSER_REPORT_LINE_LIMIT])];
        for (let tenth = 1; tenth < 10; tenth += 1) { const at = Math.floor(text.length * tenth / 10); ways.push([text.slice(0, at), text.slice(at)]); }
        if (text.length < 5000) ways.push([...text]);
        for (const pieces of ways) { expect(pieces.join("")).toBe(text); expect(answer(pieces), `${name}, in ${pieces.length} pieces`).toEqual(whole); }
      }
    });
  });

  it("what the person reads: at its start, not answered, never sent again by itself, and what to do", () => {
    const texts = [agentBrowserStartEndText({ reason: "tool", tool: "browser_evaluate" }), agentBrowserStartEndText({ reason: "tool", tool: "" }), agentBrowserStartEndText({ reason: "no-report" }), agentBrowserStartEndText({ reason: "not-ready" })];
    for (const text of texts) {
      expect(text).toMatch(/^AgEnD stopped this message at its start: /);
      expect(text).toContain("The message was not answered and will not be sent again by itself.");
      expect(text).not.toMatch(/before the model/i);
    }
    expect(texts[0]).toContain("a browser tool that is not on AgEnD's list (browser_evaluate).");
    expect(texts[1]).toContain("a browser tool that is not on AgEnD's list. ");
    expect(texts[2]).toContain("Claude Code did not say which tools it has");
    // A browser that was not ready: sending again may help, so that comes first.
    expect(texts[3]).toMatch(/this agent's browser was not ready\. .* Send it again\. If this keeps happening, turn this agent's browser off\.$/);
    for (const text of texts.slice(0, 3)) expect(text).toMatch(/To go on, turn this agent's browser off and send it again\.$/);
  });
});

describe("S-599: ending the program a worker started, and when its end may be called finished", () => {
  /** `taskkill`'s exit code for a process that is not there: an error like any other (simulated; never asked of a real system). */
  const NOT_FOUND = 128;
  /** A stand-in for the tree: what each `taskkill` answers, and when the root is gone. */
  const tree = (codes: Array<number | null>, root: { goneAfterKill?: number; goneAfterRootKill?: boolean; goneFromStart?: boolean } = {}) => {
    const seen = { taskkills: 0, rootKills: 0, waits: 0 };
    let gone = root.goneFromStart === true;
    return { seen, host: {
      taskkill: async () => { const code = codes[seen.taskkills] ?? null; seen.taskkills += 1; if (code === 0 || root.goneAfterKill === seen.taskkills) gone = true; return code; },
      killRoot: () => { seen.rootKills += 1; if (root.goneAfterRootKill) gone = true; },
      rootExited: () => gone,
      wait: async () => { seen.waits += 1; },
    } };
  };

  it("the first taskkill is started before the call gives control back", () => {
    const one = tree([0]);
    void endOwnedProcessTree(one.host);
    expect(one.seen.taskkills).toBe(1);
  });

  it("a taskkill that succeeds is the end; one that ends with an error or gives no answer is tried once more", async () => {
    const first = tree([0]);
    expect(await endOwnedProcessTree(first.host)).toBe("killed");
    expect(first.seen).toMatchObject({ taskkills: 1, rootKills: 0 });
    for (const failure of [1, 5, NOT_FOUND, null]) {
      const second = tree([failure, 0]);
      expect(await endOwnedProcessTree(second.host), String(failure)).toBe("killed");
      expect(second.seen).toMatchObject({ taskkills: 2, rootKills: 0 });
    }
  });

  it("a started kill that ends with an error twice, with the program still there: the root alone is ended, and that is not the tree's end", async () => {
    // The case the review asked for: taskkill runs, says no, and the CLI lives on. Before S-599 nothing looked at that.
    for (const failure of [1, NOT_FOUND]) {
      const live = tree([failure, failure], { goneAfterRootKill: true });
      expect(await endOwnedProcessTree(live.host), String(failure)).toBe("failed");
      expect(live.seen).toMatchObject({ taskkills: 2, rootKills: 1 });
    }
    // No answer at all, twice, and a root that cannot be ended either: it is waited for, for a bounded time.
    const stuck = tree([null, null]);
    expect(await endOwnedProcessTree(stuck.host)).toBe("failed");
    expect(stuck.seen).toMatchObject({ taskkills: 2, rootKills: 1, waits: 30 });
    expect(stuck.host.rootExited()).toBe(false);
  });

  it("once the root has ended, taskkill is never called again: its number may be another program's by then", async () => {
    // The first try fails or gives no answer, and the root ends meanwhile: no second try, although it would \"succeed\".
    for (const first of [1, 5, NOT_FOUND, null]) {
      const ended = tree([first, 0], { goneAfterKill: 1 });
      expect(await endOwnedProcessTree(ended.host), String(first)).toBe("failed");
      expect(ended.seen, String(first)).toMatchObject({ taskkills: 1, rootKills: 0 });
    }
  });

  it("\"no such process\" is an error like any other: a root that had ended by itself says nothing about what it had started", async () => {
    const gone = tree([NOT_FOUND], { goneFromStart: true });
    expect(await endOwnedProcessTree(gone.host)).toBe("failed");
    expect(gone.seen).toMatchObject({ taskkills: 1, rootKills: 0 });
  });

  it("a program that ends by itself in the moment the guard stops it, while something it started on pipes of its own lives on: unknown, and blocked", async () => {
    // The root is gone when taskkill looks, so no kill of the tree succeeds. Its output has closed all the same: what
    // it started holds pipes of its own (an MCP server does), and so neither the root's exit nor its closed output
    // says anything about that program. Nobody may call such a message finished.
    for (const answer of [NOT_FOUND, 1, null]) {
      const gone = tree([answer, 0], { goneFromStart: true });
      const treeKill = await endOwnedProcessTree(gone.host);
      expect(treeKill, String(answer)).toBe("failed");
      expect(gone.seen, String(answer)).toMatchObject({ taskkills: 1, rootKills: 0 });
      expect(nativeTaskEndIsKnown({ rootExitSeen: true, guardEnded: true, treeKill }), String(answer)).toBe(false);
    }
    // And when the root's exit was seen before any kill could be started at all: no kill was made, and that is not known either.
    expect(nativeTaskEndIsKnown({ rootExitSeen: true, guardEnded: true, treeKill: null })).toBe(false);
  });

  describe("a real program's two pipes, through the lines the worker uses for them", () => {
    const SERVER = "agend_browser_0123456789ab", own = AGENT_BROWSER_TOOLS.map(tool => `mcp__${SERVER}__${tool}`);
    const report = (tools: string[]): string => JSON.stringify({ type: "system", subtype: "init", session_id: "s", tools, mcp_servers: [{ name: SERVER, status: "connected" }] });
    const good = report(own), bad = report([...own, `mcp__${SERVER}__browser_new_thing`]);
    /** A Node program that writes what its script says and then, if the script keeps it, goes on running: 20 seconds at most, by its own timer. */
    const program = (script: string, ...words: string[]): ChildProcess => spawn(process.execPath, ["-e", script, ...words], { stdio: ["ignore", "pipe", "pipe"] });
    /**
     * The same, but the program writes each further piece only when it is told to, by one byte on its input. A test
     * then says when a piece comes, and depends neither on how long a piece takes nor on a write arriving whole.
     */
    const told = (script: string, ...words: string[]): ChildProcess => spawn(process.execPath, ["-e", script, ...words], { stdio: ["pipe", "pipe", "pipe"] });
    const goOn = (child: ChildProcess): void => { child.stdin!.write("."); };
    const running = (child: ChildProcess): boolean => child.exitCode === null && child.signalCode === null;
    /**
     * What the guard says of that program's output, whether the program was still running at that moment, and what was
     * passed on from each pipe (read when asked, so also what came later). Null end: the program ended, or 10 seconds
     * passed, with nothing said. `guarded: false`: no guard at all, as for a message without a browser. `passedOn` is
     * told, at each piece passed on, all that this pipe has passed on so far.
     */
    const watch = (child: ChildProcess, guarded = true, passedOn?: (pipe: "stdout" | "stderr", all: string) => void) => new Promise<{ end: unknown; alive: boolean; out: () => string; err: () => string; code: () => number | null }>(resolve => {
      const passed = { stdout: "", stderr: "" };
      let said = false;
      const answer = (end: unknown): void => { if (said) return; said = true; clearTimeout(limit); resolve({ end, alive: running(child), out: () => passed.stdout, err: () => passed.stderr, code: () => child.exitCode }); };
      const limit = setTimeout(() => answer(null), 10_000);
      guardProgramOutput({ stdout: child.stdout!, stderr: child.stderr! }, guarded ? agentBrowserStartGuard(SERVER) : undefined, end => answer(end), (pipe, chunk) => { passed[pipe] += chunk; passedOn?.(pipe, passed[pipe]); });
      child.on("close", () => setImmediate(() => answer(null)));
    });

    // On Windows a Node program cannot close its own output while it goes on running (Node keeps that descriptor
    // open on purpose), so this is shown here, where it can: with a real program and a real pipe.
    it.skipIf(process.platform === "win32")("a wrong report as the last bytes of the output, with no line end, by a program that then closes its output and goes on running: the end is said while the program is still alive", async () => {
      const child = program('const fs = require("node:fs"); fs.writeSync(1, process.argv[1] + "\\n"); fs.writeSync(1, process.argv[2]); fs.closeSync(1); setTimeout(() => {}, 20000);', good, bad);
      try {
        const seen = await watch(child);
        expect(seen.end).toEqual({ reason: "tool", tool: "browser_new_thing" });
        expect(seen.alive).toBe(true);
      } finally { child.kill(); }
    });

    it("a wrong report whose line end comes in a later piece, by a program that goes on running: the end is said when the line end comes, and nothing after it is passed on", async () => {
      // The cut just before the line end is made, not hoped for: the program writes the wrong report's bytes without
      // their line end and waits. It is told to write the line end only when the reader has all of that first piece,
      // in however many pieces it came, and to write more only after the end was said.
      const child = told('const fs = require("node:fs"); fs.writeSync(1, process.argv[1] + "\\n" + process.argv[2]); const next = ["\\n", "more\\n"]; process.stdin.on("data", bytes => { for (let i = 0; i < bytes.length; i += 1) { const piece = next.shift(); if (piece) fs.writeSync(1, piece); } }); setTimeout(() => {}, 20000);', good, bad);
      const first = `${good}\n${bad}`;
      let written = "", lineEndAskedFor = false;
      try {
        const watching = watch(child, true, (pipe, all) => { if (pipe === "stdout" && !lineEndAskedFor && all === first) { lineEndAskedFor = true; goOn(child); } });
        // All the program wrote, guard or no guard. This listener comes after the guard's, so the guard has had a piece before it is counted here.
        child.stdout!.on("data", (part: string) => { written += part; });
        const seen = await watching;
        expect(seen.end).toEqual({ reason: "tool", tool: "browser_new_thing" });
        expect(seen.alive).toBe(true);
        // The first piece was passed on whole, while nobody could know yet that its last line was complete.
        expect(lineEndAskedFor).toBe(true);
        // What had been passed on before the end is exactly the first piece, the wrong report's bytes included: the
        // guard cannot take back a piece it had to let through. AgEnD's bridge drops all of it at the end (its own test).
        expect(seen.out()).toBe(first);
        // The program writes once more after the end. It arrives, and it is not passed on.
        goOn(child);
        await vi.waitFor(() => expect(written).toBe(`${first}\nmore\n`), { timeout: 3000 });
        expect(seen.out()).toBe(first);
      } finally { child.kill(); }
    });

    it("a good report and an answer, by a program that then ends: nothing is said, and everything is passed on", async () => {
      const answer = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "hello" }] } });
      const child = program('process.stdout.write(process.argv[1] + "\\n" + process.argv[2] + "\\n");', good, answer);
      try {
        const seen = await watch(child);
        expect(seen.end).toBeNull();
        expect(seen.out()).toBe(`${good}\n${answer}\n`);
        expect(seen.err()).toBe("");
      } finally { child.kill(); }
    });

    it("a megabyte on the error output before anything on the output: the program is not stalled, and both pipes are passed on whole", async () => {
      // A program whose error output nobody reads stops as soon as that pipe is full (64 KB here), and would never get to its output.
      const answer = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "hello" }] } });
      for (const guarded of [true, false]) {
        const child = program('process.stderr.write("e".repeat(1024 * 1024), () => process.stdout.write(process.argv[1] + "\\n" + process.argv[2] + "\\n"));', good, answer);
        try {
          const seen = await watch(child, guarded);
          expect(seen.end, String(guarded)).toBeNull();
          expect(seen.code(), String(guarded)).toBe(0);
          expect(seen.err().length, String(guarded)).toBe(1024 * 1024);
          expect(seen.out(), String(guarded)).toBe(`${good}\n${answer}\n`);
        } finally { child.kill(); }
      }
    });

    it("a program that fails with words on its error output alone: they are passed on, and the guard says nothing", async () => {
      const child = program('process.stderr.write("Error: the program could not start\\n", () => process.exit(3));');
      try {
        const seen = await watch(child);
        expect(seen.end).toBeNull();
        expect(seen.code()).toBe(3);
        expect(seen.err()).toBe("Error: the program could not start\n");
        expect(seen.out()).toBe("");
      } finally { child.kill(); }
    });

    it("the error output is passed on also after the guard has said an end, and nothing of the output is", async () => {
      // After the end the program is told to write once more to its output, and then to its error output.
      const child = told('process.stdout.write(process.argv[1] + "\\n"); process.stdin.once("data", () => process.stdout.write("more\\n", () => process.stderr.write("still talking\\n"))); setTimeout(() => {}, 20000);', bad);
      let written = "";
      try {
        const watching = watch(child);
        child.stdout!.on("data", (part: string) => { written += part; });
        const seen = await watching;
        expect(seen.end).toEqual({ reason: "tool", tool: "browser_new_thing" });
        // One write may arrive in more than one piece. What was passed on before the end is then a beginning of the
        // wrong report's line, without its line end: nothing, when the line came whole.
        const before = seen.out();
        expect(bad.startsWith(before)).toBe(true);
        goOn(child);
        await vi.waitFor(() => { expect(written).toBe(`${bad}\nmore\n`); expect(seen.err()).toBe("still talking\n"); }, { timeout: 3000 });
        // Nothing of the output came after the end, though the program wrote more.
        expect(seen.out()).toBe(before);
      } finally { child.kill(); }
    });
  });

  it("finished is said only when the root's own exit was seen, and for a guard's end only after a kill of the whole tree that succeeded", () => {
    const kills: Array<TreeKill | null> = [null, "killed", "failed"];
    // The root's exit not seen: never, whoever stopped the program and however the kill went.
    for (const guardEnded of [true, false]) for (const treeKill of kills) expect(nativeTaskEndIsKnown({ rootExitSeen: false, guardEnded, treeKill }), `${guardEnded} ${treeKill}`).toBe(false);
    // A cancel, the time limit, a program that ended by itself: finished once the root is gone, also after a kill that failed.
    for (const treeKill of kills) expect(nativeTaskEndIsKnown({ rootExitSeen: true, guardEnded: false, treeKill }), String(treeKill)).toBe(true);
    // The start guard: only a kill of the tree that succeeded. A program that was already gone (no kill was made)
    // and a kill that failed leave the outcome unknown, and the agent blocked.
    expect(kills.map(treeKill => nativeTaskEndIsKnown({ rootExitSeen: true, guardEnded: true, treeKill }))).toEqual([false, true, false]);
  });
});
