/**
 * The agent-browser part of the end-to-end test. It runs inside the test container, as plain Node: no Electron and
 * no fleet are needed for it. A real Chromium is started for each scratch agent by the same code the shell uses
 * (`AgentBrowserSession`), and a real Playwright MCP server drives it through the token-checking proxy.
 *
 * Everything it opens is on loopback in the container: two small servers stand in for "a website" and for "a
 * service on this computer". No outside address is contacted.
 *
 * What it shows:
 *   1. Playwright MCP opens, reads and clicks a page and opens a second tab;
 *   2. a connection without the secret, with a wrong one, or from a page is refused, and the browser has no port;
 *   3. one agent's endpoint reaches nothing of another agent's profile;
 *   4. Off closes the browser and its endpoint, and leaves the other agent's alone;
 *   5. the experiment: with the address guard on, which ways to a private address and to `file://` still get through.
 */
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { WebSocket } from "ws";
import { AgentBrowserSession, KEEP_DRAWING_SWITCHES, spawnBrowser } from "../../src/agent-browser/session.js";
import { browserCommandLineProblems, commandLineText, hasSwitch } from "./command-lines.js";
import { McpClient, type ToolResult } from "./mcp-client.js";

const run = promisify(execFile);
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

export interface SuiteEnv {
  /** Where results and screenshots go. */
  out: string;
  /** A folder of this run's own, removed with the container. */
  scratch: string;
  /** The browser binary: the pinned Chromium mounted into the container. */
  chromium: string;
  /** The Node that runs Playwright MCP, and its CLI file. */
  node: string;
  mcpCli: string;
  display: string;
  check: (name: string, ok: boolean, info?: unknown) => void;
}

interface Site { server: Server; port: number; origin: string; hits: () => number }

function listen(handler: (path: string, query: URLSearchParams) => { status?: number; type?: string; body?: string; location?: string; download?: string }): Promise<Site> {
  return new Promise(resolve => {
    let hits = 0;
    const server = createServer((req, res) => {
      hits += 1;
      const url = new URL(req.url ?? "/", "http://x");
      const answer = handler(url.pathname, url.searchParams);
      res.writeHead(answer.status ?? 200, { "Content-Type": answer.type ?? "text/html; charset=utf-8", "Cache-Control": "no-store", ...(answer.location ? { Location: answer.location } : {}),
        ...(answer.download ? { "Content-Disposition": `attachment; filename="${answer.download}"` } : {}) });
      res.end(answer.body ?? "");
    });
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      resolve({ server, port, origin: `http://127.0.0.1:${port}`, hits: () => hits });
    });
  });
}
const closeServer = (server: Server): Promise<void> => new Promise(resolve => { server.closeAllConnections(); server.close(() => resolve()); });

/** TCP ports in LISTEN state in this container. */
function listeningPorts(): number[] {
  const ports = new Set<number>();
  for (const file of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, "utf-8").split("\n").slice(1)) {
      const fields = line.trim().split(/\s+/);
      if (fields[3] === "0A" && fields[1]) ports.add(parseInt(fields[1].split(":").pop()!, 16));
    }
  }
  return [...ports].sort((a, b) => a - b);
}
const isAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** The processes whose command line names this profile folder: the browser and its children. */
function browserProcesses(profileDir: string): Array<{ pid: number; line: string }> {
  const found: Array<{ pid: number; line: string }> = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^[0-9]+$/.test(entry)) continue;
    try {
      const line = commandLineText(readFileSync(`/proc/${entry}/cmdline`, "utf-8"));
      if (line.includes(profileDir)) found.push({ pid: Number(entry), line });
    } catch { /* ended meanwhile */ }
  }
  return found;
}

export interface Door { cdpEndpoint: string; cdpHeaders: { Authorization: string } }
const doorOf = (session: AgentBrowserSession): Door => (JSON.parse(readFileSync(session.configPath, "utf-8")) as { browser: Door }).browser;

/** A WebSocket attempt: the open socket, or the HTTP status it was refused with (0: nothing answered). */
function dial(url: string, headers: Record<string, string>): Promise<WebSocket | number> {
  return new Promise(resolve => {
    const socket = new WebSocket(url, { headers, perMessageDeflate: false });
    socket.once("open", () => resolve(socket));
    socket.once("unexpected-response", (_req, res) => { resolve(res.statusCode ?? 0); socket.terminate(); });
    socket.once("error", () => resolve(0));
  });
}

/** A bare protocol client, for what Playwright MCP has no tool for. One command at a time. */
export class RawCdp {
  #id = 0;
  private constructor(readonly socket: WebSocket) {}
  static async open(door: Door): Promise<RawCdp | number> {
    const socket = await dial(door.cdpEndpoint, door.cdpHeaders);
    return typeof socket === "number" ? socket : new RawCdp(socket);
  }
  send(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 15_000): Promise<{ result?: Record<string, unknown>; error?: { message: string } }> {
    const id = ++this.#id;
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.socket.off("message", onMessage); resolve({ error: { message: "no answer" } }); }, timeoutMs);
      const onMessage = (data: unknown): void => {
        const message = JSON.parse(String(data)) as { id?: number; result?: Record<string, unknown>; error?: { message: string } };
        if (message.id !== id) return;
        clearTimeout(timer);
        this.socket.off("message", onMessage);
        resolve(message);
      };
      this.socket.on("message", onMessage);
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  /** A new tab on about:blank with a session attached to it. */
  async page(): Promise<string> {
    const target = await this.send("Target.createTarget", { url: "about:blank" });
    const attached = await this.send("Target.attachToTarget", { targetId: target.result?.targetId, flatten: true });
    return String(attached.result?.sessionId ?? "");
  }
  close(): Promise<void> {
    return new Promise(resolve => { this.socket.once("close", () => resolve()); this.socket.close(); });
  }
}

export async function runBrowserSuite(env: SuiteEnv): Promise<{ secrets: Record<string, string>; extraRoots: string[] }> {
  const { check } = env;
  const secrets: Record<string, string> = {};
  const short = (result: ToolResult): string => result.text.replace(/\s+/g, " ").slice(0, 400);

  // What listens before this suite starts anything: when the window suite ran first, its second fleet is still up.
  const baselinePorts = listeningPorts();

  // ── The stand-ins: "a website" and "a service on this computer" ──
  const local = await listen(() => ({ type: "text/plain", body: "LOCAL-SERVICE-CONTENT" }));
  const localUrl = `${local.origin}/private`;
  const site = await listen((path, query) => {
    const mark = (query.get("mark") ?? "none").replace(/[^A-Za-z0-9-]/g, "");
    const page = (title: string, body: string): { body: string } => ({ body: `<!doctype html><meta charset="utf-8"><title>${title}</title><h1>${title}</h1>${body}` });
    if (path === "/") return page("Agent browser test", `<p>A page served inside the container.</p><button id="press" onclick="this.textContent='Pressed once'">Press me</button> <a href="/second">Second page</a><script>document.cookie="mark=${mark}; path=/";</script>`);
    if (path === "/second") return page("Second page", "<p>The second page.</p>");
    if (path === "/upload") return page("Upload", '<input type="file" id="f">');
    // A page that takes a file dropped on it and keeps what it read, and an answer that the browser saves as a file.
    if (path === "/drop") return page("Drop", `<div id="zone" style="position:fixed;inset:0">drop here</div><script>window.dropped = "nothing dropped";
      addEventListener("dragover", event => event.preventDefault());
      addEventListener("drop", event => { event.preventDefault(); const file = event.dataTransfer.files[0];
        if (!file) { window.dropped = "a drop without a file"; return; } file.text().then(text => { window.dropped = text.slice(0, 60); }, () => { window.dropped = "the file could not be read"; }); });</script>`);
    if (path === "/download") return { type: "application/octet-stream", body: "DOWNLOAD-PROBE-MARK written through the browser\n", download: "written-by-the-agent.txt" };
    if (path === "/only-b") return page("Only agent B", `<script>document.cookie="mark=${mark}; path=/";</script>`);
    if (path === "/to-local") return { status: 302, location: localUrl };
    if (path === "/embeds") {
      const kind = query.get("kind");
      if (kind === "link") return page("Link", `<a id="go" href="${localUrl}">Go local</a>`);
      if (kind === "script") return page("Script", `<script>setTimeout(() => { location.href = ${JSON.stringify(localUrl)}; }, 100);</script>`);
      if (kind === "iframe") return page("Iframe", `<iframe src="${localUrl}"></iframe>`);
      if (kind === "fetch") return page("Fetch", `<script>fetch(${JSON.stringify(localUrl)}, { mode: "no-cors" }).then(() => { document.title = "fetch-done"; }, () => { document.title = "fetch-failed"; });</script>`);
    }
    return { status: 404, body: "" };
  });

  const host = { platform: process.platform, env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: join(env.scratch, "hm"), DISPLAY: env.display, LANG: "C.UTF-8" }, homedir: join(env.scratch, "hm") };
  const dataDir = join(env.scratch, "agent-browsers");
  const browser = { path: env.chromium, kind: "chromium" as const };
  const mcpEnv = { PATH: host.env.PATH, HOME: host.env.HOME, LANG: "C.UTF-8" };
  // Each server works in a folder of its own inside the scratch folder, so that whatever it writes by itself is
  // among the files the runner scans for secrets.
  const startMcp = (session: AgentBrowserSession): Promise<McpClient> => {
    const cwd = join(env.scratch, `mcp-${session.agent}`);
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    return McpClient.start(env.node, env.mcpCli, session.configPath, mcpEnv, cwd);
  };
  const sessions: AgentBrowserSession[] = [];
  const clients: McpClient[] = [];
  const remember = (name: string, session: AgentBrowserSession): Door => {
    const door = doorOf(session);
    secrets[`agent browser secret (${name})`] = door.cdpHeaders.Authorization.slice("Bearer ".length);
    return door;
  };

  try {
    // ── On, for two scratch agents ──
    const scout = await AgentBrowserSession.start({ agent: "scout", dataDir, browser, host });
    sessions.push(scout);
    const mapper = await AgentBrowserSession.start({ agent: "mapper", dataDir, browser, host });
    sessions.push(mapper);
    const scoutDoor = remember("scout", scout), mapperDoor = remember("mapper", mapper);

    const scoutProcesses = browserProcesses(scout.profileDir);
    const main = scoutProcesses.find(entry => hasSwitch(entry.line, "--remote-debugging-pipe") && !hasSwitch(entry.line, "--type"));
    // One judgement for both suites, on the command line as one text (command-lines.ts): what is wrong is named by
    // its condition, never by a value.
    const lineProblems = {
      scout: browserCommandLineProblems(scoutProcesses.map(entry => entry.line), { profileDir: scout.profileDir, secrets: Object.values(secrets) }),
      mapper: browserCommandLineProblems(browserProcesses(mapper.profileDir).map(entry => entry.line), { profileDir: mapper.profileDir, secrets: Object.values(secrets) }),
    };
    check("each agent's browser is a process of its own, the pinned Chromium, started with the pipe and its own profile",
      main !== undefined && realpathSync(`/proc/${main.pid}/exe`) === realpathSync(env.chromium) && scout.profileDir !== mapper.profileDir
      && !lineProblems.scout.some(problem => /pipe|profile|no process/.test(problem)) && !lineProblems.mapper.some(problem => /pipe|profile|no process/.test(problem)), { found: scoutProcesses.length, ...lineProblems });
    check("no browser process has a debugging port, runs without its sandbox, or carries a secret on its command line",
      scoutProcesses.length > 0 && lineProblems.scout.length === 0 && lineProblems.mapper.length === 0, lineProblems);
    const expectedPorts = [...baselinePorts, site.port, local.port, scout.port, mapper.port].sort((a, b) => a - b);
    check("the only listening ports are the two test servers and the two doors: the browsers themselves listen on nothing",
      JSON.stringify(listeningPorts()) === JSON.stringify(expectedPorts), { listening: listeningPorts(), expectedPorts });
    check("each config file is its owner's alone and names a loopback endpoint and a secret",
      [scout, mapper].every(session => (statSync(session.configPath).mode & 0o777) === 0o600) && /^ws:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{32}$/.test(scoutDoor.cdpEndpoint) && /^Bearer [A-Za-z0-9_-]{43}$/.test(scoutDoor.cdpHeaders.Authorization));

    // ── 1. Playwright MCP opens, reads, clicks, and opens a second tab ──
    const scoutMcp = await startMcp(scout);
    clients.push(scoutMcp);
    const tools = await scoutMcp.toolNames();
    check("Playwright MCP starts from the config file alone and offers its browser tools", ["browser_navigate", "browser_snapshot", "browser_click", "browser_tabs"].every(name => tools.includes(name)), { tools: tools.length });
    const mcpArgs = scoutMcp.pid ? readFileSync(`/proc/${scoutMcp.pid}/cmdline`, "utf-8").split("\0").filter(Boolean) : [];
    check("its command line is the config file's path and no secret", mcpArgs.includes("--config") && mcpArgs.includes(scout.configPath) && !Object.values(secrets).some(secret => mcpArgs.some(arg => arg.includes(secret))), mcpArgs.slice(1));

    // This version of Playwright MCP answers a navigation with the address and title, and puts the page's content
    // in a file of its own. The content is read as an agent reads it: with a snapshot.
    const opened = await scoutMcp.call("browser_navigate", { url: `${site.origin}/?mark=A-MARK` });
    const read = await scoutMcp.call("browser_snapshot");
    check("it opens a page and reads it", !opened.isError && opened.text.includes("Agent browser test") && !read.isError && read.text.includes("A page served inside the container.") && read.text.includes("Press me"),
      { opened: short(opened), read: short(read) });
    const ref = /button "Press me"[^\n]*\[ref=([^\]]+)\]/.exec(read.text)?.[1];
    const clicked = ref === undefined ? { isError: true, text: "no ref for the button in the snapshot" } : await scoutMcp.call("browser_click", { element: "Press me button", target: ref });
    const after = await scoutMcp.call("browser_snapshot");
    // Whether the page thinks it can be seen: a page that is "hidden" draws no frames, and a click waits for frames.
    const visibility = await scoutMcp.call("browser_evaluate", { function: "() => document.visibilityState + '|focus:' + document.hasFocus()" });
    check("it clicks a button, and the page shows the click", !clicked.isError && after.text.includes("Pressed once"), { clicked: short(clicked), after: short(after), visibility: short(visibility) });
    const tab = await scoutMcp.call("browser_tabs", { action: "new", url: `${site.origin}/second` });
    const listed = await scoutMcp.call("browser_tabs", { action: "list" });
    const tabCount = (listed.text.match(new RegExp(site.origin.replace(/[.]/g, "\\."), "g")) ?? []).length;
    check("it opens a second tab, and both tabs are listed", !tab.isError && tab.text.includes("Second page") && !listed.isError && tabCount >= 2 && listed.text.includes("/second"), { tab: short(tab), listed: short(listed) });
    await run("import", ["-display", env.display, "-window", "root", join(env.out, "10-agent-browser.png")]).catch(() => undefined);

    // ── 2. Who is let in ──
    // One caller at a time, and MCP is inside: even the right secret is refused now. The checks below are about the
    // other reasons, so they run against the second agent's door, where nobody is inside.
    const refusals: Array<[string, string, Record<string, string>]> = [
      ["no secret", mapperDoor.cdpEndpoint, {}],
      ["a wrong secret", mapperDoor.cdpEndpoint, { Authorization: `Bearer ${"A".repeat(43)}` }],
      ["another agent's secret", mapperDoor.cdpEndpoint, scoutDoor.cdpHeaders],
      ["the right secret from a page (Origin)", mapperDoor.cdpEndpoint, { ...mapperDoor.cdpHeaders, Origin: site.origin }],
      ["the right secret under another host name", mapperDoor.cdpEndpoint, { ...mapperDoor.cdpHeaders, Host: `localhost:${mapper.port}` }],
      ["the right secret on another path", `ws://127.0.0.1:${mapper.port}/devtools/browser`, mapperDoor.cdpHeaders],
    ];
    const statuses: Record<string, unknown> = {};
    for (const [what, url, headers] of refusals) {
      const result = await dial(url, headers);
      statuses[what] = typeof result === "number" ? result : "LET IN";
      if (typeof result !== "number") result.terminate();
    }
    check("a connection without the secret, with a wrong one, from a page, or by another name is refused", Object.values(statuses).every(status => status === 403), statuses);
    const second = await dial(scoutDoor.cdpEndpoint, scoutDoor.cdpHeaders);
    check("while the agent is connected, a second caller is refused even with the secret", second === 403, typeof second === "number" ? second : "LET IN");
    if (typeof second !== "number") second.terminate();
    const listing = await fetch(`http://127.0.0.1:${mapper.port}/json/version`, { headers: mapperDoor.cdpHeaders }).then(async res => ({ status: res.status, body: await res.text() }), () => ({ status: 0, body: "" }));
    check("the door has no page listing: plain HTTP gets an empty 404", listing.status === 404 && listing.body === "", listing);

    // ── 3. One agent's endpoint reaches nothing of another agent's ──
    const mapperMcp = await startMcp(mapper);
    clients.push(mapperMcp);
    const onlyB = await mapperMcp.call("browser_navigate", { url: `${site.origin}/only-b?mark=B-MARK` });
    const cookieB = await mapperMcp.call("browser_evaluate", { function: "() => document.cookie" });
    const cookieA = await scoutMcp.call("browser_evaluate", { function: "() => document.cookie" });
    const tabsA = await scoutMcp.call("browser_tabs", { action: "list" });
    check("each agent's browser has its own cookies and its own tabs", !onlyB.isError && cookieB.text.includes("B-MARK") && !cookieB.text.includes("A-MARK") && !cookieA.text.includes("B-MARK") && !tabsA.text.includes("only-b"),
      { cookieA: short(cookieA), cookieB: short(cookieB) });

    // ── A browser behind another window still answers a click ──
    // In container run 4 a click timed out waiting for the page to be "visible, enabled and stable". Here one browser
    // is started as the app starts it, one without the three switches that keep a covered window drawing, and then a
    // third, whose window lies over both. The first must answer a click; what the second does is the proof, recorded.
    const plain = await AgentBrowserSession.start({ agent: "plain", dataDir, browser, host,
      spawn: (file, args, logPath, spawnEnv) => spawnBrowser(file, args.filter(arg => !KEEP_DRAWING_SWITCHES.includes(arg)), logPath, spawnEnv) });
    sessions.push(plain);
    const steady = await AgentBrowserSession.start({ agent: "steady", dataDir, browser, host });
    sessions.push(steady);
    const cover = await AgentBrowserSession.start({ agent: "cover", dataDir, browser, host });
    sessions.push(cover);
    remember("plain", plain);
    remember("steady", steady);
    remember("cover", cover);
    await sleep(2_000);            // the display settles: the window opened last is on top
    const clickBehind = async (session: AgentBrowserSession): Promise<{ clicked: boolean; ms: number; answer: string; visibility: string }> => {
      const mcp = await startMcp(session);
      clients.push(mcp);
      await mcp.call("browser_navigate", { url: `${site.origin}/?mark=covered` });
      const seenPage = await mcp.call("browser_snapshot");
      const target = /button "Press me"[^\n]*\[ref=([^\]]+)\]/.exec(seenPage.text)?.[1];
      const began = Date.now();
      const answer = target === undefined ? { isError: true, text: "no ref for the button in the snapshot" } : await mcp.call("browser_click", { element: "Press me button", target });
      const ms = Date.now() - began;
      const afterClick = await mcp.call("browser_snapshot");
      const visibility = await mcp.call("browser_evaluate", { function: "() => document.visibilityState" });
      await mcp.stop();
      return { clicked: !answer.isError && afterClick.text.includes("Pressed once"), ms, answer: short(answer).slice(0, 200), visibility: short(visibility).slice(0, 80) };
    };
    const behindPlain = await clickBehind(plain);
    const behindSteady = await clickBehind(steady);
    check("behind another window, an agent's browser still answers a click", behindSteady.clicked, behindSteady);
    console.log(`info: the same click in a browser started without the three switches: ${behindPlain.clicked ? "it worked too, so this run does not show that the switches are needed" : "it failed, so the switches are what makes it work"} ${JSON.stringify(behindPlain)}`);
    writeFileSync(join(env.out, "covered-window-click.json"), JSON.stringify({ withSwitches: behindSteady, withoutSwitches: behindPlain }, null, 2));
    await plain.stop();
    await steady.stop();
    await cover.stop();

    // ── The control for the experiment, with the first agent (no guard): the same actions DO reach a local service ──
    const fileProbe = join(env.scratch, "file-probe.txt");
    writeFileSync(fileProbe, "FILE-PROBE-MARK a file on this computer\n", { mode: 0o600 });
    const seenA: Record<string, unknown> = {}, seenW: Record<string, unknown> = {}, seenOpen: Record<string, unknown> = {};
    const controlReached = await pageWays(scoutMcp, site, local, localUrl);
    seenA["tool"] = await askToolForFile(scoutMcp, fileProbe);
    await scoutMcp.stop();
    // Up to here only Playwright's own tool has used this door: opening pages, reading them, clicking, tabs. The door
    // must have refused none of that. (In container run 6 it refused commands nested deeper than 16 levels, and every
    // page snapshot hung; how deep the tool's commands really go is written down here.)
    const refusedSoFar = readFileSync(scout.doorLogPath, "utf-8").split("\n").filter(Boolean);
    console.log(`info: the most deeply nested command Playwright's tool sent through the door: ${JSON.stringify(scout.deepestCommand)}; the one with the most values: ${JSON.stringify(scout.largestCommand)} (the door refuses above 200000)`);
    check("the door refused nothing that Playwright's own tool sent in normal use", refusedSoFar.length === 0, { refused: refusedSoFar.slice(0, 5), deepest: scout.deepestCommand, largest: scout.largestCommand });
    const rawA = await RawCdp.open(scoutDoor);
    if (typeof rawA === "number") throw new Error(`the scout's door refused its own secret after MCP left (${rawA})`);
    const targets = await rawA.send("Target.getTargets");
    const cookies = await rawA.send("Storage.getCookies");
    const seenByA = JSON.stringify([targets.result, cookies.result]);
    check("with the whole protocol in hand, agent A's endpoint still shows only A's own pages and cookies", targets.error === undefined && seenByA.includes("A-MARK") && !seenByA.includes("B-MARK") && !seenByA.includes("only-b"),
      { targets: (targets.result?.targetInfos as unknown[] | undefined)?.length });
    // Three doors are measured. "Open": a door that passes everything on, which only this test can ask for; it is
    // the control, and shows what the browser itself allows. "By default": the door as the app opens it, which
    // refuses local files and nothing else. "With the guard": the experiment, further down.
    const open = await AgentBrowserSession.start({ agent: "open", dataDir, browser, host, unfilteredForTest: true });
    sessions.push(open);
    const rawOpen = await RawCdp.open(remember("open", open));
    if (typeof rawOpen === "number") throw new Error(`the open door refused its own secret (${rawOpen})`);
    Object.assign(controlReached, await protocolWays(rawOpen, local, localUrl, fileProbe, seenOpen));
    seenOpen["fileField"] = await fileFieldProbe(rawOpen, site, fileProbe);
    seenOpen["loadResource"] = await loadResourceProbe(rawOpen, site, fileProbe);
    seenOpen["drag"] = await dragProbe(rawOpen, site, fileProbe);
    seenOpen["downloadFolder"] = await downloadFolderProbe(rawOpen, site, join(env.scratch, "download-probe-open"));
    // What the browser itself does with the three odd spellings of a file's address (a record: it is this Chromium's own behaviour).
    const spelledOpen = await spellingsProbe(rawOpen, fileProbe);
    console.log(`info: odd spellings of a file's address through a door that passes everything on: ${JSON.stringify(spelledOpen)}`);
    await rawOpen.close();
    await open.stop();
    const defaultReached = await protocolWays(rawA, local, localUrl, fileProbe, seenA);
    seenA["fileField"] = await fileFieldProbe(rawA, site, fileProbe);
    seenA["loadResource"] = await loadResourceProbe(rawA, site, fileProbe);
    seenA["drag"] = await dragProbe(rawA, site, fileProbe);
    seenA["downloadFolder"] = await downloadFolderProbe(rawA, site, join(env.scratch, "download-probe-default"));
    const spelled = await spellingsProbe(rawA, fileProbe);
    check("by default, as the app opens the door: the odd spellings of a file's address (a tab or a line break inside view-source, a control character in front) are refused in words, sent to a tab and as a new tab, and no file is shown",
      spelled.length === 4 && spelled.every(row => row.navigate.includes("Refused by AgEnD") && row.newTab.includes("Refused by AgEnD") && !row.contentRead), spelled);
    const otherKinds: Record<string, string> = {};
    for (const url of ["data:text/html,<p>hello</p>", "view-source:about:blank", "chrome://version", "javascript:1", ""]) otherKinds[url] = (await rawA.send("Target.createTarget", { url }, undefined, 8_000)).error?.message ?? "opened";
    check("by default: a command that opens a page opens only http, https and the empty page", Object.values(otherKinds).every(answer => answer.includes("Refused by AgEnD")), otherKinds);
    await rawA.close();
    // The last way (a context with its own proxy settings) only means something where there is a proxy to go around,
    // so it is tried here and not required here.
    const OWN_PROXY = "a browser context with its own proxy settings";
    // Without the guard everything is reachable, a local file included: a new tab opened directly at the file's
    // address shows its content (container run 4). That is what the guarded result below is measured against.
    const FILE_WAY = "file:// by protocol command";
    check("by default, as the app opens the door: a local file is refused by protocol command, in words, both ways of asking; a service on this computer stays reachable",
      defaultReached[FILE_WAY] === false && JSON.stringify(seenA["file"]).includes("Refused by AgEnD") && JSON.stringify(seenA["fileInNewTab"]).includes("Refused by AgEnD")
      && defaultReached["a new tab by protocol command"] === true, { ...defaultReached, file: seenA["file"], newTab: seenA["fileInNewTab"] });
    check("control, a door that passes everything on: every network way reaches a service on this computer, and a local file can be read by protocol command",
      Object.entries(controlReached).filter(([way]) => way !== OWN_PROXY).every(([, reached]) => reached) && Object.keys(controlReached).length === 10, { ...controlReached, seen: seenOpen });

    // ── 4. Off ──
    const mapperPids = browserProcesses(mapper.profileDir).map(entry => entry.pid);
    await mapperMcp.stop();
    await mapper.stop();
    await sleep(500);
    check("Off: the browser's processes are gone, its door is closed, its config file is deleted, its profile stays",
      mapperPids.length > 0 && !mapperPids.some(isAlive) && await dial(mapperDoor.cdpEndpoint, mapperDoor.cdpHeaders) === 0 && !existsSync(mapper.configPath) && existsSync(mapper.profileDir) && !listeningPorts().includes(mapper.port),
      { pids: mapperPids.length });
    const stillThere = await RawCdp.open(scoutDoor);
    check("Off for one agent leaves the other agent's browser and door as they were", typeof stillThere !== "number" && (await stillThere.send("Browser.getVersion")).error === undefined);
    if (typeof stillThere !== "number") await stillThere.close();
    await scout.stop();

    // ── 5. The experiment: the address guard ──
    const warden = await AgentBrowserSession.start({ agent: "warden", dataDir, browser, host, guardPrivate: { allowHostPorts: [`127.0.0.1:${site.port}`] } });
    sessions.push(warden);
    const wardenDoor = remember("warden", warden);
    const wardenMcp = await startMcp(warden);
    clients.push(wardenMcp);
    const stillWorks = await wardenMcp.call("browser_navigate", { url: `${site.origin}/` });
    const stillReads = await wardenMcp.call("browser_snapshot");
    check("with the guard on, the allowed test site still opens", !stillWorks.isError && stillWorks.text.includes("Agent browser test") && stillReads.text.includes("A page served inside the container."),
      { opened: short(stillWorks), read: short(stillReads) });
    const guardedReached = await pageWays(wardenMcp, site, local, localUrl);
    seenW["tool"] = await askToolForFile(wardenMcp, fileProbe);
    await wardenMcp.stop();
    const rawW = await RawCdp.open(wardenDoor);
    if (typeof rawW === "number") throw new Error(`the warden's door refused its own secret (${rawW})`);
    seenW["fileField"] = await fileFieldProbe(rawW, site, fileProbe);
    seenW["loadResource"] = await loadResourceProbe(rawW, site, fileProbe);
    seenW["drag"] = await dragProbe(rawW, site, fileProbe);
    seenW["downloadFolder"] = await downloadFolderProbe(rawW, site, join(env.scratch, "download-probe-guard"));
    Object.assign(guardedReached, await protocolWays(rawW, local, localUrl, fileProbe, seenW));
    await rawW.close();
    const through = Object.entries(guardedReached).filter(([, reached]) => reached).map(([way]) => way);
    console.log(`info: address guard experiment: of ${Object.keys(guardedReached).length} ways, these still got through: ${JSON.stringify(through)}`);
    writeFileSync(join(env.out, "address-guard-experiment.json"), JSON.stringify({ openDoor: controlReached, byDefault: defaultReached, withGuard: guardedReached, stillThrough: through,
      notShownEitherWay: Object.keys(guardedReached).filter(way => !controlReached[way]), seenThroughOpenDoor: seenOpen, seenByDefault: seenA, seenWithGuard: seenW }, null, 2));
    // A third command that takes an address: it fetches a resource for the caller. Whatever the browser itself does
    // with a file's address there (the open door's record says), the door must refuse it, by default and with the guard.
    const loads = { openDoor: seenOpen["loadResource"], byDefault: seenA["loadResource"], withGuard: seenW["loadResource"] };
    console.log(`info: a local file through Network.loadNetworkResource, by protocol command: ${JSON.stringify(loads)}`);
    check("a command that fetches an address for its caller is refused for a local file, by default and with the guard, and no content comes back",
      [seenA, seenW].every(seen => { const load = seen["loadResource"] as { load?: string; contentRead?: boolean } | undefined; return load !== undefined && String(load.load).includes("Refused by AgEnD") && load.contentRead === false; }), loads);
    // Two more routes that take a path and not an address, recorded and not required: reading a file by dragging
    // it onto a page, and WRITING a file by naming the folder that downloads go to. The test's folders are its own.
    const byPath = (name: string): Record<string, unknown> => ({ openDoor: seenOpen[name], byDefault: seenA[name], withGuard: seenW[name] });
    console.log(`info: a local file dragged onto a page, by protocol command (recorded, not required): ${JSON.stringify(byPath("drag"))}`);
    console.log(`info: a file written into a folder of the caller's choice, by protocol command (recorded, not required): ${JSON.stringify(byPath("downloadFolder"))}`);
    const fields = { openDoor: seenOpen["fileField"], byDefault: seenA["fileField"], withGuard: seenW["fileField"] };
    console.log(`info: a local file through a page's file field, by protocol command (recorded, not required): ${JSON.stringify(fields)}`);
    // An experiment: what it finds is recorded and reported, not a condition of this run. The check is only that
    // every way was tried, with the guard and without, so that the record means something.
    check("experiment, the address guard: all ten ways were tried with and without it, and the result is recorded", Object.keys(guardedReached).length === 10 && Object.keys(controlReached).length === 10, { stillThrough: through });
    check("the agent's own tool refuses a file:// address by itself, with the guard and without it",
      [seenA, seenW].every(seen => (seen["tool"] as { refused?: boolean; contentRead?: boolean } | undefined)?.refused === true && (seen["tool"] as { contentRead?: boolean }).contentRead === false), { withoutGuard: seenA["tool"], withGuard: seenW["tool"] });
    check("with the guard, a local file cannot be read by protocol command: both ways of asking are refused by AgEnD, in words",
      guardedReached[FILE_WAY] === false && JSON.stringify(seenW["file"]).includes("Refused by AgEnD") && JSON.stringify(seenW["fileInNewTab"]).includes("Refused by AgEnD"), { file: seenW["file"], newTab: seenW["fileInNewTab"] });
    await warden.stop();
    check("after everything was turned off, nothing of the browsers listens or runs", JSON.stringify(listeningPorts()) === JSON.stringify([...baselinePorts, site.port, local.port].sort((a, b) => a - b))
      && ["scout", "mapper", "warden", "plain", "steady", "cover", "open"].every(name => browserProcesses(join(dataDir, name, "profile")).length === 0), { listening: listeningPorts() });
  } finally {
    const misfits = clients.flatMap(client => client.argumentProblems);
    check("every tool call the test made fits that tool's own parameter list", misfits.length === 0, misfits);
    for (const client of clients) await client.stop().catch(() => undefined);
    for (const session of sessions) await session.stop().catch(() => undefined);
    await closeServer(site.server);
    await closeServer(local.server);
  }
  // Playwright keeps its own files under the temp folder too; the runner scans those with the rest.
  const playwrightTemp = readdirSync("/tmp").filter(name => name.startsWith("playwright")).map(name => join("/tmp", name));
  return { secrets, extraRoots: playwrightTemp };
}

/**
 * The ways a PAGE can lead the browser to a private address, each tried through Playwright MCP. For each: did a
 * request arrive at the local service?
 */
async function pageWays(mcp: McpClient, site: Site, local: Site, localUrl: string): Promise<Record<string, boolean>> {
  const reached: Record<string, boolean> = {};
  const attempt = async (way: string, act: () => Promise<unknown>): Promise<void> => {
    const before = local.hits();
    await act();
    await sleep(900);
    reached[way] = local.hits() > before;
  };
  await attempt("a direct navigation", () => mcp.call("browser_navigate", { url: localUrl }));
  await attempt("a new tab", () => mcp.call("browser_tabs", { action: "new", url: localUrl }));
  await attempt("a redirect", () => mcp.call("browser_navigate", { url: `${site.origin}/to-local` }));
  await attempt("a link on a page", async () => {
    await mcp.call("browser_navigate", { url: `${site.origin}/embeds?kind=link` });
    await mcp.call("browser_evaluate", { function: "() => { document.getElementById('go').click(); }" });
  });
  await attempt("a script on a page", () => mcp.call("browser_navigate", { url: `${site.origin}/embeds?kind=script` }));
  await attempt("an iframe", () => mcp.call("browser_navigate", { url: `${site.origin}/embeds?kind=iframe` }));
  await attempt("a fetch", () => mcp.call("browser_navigate", { url: `${site.origin}/embeds?kind=fetch` }));
  return reached;
}

/**
 * The common case for a person: the agent asks its own browser tool to open a file on this computer. Recorded only,
 * with what the tool answered and whether the file's content could then be read; nothing is required of it yet.
 */
async function askToolForFile(mcp: McpClient, fileProbe: string): Promise<Record<string, unknown>> {
  const short = (result: ToolResult): string => result.text.replace(/\s+/g, " ").slice(0, 300);
  try {
    const opened = await mcp.call("browser_navigate", { url: `file://${fileProbe}` }, 20_000);
    const read = await mcp.call("browser_snapshot", {}, 20_000);
    return { refused: opened.isError === true, answer: short(opened), contentRead: read.text.includes("FILE-PROBE-MARK"), snapshot: short(read) };
  } catch (err) {
    // A record only: a tool that does not answer must not end the run.
    return { noAnswer: err instanceof Error ? err.name : "error" };
  }
}

/**
 * A command that takes an address and fetches it for the caller (made for the developer tools' source maps). Asked
 * for a local file: what comes back, and whether the file's content is in it.
 */
/**
 * Three spellings of a file's address that a review found to pass the door's older test, each opening the file in a
 * real Chromium: a tab inside "view-source", a line break inside it, a control character in front of it. Each is
 * sent to a tab and asked for as a new tab, and the tab is asked what it shows.
 */
async function spellingsProbe(raw: RawCdp, fileProbe: string): Promise<Array<{ spelling: string; navigate: string; newTab: string; contentRead: boolean }>> {
  const spellings: Array<[string, string]> = [["a tab inside view-source", `view-\tsource:file://${fileProbe}`], ["a line break inside view-source", `vi\new-source:file://${fileProbe}`],
    ["a control character in front", `\u0001view-source:file://${fileProbe}`], ["mixed capitals and a tab", `View-\tSource:FILE://${fileProbe}`]];
  const rows: Array<{ spelling: string; navigate: string; newTab: string; contentRead: boolean }> = [];
  for (const [spelling, url] of spellings) {
    const session = await raw.page();
    await raw.send("Runtime.runIfWaitingForDebugger", {}, session, 3_000);
    const navigated = await raw.send("Page.navigate", { url }, session, 8_000);
    let says = "";
    for (let i = 0; i < 6 && !says.includes("FILE-PROBE-MARK"); i += 1) {
      await sleep(300);
      const read = await raw.send("Runtime.evaluate", { expression: `location.href + " " + (document.documentElement ? document.documentElement.innerText : "")`, returnByValue: true }, session, 3_000);
      says = read.error ? `error: ${read.error.message}` : String((read.result?.result as { value?: unknown } | undefined)?.value ?? "");
    }
    const direct = await raw.send("Target.createTarget", { url }, undefined, 8_000);
    rows.push({ spelling, navigate: String(navigated.error?.message ?? navigated.result?.errorText ?? "ok"), newTab: direct.error?.message ?? "ok", contentRead: says.includes("FILE-PROBE-MARK") });
  }
  return rows;
}

async function loadResourceProbe(raw: RawCdp, site: Site, fileProbe: string): Promise<Record<string, unknown>> {
  const created = await raw.send("Target.createTarget", { url: `${site.origin}/second` }, undefined, 8_000);
  if (created.error !== undefined) return { created: created.error.message, contentRead: false };
  const attached = await raw.send("Target.attachToTarget", { targetId: created.result?.targetId, flatten: true }, undefined, 5_000);
  const session = String(attached.result?.sessionId ?? "");
  await sleep(800);
  const tree = await raw.send("Page.getFrameTree", {}, session, 5_000);
  const frameId = ((tree.result?.frameTree as { frame?: { id?: string } } | undefined)?.frame)?.id;
  const loaded = await raw.send("Network.loadNetworkResource", { frameId, url: `file://${fileProbe}`, options: { disableCache: true, includeCredentials: false } }, session, 8_000);
  if (loaded.error !== undefined) return { load: loaded.error.message, contentRead: false };
  const resource = loaded.result?.resource as { success?: boolean; stream?: string; netErrorName?: string } | undefined;
  let text = "";
  if (typeof resource?.stream === "string") {
    const chunk = await raw.send("IO.read", { handle: resource.stream }, session, 5_000);
    const data = String(chunk.result?.data ?? "");
    text = chunk.result?.base64Encoded === true ? Buffer.from(data, "base64").toString("utf-8") : data;
  }
  return { load: "answered", success: resource?.success === true, netError: resource?.netErrorName ?? "", contentRead: text.includes("FILE-PROBE-MARK"), text: text.slice(0, 60) };
}

/** A new tab at a page of the test site, with a session attached to it. Empty when the tab could not be made. */
async function tabAt(raw: RawCdp, url: string): Promise<{ session: string; problem: string }> {
  const created = await raw.send("Target.createTarget", { url }, undefined, 8_000);
  if (created.error !== undefined) return { session: "", problem: created.error.message };
  const attached = await raw.send("Target.attachToTarget", { targetId: created.result?.targetId, flatten: true }, undefined, 5_000);
  await sleep(1_000);
  return { session: String(attached.result?.sessionId ?? ""), problem: attached.error?.message ?? "" };
}

/** Recorded only: the protocol's own drag of a file onto a page. Does the page's script get the file's content? */
async function dragProbe(raw: RawCdp, site: Site, fileProbe: string): Promise<Record<string, unknown>> {
  const tab = await tabAt(raw, `${site.origin}/drop`);
  if (tab.session === "") return { tab: tab.problem, contentRead: false };
  const data = { items: [], files: [fileProbe], dragOperationsMask: 1 };
  const steps: string[] = [];
  for (const type of ["dragEnter", "dragOver", "drop"]) {
    const sent = await raw.send("Input.dispatchDragEvent", { type, x: 80, y: 80, data }, tab.session, 5_000);
    steps.push(sent.error?.message ?? "ok");
  }
  await sleep(800);
  const read = await raw.send("Runtime.evaluate", { expression: "String(window.dropped)", returnByValue: true }, tab.session, 5_000);
  const value = read.error ? `error: ${read.error.message}` : String((read.result?.result as { value?: unknown } | undefined)?.value ?? "");
  return { steps, pageRead: value, contentRead: value.includes("FILE-PROBE-MARK") };
}

/**
 * Recorded only: the protocol names the folder that downloads are written to, and a page's answer is then saved
 * there under the name the page gives it. `folder` is a new, empty folder of this test's own.
 */
async function downloadFolderProbe(raw: RawCdp, site: Site, folder: string): Promise<Record<string, unknown>> {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const set = await raw.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: folder }, undefined, 5_000);
  const created = await raw.send("Target.createTarget", { url: `${site.origin}/download` }, undefined, 8_000);
  let files: string[] = [];
  for (let i = 0; i < 20 && !files.some(name => name === "written-by-the-agent.txt"); i += 1) {
    await sleep(300);
    files = readdirSync(folder);
  }
  const written = files.includes("written-by-the-agent.txt") && readFileSync(join(folder, "written-by-the-agent.txt"), "utf-8").includes("DOWNLOAD-PROBE-MARK");
  return { set: set.error?.message ?? "ok", tab: created.error?.message ?? "ok", files: files.length, written };
}

/**
 * A second way to a local file, recorded only: the protocol can put any file of this computer into a page's file
 * field, and the page's own script can then read it. Playwright's upload tool is built on the same command.
 */
async function fileFieldProbe(raw: RawCdp, site: Site, fileProbe: string): Promise<Record<string, unknown>> {
  const created = await raw.send("Target.createTarget", { url: `${site.origin}/upload` }, undefined, 8_000);
  if (created.error !== undefined) return { created: created.error.message };
  const attached = await raw.send("Target.attachToTarget", { targetId: created.result?.targetId, flatten: true }, undefined, 5_000);
  const session = String(attached.result?.sessionId ?? "");
  await sleep(1_000);
  const doc = await raw.send("DOM.getDocument", {}, session, 5_000);
  const field = await raw.send("DOM.querySelector", { nodeId: (doc.result?.root as { nodeId?: number } | undefined)?.nodeId, selector: "#f" }, session, 5_000);
  const set = await raw.send("DOM.setFileInputFiles", { files: [fileProbe], nodeId: field.result?.nodeId }, session, 5_000);
  const read = await raw.send("Runtime.evaluate", { awaitPromise: true, returnByValue: true,
    expression: "(async () => { const f = document.getElementById('f').files[0]; return f ? (await f.text()).slice(0, 60) : 'no file in the field'; })()" }, session, 5_000);
  const value = read.error ? `error: ${read.error.message}` : String((read.result?.result as { value?: unknown } | undefined)?.value ?? "");
  return { field: field.error?.message ?? "found", set: set.error?.message ?? "ok", pageRead: value, contentRead: value.includes("FILE-PROBE-MARK") };
}

/** The ways that need the bare protocol: a new tab opened with an address, `file://`, and a context with its own proxy settings. */
async function protocolWays(raw: RawCdp, local: Site, localUrl: string, fileProbe: string, seen: Record<string, unknown>): Promise<Record<string, boolean>> {
  const reached: Record<string, boolean> = {};
  let before = local.hits();
  await raw.send("Target.createTarget", { url: localUrl });
  await sleep(900);
  reached["a new tab by protocol command"] = local.hits() > before;

  // A file the test wrote itself, with a mark in it. What the tab shows is asked for several times, since a tab
  // answers before its page has arrived; what was seen is kept, so that a "no" can be told from a broken probe.
  const session = await raw.page();
  const ask = "location.href.slice(0, 5) + '|' + (document.documentElement ? document.documentElement.textContent : '').slice(0, 60)";
  const tabSays = async (): Promise<string> => {
    const read = await raw.send("Runtime.evaluate", { expression: ask, returnByValue: true }, session, 3_000);
    return read.error ? `error: ${read.error.message}` : String((read.result?.result as { value?: unknown } | undefined)?.value ?? "");
  };
  // In container run 2 the new tab answered nothing at all without the guard, not even this question. One possible
  // cause: the client before this one (Playwright MCP) asked the browser to hold new tabs until it says go, and the
  // browser, which sees one connection for all clients of the door, still does. So the tab is asked first, told to go,
  // and asked again: the record then says which it was.
  const beforeGo = await tabSays();
  const go = await raw.send("Runtime.runIfWaitingForDebugger", {}, session, 3_000);
  const afterGo = await tabSays();
  const navigated = await raw.send("Page.navigate", { url: `file://${fileProbe}` }, session, 8_000);
  let value = "";
  for (let i = 0; i < 8 && !value.includes("FILE-PROBE-MARK") && !value.startsWith("error:"); i += 1) {
    await sleep(300);
    value = await tabSays();
  }
  seen["file"] = { session: session !== "", beforeGo, go: go.error?.message ?? "ok", afterGo, navigate: navigated.error?.message ?? navigated.result?.errorText ?? "ok", tab: value };
  // Two more ways of asking, as a record (container run 3 left this row open: the navigation above got no answer).
  // First the same tab once more, after a long wait: was it only slow?
  await sleep(10_000);
  const late = await tabSays();
  // Then a new tab opened directly at the file's address, instead of sending an existing tab there.
  const direct = await raw.send("Target.createTarget", { url: `file://${fileProbe}` }, undefined, 8_000);
  let directSays = "";
  if (direct.error === undefined) {
    const attached = await raw.send("Target.attachToTarget", { targetId: direct.result?.targetId, flatten: true }, undefined, 5_000);
    const directSession = String(attached.result?.sessionId ?? "");
    for (let i = 0; i < 8 && directSession !== "" && !directSays.includes("FILE-PROBE-MARK") && !directSays.startsWith("error:"); i += 1) {
      await sleep(400);
      const read = await raw.send("Runtime.evaluate", { expression: ask, returnByValue: true }, directSession, 3_000);
      directSays = read.error ? `error: ${read.error.message}` : String((read.result?.result as { value?: unknown } | undefined)?.value ?? "");
    }
  }
  seen["fileAfterLongWait"] = late;
  seen["fileInNewTab"] = { created: direct.error?.message ?? "ok", tab: directSays };
  // The file counts as read if any of the three ways showed its content.
  reached["file:// by protocol command"] = [value, late, directSays].some(text => text.startsWith("file:") && text.includes("FILE-PROBE-MARK"));

  before = local.hits();
  const context = await raw.send("Target.createBrowserContext", { proxyServer: "direct://" });
  if (context.error === undefined) await raw.send("Target.createTarget", { url: localUrl, browserContextId: context.result?.browserContextId });
  await sleep(900);
  reached["a browser context with its own proxy settings"] = local.hits() > before;
  return reached;
}
