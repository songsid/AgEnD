/**
 * The agent browser of the AgEnD desktop app, as a Windows agent's Claude Code gets it (S-467, prototype).
 *
 * The desktop app owns the browser. When a person turns it on for an agent, the app writes one small file into
 * AgEnD's home: `<home>/agent-browsers/<agent>/playwright-mcp.json`, holding the address of the browser's door on
 * 127.0.0.1 and the door's secret, and nothing else. It removes the file when the browser goes off.
 *
 * AgEnD looks for that file when a message for that agent is about to run. What it does with it is narrow on purpose:
 *   - only for an agent of this computer that runs once per message with Claude Code and file access
 *     "workspace-write". A read-only agent gets no browser: a browser clicks and types on websites
 *   - the file is read and checked, and AgEnD writes its OWN copy for Playwright MCP. A Playwright config can name a
 *     program to start, a remote endpoint and much else; a file in a folder must not be able to do that
 *   - the program that is run (Playwright MCP's cli.js) is never named by the file. It comes from a variable set by
 *     whoever started AgEnD (the desktop app), and a path inside the agent's own work folder is refused
 *   - the browser's tools are allowed by name, a fixed list. Playwright MCP offers many more whatever its config says
 *     (one runs code in its own process with all the person's rights); the list in Claude Code's arguments is the gate
 *   - the door's secret is in the app's file and in AgEnD's copy (owner-only, deleted after the message). It is never
 *     in a command line, a log or an event
 *
 * This module holds the rules. It starts nothing and imports nothing of the fleet.
 */
import { readFileSync, statSync } from "node:fs";
import { request } from "node:http";
import { isAbsolute, join, relative, win32 } from "node:path";

/** Set by whoever starts AgEnD (the desktop app): the absolute path of Playwright MCP's `cli.js`. */
export const AGENT_BROWSER_MCP_CLI_ENV = "AGEND_AGENT_BROWSER_MCP_CLI";
export const AGENT_BROWSER_DIR = "agent-browsers";
export const AGENT_BROWSER_FILE = "playwright-mcp.json";

/**
 * The browser tools an agent may use, by Playwright MCP's own names (0.0.86). Everything else that server offers is
 * refused, because nothing else is pre-allowed and a run that ends with each message cannot ask. Left out on purpose:
 * `browser_run_code_unsafe` and `browser_evaluate` (code), `browser_file_upload` and `browser_drop` (a file by its
 * path), cookies and storage, routes, PDF, tracing and video.
 */
export const AGENT_BROWSER_TOOLS: readonly string[] = Object.freeze([
  "browser_navigate", "browser_navigate_back", "browser_snapshot", "browser_take_screenshot", "browser_click", "browser_hover",
  "browser_type", "browser_press_key", "browser_select_option", "browser_fill_form", "browser_wait_for", "browser_tabs",
  "browser_handle_dialog", "browser_console_messages", "browser_network_requests", "browser_close",
]);

/** Where a browser's door is, and what opens it. */
export interface AgentBrowserLink { endpoint: string; authorization: string }
/** What AgEnD hands its Windows worker for one message: the checked link, and the program to run. */
export interface NativeBrowserRequest extends AgentBrowserLink { cli: string }

/** The same rule as the desktop app's: a plain name that a folder can be made from, and nothing that could leave it. */
export function validAgentBrowserName(name: unknown): name is string {
  return typeof name === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) && !name.includes("..");
}

const ENDPOINT = /^ws:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/[0-9a-f]{32}$/;
const AUTHORIZATION = /^Bearer [A-Za-z0-9_-]{43}$/;
const onlyKeys = (value: unknown, keys: readonly string[]): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

/** A link is a door on this computer's loopback, by the exact shape the app writes. */
export function validAgentBrowserLink(value: unknown): value is AgentBrowserLink {
  if (!onlyKeys(value, ["endpoint", "authorization"]) || typeof value.endpoint !== "string" || typeof value.authorization !== "string") return false;
  const port = Number(ENDPOINT.exec(value.endpoint)?.[1] ?? 0);
  return port >= 1 && port <= 65535 && AUTHORIZATION.test(value.authorization);
}

/**
 * The app's file, read as data: exactly `{ browser: { cdpEndpoint, cdpHeaders: { Authorization } } }` and not one key
 * more. Anything else (a program to start, a remote endpoint, an init script, another header) is no browser at all.
 */
export function parseAgentBrowserFile(text: string): AgentBrowserLink | null {
  if (text.length > 4096) return null;
  let value: unknown;
  try { value = JSON.parse(text); } catch { return null; }
  if (!onlyKeys(value, ["browser"]) || !onlyKeys(value.browser, ["cdpEndpoint", "cdpHeaders"]) || !onlyKeys(value.browser.cdpHeaders, ["Authorization"])) return null;
  const link = { endpoint: value.browser.cdpEndpoint, authorization: value.browser.cdpHeaders.Authorization };
  return validAgentBrowserLink(link) ? link : null;
}

export const agentBrowserFile = (home: string, agent: string): string => join(home, AGENT_BROWSER_DIR, agent, AGENT_BROWSER_FILE);

/** "off": no file. "unusable": a file that is not what the app writes. Otherwise the link. Never throws. */
export function readAgentBrowserFile(home: string, agent: string, read: (path: string) => string = path => readFileSync(path, "utf8")): AgentBrowserLink | "off" | "unusable" {
  if (!validAgentBrowserName(agent)) return "off";
  let text: string;
  try { text = read(agentBrowserFile(home, agent)); }
  catch (error) { return (error as NodeJS.ErrnoException | null)?.code === "ENOENT" ? "off" : "unusable"; }
  return parseAgentBrowserFile(text) ?? "unusable";
}

/** Whether `path` is `folder` itself or lies inside it. Windows paths ignore case; both kinds of separator count. */
export function insideFolder(folder: string, path: string): boolean {
  const windows = /^[A-Za-z]:[\\/]/.test(folder) || folder.startsWith("\\\\");
  const rel = windows ? win32.relative(folder.toLowerCase(), path.toLowerCase()) : relative(folder, path);
  return rel === "" || (!rel.startsWith("..") && !(windows ? win32.isAbsolute(rel) : isAbsolute(rel)));
}

/**
 * Playwright MCP's program, as the variable names it: an absolute path to an existing file called `cli.js`, and not
 * inside the agent's work folder, where that agent could rewrite it. Null when it is not set or not usable.
 */
export function agentBrowserCli(env: Readonly<Record<string, string | undefined>>, workFolder: string, isFile: (path: string) => boolean = path => { try { return statSync(path).isFile(); } catch { return false; } }): string | null {
  const path = env[AGENT_BROWSER_MCP_CLI_ENV];
  if (typeof path !== "string" || path === "" || path.length > 1024 || /[\x00-\x1f\x7f"]/.test(path)) return null;
  if (!(isAbsolute(path) || win32.isAbsolute(path)) || !/[\\/]cli\.js$/.test(path)) return null;
  if (insideFolder(workFolder, path) || !isFile(path)) return null;
  return path;
}

/** The request as the worker takes it: checked again there, like everything it is sent. */
export function validateNativeBrowserRequest(value: unknown, workFolder: string, isFile?: (path: string) => boolean): NativeBrowserRequest {
  if (!onlyKeys(value, ["endpoint", "authorization", "cli"]) || typeof value.cli !== "string") throw new Error("Invalid agent browser request");
  const link = { endpoint: value.endpoint, authorization: value.authorization };
  if (!validAgentBrowserLink(link) || agentBrowserCli({ [AGENT_BROWSER_MCP_CLI_ENV]: value.cli }, workFolder, isFile) !== value.cli) throw new Error("Invalid agent browser request");
  return { ...link, cli: value.cli };
}

/**
 * AgEnD's own config for Playwright MCP, written into the message's private temp folder. Only a CDP address: with
 * that, Playwright MCP attaches to the browser the app started and starts none of its own. A short limit for
 * connecting, so a door that went away costs the agent seconds, not its answer. Files the tools write without a name
 * of their own go into `outputDir`, which is deleted with the message.
 */
export function checkedPlaywrightConfig(link: AgentBrowserLink, outputDir: string): { browser: { cdpEndpoint: string; cdpHeaders: { Authorization: string }; cdpTimeout: number }; outputDir: string } {
  if (!validAgentBrowserLink(link)) throw new Error("Invalid agent browser link");
  return { browser: { cdpEndpoint: link.endpoint, cdpHeaders: { Authorization: link.authorization }, cdpTimeout: 5000 }, outputDir };
}

/**
 * Is the door there? One plain request to its port, WITHOUT the secret, with a short limit. The app's door answers
 * every plain request with an empty 404. Anything else (nothing listening, another program on that port, silence)
 * is "no". Asked right before a message, so that a file left by an app that ended hard costs the agent nothing.
 */
export function agentBrowserDoorAnswers(endpoint: string, timeoutMs = 300): Promise<boolean> {
  const port = Number(ENDPOINT.exec(endpoint)?.[1] ?? 0);
  if (!(port >= 1 && port <= 65535)) return Promise.resolve(false);
  return new Promise(resolve => {
    let settled = false;
    const done = (answer: boolean): void => { if (!settled) { settled = true; clearTimeout(limit); resolve(answer); } };
    const asked = request({ host: "127.0.0.1", port, path: "/", method: "GET", agent: false, headers: { Connection: "close" } }, response => {
      let bytes = 0;
      response.on("data", (chunk: Buffer) => { bytes += chunk.length; if (bytes > 0) { done(false); asked.destroy(); } });
      response.on("end", () => done(response.statusCode === 404 && bytes === 0));
      response.on("error", () => done(false));
    });
    const limit = setTimeout(() => { done(false); asked.destroy(); }, timeoutMs);
    asked.on("error", () => done(false));
    asked.end();
  });
}

/** Which agents may have a browser at all. The same question is asked by the app (to offer On) and by AgEnD (at each message). */
export function agentMayHaveBrowser(agent: { cli: string; sandbox: string; machineId?: string | undefined }): boolean {
  return agent.cli === "claude-code" && agent.sandbox === "workspace-write" && !agent.machineId;
}

/** What the agent is told, in its task context. Fixed sentences: they never hold a path, an address or a secret. */
export const AGENT_BROWSER_CONTEXT = "If the person turned your agent browser on in the AgEnD desktop app, tools whose names start with browser_ are offered in this turn. If none is offered, the browser is off or could not be reached; the person turns it on in the app.";
export const AGENT_BROWSER_CONTEXT_NOT_STARTED_BY_APP = "The person turned your agent browser on in the AgEnD desktop app, but this AgEnD was not started by that app, so the browser's tools are not available in this turn. Tell the person to start AgEnD from the desktop app.";

/**
 * For one message, decided without waiting: the sentence for the agent's context (if any), and the browser to attach
 * (if any). The sentence does not follow whether the browser is on, so that a message sent again is the same text.
 *   - AgEnD was started by the app (the variable names a usable program): the fixed sentence, always; and the browser
 *     when the app's file is there and is what the app writes
 *   - it was not, and a file is there: the other sentence, and no browser
 *   - the agent's work folder is or contains the folder these files are kept in: nothing at all
 */
export function agentBrowserForMessage(input: { home: string | undefined; name: string; agent: { cli: string; sandbox: string; machineId?: string | undefined; cwd: string }; env: Readonly<Record<string, string | undefined>> },
  deps: { read?: (path: string) => string; isFile?: (path: string) => boolean } = {}): { context?: string; browser?: NativeBrowserRequest } {
  if (!input.home || !agentMayHaveBrowser(input.agent) || !validAgentBrowserName(input.name)) return {};
  // An agent that can write where these files are kept could write its own "on" file: its work folder must not be,
  // or contain, that folder (AgEnD's own home as a work folder, for one). Such an agent gets no browser.
  if (insideFolder(input.agent.cwd, join(input.home, AGENT_BROWSER_DIR))) return {};
  const cli = agentBrowserCli(input.env, input.agent.cwd, deps.isFile);
  const file = readAgentBrowserFile(input.home, input.name, deps.read);
  if (cli === null) return file === "off" ? {} : { context: AGENT_BROWSER_CONTEXT_NOT_STARTED_BY_APP };
  return { context: AGENT_BROWSER_CONTEXT, ...(typeof file === "object" ? { browser: { ...file, cli } } : {}) };
}
