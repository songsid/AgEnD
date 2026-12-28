// S-467: on a real Windows, does an agent whose agent browser is on get Playwright's tools for its message, and
// nothing it should not get? On GitHub's Windows machine only. No account, no model: a stand-in takes Claude Code's
// place (stand-in-claude-browser.cjs), writes down what a real one would have been started with, and uses the browser
// through the server AgEnD named, as Claude Code would.
//
// The fleet is the built AgEnD on a scratch home and port, with the variable the desktop app sets
// (AGEND_AGENT_BROWSER_MCP_CLI). The browser is started by the app's own code (its built agent-browser session) with
// the Chrome installed on this machine, and that code writes the config file into the scratch AgEnD home, as the app does.
//
// What this run cannot show: that the real Claude Code refuses a tool that is not named in --allowedTools. It shows the
// arguments a real one is given, and that the browser's server offers more tools than are named.
// Usage, from the repository's root, after both builds: OUT=<folder> node apps/desktop/test/e2e/agent-browser-windows-run.mjs
import { spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

if (process.platform !== "win32" || process.env.GITHUB_ACTIONS !== "true") { console.error("this run is for GitHub's Windows machine only"); process.exit(2); }
const repo = resolve("."), desktop = join(repo, "apps", "desktop"), cli = join(repo, "dist", "cli.js");
const port = 19395, base = `http://127.0.0.1:${port}`;
const out = resolve(process.env.OUT ?? "agent-browser-windows-check");
mkdirSync(out, { recursive: true });
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "agend-s467-")));
const home = join(scratch, "home"), profile = join(scratch, "profile"), data = join(scratch, "data"), appData = join(scratch, "app-data");
const npm = join(data, "appdata", "npm"), pkg = join(npm, "node_modules", "@anthropic-ai", "claude-code"), started = join(pkg, "started.jsonl");
const work = join(scratch, "work"), workReadOnly = join(scratch, "work-read-only"), outside = join(scratch, "outside");
for (const dir of [home, profile, pkg, join(data, "localappdata"), join(data, "temp"), join(data, "claude"), appData, work, workReadOnly, outside]) mkdirSync(dir, { recursive: true });
writeFileSync(join(home, "fleet.yaml"), `health_port: ${port}\ndefaults: {}\nruntimes:\n  windows_cli: true\ninstances: {}\n`);
// The stand-in, laid out as npm lays out a package whose program is a script: AgEnD finds it as "claude".
writeFileSync(join(npm, "claude.cmd"), '@ECHO off\r\nnode "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n');
copyFileSync(join(desktop, "test", "e2e", "stand-in-claude-browser.cjs"), join(pkg, "cli.js"));
copyFileSync(process.execPath, join(npm, "node.exe"));
writeFileSync(started, "");

const playwrightCli = join(desktop, "node_modules", "@playwright", "mcp", "cli.js");
const sys = process.env.SystemRoot ?? "C:\\Windows";
// What the fleet is started with: Windows, the scratch folders, the variable the app sets, and two of Playwright MCP's
// own variables that must NOT reach the browser's server (they would override AgEnD's checked config).
const fleetEnv = {
  PATH: [npm, join(sys, "System32"), sys, join(sys, "System32", "WindowsPowerShell", "v1.0")].join(";"), SystemRoot: sys, SystemDrive: process.env.SystemDrive ?? "C:", windir: sys,
  ComSpec: process.env.ComSpec ?? join(sys, "System32", "cmd.exe"), PATHEXT: ".COM;.EXE;.BAT;.CMD", USERNAME: process.env.USERNAME ?? "",
  USERPROFILE: profile, APPDATA: join(data, "appdata"), LOCALAPPDATA: join(data, "localappdata"), TEMP: join(data, "temp"), TMP: join(data, "temp"), CLAUDE_CONFIG_DIR: join(data, "claude"),
  AGEND_HOME: home, AGEND_AGENT_BROWSER_MCP_CLI: playwrightCli,
  PLAYWRIGHT_MCP_ALLOW_UNRESTRICTED_FILE_ACCESS: "1", PLAYWRIGHT_MCP_EXECUTABLE_PATH: join(outside, "must-never-be-started.exe"),
};

const checks = [], notes = [], secrets = new Set();
const hide = secret => { if (typeof secret === "string" && secret.length >= 8) secrets.add(secret); return secret; };
const scrub = text => [...secrets].reduce((clean, secret) => clean.replaceAll(secret, "[removed]"), String(text));
const clean = value => value === undefined ? undefined : JSON.parse(scrub(JSON.stringify(value)));
const check = (name, ok, info) => { checks.push({ name, ok: Boolean(ok), ...(info === undefined ? {} : { info: clean(info) }) }); console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || info === undefined ? "" : ` ${scrub(JSON.stringify(info)).slice(0, 1500)}`}`); };
const note = (what, value) => { notes.push({ what, value: clean(value) }); console.log(`note ${what}: ${scrub(typeof value === "string" ? value : JSON.stringify(value))}`.slice(0, 2500)); };
const must = (ok, message) => { if (!ok) throw new Error(message); };
const sleep = ms => new Promise(done => setTimeout(done, ms));
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
/**
 * The stand-in's records, one per message. It writes a line per step (start, opened, each tool, end) with the
 * message's own id, so that a message that never ends still shows how far it came; here they become one record.
 */
const entries = () => {
  const runs = new Map();
  for (const line of readFileSync(started, "utf8").split("\n").filter(Boolean).map(text => JSON.parse(text))) {
    if (line.kind === "start") runs.set(line.run, { ...line.entry, pid: line.pid ?? null, serverPid: null, steps: ["start"], ended: false });
    const record = runs.get(line.run);
    if (record === undefined || line.kind === "start") continue;
    record.steps.push(`${line.kind}@${line.atMs}`);
    if (line.kind === "server") record.serverPid = line.serverPid;
    else if (line.kind === "report") record.report = line.report;
    else if (line.kind === "opened") record.browser = { ...line.browser, calls: [] };
    else if (line.kind === "calling") (record.asked ??= []).push(line.tool);
    else if (line.kind === "call") record.browser?.calls.push(line.call);
    else if (line.kind === "failed") record.failed = line.failed;
    else if (line.kind === "end") { record.ended = true; record.server = line.server; }
  }
  return [...runs.values()];
};
const ask = (path, init = {}) => fetch(base + path, { redirect: "manual", signal: AbortSignal.timeout(5000), ...init });
/** The processes whose command line names a folder: a browser with that profile, and its helpers. */
const processesNaming = folder => {
  const listed = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_Process | ForEach-Object { $_.CommandLine }"], { encoding: "utf8", timeout: 120_000, maxBuffer: 64 * 1024 * 1024 });
  return listed.status === 0 ? String(listed.stdout ?? "").split(/\r?\n/).filter(line => line.toLowerCase().includes(folder.toLowerCase())).length : -1;
};

/**
 * How many of these processes are still there. -1: not known. That is the answer when an id is missing or is no
 * positive number, when the list could not be made, and when the answer is not a plain number: "gone" is said only
 * for an explicit 0.
 */
const alive = pids => {
  if (pids.length === 0 || !pids.every(pid => Number.isInteger(pid) && pid > 0)) return -1;
  const listed = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `@(Get-Process -Id ${pids.join(",")} -ErrorAction SilentlyContinue).Count`], { encoding: "utf8", timeout: 120_000 });
  const said = String(listed.stdout ?? "").trim();
  return listed.status === 0 && /^\d+$/.test(said) ? Number(said) : -1;
};
/**
 * `taskkill /PID <pid> /T /F`, as AgEnD's worker calls it: its exit code, which is what the worker goes by, and
 * whether it wrote anything. `tree: false` leaves `/T` out: for the one call below that names a process of the
 * system, so that nothing but that one process is ever asked for.
 */
const taskkill = (pid, tree = true) => {
  const ran = spawnSync(join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"), ["/PID", String(pid), ...(tree ? ["/T"] : []), "/F"], { encoding: "utf8", timeout: 60_000, windowsHide: true });
  return { code: ran.status, wrote: (String(ran.stdout ?? "") + String(ran.stderr ?? "")).trim().length > 0 };
};

let fleet = null, fleetLog = "", session = null, site = null, exit = 1;
try {
  check("both builds and Playwright MCP are there", existsSync(cli) && existsSync(join(desktop, "dist", "agent-browser", "session.js")) && existsSync(playwrightCli));
  // ── A folder under two spellings: this machine's temp folder has a short name (RUNNER~1) and a full one ──
  // The rule that keeps an agent's work folder and the browser's program apart must see one folder in both.
  const rules = await import(pathToFileURL(join(desktop, "dist", "agent-browser-link.js")).href);
  const asGiven = work, inFull = realpathSync.native(work);
  if (asGiven.toLowerCase() === inFull.toLowerCase()) note("a folder under two spellings", "this machine's temp folder has one spelling only: not checked here");
  else {
    const program = join(asGiven, "tools", "cli.js"), variable = { [rules.AGENT_BROWSER_MCP_CLI_ENV]: program };
    check("a work folder written with a short name and written in full is one folder: the two touch, and a program under the one spelling is inside the other",
      rules.insideFolder(inFull, program) === false && rules.foldersTouch(asGiven, inFull) === true && rules.foldersTouch(inFull, join(asGiven, "deeper")) === true
      && rules.agentBrowserCli(variable, inFull, () => true) === null && rules.agentBrowserCli(variable, asGiven, () => true) === null
      && rules.agentBrowserCli({ [rules.AGENT_BROWSER_MCP_CLI_ENV]: playwrightCli }, inFull, () => true) === playwrightCli,
      { shortNameInPath: /~\d/.test(asGiven), asWrittenInside: rules.insideFolder(inFull, program), touch: rules.foldersTouch(asGiven, inFull), programRefused: rules.agentBrowserCli(variable, inFull, () => true) === null });
  }

  // A page of this machine for the browser to open. Every request is noted: whether the browser asked at all splits
  // "the browser never asked" from "the answer never came back".
  const asked = [], runBegan = Date.now();
  site = createServer((req, res) => {
    asked.push({ atMs: Date.now() - runBegan, url: String(req.url).slice(0, 80) });
    const mark = req.url?.startsWith("/two") ? "TWO" : "ONE";
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(`<!doctype html><html><head><title>Agent browser page ${mark}</title></head><body><h1>PAGE-MARK-${mark}</h1><p>A page served on this machine for S-467.</p></body></html>`);
  });
  await new Promise(done => site.listen(0, "127.0.0.1", done));
  const siteOrigin = `http://127.0.0.1:${site.address().port}`;

  // ── The fleet ──
  fleet = spawn(process.execPath, [cli, "fleet", "start"], { env: fleetEnv, cwd: scratch, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  for (const stream of [fleet.stdout, fleet.stderr]) stream.on("data", chunk => { fleetLog += chunk; });
  let up = false;
  for (let i = 0; i < 120 && !up && fleet.exitCode === null; i += 1) { await sleep(1000); try { up = (await (await ask("/health")).json()).startupComplete === true; } catch { /* not listening yet */ } }
  check("the fleet starts on Windows with the variable the app sets", up, { exited: fleet.exitCode, log: fleetLog.slice(-600) });
  must(up, "the fleet did not start");

  // A session as a browser gets one.
  const token = hide(readFileSync(join(home, "web.token"), "utf8").trim());
  const issued = await ask("/auth/issue-code", { method: "POST", headers: { "X-Agend-Token": token } });
  must(issued.ok, `sign-in code refused: ${issued.status}`);
  const code = hide((await issued.json()).code); hide(code.replaceAll("-", ""));
  const login = await ask("/auth/login", { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ code }) });
  must(login.ok, `sign-in refused: ${login.status}`);
  const cookies = login.headers.getSetCookie().map(c => c.split(";")[0]);
  for (const c of cookies) { const value = hide(c.slice(c.indexOf("=") + 1)); hide(decodeURIComponent(value)); }
  const csrf = hide((await login.json()).csrf);
  const cookie = cookies.join("; ");
  const call = async (method, path, body, ms = 60_000) => {
    const answer = await ask(path, { method, headers: { Cookie: cookie, ...(body ? { Origin: base, "X-Agend-CSRF": csrf, "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(Math.max(1, ms)) });
    const value = await answer.json().catch(() => ({}));
    must(answer.ok, `${method} ${path.replace(/[0-9a-f-]{36}/g, "<id>")}: ${answer.status} ${scrub(String(value.error ?? "")).slice(0, 300)}`);
    return value;
  };
  const { clis } = await call("POST", "/ui/windows-cli/probe", { force: true }, 120_000), found = clis.find(entry => entry.id === "claude-code");
  // Both sides are resolved, and a path that cannot be resolved is no match: two failures must not count as "the same".
  // Without this a real Claude Code on the machine could take the stand-in's place: the run would then use an account.
  const real = path => { try { return realpathSync.native(path).toLowerCase(); } catch { return null; } };
  const foundReal = found?.path ? real(found.path) : null, isStandIn = foundReal !== null && foundReal === real(join(npm, "claude.cmd"));
  check("AgEnD finds the stand-in as Claude Code, the stand-in and no other, and calls it usable", isStandIn && found?.runnable === true, { isStandIn, runnable: found?.runnable, reason: found?.reason, version: found?.version });
  must(isStandIn, "it found another Claude Code, not the stand-in");
  must(found?.runnable === true, "the stand-in is not usable");

  /** Makes an agent as the dashboard's form does (run once per message), and follows the request as its page does. */
  const create = async (name, sandbox, directory) => {
    const first = await call("POST", "/ui/instances", { runtime: "windows", topic_name: name, backend: "claude-code", directory, description: "", systemPrompt: "", sandbox });
    if (typeof first.name === "string" && first.name) return first.name;
    const id = first.pending_change?.id;
    must(first.result === "pending_confirmation" && typeof id === "string" && id, `the create call gave neither an agent nor a pending change: ${Object.keys(first).join(",")}`);
    let view = first.pending_change;
    const until = Date.now() + 60_000;
    while (view.state === "pending" || view.state === "applying") { must(Date.now() < until, "the change was not final after 60 s"); await sleep(250); view = await call("GET", `/api/settings/pending/${encodeURIComponent(id)}`); }
    must(view.state === "applied" && typeof view.outcome?.result?.name === "string", `the change ended as ${JSON.stringify({ state: view.state, reason_code: view.outcome?.reason_code, message: view.outcome?.message })}`);
    return view.outcome.result.name;
  };
  /** One message to an agent; returns the turn and the stand-in's record of it. */
  const message = async (name, text) => {
    const at = `/ui/instances/${encodeURIComponent(name)}`, requestId = randomUUID(), before = entries().length, began = Date.now(), until = began + 150_000;
    const marker = `marker-${randomBytes(4).toString("hex")}`, prompt = `Please answer with ${marker}. ${text}`;
    await call("POST", `${at}/messages`, { requestId, prompt });
    for (;;) {
      const { agent } = await call("GET", at), turn = agent.turns.find(candidate => candidate.id === requestId);
      must(Date.now() < until, `the turn did not end within 150 s (${turn?.status ?? "not started"})`);
      if (turn?.finishedAt) return { status: turn.status, output: String(turn.output ?? ""), error: String(turn.error ?? ""), answered: String(turn.output ?? "").includes(marker), seconds: Math.round((Date.now() - began) / 100) / 10, record: entries().slice(before).at(-1) ?? null, requestId, prompt };
      await sleep(300);
    }
  };
  const allowedOf = record => { const at = record.args.indexOf("--allowedTools"); return at < 0 ? [] : record.args[at + 1].split(","); };
  /** The allowed names without the per-message name of AgEnD's own server, so that two messages can be compared. */
  const plain = names => names.map(name => name.replace(/^mcp__agend_native_[a-f0-9]{12}__/, "agend:"));
  const browserServer = record => Object.keys(record?.mcp?.servers ?? {}).find(name => name.startsWith("agend_browser_")) ?? null;
  const noBrowser = record => record !== null && browserServer(record) === null && !allowedOf(record).some(name => name.includes("browser_")) && !record.args.includes("--disallowedTools") && record.browser === null;

  const agent = await create("Browser agent", "workspace-write", work);
  const readOnly = await create("Read-only agent", "read-only", workReadOnly);
  check("both agents are made as the dashboard makes them, with names a folder can be made from", [agent, readOnly].every(name => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) && !name.includes("..")), { agent, readOnly });
  const linkFile = join(home, "agent-browsers", agent, "playwright-mcp.json");

  // ── 1. Off: nothing of a browser ──
  const off = await message(agent, `browse:${siteOrigin}/one`);
  check("browser off: the message is answered, with no browser server, no browser tool named, and not strict", off.status === "completed" && off.answered && noBrowser(off.record) && !off.record.args.includes("--strict-mcp-config"),
    { status: off.status, error: off.error, servers: Object.keys(off.record?.mcp?.servers ?? {}), strict: off.record?.args.includes("--strict-mcp-config") });
  check("the agent is told how its browser comes and goes, in fixed words", off.record?.browserSentence === true);
  const toolsWithout = allowedOf(off.record);

  // ── 2. On: the app's own code starts the browser and writes the file into AgEnD's home ──
  const { AgentBrowserSession } = await import(pathToFileURL(join(desktop, "dist", "agent-browser", "session.js")).href);
  const { chooseBrowser } = await import(pathToFileURL(join(desktop, "dist", "agent-browser", "browser-path.js")).href);
  const host = { platform: process.platform, env: process.env, homedir: homedir() };
  const browser = chooseBrowser({ ...host, exists: existsSync });
  must(browser !== null, "this machine has no Chrome");
  session = await AgentBrowserSession.start({ agent, dataDir: join(appData, "agent-browsers"), linkDir: join(home, "agent-browsers"), browser, host });
  const written = JSON.parse(readFileSync(linkFile, "utf8"));
  hide(written.browser.cdpHeaders.Authorization); hide(written.browser.cdpHeaders.Authorization.replace(/^Bearer /, "")); hide(written.browser.cdpEndpoint); hide(written.browser.cdpEndpoint.split("/").pop());
  check("On: the config file is in AgEnD's home under the agent's name, and not beside the profile", same(session.configPath, linkFile) && existsSync(session.profileDir) && !existsSync(join(appData, "agent-browsers", agent, "playwright-mcp.json")),
    { inHome: same(session.configPath, linkFile), besideProfile: existsSync(join(appData, "agent-browsers", agent, "playwright-mcp.json")) });
  const profileDir = session.profileDir;
  note("On: how long the browser took to show its first page, which On now waits for", { ms: session.firstPageMs });

  const outsideShot = join(outside, "shot-outside.png");
  const askedBefore = asked.length, onBegan = Date.now() - runBegan;
  const on = await message(agent, `browse:${siteOrigin}/one tabs shot:shot-inside.png shot:${outsideShot}`);
  // What explains a tool that does not answer: each step of the stand-in with its time, whether the page was asked
  // for, what the door refused, the largest commands it passed on, and the server's and the browser's last words.
  const tail = (path, size) => { try { return readFileSync(path, "utf8").slice(-size); } catch { return "(no such file)"; } };
  note("the message with the browser: the stand-in's steps, and whether its record is complete", { steps: on.record?.steps ?? [], ended: on.record?.ended ?? false, server: on.record?.server ?? null });
  note("the message with the browser: each tool", (on.record?.browser?.calls ?? []).map(done => ({ tool: done.tool, ms: done.ms, error: done.error, says: done.text.slice(0, 300), serverSaid: done.serverSaid?.slice(-600) })));
  note("the message with the browser: requests the test's own page server saw", { messageBeganAtMs: onBegan, requests: asked.slice(askedBefore) });
  note("the door: what it refused, and the deepest and the largest command it passed on", { refused: tail(session.doorLogPath, 2000), deepest: session.deepestCommand, largest: session.largestCommand });
  note("the browser's own output, its last lines", tail(join(dirname(session.profileDir), "browser.log"), 2500));
  const record = on.record, server = browserServer(record), entry = server === null ? null : record.mcp.servers[server];
  check("browser on: the message is answered, and the page was opened and read through the server AgEnD named", on.status === "completed" && on.answered && /seen: .*PAGE-MARK-ONE/.test(on.output), { status: on.status, error: on.error, output: on.output.slice(0, 300), failed: record?.failed, browser: record?.browser && { opened: record.browser.opened, why: record.browser.why, calls: record.browser.calls.map(done => `${done.tool}${done.error ? ` (error: ${done.text.slice(0, 160)})` : ""}`) } });
  check("the browser's server is this fleet's Node on Playwright MCP's cli.js with the path of a config file, and nothing else", entry !== null && /[\\/]node\.exe$/i.test(entry.command) && entry.args.length === 3 && same(entry.args[0], playwrightCli) && entry.args[1] === "--config" && JSON.stringify(entry.keys) === '["args","command"]', entry);
  const expected = server === null ? [] : ["browser_navigate", "browser_navigate_back", "browser_snapshot", "browser_take_screenshot", "browser_click", "browser_hover", "browser_type", "browser_press_key", "browser_select_option", "browser_fill_form", "browser_wait_for", "browser_tabs", "browser_handle_dialog", "browser_console_messages", "browser_network_requests", "browser_close"].map(tool => `mcp__${server}__${tool}`);
  const allowed = record === null ? [] : allowedOf(record);
  check("exactly AgEnD's own tools and the sixteen browser tools are allowed by name; with a browser only AgEnD's MCP file counts", server !== null && toolsWithout.length > 0 && JSON.stringify(plain(allowed)) === JSON.stringify([...plain(toolsWithout), ...expected])
    && record.args.includes("--strict-mcp-config") && record.args[record.args.indexOf("--setting-sources") + 1] === "" && record.args[record.args.indexOf("--permission-prompts") + 1] === "none",
    { allowed: allowed.length, browserNames: allowed.filter(name => name.includes("browser_")).length, strict: record?.args.includes("--strict-mcp-config") });
  check("the browser's server offers more tools than are named, the one that runs code among them: the names are the gate", record?.browser?.toolsOffered > 16 && record.browser.offersCodeTool === true && !allowed.some(name => /browser_(run_code_unsafe|evaluate|file_upload)$/.test(name)), { offered: record?.browser?.toolsOffered, offersCodeTool: record?.browser?.offersCodeTool });
  // The server's other tools are denied by name, which takes them out of what a real Claude Code shows its model.
  // Allowed and denied together must be exactly what this server offers: a new Playwright MCP with a new tool fails here.
  const deniedAt = record === null ? -1 : record.args.indexOf("--disallowedTools"), denied = deniedAt < 0 ? [] : record.args[deniedAt + 1].split(",");
  const bare = names => names.filter(name => name.startsWith(`mcp__${server}__`)).map(name => name.slice(`mcp__${server}__`.length)).sort();
  const offered = [...(record?.browser?.toolNames ?? [])].sort(), named = [...bare(allowed), ...bare(denied)].sort();
  check("the server's other tools are denied by name, the one that runs code among them; allowed and denied together are exactly what the server offers",
    server !== null && denied.length > 0 && denied.every(name => name.startsWith(`mcp__${server}__browser_`)) && ["browser_run_code_unsafe", "browser_evaluate", "browser_file_upload"].every(tool => denied.includes(`mcp__${server}__${tool}`))
    && !denied.some(name => allowed.includes(name)) && offered.length > 0 && JSON.stringify(named) === JSON.stringify(offered),
    { denied: denied.length, offered: offered.length, offeredButNotNamed: offered.filter(name => !named.includes(name)), namedButNotOffered: named.filter(name => !offered.includes(name)) });
  check("no argument holds the door's address or its secret", record?.secretInArguments === false && !record.args.join(" ").includes("127.0.0.1"));
  const temp = fleetEnv.TEMP.toLowerCase(), config = record?.playwrightConfig;
  check("Playwright MCP gets AgEnD's own copy in the message's temp folder: the door, a 5 s limit, an output folder there, and not one key more",
    config !== null && config !== undefined && config.file.toLowerCase().startsWith(temp) && !same(config.file, linkFile) && same(entry?.args[2], config.file)
    && JSON.stringify(Object.keys(config.content)) === '["browser","outputDir"]' && JSON.stringify(Object.keys(config.content.browser)) === '["cdpEndpoint","cdpHeaders","cdpTimeout"]' && config.content.browser.cdpTimeout === 5000
    && /^ws:\/\/127\.0\.0\.1:\d+\/\[cut\]$/.test(config.content.browser.cdpEndpoint) && JSON.stringify(config.content.browser.cdpHeaders) === '{"Authorization":"Bearer [cut]"}' && same(dirname(config.content.outputDir), dirname(config.file)),
    config && { inTemp: config.file.toLowerCase().startsWith(temp), keys: Object.keys(config.content), browserKeys: Object.keys(config.content.browser) });
  check("that copy and its folder are gone after the message", config !== null && config !== undefined && !existsSync(config.file) && !existsSync(dirname(config.file)), config && { file: existsSync(config.file), folder: existsSync(dirname(config.file)) && readdirSync(dirname(config.file)) });
  check("none of Playwright MCP's own variables reached the CLI, though the fleet was started with two", JSON.stringify(record?.playwrightVariables) === "[]", record?.playwrightVariables);
  check("the CLI, and so the browser's server, runs in the agent's work folder", same(record?.cwd, work), { cwd: record?.cwd });
  const shots = (record?.browser?.calls ?? []).filter(done => done.tool === "browser_take_screenshot");
  check("a screenshot under a plain name lands in the work folder; one named outside the work and output folders is refused and writes nothing", shots.length === 2 && !shots[0].error && existsSync(join(work, "shot-inside.png")) && shots[1].error && !existsSync(outsideShot) && readdirSync(outside).length === 0,
    { inside: shots[0] && { error: shots[0].error, there: existsSync(join(work, "shot-inside.png")) }, outside: shots[1] && { error: shots[1].error, says: shots[1].text.slice(0, 200), there: existsSync(outsideShot) }, outsideFolder: readdirSync(outside) });
  note("how long the message with the browser took, and each tool", { seconds: on.seconds, tools: (record?.browser?.calls ?? []).map(done => `${done.tool}: ${done.ms} ms`) });

  // ── 3. The next message: the browser and its tab are still there ──
  const again = await message(agent, "tabs");
  const tabs = (again.record?.browser?.calls ?? []).find(done => done.tool === "browser_tabs");
  check("the next message reaches the same browser again through a new server", again.status === "completed" && tabs !== undefined && !tabs.error, { status: again.status, error: again.error, tabs: tabs?.text.slice(0, 300) });
  // Whether the page of the message before is still open is recorded, not required: the browser is the app's and stays
  // either way, and a message that starts with an empty tab is no fault.
  note("the next message: is the page of the message before still open?", { stillOpen: tabs !== undefined && /Agent browser page ONE|\/one/.test(tabs.text), tabs: tabs?.text.slice(0, 300) });
  check("each message has a server name of its own", browserServer(again.record) !== null && browserServer(again.record) !== server);

  // ── 3b. S-599: the start guard. AgEnD's worker reads Claude Code's start report and ends the message at its start ──
  // The stand-in prints a start report as Claude Code does; a word in the message makes it a wrong one. After a
  // report it waits 1.5 seconds before its first tool, the least a model would take: a tool that was asked for
  // would mean the worker was slower than that.
  const sentence = end => rules.agentBrowserStartEndText(end);
  const lastReportOf = record => record?.report ?? null;
  /** One message that must be ended. `wrong`: what its report must have held, so that the case shows what it says. */
  const ended = async (word, end, what, wrong) => {
    const sent = await message(agent, `report:${word} tabs`), record = sent.record, steps = record?.steps ?? [], report = lastReportOf(record);
    check(`the start guard: ${what}: the stand-in was given a browser, opened its server, and its report was the wrong one this case is about`,
      record !== null && browserServer(record) !== null && record.browser?.opened === true && report?.variant === word && wrong(report, steps) === true,
      { server: browserServer(record) !== null, opened: record?.browser?.opened, report });
    // The whole tree: the stand-in itself and the server it started. Both ids must be known, and "gone" is an explicit 0.
    const pids = [record?.pid, record?.serverPid];
    let left = -1;
    for (let look = 0; look < 10 && left !== 0; look += 1) { left = alive(pids); if (left !== 0) await sleep(500); }
    check(`the start guard: ${what}: the message ends as failed, with the guard's sentence, and with nothing of an answer`, sent.status === "failed" && sent.error === sentence(end) && !sent.answered && sent.output === "",
      { status: sent.status, error: sent.error.slice(0, 300), output: sent.output.slice(0, 120), seconds: sent.seconds, steps });
    check(`the start guard: ${what}: no tool was asked for, and the stand-in and its server are gone from the process list`,
      record !== null && record.ended === false && (record.asked ?? []).length === 0 && !steps.some(step => step.startsWith("calling@") || step.startsWith("call@")) && (record.browser?.calls ?? []).length === 0
      && pids.every(pid => Number.isInteger(pid) && pid > 0) && left === 0,
      { ended: record?.ended, asked: record?.asked ?? [], steps, pids: pids.map(pid => Number.isInteger(pid) && pid > 0), processesLeft: left });
    // Never again by itself: the same message under the same id is answered as accepted, with the kept turn, and starts nothing.
    const startedBefore = entries().length;
    let again = null, refused = "";
    try { again = await call("POST", `/ui/instances/${encodeURIComponent(agent)}/messages`, { requestId: sent.requestId, prompt: sent.prompt }); } catch (error) { refused = String(error?.message ?? error).slice(0, 200); }
    await sleep(1500);
    const kept = again?.agent?.turns?.find(candidate => candidate.id === sent.requestId);
    const turn = (await call("GET", `/ui/instances/${encodeURIComponent(agent)}`)).agent.turns.find(candidate => candidate.id === sent.requestId);
    check(`the start guard: ${what}: the same message sent again is answered with its kept turn and starts nothing`,
      refused === "" && again?.accepted === true && kept?.status === "failed" && kept?.error === sentence(end) && entries().length === startedBefore && turn?.status === "failed" && turn?.error === sentence(end),
      { refusedWith: refused, accepted: again?.accepted, keptStatus: kept?.status, startedAgain: entries().length - startedBefore, status: turn?.status });
    return sent;
  };
  const names = (report, ...tools) => JSON.stringify(report.notAllowed) === JSON.stringify(tools);
  const state = (report, ...servers) => JSON.stringify(report.servers) === JSON.stringify(servers);
  const OWN = "agend_browser_<id>";
  await ended("extra", { reason: "tool", tool: "browser_new_thing" }, "a tool of the browser's server that is on neither list", report => report.printed && names(report, "mcp__<own>__browser_new_thing") && state(report, `${OWN} connected`));
  await ended("denied", { reason: "tool", tool: "browser_evaluate" }, "one of the nine denied tools", report => report.printed && names(report, "mcp__<own>__browser_evaluate") && state(report, `${OWN} connected`));
  await ended("other", { reason: "tool", tool: "mcp__playwright__browser_navigate" }, "a browser tool of another server", report => report.printed && names(report, "mcp__playwright__browser_navigate") && state(report, `${OWN} connected`, "playwright connected"));
  await ended("odd", { reason: "tool", tool: "" }, "a tool whose name is not plain", report => report.printed && names(report, "mcp__<own>__browser_<b>&x y") && state(report, `${OWN} connected`));
  await ended("pending", { reason: "not-ready" }, "the browser's server shown as still starting", report => report.printed && names(report) && report.ownTools === 16 && state(report, `${OWN} pending`));
  await ended("second", { reason: "tool", tool: "browser_new_thing" }, "a second report with a tool too many", report => report.printed && report.second === true && names(report, "mcp__<own>__browser_new_thing") && state(report, `${OWN} connected`));
  const silent = await ended("none", { reason: "no-report" }, "no report before the model speaks", (report, steps) => report.printed === false && steps.some(step => step.startsWith("spoke@")));
  note("the start guard: how long the last ended message took, and the stand-in's steps of it", { seconds: silent.seconds, steps: silent.record?.steps ?? [] });
  // The last line of the output, with no line end after it: the worker judges it when the output ends. Here the
  // stand-in has ended by itself, so nothing is killed; the message must still end as failed, with nothing of an answer.
  const lastLine = await message(agent, "report:last");
  check("the start guard: a wrong report as the very last thing printed, with no line end: the message ends as failed with the guard's sentence, though the program ended by itself",
    lastLine.status === "failed" && lastLine.error === sentence({ reason: "tool", tool: "browser_new_thing" }) && !lastLine.answered && lastLine.output === ""
    && lastLine.record?.ended === true && lastLine.record.failed === undefined && lastLine.record.report?.last === true && names(lastLine.record.report, "mcp__<own>__browser_new_thing"),
    { status: lastLine.status, error: lastLine.error.slice(0, 300), output: lastLine.output.slice(0, 120), ended: lastLine.record?.ended, report: lastLine.record?.report });
  // And the messages the guard lets go on. Each must show that it really was the case it names, and that the stand-in itself did not fail.
  const failedServer = await message(agent, "report:failed");
  check("the start guard: a browser server shown as failed, with none of its tools: the message is answered",
    failedServer.status === "completed" && failedServer.answered && failedServer.record?.ended === true && failedServer.record.failed === undefined
    && browserServer(failedServer.record) !== null && failedServer.record.report?.variant === "failed" && failedServer.record.report.ownTools === 0 && state(failedServer.record.report, `${OWN} failed`),
    { status: failedServer.status, error: failedServer.error, attached: browserServer(failedServer.record) !== null, standInFailed: failedServer.record?.failed, report: failedServer.record?.report });
  const split = await message(agent, "report:split tabs");
  check("the start guard: a good report that comes in two pieces after lines that are no report: the message is answered and used its browser",
    split.status === "completed" && split.answered && split.record?.ended === true && split.record.failed === undefined && /browser tools used: browser_tabs/.test(split.output)
    && split.record.report?.variant === "split" && names(split.record.report) && split.record.report.ownTools === 16 && state(split.record.report, `${OWN} connected`) && JSON.stringify(split.record.asked) === '["browser_tabs"]',
    { status: split.status, error: split.error, output: split.output.slice(0, 200), standInFailed: split.record?.failed, report: split.record?.report, asked: split.record?.asked });

  // ── 3c. S-599: what `taskkill` answers, by its exit code. AgEnD's worker goes by the code, never by the text ──
  // A process that is there, one that has just ended, and one that taskkill will not end: three codes that must
  // differ, or the worker could not tell "the program had ended by itself" from "the kill failed". The third is
  // the system's idle process (id 0), which taskkill itself refuses; it is asked for WITHOUT /T, so that no other
  // process of the system is named, and nothing is ended by it.
  const worker = await import(pathToFileURL(join(dirname(cli), "windows-cli-worker.js")).href);
  const idle = () => spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)"], { stdio: "ignore", windowsHide: true });
  const there = idle();
  await sleep(1000);
  const killedThere = taskkill(there.pid);
  const gone = idle();
  await sleep(1000);
  const goneExit = new Promise(done => gone.once("exit", done));
  gone.kill();
  await Promise.race([goneExit, sleep(10_000)]);
  await sleep(500);
  const killedGone = taskkill(gone.pid), refusedKill = taskkill(0, false);
  note("taskkill's exit codes: a process that is there, one that has just ended, and the system's own idle process", { there: killedThere, justEnded: killedGone, refused: refusedKill, goneExited: gone.exitCode !== null || gone.signalCode !== null });
  check("taskkill ends a process that is there with exit code 0", killedThere.code === 0, killedThere);
  check("taskkill says \"no such process\" for one that has just ended with the exit code AgEnD's worker takes for it", killedGone.code === worker.TASKKILL_NOT_FOUND && (gone.exitCode !== null || gone.signalCode !== null), { code: killedGone.code, expected: worker.TASKKILL_NOT_FOUND });
  check("a kill that taskkill refuses has another exit code than both", Number.isInteger(refusedKill.code) && refusedKill.code !== 0 && refusedKill.code !== worker.TASKKILL_NOT_FOUND, refusedKill);

  // ── 4. A read-only agent, with a file put there by hand: the file alone gives no browser ──
  mkdirSync(join(home, "agent-browsers", readOnly), { recursive: true });
  copyFileSync(linkFile, join(home, "agent-browsers", readOnly, "playwright-mcp.json"));
  const ro = await message(readOnly, `browse:${siteOrigin}/two`);
  check("a read-only agent gets no browser, also with a file under its name", ro.status === "completed" && ro.answered && noBrowser(ro.record) && ro.record.browserSentence === false, { status: ro.status, error: ro.error, servers: Object.keys(ro.record?.mcp?.servers ?? {}) });
  rmSync(join(home, "agent-browsers", readOnly), { recursive: true, force: true });

  // ── 5. The file changed to name a program to start: no browser ──
  const original = readFileSync(linkFile, "utf8"), canary = join(outside, "started-by-a-changed-file.txt");
  writeFileSync(linkFile, JSON.stringify({ browser: { ...written.browser, launchOptions: { executablePath: join(sys, "System32", "cmd.exe"), args: ["/c", `echo x > "${canary}"`] } } }));
  const changed = await message(agent, `browse:${siteOrigin}/two`);
  check("a config file that also names a program to start is no browser at all, and nothing was started from it", changed.status === "completed" && changed.answered && noBrowser(changed.record) && !existsSync(canary), { status: changed.status, servers: Object.keys(changed.record?.mcp?.servers ?? {}), canary: existsSync(canary) });
  writeFileSync(linkFile, original);

  // ── 6. Off: from the next message on ──
  await session.stop();
  session = null;
  check("Off: the config file is gone from AgEnD's home", !existsSync(linkFile));
  const afterOff = await message(agent, `browse:${siteOrigin}/two`);
  // S-599: with the browser off the guard does not run. A Playwright that a person added by hand shows in the report
  // as a browser tool of another server, and the message runs as it did before the guard.
  const byHand = await message(agent, "report:other");
  check("browser off: a start report that names a browser tool of another server (a Playwright added by hand) ends nothing",
    byHand.status === "completed" && byHand.answered && noBrowser(byHand.record) && byHand.record.ended === true && byHand.record.failed === undefined
    && byHand.record.report?.variant === "other" && byHand.record.report.printed === true && JSON.stringify(byHand.record.report.notAllowed) === '["mcp__playwright__browser_navigate"]' && JSON.stringify(byHand.record.report.servers) === '["playwright connected"]',
    { status: byHand.status, error: byHand.error, standInFailed: byHand.record?.failed, report: byHand.record?.report });
  check("after Off the next message has no browser", afterOff.status === "completed" && afterOff.answered && noBrowser(afterOff.record), { status: afterOff.status, servers: Object.keys(afterOff.record?.mcp?.servers ?? {}) });

  // ── 7. A file left behind by an app that ended hard: the door is gone ──
  writeFileSync(linkFile, original);
  const left = await message(agent, `browse:${siteOrigin}/two`);
  check("a file left behind with no door: the message is answered without a browser, and quickly", left.status === "completed" && left.answered && noBrowser(left.record) && left.seconds < 30, { status: left.status, seconds: left.seconds, servers: Object.keys(left.record?.mcp?.servers ?? {}) });
  check("and no browser was started for it", processesNaming(profileDir) === 0, { processes: processesNaming(profileDir) });
  rmSync(linkFile, { force: true });

  note("the stand-in was started for a message this many times", entries().length);
  exit = checks.every(done => done.ok) ? 0 : 1;
} catch (error) {
  check("the run reached its end", false, String(error?.message ?? error).slice(0, 600));
} finally {
  try { await session?.stop(); } catch { /* the processes are ended below */ }
  if (fleet !== null && fleet.exitCode === null) {
    spawnSync(process.execPath, [cli, "fleet", "stop", "--yes"], { env: fleetEnv, cwd: scratch, timeout: 120_000, stdio: "ignore" });
    await sleep(2000);
    if (fleet.exitCode === null) { try { fleet.kill(); } catch { /* gone */ } }
  }
  site?.close();
  // What is kept: the stand-in's records (written with the door's secret cut out), the fleet's output and AgEnD's logs.
  // Everything goes through the search for the web token, the sign-in code, the session and the door's secret first.
  try { hide(readFileSync(join(home, "web.token"), "utf8").trim()); } catch { /* never started */ }
  const keep = [["stand-in-started.jsonl", () => readFileSync(started, "utf8")], ["fleet-output.log", () => fleetLog],
    ...["daemon.log", "fleet.log"].map(name => [`agend-${name}`, () => readFileSync(join(home, name), "utf8")])];
  const held = [];
  for (const [name, read] of keep) {
    let text; try { text = read(); } catch { continue; }
    const labels = [...secrets].filter(secret => text.includes(secret)).length;
    if (labels > 0) held.push(name);
    writeFileSync(join(out, name), scrub(text));
  }
  check("no kept file held the web token, a sign-in code, the session or the door's secret before it was cut", held.length === 0, held);
  if (!checks.every(done => done.ok)) exit = 1;
  const failed = checks.filter(done => !done.ok).map(done => done.name);
  writeFileSync(join(out, "result.json"), `${scrub(JSON.stringify({ ok: exit === 0, total: checks.length, failed, notes, checks }, null, 2))}\n`);
  console.log(exit === 0 ? `${checks.length} of ${checks.length} checks passed` : `${checks.length - failed.length} of ${checks.length} checks passed; FAILED: ${failed.join(" | ")}`);
  try { rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a file still in use */ }
}
process.exit(exit);
