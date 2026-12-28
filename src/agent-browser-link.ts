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
import { mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { basename, dirname, isAbsolute, join, relative, win32 } from "node:path";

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

/**
 * The other tools Playwright MCP 0.0.86 offers whatever its config says: 25 in all, the sixteen above and these nine.
 * They are passed to Claude Code as denied by name (`--disallowedTools`), which takes them out of what the model is
 * shown at all. So the worst of them (code that runs with the person's rights, a file by its path) do not rest only
 * on what an unnamed tool gets in a run that cannot ask.
 * Both lists together must be exactly what the pinned server offers: the Windows run checks that, so a new version of
 * Playwright MCP with a new tool fails that run until the tool is put on one list or the other.
 */
export const AGENT_BROWSER_DENIED_TOOLS: readonly string[] = Object.freeze([
  "browser_run_code_unsafe", "browser_evaluate", "browser_file_upload", "browser_drop", "browser_drag",
  "browser_network_request", "browser_find", "browser_resize", "browser_emulate_media",
]);

/**
 * S-599: why AgEnD ends a message at its start, after reading what Claude Code reports about its own tools.
 *   - "tool": the report names a browser tool that is not one of the sixteen. `tool` is its name when that name is
 *     plain enough to show to a person (it comes from another program), and "" otherwise
 *   - "not-ready": the report shows this message's browser server in a state that is neither connected nor failed
 *     (still starting, or a state this code does not know). Its tools could come after the report
 *   - "no-report": nobody knows what is offered. The model or a tool spoke before any report, or the report has no
 *     tool list, no list of servers, or does not name this message's browser server
 */
export type AgentBrowserStartEnd = { reason: "tool"; tool: string } | { reason: "not-ready" } | { reason: "no-report" };
export function isAgentBrowserStartEnd(value: unknown): value is AgentBrowserStartEnd {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const end = value as { reason?: unknown; tool?: unknown }, keys = Object.keys(end);
  if (end.reason === "tool") return keys.length === 2 && typeof end.tool === "string" && (end.tool === "" || SHOWN_TOOL_NAME.test(end.tool));
  return (end.reason === "not-ready" || end.reason === "no-report") && keys.length === 1;
}
/** A tool's name as it may be shown to a person: letters, digits, `_` and `-`, of a limited length. */
const SHOWN_TOOL_NAME = /^[A-Za-z0-9_-]{1,96}$/;

/**
 * The rule for one start report of Claude Code (its `system`/`init` event), for a message whose agent browser is on.
 * `serverName` is this message's own browser server (`agend_browser_<12 hex>`). Null: the message may go on.
 *   - Every tool of that server must be one of the sixteen. One rule catches the nine denied tools and a tool that
 *     is on neither list (a newer Playwright MCP, say: `--allowedTools` does not hide a tool).
 *   - A browser tool of ANY other server (a name with `__browser_` in it) ends the message too: Playwright that
 *     arrived another way, past the two lists AgEnD passes.
 *   - The server must be shown as connected or as failed, in every row that has its name (a report that named it
 *     twice, once failed and once still starting, is not ready). A failed server offers nothing, now or later, so
 *     the message runs without a browser; any tool of it that the report names all the same is judged like every
 *     other.
 * THE GUARD SEES THE START ONLY. Claude Code also takes a changed tool list during a run, and starts a server again
 * that exited. After the start, the two lists in the arguments are what holds, as before this guard.
 */
export function agentBrowserStartReport(report: unknown, serverName: string): AgentBrowserStartEnd | null {
  const event = typeof report === "object" && report !== null && !Array.isArray(report) ? report as { tools?: unknown; mcp_servers?: unknown } : null;
  if (event === null || !Array.isArray(event.tools) || !Array.isArray(event.mcp_servers)) return { reason: "no-report" };
  const own = `mcp__${serverName}__`;
  for (const name of event.tools as unknown[]) {
    if (typeof name !== "string") return { reason: "no-report" };
    const tool = name.startsWith(own) ? name.slice(own.length) : name.includes("__browser_") ? name : null;
    if (tool === null || (name.startsWith(own) && AGENT_BROWSER_TOOLS.includes(tool))) continue;
    return { reason: "tool", tool: SHOWN_TOOL_NAME.test(tool) ? tool : "" };
  }
  const rows = (event.mcp_servers as unknown[]).filter(entry => typeof entry === "object" && entry !== null && (entry as { name?: unknown }).name === serverName) as Array<{ status?: unknown }>;
  if (rows.length === 0) return { reason: "no-report" };
  return rows.every(row => row.status === "connected" || row.status === "failed") ? null : { reason: "not-ready" };
}

/** How long a line of Claude Code's output may be, in bytes, before any report has come: 256 KB. A longer one counts as no report. */
export const AGENT_BROWSER_REPORT_LINE_LIMIT = 256 * 1024;
/**
 * Reads Claude Code's output as it comes, for a message whose agent browser is on, and says when the message must
 * end (S-599). `read` takes each piece of output in order; `end` is called once when the output has ended. Each
 * answers an end, once, or null. What they answer depends on the output alone, never on how it was cut into pieces.
 *   - Every line that is a JSON object is looked at, the last one too when no line end follows it (`end`).
 *   - Every start report is judged by the rule above, also a second one.
 *   - Lines that are no report (a warning, another event of the system) are passed over.
 *   - An `assistant` or `user` event before any report ends the message: the model or a tool is already speaking,
 *     and nobody has said what is offered. So does a line longer than the limit, ended or not, before any report.
 *   - A program that ends by itself before any report, without the model having spoken, is not this reader's
 *     matter: nothing is found then, and its own error is shown.
 * It acts AT THE START of a message, not before the model's first turn: Claude Code prints its report only after
 * it has read its prompt (with nothing on its input it prints none and gives up after 3 seconds), and it asks the
 * model right after the report. The caller therefore ends the program on the same call that returns an end.
 */
export function agentBrowserStartGuard(serverName: string): { read(chunk: string): AgentBrowserStartEnd | null; end(): AgentBrowserStartEnd | null } {
  let pending = "", reported = false, ended = false;
  const done = (end: AgentBrowserStartEnd): AgentBrowserStartEnd => { ended = true; pending = ""; return end; };
  /** One whole line. Null: nothing to end for. */
  const judge = (line: string): AgentBrowserStartEnd | null => {
    if (!reported && Buffer.byteLength(line) > AGENT_BROWSER_REPORT_LINE_LIMIT) return { reason: "no-report" };
    let event: { type?: unknown; subtype?: unknown } | null = null;
    try { const parsed: unknown = JSON.parse(line); if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) event = parsed as { type?: unknown; subtype?: unknown }; } catch { /* not an event */ }
    if (event === null) return null;
    if (event.type === "system" && event.subtype === "init") { reported = true; return agentBrowserStartReport(event, serverName); }
    return !reported && (event.type === "assistant" || event.type === "user") ? { reason: "no-report" } : null;
  };
  return {
    read(chunk: string): AgentBrowserStartEnd | null {
      if (ended) return null;
      pending += chunk;
      for (let at = pending.indexOf("\n"); at >= 0; at = pending.indexOf("\n")) {
        const line = pending.slice(0, at);
        pending = pending.slice(at + 1);
        const end = judge(line);
        if (end !== null) return done(end);
      }
      // A line that has not ended yet and is already too long: the same answer as when its end comes.
      return !reported && Buffer.byteLength(pending) > AGENT_BROWSER_REPORT_LINE_LIMIT ? done({ reason: "no-report" }) : null;
    },
    end(): AgentBrowserStartEnd | null {
      if (ended) return null;
      const last = pending;
      ended = true; pending = "";
      return last === "" ? null : judge(last);
    },
  };
}

/**
 * Added to the guard's sentence when the worker could not make sure that the program it stopped has ended: its
 * agent then stays blocked until a person has looked (`windows.agent_browser_guard.end_unknown` in locale.ts).
 */
export const AGENT_BROWSER_END_UNKNOWN = "AgEnD could not make sure that the program it stopped has ended. Check this computer's processes before you unlock this agent.";

/**
 * What a person reads when a message was ended by that guard, in English. AgEnD's own side shows it in the fleet's
 * language (`windows.agent_browser_guard.*` in locale.ts, with the same three cases); this text is what is kept
 * with the turn. The tool's name is shown only when the rule found it plain enough.
 */
export function agentBrowserStartEndText(end: AgentBrowserStartEnd): string {
  const tail = "The message was not answered and will not be sent again by itself.";
  if (end.reason === "not-ready") return `AgEnD stopped this message at its start: this agent's browser was not ready. ${tail} Send it again. If this keeps happening, turn this agent's browser off.`;
  const off = "To go on, turn this agent's browser off and send it again.";
  if (end.reason === "no-report") return `AgEnD stopped this message at its start: Claude Code did not say which tools it has, so AgEnD cannot tell what the agent's browser offers. ${tail} ${off}`;
  return `AgEnD stopped this message at its start: Claude Code was offered a browser tool that is not on AgEnD's list${end.tool ? ` (${end.tool})` : ""}. ${tail} ${off}`;
}

/**
 * What AgEnD's kept detection of this computer's CLIs says about giving Claude Code a browser. One reading for both
 * sides: AgEnD attaches a browser only on "yes", and the desktop app's panel offers On only on "yes" and shows the
 * other answers as what to do. So the panel cannot promise what AgEnD then withholds.
 *   - "yes": Claude Code could run at the last detection, is not signed out, and its help named the flags the
 *     browser needs (AgEnD's own tool flags, and `--disallowedTools` for the nine denied tools)
 *   - "too-old": it could run, and its help was read, but a flag is missing. Only a check that worked says this,
 *     with an explicit `false`; a value that is missing or of another kind is "not-checked"
 *   - "sign-in": it is signed out
 *   - "check-failed": it could not run at the last detection for another reason (its help or version check gave
 *     nothing usable, say). The person presses Detect again
 *   - "not-checked": there is no answer to read: nothing kept, a kept thing of another shape, no row for Claude
 *     Code, or a detection from before the flag was looked at. The person presses Detect again
 * `detection` is the kept detection as an object: what AgEnD holds in memory, or the kept file's text parsed. Its
 * envelope is checked as AgEnD checks it after a restart (the list, the home as text, the time as a number); a kept
 * file AgEnD would throw away is "not-checked" here too.
 */
export type AgentBrowserDetection = "yes" | "too-old" | "sign-in" | "check-failed" | "not-checked";
/**
 * One CLI's row in a kept detection's list. An entry that is no object (a `null`, a number) is passed over. Both
 * sides find a row this way: the reading below, and AgEnD's bridge before it starts a message. A list with such an
 * entry before Claude Code's row then gives both the same row, where the bridge alone used to throw on it.
 */
export function detectionRow<Row extends object = Record<string, unknown>>(clis: readonly unknown[], id: string): Row | undefined {
  return clis.find(entry => typeof entry === "object" && entry !== null && (entry as { id?: unknown }).id === id) as Row | undefined;
}
export function agentBrowserDetection(detection: unknown): AgentBrowserDetection {
  const kept = typeof detection === "object" && detection !== null && !Array.isArray(detection) ? detection as { clis?: unknown; home?: unknown; probedAt?: unknown } : null;
  if (kept === null || !Array.isArray(kept.clis) || typeof kept.home !== "string" || typeof kept.probedAt !== "number") return "not-checked";
  const row = detectionRow<{ authenticated?: unknown; runnable?: unknown; supports?: unknown }>(kept.clis as unknown[], "claude-code");
  if (row === undefined) return "not-checked";
  if (row.authenticated === false) return "sign-in";
  if (row.runnable !== true) return "check-failed";
  // A row that says nothing about what its CLI supports is no detection's row: nothing is read into it.
  if (typeof row.supports !== "object" || row.supports === null) return "not-checked";
  const supports = row.supports as { mcp?: unknown; denyTools?: unknown };
  // "Too old" is said only by an explicit no. A value that is missing or is no yes-or-no says nothing about the
  // CLI's age: that is a row to detect again.
  if (supports.mcp === false || supports.denyTools === false) return "too-old";
  return supports.mcp === true && supports.denyTools === true ? "yes" : "not-checked";
}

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

/**
 * Whether `path` is `folder` itself or lies inside it. Windows paths ignore case; both kinds of separator count.
 * "Outside" is a first step that is exactly `..`: a child that is only named like it (`..reports`) is inside.
 */
export function insideFolder(folder: string, path: string): boolean {
  const windows = /^[A-Za-z]:[\\/]/.test(folder) || folder.startsWith("\\\\");
  const rel = windows ? win32.relative(folder.toLowerCase(), path.toLowerCase()) : relative(folder, path);
  if (rel === "") return true;
  const first = rel.split(windows ? /[\\/]/ : "/")[0];
  return first !== ".." && !(windows ? win32.isAbsolute(rel) : isAbsolute(rel));
}

/**
 * Playwright MCP's program, as the variable names it: an absolute path to an existing file called `cli.js`, and not
 * inside the agent's work folder, where that agent could rewrite it. Null when it is not set or not usable.
 */
export function agentBrowserCli(env: Readonly<Record<string, string | undefined>>, workFolder: string, isFile: (path: string) => boolean = path => { try { return statSync(path).isFile(); } catch { return false; } },
  real?: (path: string) => string): string | null {
  const path = env[AGENT_BROWSER_MCP_CLI_ENV];
  if (typeof path !== "string" || path === "" || path.length > 1024 || /[\x00-\x1f\x7f"]/.test(path)) return null;
  if (!(isAbsolute(path) || win32.isAbsolute(path)) || !/[\\/]cli\.js$/.test(path)) return null;
  if (insideFolder(workFolder, path) || !isFile(path)) return null;
  // The same again for where the two really are: a work folder reached under another name (a junction, a short
  // name) is the same folder. A place that cannot be resolved is not trusted.
  const realWork = realThroughAncestors(workFolder, real), realPath = realThroughAncestors(path, real);
  if (realWork === null || realPath === null || insideFolder(realWork, realPath)) return null;
  return path;
}

/** The request as the worker takes it: checked again there, like everything it is sent. */
export function validateNativeBrowserRequest(value: unknown, workFolder: string, isFile?: (path: string) => boolean, real?: (path: string) => string): NativeBrowserRequest {
  if (!onlyKeys(value, ["endpoint", "authorization", "cli"]) || typeof value.cli !== "string") throw new Error("Invalid agent browser request");
  const link = { endpoint: value.endpoint, authorization: value.authorization };
  if (!validAgentBrowserLink(link) || agentBrowserCli({ [AGENT_BROWSER_MCP_CLI_ENV]: value.cli }, workFolder, isFile, real) !== value.cli) throw new Error("Invalid agent browser request");
  return { ...link, cli: value.cli };
}

/**
 * AgEnD's own config for Playwright MCP, written into the message's private temp folder. Only a CDP address: with
 * that, Playwright MCP attaches to the browser the app started and starts none of its own. A short limit for
 * connecting, so a door that went away costs the agent seconds, not its answer. Files the tools write without a name
 * of their own go into `outputDir`, which is deleted with the message.
 */
export function checkedPlaywrightConfig(link: AgentBrowserLink, outputDir: string): { browser: { cdpEndpoint: string; cdpHeaders: { Authorization: string }; cdpTimeout: number }; outputDir: string } {
  // Only the two values are taken, and checked as a link: whatever else the given object holds (the worker hands its
  // whole request, which also names the program) is not looked at and never reaches the file.
  const exact = { endpoint: link.endpoint, authorization: link.authorization };
  if (!validAgentBrowserLink(exact)) throw new Error("Invalid agent browser link");
  return { browser: { cdpEndpoint: exact.endpoint, cdpHeaders: { Authorization: exact.authorization }, cdpTimeout: 5000 }, outputDir };
}

/**
 * What the worker does with its checked request once the door has answered: an output folder and AgEnD's own config
 * for Playwright MCP, both new and owner-only, inside the message's private temp folder. One function, so that the
 * worker and a test go the same way from the request to the file. The caller removes both with the message.
 */
export function writeAgentBrowserCopy(request: NativeBrowserRequest, tempDirectory: string): { playwrightConfigPath: string; outputDir: string } {
  const playwrightConfigPath = join(tempDirectory, "playwright.json"), outputDir = join(tempDirectory, "browser-output");
  mkdirSync(outputDir, { mode: 0o700 });
  // "wx": a file that is there already is never written over.
  writeFileSync(playwrightConfigPath, JSON.stringify(checkedPlaywrightConfig(request, outputDir)), { encoding: "utf8", mode: 0o600, flag: "wx" });
  return { playwrightConfigPath, outputDir };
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

/**
 * Where a path really is: links followed as far as the path exists, the rest appended as written. A work folder that
 * is a link into a place it must not be is then seen for what it is.
 * Only "not there" (ENOENT) lets the rest be appended as written. Any other failure (no right to look, a loop of
 * links) means the place is not known, and null says so: whoever asks must then take the careful answer.
 */
export function realThroughAncestors(path: string, real: (path: string) => string = realpathSync.native): string | null {
  const rest: string[] = [];
  for (let at = path; ; at = dirname(at)) {
    try { return join(real(at), ...rest.reverse()); }
    catch (error) { if ((error as NodeJS.ErrnoException | null)?.code !== "ENOENT") return null; }
    if (dirname(at) === at) return null;          // nothing of the path exists, its root included
    rest.push(basename(at));
  }
}

/** Whether two folders touch: one is the other, or lies inside it. As written, and as resolved; a place that cannot be resolved touches. */
export function foldersTouch(one: string, other: string, real?: (path: string) => string): boolean {
  const touch = (a: string, b: string): boolean => insideFolder(a, b) || insideFolder(b, a);
  if (touch(one, other)) return true;
  const realOne = realThroughAncestors(one, real), realOther = realThroughAncestors(other, real);
  return realOne === null || realOther === null || touch(realOne, realOther);
}

/** Which agents may have a browser at all. The same question is asked by the app (to offer On) and by AgEnD (at each message). */
export function agentMayHaveBrowser(agent: { cli: string; sandbox: string; machineId?: string | undefined }): boolean {
  return agent.cli === "claude-code" && agent.sandbox === "workspace-write" && !agent.machineId;
}

/**
 * What the agent is told, in its task context. Fixed sentences: they never hold a path, an address or a secret.
 * The last sentence is what Windows run 51381777969 showed: the page of the message before is gone in the next one
 * (the only tab is an empty one again). An agent that is not told would promise to "go on where we were".
 */
export const AGENT_BROWSER_CONTEXT = "If the person turned your agent browser on in the AgEnD desktop app, tools whose names start with browser_ are offered in this turn. If none is offered, the browser is off or could not be reached; the person turns it on in the app. Each message starts on an empty page: a page you opened in an earlier message is closed, so open it again.";
/** For an AgEnD that was never told where Playwright MCP is: it was not started by the app, or the app carries none. True of both. */
export const AGENT_BROWSER_CONTEXT_NOT_STARTED_BY_APP = "The person turned your agent browser on in the AgEnD desktop app, but this AgEnD was not told where the browser's tools are, so they are not available in this turn. Tell the person that starting AgEnD from the desktop app is what makes them available.";

/**
 * Why an agent gets no browser, or null when it may have one. One rule for AgEnD and for the desktop app (which keeps
 * a copy of this file, byte for byte), so that the app never offers On where AgEnD gives nothing.
 *   - "kind": not an agent of this computer with Claude Code and file access workspace-write
 *   - "name": its name cannot safely be a folder's name
 *   - "work-folder": an agent that can write where these files are kept could write its own "on" file. So its work
 *     folder must not be that folder, contain it (AgEnD's own home as a work folder, for one), or lie inside it;
 *     compared as written and as resolved
 *   - "place-unknown": where the work folder or that folder really is cannot be found out (no right to look, a
 *     drive that gives another answer than "not there"). It may touch, so the answer is no; but it is not known to
 *   - "same-name": on Windows two names that differ only in capital letters are one folder, so one agent's "on" would
 *     be the other's too. Neither gets a browser while both exist. `others`: the names of all the fleet's agents
 */
export type AgentBrowserRefusal = "kind" | "name" | "work-folder" | "place-unknown" | "same-name";
export const namesDifferOnlyInCase = (name: string, others: readonly string[]): boolean => others.some(other => other !== name && other.toLowerCase() === name.toLowerCase());
export function agentBrowserRefusal(input: { home: string; name: string; agent: { cli: string; sandbox: string; machineId?: string | undefined; cwd: unknown }; others?: readonly string[] }, real?: (path: string) => string): AgentBrowserRefusal | null {
  if (!agentMayHaveBrowser(input.agent)) return "kind";
  if (!validAgentBrowserName(input.name)) return "name";
  const kept = join(input.home, AGENT_BROWSER_DIR);
  if (typeof input.agent.cwd !== "string" || input.agent.cwd === "") return "work-folder";
  if (insideFolder(input.agent.cwd, kept) || insideFolder(kept, input.agent.cwd)) return "work-folder";
  if (realThroughAncestors(input.agent.cwd, real) === null || realThroughAncestors(kept, real) === null) return "place-unknown";
  if (foldersTouch(input.agent.cwd, kept, real)) return "work-folder";
  if (namesDifferOnlyInCase(input.name, input.others ?? [])) return "same-name";
  return null;
}

/**
 * Which of the two sentences a message got: "fixed", "not-told", or none. It is kept with the message's saved claim,
 * because the sentence is part of the text AgEnD proves it delivered: a message sent again must get the sentence it
 * got the first time, whatever changed since (a browser turned on, a program installed, another agent's name).
 *
 * A word stands for its wording for good. Messages are saved with the word, not the text, so a sentence must never
 * be reworded under its word: a message saved before would then be sent again as another text, and be refused. A
 * new wording gets a new word (and the old word keeps its old sentence for as long as such messages can exist). A
 * test holds each word to its exact text.
 */
export type AgentBrowserSentence = "fixed" | "not-told";
export const isAgentBrowserSentence = (value: unknown): value is AgentBrowserSentence => value === "fixed" || value === "not-told";
export const agentBrowserSentenceText = (kind: AgentBrowserSentence | null | undefined): string | undefined =>
  kind === "fixed" ? AGENT_BROWSER_CONTEXT : kind === "not-told" ? AGENT_BROWSER_CONTEXT_NOT_STARTED_BY_APP : undefined;

/**
 * For one message, decided without waiting: which sentence goes into the agent's context (if any), and the browser to
 * attach (if any).
 *   - AgEnD was told where Playwright MCP is (the variable names a usable program): the fixed sentence, always; and
 *     the browser when the app's file is there and is what the app writes
 *   - it was not, and a file is there: the other sentence, and no browser
 *   - the agent gets no browser (`agentBrowserRefusal`): nothing at all
 * `replayed`: the message is one that was sent before. `undefined` for a new one; otherwise the sentence saved with it
 * (null for none, which is also what a claim saved before this existed means). The saved sentence is then used
 * whatever would be chosen now; the browser is still decided afresh, for the case that the message is launched now.
 */
export function agentBrowserForMessage(input: { home: string | undefined; name: string; agent: { cli: string; sandbox: string; machineId?: string | undefined; cwd: string }; env: Readonly<Record<string, string | undefined>>;
  /** The names of all the fleet's agents, this one among them. */ others?: readonly string[]; replayed?: AgentBrowserSentence | null },
  deps: { read?: (path: string) => string; isFile?: (path: string) => boolean; real?: (path: string) => string } = {}): { sentence?: AgentBrowserSentence; context?: string; browser?: NativeBrowserRequest } {
  const now = ((): { sentence?: AgentBrowserSentence; browser?: NativeBrowserRequest } => {
    if (!input.home || agentBrowserRefusal({ home: input.home, name: input.name, agent: input.agent, ...(input.others ? { others: input.others } : {}) }, deps.real) !== null) return {};
    const cli = agentBrowserCli(input.env, input.agent.cwd, deps.isFile, deps.real);
    const file = readAgentBrowserFile(input.home, input.name, deps.read);
    if (cli === null) return file === "off" ? {} : { sentence: "not-told" };
    return { sentence: "fixed", ...(typeof file === "object" ? { browser: { ...file, cli } } : {}) };
  })();
  const sentence = input.replayed === undefined ? now.sentence : input.replayed ?? undefined, context = agentBrowserSentenceText(sentence);
  // A browser is attached only with the sentence that announces it: a replayed message that had none gets none.
  return { ...(sentence ? { sentence } : {}), ...(context ? { context } : {}), ...(now.browser && sentence === "fixed" ? { browser: now.browser } : {}) };
}

/**
 * The worker's wait for the door, with the task's own way out: "attach" when the door answers, "none" when it does
 * not, "cancelled" when the task was cancelled before or during the wait. A cancelled task must end as cancelled,
 * never as an error, and must start nothing.
 */
export async function agentBrowserDoorOrCancelled(endpoint: string, cancelled: () => boolean, answers: (endpoint: string) => Promise<boolean> = agentBrowserDoorAnswers): Promise<"attach" | "none" | "cancelled"> {
  if (cancelled()) return "cancelled";
  const there = await answers(endpoint);
  return cancelled() ? "cancelled" : there ? "attach" : "none";
}

/**
 * Removes the message's browser output folder (a screenshot, a download). A file that is still held for a moment, by
 * a server that is just ending, is tried again a few times; after that the folder stays and false is returned, so
 * that the worker can say so. Never throws.
 */
export function removeAgentBrowserOutput(dir: string, remove: (path: string) => void = path => rmSync(path, { recursive: true, force: true }), pause: (ms: number) => void = ms => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }): boolean {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try { remove(dir); return true; }
    catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      // Only what passes by itself is tried again: a file in use, a folder not yet empty.
      if (code !== "EBUSY" && code !== "EPERM" && code !== "ENOTEMPTY" && code !== "EACCES") return false;
      if (attempt < 4) pause(150 * (attempt + 1));
    }
  }
  return false;
}
