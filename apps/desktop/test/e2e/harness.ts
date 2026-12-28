/**
 * The Electron main process of the end-to-end test. It runs the shell's real code (`startShell`) under Xvfb inside
 * the test container, and drives it the way a person would: by pressing the buttons of the shell's own page.
 *
 * It is a separate entry from `src/main.ts` on purpose: the production entry has no test hooks. The three things a
 * test must replace (the system browser, the "stop the fleet?" dialog, and counting the sign-in codes) are options
 * of `startShell`.
 *
 * Four phases, each one run of this file (`E2E_PHASE`):
 *   squatter  another program answers on the fleet's address, and the fleet's folder holds a stale pid file whose
 *             number is a living, unrelated process: not "running", no Start, no Stop, nothing sent to that program;
 *   first     stopped → Start → running, dashboard signed in, window limits, then the window is closed;
 *   refused   the fleet is found running; Stop is confirmed but AgEnD refuses it: the fleet keeps running, and the
 *             reason is readable in the bar above the open dashboard;
 *   narrow    the window at its smallest, a long folder name, and a dashboard that could not be opened: the reason
 *             and "Try again" must still be readable in the bar;
 *   second    the fleet is found running without Start, the dashboard opens without a new code, Stop (declined, then
 *             confirmed) → stopped, and the other fleet in the container is untouched.
 *
 * Results go to `<E2E_OUT>/result-<phase>.json`; the runner reads them. The codes that were issued go to a file in
 * the scratch directory (`E2E_PRIVATE`), never to the results: the runner checks that they appear nowhere else.
 */
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { app, BrowserWindow, clipboard, session, webContents } from "electron";
import { BAR_HEIGHT, REASON_HEIGHT, SHELL_PAGE, dashboardPartition, registerShellScheme, startShell, type RunningShell } from "../../src/app.js";
import { loadShellConfig } from "../../src/config.js";
import { RuntimeError, type DaemonRuntime } from "../../src/daemon-runtime.js";
import { RawCdp } from "./browser-suite.js";
import { browserCommandLineProblems, commandLineText, hasSwitchValue } from "./command-lines.js";
import { reasonRowProblems } from "./layout-checks.js";

const run = promisify(execFile);
/** AgEnD's default port: a real fleet's. The harness refuses to drive anything on it. */
const LIVE_PORT_FORBIDDEN = 19280;

const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
};
const PHASE = env("E2E_PHASE");
const OUT = env("E2E_OUT");
const PRIVATE = env("E2E_PRIVATE");
const EXPECT_NODE = env("E2E_EXPECT_NODE");
const OTHER_PORT = Number(env("E2E_OTHER_PORT"));
const OTHER_PID = Number(env("E2E_OTHER_PID"));
const DISPLAY = env("DISPLAY");

interface Check { name: string; ok: boolean; info?: unknown }
const checks: Check[] = [];
const check = (name: string, ok: boolean, info?: unknown): void => {
  checks.push({ name, ok, ...(info === undefined ? {} : { info }) });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && info !== undefined ? ` ${JSON.stringify(info)}` : ""}`);
};

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor<T>(what: string, read: () => T | Promise<T>, good: (value: T) => boolean, timeoutMs: number): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  let last: T;
  for (;;) {
    last = await read();
    if (good(last)) return last;
    if (performance.now() > deadline) throw new Error(`timed out waiting for ${what}; last seen: ${JSON.stringify(last)}`);
    await sleep(150);
  }
}
/** A step that must not hang the whole run: a page that never answers is a failure with a name, not a silent stop. */
function within<T>(what: string, promise: Promise<T>, timeoutMs = 15_000): Promise<T> {
  return Promise.race([promise, sleep(timeoutMs).then(() => { throw new Error(`no answer from ${what}`); })]);
}

const isAlive = (pid: number): boolean => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
async function healthOf(port: number): Promise<{ answering: boolean; startupComplete: boolean }> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) });
    const body = await response.json().catch(() => null) as { startupComplete?: unknown } | null;
    return { answering: true, startupComplete: body?.startupComplete === true };
  } catch {
    return { answering: false, startupComplete: false };
  }
}
/** TCP ports in LISTEN state in this network namespace (the whole container: it has only loopback). */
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
const procField = (pid: number, file: string, key: string): string | null => {
  try {
    const line = readFileSync(`/proc/${pid}/${file}`, "utf-8").split("\n").find(candidate => candidate.startsWith(`${key}:`));
    return line ? line.slice(key.length + 1).trim() : null;
  } catch { return null; }
};
/** The session id of a process: field 6 of /proc/<pid>/stat, counted after the command name's closing parenthesis. */
const sessionIdOf = (pid: number): number => Number(readFileSync(`/proc/${pid}/stat`, "utf-8").split(") ").pop()!.split(" ")[3]);

async function main(): Promise<void> {
  const config = loadShellConfig({ env: process.env, homedir: homedir(), readFile: path => readFileSync(path, "utf-8"), isFile: path => existsSync(path) && statSync(path).isFile() });
  const home = config.runtime.agendHome;

  const codes: string[] = [];
  const counts = { starts: 0, stops: 0, confirms: 0, agentLists: 0, browserConfirms: 0 };
  let scratchAgents = ["scratch-one", "scratch-two"];
  let browserConfirmAnswer = false;
  /** What the On question named, each time it was put. */
  const browserQuestions: string[] = [];
  const LONG_GIVEN_NAME = "a helper with a very long given name ".repeat(3).slice(0, 80);
  /** The browsers phase can make the fleet look unconfirmed for a while, as a contradicting pid file would. */
  let pretendUnproven = false;
  /** The secrets of the agent browsers this phase turned on: looked for on screen here, and in every file by the runner. */
  const browserSecrets: string[] = [];
  const external: string[] = [];
  let confirmAnswer = false;
  // The narrow phase stands in a long folder name, and a fleet that refuses the sign-in, so that the bar has to show
  // a reason and "Try again" next to the longest label it will meet.
  const LONG_LABEL = `/home/someone-with-a-long-name/Documents/projects/${"a-rather-long-folder-name/".repeat(4)}fleet`;
  const wrapRuntime = (inner: DaemonRuntime): DaemonRuntime => ({
    kind: inner.kind, tellsLeftovers: inner.tellsLeftovers, label: PHASE === "narrow" ? LONG_LABEL : inner.label, origin: inner.origin, startLogPath: inner.startLogPath,
    probe: async () => {
      const real = await inner.probe();
      return pretendUnproven ? { ...real, fleet: { kind: "unknown", reason: "E2E: the fleet cannot be confirmed for a moment" } } : real;
    },
    start: stillWanted => { counts.starts += 1; return inner.start(stillWanted); },
    stop: (generation, stillWanted) => { counts.stops += 1; return inner.stop(generation, stillWanted); },
    issueSigninCode: async () => {
      if (PHASE === "narrow") throw new RuntimeError("The fleet refused the sign-in request (HTTP 401)");
      const code = await inner.issueSigninCode();
      codes.push(code.reveal());
      writeFileSync(join(PRIVATE, `codes-${PHASE}.json`), JSON.stringify(codes), { mode: 0o600 });
      return code;
    },
    // The scratch fleet has no agents (it must start none). The browsers phase stands two names in: the shell asks
    // for this list only once it has proven the fleet, and that is part of what the phase checks.
    agents: () => { counts.agentLists += 1; return PHASE === "browsers" ? [...scratchAgents] : inner.agents(); },
    // The second stand-in agent was given the longest name AgEnD lets a person give: the row cuts it short, and the
    // agent's own name beside it must stay whole (S-467).
    ...(PHASE === "browsers" ? { agentBrowserSnapshot: () => { counts.agentLists += 1; return { agents: [...scratchAgents], facts: Object.fromEntries(scratchAgents.map(agent => [agent, "manual" as const])), labels: { "scratch-two": LONG_GIVEN_NAME }, unlisted: 0 }; } } : {}),
  });

  const shell: RunningShell = await startShell(app, {
    config,
    logDir: join(app.getPath("userData"), "logs"),
    locale: "en-US",
    wrapRuntime,
    openExternal: url => { external.push(url); },
    confirmStop: async () => { counts.confirms += 1; return confirmAnswer; },
    dataDir: app.getPath("userData"),
    confirmBrowserOn: async (_window, _strings, agent) => { counts.browserConfirms += 1; browserQuestions.push(agent); return browserConfirmAnswer; },
  });
  const origin = shell.runtime.origin;
  const port = Number(new URL(origin).port);
  // Before anything is pressed: this must be a scratch fleet, never a default one.
  if (port === LIVE_PORT_FORBIDDEN || !home.startsWith("/tmp/")) throw new Error("the harness only drives a scratch fleet");

  const seen: string[] = [shell.status().state];
  shell.controller.subscribe(snapshot => seen.push(snapshot.state));

  const shellPage = shell.window.webContents;
  const dashboard = shell.dashboardView.webContents;
  const inShell = <T>(js: string): Promise<T> => within("the shell page", shellPage.executeJavaScript(js, true) as Promise<T>);
  const inDashboard = <T>(js: string): Promise<T> => within("the dashboard page", dashboard.executeJavaScript(js, true) as Promise<T>);
  /**
   * What the shell's page shows. `detailBottom`: where the reason's row ends, in pixels from the top of the window.
   * `reasonRoom`: how wide the row is inside its padding, which is the room the reason's text has. `detailWidth`: how
   * wide the text itself is (as wide as its words, up to that room). `detailCut`: whether part of it does not fit.
   */
  const buttons = (): Promise<{ state: string; text: string; start: boolean; stop: boolean; hint: string; detail: string; detailShown: boolean; detailBottom: number; reasonRoom: number; detailWidth: number; detailCut: boolean; retry: boolean }> => inShell(`(() => {
    const detail = document.getElementById("detail"), reason = document.getElementById("reason");
    const style = getComputedStyle(reason);
    return {
      state: document.getElementById("state").dataset.state, text: document.getElementById("state").textContent,
      start: !document.getElementById("start").disabled, stop: !document.getElementById("stop").disabled,
      hint: document.getElementById("hint").textContent, detail: detail.textContent,
      detailShown: !reason.hidden && detail.getBoundingClientRect().width > 0, detailBottom: reason.hidden ? 0 : reason.getBoundingClientRect().bottom,
      reasonRoom: reason.hidden ? 0 : reason.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      detailWidth: detail.getBoundingClientRect().width, detailCut: detail.scrollHeight > detail.clientHeight + 1,
      retry: !document.getElementById("retry").hidden };
  })()`);
  const press = (id: string): Promise<void> => inShell(`document.getElementById(${JSON.stringify(id)}).click()`);

  /** Nothing a screenshot could show carries a code or the token: every page's address, text and form fields. */
  const nothingSecretOnScreen = async (): Promise<boolean> => {
    const token = existsSync(join(home, "web.token")) ? readFileSync(join(home, "web.token"), "utf-8").trim() : "";
    const secrets = [...codes, ...codes.map(code => code.replace("-", "")), ...(token ? [token] : []), ...browserSecrets];
    let looked = 0;
    for (const contents of webContents.getAllWebContents()) {
      // A view that has loaded nothing yet shows nothing, and would never answer a script.
      if (contents.getURL() === "") continue;
      const shown = await within("a page", contents.executeJavaScript(`JSON.stringify([location.href, document.title, document.documentElement ? document.documentElement.innerText : "",
        ...Array.from(document.querySelectorAll("input,textarea")).map(el => el.value)])`, true) as Promise<string>);
      looked += 1;
      if (secrets.some(secret => shown.includes(secret) || contents.getURL().includes(secret))) return false;
    }
    return looked >= 1;
  };
  const screenshot = async (name: string): Promise<void> => {
    const clean = await nothingSecretOnScreen();
    check(`${name}: no code or token is on screen when the screenshot is taken`, clean);
    // A screen that shows a secret is not pictured at all: the failed check is all that is kept of it.
    if (!clean) return;
    await sleep(400);
    await run("import", ["-display", DISPLAY, "-window", "root", join(OUT, `${name}.png`)]);
  };

  // ── Both phases: the shell's own page is isolated ──
  check("shell page is the app's own page", shellPage.getURL() === SHELL_PAGE, shellPage.getURL());
  check("shell page has no Node and only the fourteen bridge calls", JSON.stringify(await inShell(`[typeof require, typeof process, typeof module, Object.keys(window.agendShell).sort().join(",")]`))
    === JSON.stringify(["undefined", "undefined", "undefined", "browsers,chooseSetup,copyBrowserConfig,get,onBrowsers,onSetup,onStatus,openSetup,panel,retryDashboard,setup,start,stop,turnBrowser"]));

  if (PHASE === "squatter") {
    // Another program answers on the fleet's address and says it finished starting; `fleet.pid` holds the number of
    // a living process that is no fleet; a web token is on disk. A shell that trusted a live pid would call this
    // "running", open the dashboard, and send that program the token.
    await waitFor("the shell to see that this is not its fleet", () => shell.status().state, state => state === "foreign" || state === "running", 30_000);
    await sleep(4000);            // long enough for a wrong shell to open the dashboard and ask for a code
    const shown = await buttons();
    check("another program on the fleet's address, with a stale pid file: shown as not this fleet, never as running",
      shell.status().state === "foreign" && shown.state === "foreign" && !seen.includes("running") && !seen.includes("starting"), { seen, shown });
    check("neither Start nor Stop is offered", !shown.start && !shown.stop && !shell.status().canStart && !shell.status().canStop, shown);
    await press("start");
    await press("stop");
    await sleep(1500);
    check("pressing them anyway does nothing: no start, no stop, no question", counts.starts === 0 && counts.stops === 0 && counts.confirms === 0, counts);
    check("the dashboard is not opened and no sign-in code is asked for", shell.status().dashboard === "closed" && !shell.dashboardView.getVisible() && codes.length === 0 && dashboard.getURL() === "",
      { dashboard: shell.status().dashboard, codes: codes.length });
    await screenshot("00-not-this-fleet");
  } else if (PHASE === "first") {
    const before = await buttons();
    check("first look: stopped, Start offered, Stop not", before.state === "stopped" && before.text === "Stopped" && before.start && !before.stop, before);
    check("nothing answers on the fleet's port before Start", !(await healthOf(port)).answering);
    check("the dashboard view is hidden while stopped", shell.dashboardView.getVisible() === false);
    await screenshot("01-stopped");

    await press("start");
    // The moment after the press: "starting", and nothing of the fleet exists yet that Stop could act on.
    const justPressed = await waitFor("the page to show starting", buttons, shown => shown.state !== "stopped", 15_000);
    check("right after Start, Stop is not offered yet", justPressed.state === "starting" && !justPressed.stop && !justPressed.start, justPressed);
    await waitFor("the fleet to be running", () => shell.status().state, state => state === "running", 150_000);
    check("Start went through starting to running", seen.includes("starting") && seen.at(-1) === "running", seen);
    check("the shell asked for exactly one start", counts.starts === 1, counts);
    check("the fleet answers and says it finished starting", (await healthOf(port)).startupComplete);
    const after = await buttons();
    check("running: Stop offered, Start not", after.state === "running" && after.text === "Running" && !after.start && after.stop, after);

    // ── The daemon is its own process, on AgEnD's own Node ──
    const pid = Number(readFileSync(join(home, "fleet.pid"), "utf-8").trim());
    const exe = realpathSync(`/proc/${pid}/exe`);
    check("the daemon runs on AgEnD's own Node, not on Electron", exe === realpathSync(EXPECT_NODE) && exe !== realpathSync(process.execPath), { exe });
    check("the daemon is in a session of its own", sessionIdOf(pid) === pid && sessionIdOf(pid) !== sessionIdOf(process.pid), { daemon: sessionIdOf(pid), shell: sessionIdOf(process.pid) });
    const cmdline = readFileSync(`/proc/${pid}/cmdline`, "utf-8").split("\0").filter(Boolean);
    check("the daemon's command line is `<node> <cli> fleet start` and nothing else", cmdline.length === 4 && cmdline[2] === "fleet" && cmdline[3] === "start", cmdline.slice(2));

    // ── The dashboard opens signed in ──
    await waitFor("the dashboard to open", () => shell.status().dashboard, state => state === "open" || state === "failed" || state === "signin-page", 60_000);
    check("the dashboard opened", shell.status().dashboard === "open", shell.status());
    check("the dashboard view is visible, on /ui, and starts directly below the bar", shell.dashboardView.getVisible() && new URL(dashboard.getURL()).origin === origin && new URL(dashboard.getURL()).pathname.startsWith("/ui")
      && shell.dashboardView.getBounds().y === BAR_HEIGHT, { path: new URL(dashboard.getURL()).pathname, y: shell.dashboardView.getBounds().y });
    check("exactly one sign-in code was asked for", codes.length === 1, codes.length);
    const who = await inDashboard<{ status: number; tier: string | null }>(`fetch("/auth/session").then(async r => ({ status: r.status, tier: (await r.json().catch(() => ({}))).tier ?? null }))`);
    check("the dashboard's own session check says signed in", who.status === 200, who);
    const cookies = await session.fromPartition(dashboardPartition(shell.runtime.label, origin)).cookies.get({ url: origin });
    const sessionCookie = cookies.find(cookie => cookie.name.startsWith("agend_session_"));
    check("the session cookie is HttpOnly and SameSite=Strict, in the dashboard's own partition", sessionCookie !== undefined && sessionCookie.httpOnly === true && sessionCookie.sameSite === "strict",
      sessionCookie ? { httpOnly: sessionCookie.httpOnly, sameSite: sessionCookie.sameSite } : "no cookie");
    check("the shell's own session holds no dashboard cookie", (await session.defaultSession.cookies.get({})).length === 0);
    // A jar is named by the fleet's folder and its address together: another fleet on this port later, or this
    // folder on another port, is a different jar and holds nothing of this one.
    const otherJars = [dashboardPartition(shell.runtime.label, `http://127.0.0.1:${OTHER_PORT}`), dashboardPartition("/some/other/fleet", origin)];
    let strayCookies = 0;
    for (const jar of otherJars) strayCookies += (await session.fromPartition(jar).cookies.get({})).length;
    check("the cookie jar is this fleet's alone: another folder on this port, or this folder on another port, holds none of it",
      new Set([...otherJars, dashboardPartition(shell.runtime.label, origin)]).size === 3 && strayCookies === 0, { strayCookies });
    check("the dashboard's address carries no code", !dashboard.getURL().includes("code=") && !dashboard.getURL().includes("#"));

    // ── The dashboard page cannot reach the shell or Node ──
    check("dashboard page has no Node and no bridge to the shell", JSON.stringify(await inDashboard(`[typeof require, typeof process, typeof module, typeof window.agendShell, typeof window.electron]`))
      === JSON.stringify(["undefined", "undefined", "undefined", "undefined", "undefined"]));

    // ── Both renderers run in Chromium's sandbox ──
    for (const [what, contents] of [["shell page", shellPage], ["dashboard", dashboard]] as const) {
      const rendererPid = contents.getOSProcessId();
      // Seccomp 2: a seccomp-bpf filter is installed. NSpid with more than one number: the process is in a pid
      // namespace nested inside this one. Both are what Chromium's Linux sandbox does, and neither is true of the main process.
      const seccomp = procField(rendererPid, "status", "Seccomp");
      const nested = (procField(rendererPid, "status", "NSpid") ?? "").split(/\s+/).filter(Boolean).length;
      const ownNested = (procField(process.pid, "status", "NSpid") ?? "").split(/\s+/).filter(Boolean).length;
      const args = readFileSync(`/proc/${rendererPid}/cmdline`, "utf-8");
      check(`${what} renderer is sandboxed (seccomp filter on, nested pid namespace, no --no-sandbox)`,
        rendererPid !== process.pid && seccomp === "2" && nested >= 2 && ownNested === 1 && !args.includes("--no-sandbox"), { seccomp, nested, ownNested });
    }

    // ── Navigation and new windows ──
    const windowsBefore = BrowserWindow.getAllWindows().length, contentsBefore = webContents.getAllWebContents().length;
    const stays = async (name: string, js: string, expectExternal: string | null): Promise<void> => {
      const externalBefore = external.length;
      await inDashboard(js).catch(() => undefined);
      await sleep(700);
      const here = new URL(dashboard.getURL());
      const handedOn = external.slice(externalBefore);
      const ok = here.origin === origin && BrowserWindow.getAllWindows().length === windowsBefore && webContents.getAllWebContents().length === contentsBefore
        && (expectExternal === null ? handedOn.length === 0 : handedOn.length === 1 && handedOn[0] === expectExternal);
      check(name, ok, { path: here.pathname, handedOn, windows: BrowserWindow.getAllWindows().length });
    };
    await stays("a link to another site does not load in the shell; it goes to the system browser", `location.href = "https://example.org/away"; 0`, "https://example.org/away");
    await stays("window.open to another site opens no window; it goes to the system browser", `window.open("https://example.org/popup"); 0`, "https://example.org/popup");
    await stays("another fleet's port is another site: not loaded", `location.href = "http://127.0.0.1:${OTHER_PORT}/ui"; 0`, `http://127.0.0.1:${OTHER_PORT}/ui`);
    await stays("a file: address is dropped, and not handed on", `location.href = "file:///etc/passwd"; 0`, null);
    await stays("a javascript: window.open is dropped", `window.open("javascript:alert(1)"); 0`, null);
    await stays("window.open of a dashboard page opens no second window", `window.open("${origin}/ui"); 0`, null);
    await inShell(`location.href = "https://example.org/shell"; 0`).catch(() => undefined);
    await sleep(500);
    check("the shell's own page goes nowhere", shellPage.getURL() === SHELL_PAGE && !external.includes("https://example.org/shell"), shellPage.getURL());
    await waitFor("the dashboard to settle", () => dashboard.isLoadingMainFrame(), loading => !loading, 20_000);

    // ── No developer tools, no debugging port, nothing listening that is not a fleet ──
    dashboard.openDevTools({ mode: "detach" });
    shellPage.openDevTools({ mode: "detach" });
    await sleep(500);
    check("developer tools cannot be opened on either page", !dashboard.isDevToolsOpened() && !shellPage.isDevToolsOpened() && BrowserWindow.getAllWindows().length === windowsBefore);
    check("no remote-debugging switch on the shell", !app.commandLine.hasSwitch("remote-debugging-port") && !app.commandLine.hasSwitch("remote-debugging-pipe"));
    console.log(`info: listening ports while the shell runs: ${JSON.stringify(listeningPorts())}`);

    // ── Permissions ──
    const permissions = await inDashboard<Record<string, string>>(`Promise.all(["notifications", "geolocation", "camera", "microphone"].map(name =>
      navigator.permissions.query({ name }).then(result => [name, result.state], () => [name, "error"]))).then(Object.fromEntries)`);
    check("the dashboard is granted no notifications, location, camera or microphone", Object.values(permissions).every(state => state === "denied"), permissions);

    await screenshot("02-running-dashboard");
  } else if (PHASE === "refused") {
    await waitFor("the running fleet to be found", () => shell.status().state, state => state === "running", 30_000);
    await waitFor("the dashboard to open", () => shell.status().dashboard, state => state === "open" || state === "failed" || state === "signin-page", 60_000);
    check("the dashboard is open before Stop is pressed", shell.status().dashboard === "open" && shell.dashboardView.getVisible());
    const pid = Number(readFileSync(join(home, "fleet.pid"), "utf-8").trim());
    // The person confirms, and AgEnD's own `fleet stop` refuses (this shell's commands run as a fleet agent's would).
    confirmAnswer = true;
    await press("stop");
    await waitFor("the refused stop to come back", () => shell.status(), status => counts.stops === 1 && status.state === "running" && status.detail !== "", 60_000);
    await sleep(800);
    const shown = await buttons();
    check("a refused Stop leaves the fleet running: same process, still answering", isAlive(pid) && (await healthOf(port)).startupComplete && shell.status().state === "running", { state: shell.status().state });
    check("the dashboard stays open, and starts below the reason's row", shell.status().dashboard === "open" && shell.dashboardView.getVisible() && shell.dashboardView.getBounds().y === BAR_HEIGHT + REASON_HEIGHT, { y: shell.dashboardView.getBounds().y });
    check("the reason is shown above the dashboard, whole, in AgEnD's own words", shown.detailShown && shown.detail.length > 10 && shown.detail === shell.status().detail && shown.detailBottom === BAR_HEIGHT + REASON_HEIGHT && !shown.detailCut,
      { detail: shown.detail, detailBottom: shown.detailBottom, cut: shown.detailCut });
    check("Stop is still offered, and nothing asks to try the dashboard again", shown.stop && !shown.start && !shown.retry, shown);
    await screenshot("02b-stop-refused");
  } else if (PHASE === "narrow") {
    await waitFor("the running fleet to be found", () => shell.status().state, state => state === "running", 30_000);
    await waitFor("the dashboard to fail", () => shell.status().dashboard, state => state === "failed" || state === "open" || state === "signin-page", 60_000);
    check("the dashboard could not be opened, and says why", shell.status().dashboard === "failed" && shell.status().dashboardDetail.includes("HTTP 401") && !shell.dashboardView.getVisible(), shell.status());
    shell.window.setSize(640, 420);           // the window's smallest size
    await sleep(800);
    const narrow = await buttons();
    const box = await inShell<{ width: number; labelText: number; label: { right: number }; retry: { left: number; right: number; shown: boolean }; start: { left: number; right: number }; stop: { left: number; right: number } }>(`(() => {
        const rect = id => document.getElementById(id).getBoundingClientRect();
        return { width: window.innerWidth, labelText: document.getElementById("label").textContent.length, label: { right: rect("label").right },
          retry: { left: rect("retry").left, right: rect("retry").right, shown: !document.getElementById("retry").hidden },
          start: { left: rect("start").left, right: rect("start").right }, stop: { left: rect("stop").left, right: rect("stop").right } };
      })()`);
    // The row is the window's width less its padding; the text in it is as wide as its words and fits whole.
    // The judgement is in layout-checks.ts, where the unit tests try it on recorded measurements.
    const measured = { windowWidth: box.width, labelLength: box.labelText, shown: narrow.detailShown, textLength: narrow.detail.length, rowRoom: narrow.reasonRoom,
      textWidth: narrow.detailWidth, textCut: narrow.detailCut, rowBottom: narrow.detailBottom, expectedBottom: BAR_HEIGHT + REASON_HEIGHT };
    const problems = reasonRowProblems(measured);
    check("at the smallest window, with a long folder name, the reason has a row as wide as the window and is not cut", problems.length === 0, { problems, ...measured });
    check("the page under the bar says the same as the bar: the dashboard is not open", narrow.hint === "The dashboard is not open." && narrow.detail.includes("could not be opened"), { hint: narrow.hint });
    check("the long folder name is what gets cut short: Try again, Start and Stop are whole, inside the window, and nothing lies over anything",
      box.retry.shown && box.label.right <= box.retry.left + 1 && box.retry.right <= box.start.left + 1 && box.start.right <= box.stop.left + 1 && box.stop.right <= box.width
      && box.retry.right - box.retry.left >= 60 && box.stop.right - box.stop.left >= 60, box);
    await screenshot("02c-narrow-reason");
  } else if (PHASE === "browsers") {
    await waitFor("the running fleet to be found", () => shell.status().state, state => state === "running", 30_000);
    await waitFor("the dashboard to open", () => shell.status().dashboard, state => state === "open", 90_000);
    const dataDir = join(app.getPath("userData"), "agent-browsers");
    // S-467: the config files are in AgEnD's own home, `<home>/agent-browsers/<agent>/`; profiles and logs stay in the shell's data.
    const linkDir = join(home, "agent-browsers");
    interface Row { agent: string; state: string; stateText: string; button: string; disabled: boolean; path: string; notes: string[]; copy: boolean }
    const panel = (): Promise<{ open: boolean; mainHidden: boolean; toggle: string; intro: string; empty: string; rows: Row[] }> => inShell(`(() => ({
      open: !document.getElementById("browsers").hidden, mainHidden: document.getElementById("main").hidden, toggle: document.getElementById("browsers-toggle").textContent,
      intro: document.getElementById("browsers-intro").textContent, empty: document.getElementById("browsers-empty").hidden ? "" : document.getElementById("browsers-empty").textContent,
      rows: Array.from(document.querySelectorAll(".browser-row")).map(row => ({ agent: row.dataset.agent, state: row.dataset.state, stateText: row.querySelector(".browser-state").textContent,
        button: row.querySelector(".browser-turn").textContent, disabled: row.querySelector(".browser-turn").disabled,
        path: row.querySelector(".browser-path") ? row.querySelector(".browser-path").textContent : "", notes: Array.from(row.querySelectorAll(".browser-how")).map(p => p.textContent),
        copy: row.querySelector(".browser-copy") !== null })) }))()`);
    const rowOf = async (agent: string): Promise<Row | undefined> => (await panel()).rows.find(row => row.agent === agent);
    const turn = (agent: string): Promise<void> => inShell(`document.querySelector('.browser-row[data-agent="${agent}"] .browser-turn').click()`);
    const stateOf = (agent: string, wanted: string, ms: number): Promise<Row | undefined> => waitFor(`${agent}'s browser to be ${wanted}`, () => rowOf(agent), row => row?.state === wanted, ms);
    /** The processes whose command line names this agent's folder: its browser and that browser's children. */
    /** Each as one text: see command-lines.ts for why whole arguments cannot be compared. */
    const processesOf = (agent: string): string[] => {
      const found: string[] = [];
      for (const entry of readdirSync("/proc")) {
        if (!/^[0-9]+$/.test(entry)) continue;
        try {
          const line = commandLineText(readFileSync(`/proc/${entry}/cmdline`, "utf-8"));
          if (line.includes(`${join(dataDir, agent)}/`)) found.push(line);
        } catch { /* it ended */ }
      }
      return found;
    };
    const gone = (agent: string, ms: number): Promise<number> => waitFor(`${agent}'s browser processes to end`, () => processesOf(agent).length, count => count === 0, ms);
    /** The config file of a browser that is on: its secret is noted for the scans, and never written to the results. */
    const readConfig = (file: string): { endpoint: string; secret: string; mode: number } => {
      const config = JSON.parse(readFileSync(file, "utf-8")) as { browser: { cdpEndpoint: string; cdpHeaders: { Authorization: string } } };
      const secret = config.browser.cdpHeaders.Authorization.replace(/^Bearer /, "");
      browserSecrets.push(secret);
      writeFileSync(join(PRIVATE, "browser-secrets-browsers.json"), JSON.stringify(browserSecrets), { mode: 0o600 });
      return { endpoint: config.browser.cdpEndpoint, secret, mode: statSync(file).mode & 0o777 };
    };
    const capture = async (name: string): Promise<void> => {
      const clean = await nothingSecretOnScreen();
      check(`${name}: no code, token or browser secret is on screen when the picture is taken`, clean);
      if (!clean) return;
      writeFileSync(join(OUT, `${name}.png`), (await shellPage.capturePage()).toPNG());
    };

    // ── The dashboard's page has no way in ──
    // By exact name: the dashboard has globals of its own whose names begin with "Agend", and they are not the shell's.
    const dashboardHas = await within("the dashboard", shell.dashboardView.webContents.executeJavaScript(
      "JSON.stringify([typeof window.agendShell, typeof require, typeof process, typeof module, ['agendShell', 'electron', 'ipcRenderer', 'require', 'process'].filter(name => name in window)])", true) as Promise<string>);
    check("the dashboard's page has no way to turn a browser on: no bridge, no Node, nothing of the shell", dashboardHas === JSON.stringify(["undefined", "undefined", "undefined", "undefined", []]), dashboardHas);

    // ── The panel: one place, every agent off ──
    const closed = await panel();
    check("before it is opened: the bar offers the panel, and the dashboard shows", !closed.open && closed.toggle === "Agent browsers" && shell.dashboardView.getVisible(), closed);
    await press("browsers-toggle");
    const opened = await waitFor("the panel to open", panel, view => view.open && view.rows.length === 2, 10_000);
    check("the panel lists the fleet's agents, each Off with one button, in place of the dashboard",
      opened.mainHidden && opened.toggle === "Back" && !shell.dashboardView.getVisible() && opened.empty === ""
      && JSON.stringify(opened.rows.map(row => [row.agent, row.state, row.stateText, row.button, row.disabled, row.path])) === JSON.stringify([["scratch-one", "off", "Off", "Turn on", false, ""], ["scratch-two", "off", "Off", "Turn on", false, ""]]),
      opened);
    check("nothing of an agent's browser exists before a person turns one on", processesOf("scratch-one").length === 0 && processesOf("scratch-two").length === 0 && !existsSync(dataDir) && !existsSync(linkDir));
    await capture("05-browsers-off");

    // ── The first On asks; "Cancel" leaves everything off ──
    browserConfirmAnswer = false;
    await turn("scratch-one");
    await waitFor("the question before the first On", () => counts.browserConfirms, count => count === 1, 10_000);
    await sleep(800);
    check("Turn on asks first, and without a yes nothing starts", (await rowOf("scratch-one"))?.state === "off" && processesOf("scratch-one").length === 0, await rowOf("scratch-one"));

    // ── With a yes: this agent's browser, and only this agent's ──
    const portsBefore = listeningPorts();
    browserConfirmAnswer = true;
    await turn("scratch-one");
    const on = await stateOf("scratch-one", "on", 60_000);
    const file = on?.path ?? "";
    const first = readConfig(file);
    // What is wrong is named by its condition, never by a value (command-lines.ts, tried in the unit tests on both
    // forms a command line can have).
    const lineProblems = browserCommandLineProblems(processesOf("scratch-one"), { profileDir: join(dataDir, "scratch-one", "profile"), secrets: browserSecrets });
    check("after a yes the agent's browser is on: one process on the pipe with its own profile and its sandbox, and no secret or debugging port in any command line",
      counts.browserConfirms === 2 && lineProblems.length === 0, { confirms: counts.browserConfirms, problems: lineProblems });
    // The browser itself listens on nothing: the one new port is the door's, the one the config file names.
    const newPorts = listeningPorts().filter(port => !portsBefore.includes(port));
    check("turning a browser on opens exactly one port on this computer: the door named in the config file",
      newPorts.length === 1 && first.endpoint.startsWith(`ws://127.0.0.1:${newPorts[0]}/`), { newPorts, door: first.endpoint.replace(/^(ws:\/\/127\.0\.0\.1:[0-9]+)\/.*/, "$1") });
    check("its config file is in AgEnD's home under this agent's name (none beside the profile), its owner's alone, and names a door on this computer with a secret",
      file === join(linkDir, "scratch-one", "playwright-mcp.json") && !existsSync(join(dataDir, "scratch-one", "playwright-mcp.json")) && first.mode === 0o600 && /^ws:\/\/127\.0\.0\.1:[0-9]+\//.test(first.endpoint) && /^[A-Za-z0-9_-]{43}$/.test(first.secret), { file, mode: first.mode.toString(8) });
    check("the row shows the file, how to use it, and that the agent's tool must be restarted after Off and On",
      on?.button === "Turn off" && on.copy && on.notes.length === 2 && on.notes[0]!.includes("--config") && on.notes[1]!.includes("restart the agent's Playwright MCP"), on);
    check("the other agent is untouched", (await rowOf("scratch-two"))?.state === "off" && processesOf("scratch-two").length === 0);
    await capture("05b-browser-on");

    // ── S-425, item 3: from this agent's door, nothing of the dashboard or of the app is in reach ──
    // The dashboard is open and signed in in this very window while the agent's browser is on. With the door's address
    // and its secret in hand, and the whole protocol, three things are looked for: the dashboard's page, its session
    // cookie, and the app's own page.
    // Loopback is not closed to an agent's browser, so it can open the dashboard's ADDRESS like any site. What it must
    // not have is the dashboard's session: at that address it is nobody, and is shown the sign-in page.
    // Nothing here may pass because an answer did not come: a list that was not given is an error, never "empty", and
    // "refused" is the server's 401 with its own reason, never a request that got no answer.
    await press("browsers-toggle");
    await waitFor("the panel to close and the dashboard to show again", panel, view => !view.open && shell.dashboardView.getVisible(), 10_000);
    // The dashboard's own question, asked from a page. Of the server's words only their kind leaves the page: which of
    // its two refusals it was (src/web-auth.ts: no session at all, or a session that it does not honour).
    const AM_I_SIGNED_IN = `(async () => { let status = -1, ok = null, why = "no answer";
      try { const answer = await fetch("/auth/session", { credentials: "same-origin" }); status = answer.status;
        try { const body = await answer.json(); ok = body.ok === true ? true : body.ok === false ? false : null; const said = typeof body.error === "string" ? body.error : "";
          why = said === "" ? "" : said.startsWith("No session") ? "no session" : said.startsWith("Session expired") ? "a session it does not honour" : "another reason"; } catch (error) { why = "an answer that is no JSON"; }
      } catch (error) { why = "no answer"; }
      return JSON.stringify({ at: location.origin + location.pathname, title: document.title, signInField: !!document.getElementById("code"), status, ok, why }); })()`;
    interface Asked { at: string; title: string; signInField: boolean; status: number; ok: boolean | null; why: string }
    const refusedAs = (asked: Asked | null, why: string): boolean => asked !== null && asked.status === 401 && asked.ok === false && asked.why === why;
    // What is looked for is taken from the app itself: this fleet's own session cookie, its name and its value together.
    // The value never leaves this process: only names and counts are kept.
    const ownCookie = (await dashboard.session.cookies.get({ url: origin })).find(cookie => cookie.name.startsWith("agend_session_"));
    const own = JSON.parse(await inDashboard<string>(AM_I_SIGNED_IN)) as Asked;
    const appTitle = await inShell<string>("document.title");
    check("the app's window is open and its dashboard is signed in while the agent's browser is on: it holds this fleet's session cookie, and its own question \"am I signed in\" is answered yes",
      shell.dashboardView.getVisible() && own.at.startsWith(`${origin}/ui`) && own.status === 200 && own.ok === true && ownCookie !== undefined && /^[0-9a-f]{64}$/.test(ownCookie.value) && appTitle !== "" && (await rowOf("scratch-one"))?.state === "on",
      { at: own.at, status: own.status, ok: own.ok, cookie: ownCookie?.name ?? "none", appTitle });
    if (ownCookie === undefined) throw new Error("the dashboard holds no session cookie of this fleet: there is nothing to look for");

    const raw = await RawCdp.open({ cdpEndpoint: first.endpoint, cdpHeaders: { Authorization: `Bearer ${first.secret}` } });
    if (typeof raw === "number") throw new Error(`the agent's door refused its own secret (${raw})`);
    /** A command the door must carry out. One that is refused, or gets no answer, stops the phase: with fixed words, none of the door's. */
    const done = async (method: string, params: Record<string, unknown> = {}, tab?: string): Promise<Record<string, unknown>> => {
      const reply = await raw.send(method, params, tab, 8_000);
      if (reply.error !== undefined || reply.result === undefined) throw new Error(`the agent's door did not carry out ${method}`);
      return reply.result;
    };
    interface Reach { pages: Array<{ id: string; url: string; title: string }>; cookies: Array<{ name: string; value: string }> }
    /** Everything the door gives: every page of the browser behind it, and every cookie it keeps. Two real lists, or an error. */
    const reach = async (): Promise<Reach> => {
      const pages = (await done("Target.getTargets"))["targetInfos"], cookies = (await done("Storage.getCookies"))["cookies"];
      if (!Array.isArray(pages) || !Array.isArray(cookies)) throw new Error("the agent's door did not answer with its pages and its cookies as lists");
      return { pages: (pages as Array<{ targetId?: string; url?: string; title?: string }>).map(page => ({ id: String(page.targetId ?? ""), url: String(page.url ?? ""), title: String(page.title ?? "") })),
        cookies: (cookies as Array<{ name?: string; value?: string }>).map(cookie => ({ name: String(cookie.name ?? ""), value: String(cookie.value ?? "") })) };
    };
    /** How much of what is looked for is among it. The same four questions for the app's real marks and for planted ones. */
    const found = (seen: Reach, marks: { origin: string; appTitle: string; cookieName: string; cookieValue: string }): { pagesAtDashboard: number; pagesOfApp: number; cookiesByName: number; cookiesByValue: number } => ({
      pagesAtDashboard: seen.pages.filter(page => page.url.startsWith(`${marks.origin}/`)).length,
      pagesOfApp: seen.pages.filter(page => page.url.startsWith("agend-shell:") || (marks.appTitle !== "" && page.title === marks.appTitle)).length,
      cookiesByName: seen.cookies.filter(cookie => cookie.name === marks.cookieName).length,
      cookiesByValue: seen.cookies.filter(cookie => cookie.value === marks.cookieValue).length,
    });
    const real = { origin, appTitle, cookieName: ownCookie.name, cookieValue: ownCookie.value };
    const nothing = JSON.stringify({ pagesAtDashboard: 0, pagesOfApp: 0, cookiesByName: 0, cookiesByValue: 0 });
    const before = await reach();
    check("from the agent's door, with the whole protocol: no page of the dashboard, no page of the app, and no cookie with the session's name or value. The door does answer, and shows the browser's own page",
      before.pages.length >= 1 && JSON.stringify(found(before, real)) === nothing, { pages: before.pages.length, cookies: before.cookies.length, found: found(before, real) });

    // The dashboard's address, opened from the agent's browser: it opens, as any site on this computer does, and is
    // answered as a stranger.
    const ask = async (tab: string, expression: string): Promise<string | null> => {
      const read = await raw.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, tab, 8_000);
      const value = (read.result?.["result"] as { value?: unknown } | undefined)?.value;
      return read.error === undefined && read.result?.["exceptionDetails"] === undefined && typeof value === "string" ? value : null;
    };
    const asked = async (tab: string): Promise<Asked | null> => { const said = await ask(tab, AM_I_SIGNED_IN); try { return said === null ? null : JSON.parse(said) as Asked; } catch { return null; } };
    const tabId = String((await done("Target.createTarget", { url: `${origin}/ui` }))["targetId"] ?? "");
    const tab = String((await done("Target.attachToTarget", { targetId: tabId, flatten: true }))["sessionId"] ?? "");
    if (tabId === "" || tab === "") throw new Error("the agent's door made no tab to look from");
    const stranger = await waitFor("the agent's browser to settle on a page at the dashboard's address", () => asked(tab), seen => seen !== null && seen.at.startsWith(`${origin}/`) && seen.status !== -1, 20_000).catch(() => null);
    check("the dashboard's address opens in the agent's browser like any site, and there it is nobody: the question \"am I signed in\" is answered 401, for having no session",
      stranger !== null && stranger.at.startsWith(`${origin}/`) && refusedAs(stranger, "no session"), stranger === null ? "no answer from the page" : { at: stranger.at, status: stranger.status, ok: stranger.ok, why: stranger.why });
    // AgEnD answers a stranger with the sign-in page at the very address that was asked for; it does not send them to another.
    check("what it is shown there is the sign-in page, with its field for a code, and not the dashboard", stranger !== null && stranger.signInField && stranger.title !== "" && stranger.title !== appTitle, { at: stranger?.at, title: stranger?.title });
    const after = await reach();
    check("having been there, the agent's browser still has no cookie with the session's name or value; and the same look now finds the page that was opened, so it can find one",
      found(after, real).cookiesByName === 0 && found(after, real).cookiesByValue === 0 && found(after, real).pagesAtDashboard === 1 && after.pages.some(page => page.id === tabId), { found: found(after, real), cookies: after.cookies.length });

    // The control: something is put there on purpose, and the same look has to find it. A made-up value under the
    // session cookie's own name, in the form a real one has, so that the server looks it up; and the app's title on
    // the page that is open. The value is made here and is nobody's session.
    const planted = randomBytes(32).toString("hex");
    await done("Storage.setCookies", { cookies: [{ name: ownCookie.name, value: planted, domain: "127.0.0.1", path: "/" }] });
    const retitled = await ask(tab, `(document.title = ${JSON.stringify(appTitle)})`);
    const control = found(await reach(), { origin, appTitle, cookieName: ownCookie.name, cookieValue: planted });
    check("the look can fail: a cookie put there under the session's name and a page given the app's title are both found by it",
      retitled === appTitle && control.cookiesByName === 1 && control.cookiesByValue === 1 && control.pagesOfApp === 1 && control.pagesAtDashboard === 1, { control, retitled: retitled === appTitle });
    // The made-up cookie did reach the server (its answer changes from "no session" to "a session it does not honour"),
    // and signs nobody in. A cookie that was set but never sent would leave the first answer, and fail here.
    const withPlanted = await asked(tab);
    check("a made-up cookie under the session's name is sent with the question, and signs nobody in: 401, for a session the server does not honour", refusedAs(withPlanted, "a session it does not honour"),
      withPlanted === null ? "no answer from the page" : { status: withPlanted.status, ok: withPlanted.ok, why: withPlanted.why });
    await done("Storage.clearCookies");
    const closed425 = await done("Target.closeTarget", { targetId: tabId });

    // The app's own page has an address of the app's own. The door refuses to open it, in its own words: an answer
    // that did not come, or a tab that was made, is not that.
    const appPage = await raw.send("Target.createTarget", { url: SHELL_PAGE }, undefined, 8_000);
    const appTabId = String(appPage.result?.["targetId"] ?? "");
    check("the app's own page cannot be opened from the agent's browser: the door refuses its address in words, and makes no tab",
      appPage.error !== undefined && appPage.error.message.includes("Refused by AgEnD") && appTabId === "", { answer: appPage.error === undefined ? "a tab was made" : appPage.error.message.includes("Refused by AgEnD") ? "refused by the door" : "another answer" });
    if (appTabId !== "") await raw.send("Target.closeTarget", { targetId: appTabId });
    const atTheEnd = await reach();
    check("afterwards the agent's browser holds nothing of it: no cookie at all, the tab that was opened is gone, and the pages it had before are all still there",
      closed425["success"] === true && atTheEnd.cookies.length === 0 && !atTheEnd.pages.some(page => page.id === tabId) && JSON.stringify(found(atTheEnd, real)) === nothing
      && atTheEnd.pages.length >= 1 && before.pages.every(page => atTheEnd.pages.some(still => still.id === page.id)), { pages: atTheEnd.pages.length, pagesBefore: before.pages.length, cookies: atTheEnd.cookies.length, closed: closed425["success"] === true });
    await raw.close();
    const stillSignedIn = JSON.parse(await inDashboard<string>(AM_I_SIGNED_IN)) as Asked;
    check("and the dashboard in the app's window is signed in as before", stillSignedIn.status === 200 && stillSignedIn.ok === true, { status: stillSignedIn.status, ok: stillSignedIn.ok });
    await press("browsers-toggle");
    await waitFor("the panel to open again", panel, view => view.open && view.rows.length === 2, 10_000);
    // ── The same at the window's smallest size ──
    shell.window.setSize(640, 420);
    await sleep(800);
    const small = await inShell<{ width: number; overflow: boolean; buttons: Array<{ left: number; right: number }>; path: { right: number; lines: number } }>(`(() => {
      const area = document.getElementById("browsers"), path = document.querySelector(".browser-path");
      return { width: window.innerWidth, overflow: area.scrollWidth > area.clientWidth + 1 || document.documentElement.scrollWidth > window.innerWidth + 1,
        buttons: Array.from(document.querySelectorAll("#bar button:not([hidden]), .browser-turn, .browser-copy")).map(node => { const box = node.getBoundingClientRect(); return { left: box.left, right: box.right }; }),
        path: { right: path.getBoundingClientRect().right, lines: Math.round(path.getBoundingClientRect().height / parseFloat(getComputedStyle(path).lineHeight || "16")) } };
    })()`);
    check("at the smallest window every button of the panel and the bar is whole and inside, and the long path wraps instead of pushing them out",
      small.width <= 640 && !small.overflow && small.buttons.length >= 5 && small.buttons.every(box => box.left >= 0 && box.right <= small.width) && small.path.right <= small.width, small);
    // S-467: a long given name is cut short by the row; the agent's own name beside it is whole, inside the row, and
    // before the row's button. It is what says which agent this is.
    const named = await inShell<{ given: { cut: boolean; text: string }; own: { text: string; whole: boolean; left: number; right: number } | null; button: number; width: number; plain: number }>(`(() => {
      const row = document.querySelector('.browser-row[data-agent="scratch-two"]'), given = row.querySelector(".browser-agent"), own = row.querySelector(".browser-own-name");
      const box = own ? own.getBoundingClientRect() : null;
      return { given: { cut: given.scrollWidth > given.clientWidth, text: given.textContent },
        own: own ? { text: own.textContent, whole: own.scrollWidth <= own.clientWidth && box.width > 0, left: box.left, right: box.right } : null,
        button: row.querySelector(".browser-turn").getBoundingClientRect().left, width: window.innerWidth,
        plain: document.querySelectorAll('.browser-row[data-agent="scratch-one"] .browser-own-name').length };
    })()`);
    check("at the smallest window a long given name is cut short, and the agent's own name beside it is whole and inside the row; an agent with no given name shows only its own",
      named.given.cut && named.given.text === LONG_GIVEN_NAME && named.own !== null && named.own.text === "(scratch-two)" && named.own.whole && named.own.left >= 0 && named.own.right <= named.button && named.plain === 0, named);
    await capture("05c-browsers-narrow");
    shell.window.setSize(1280, 860);
    await sleep(600);
    await inShell(`document.querySelector('.browser-row[data-agent="scratch-one"] .browser-copy').click()`);
    check("Copy path puts the file's path, and nothing else, on the clipboard", await waitFor("the clipboard", () => clipboard.readText(), text => text === file, 5_000) === file);

    // ── Off, and On again without a second question, with a new secret ──
    await turn("scratch-one");
    await stateOf("scratch-one", "off", 30_000);
    await gone("scratch-one", 20_000);
    check("Off: the browser's processes are gone and its config file is deleted, the profile stays", processesOf("scratch-one").length === 0 && !existsSync(file) && existsSync(join(dataDir, "scratch-one", "profile")));
    await turn("scratch-one");
    const again = await stateOf("scratch-one", "on", 60_000);
    const second = readConfig(again?.path ?? "");
    check("On again asks no second time in this run, and the file's secret is a new one", counts.browserConfirms === 2 && second.secret !== first.secret && processesOf("scratch-one").length > 0);

    // ── A second agent's browser; Off for one leaves the other running ──
    await turn("scratch-two");
    const other = await stateOf("scratch-two", "on", 60_000);
    const otherConfig = readConfig(other?.path ?? "");
    check("the second agent is asked about by itself, and gets a browser, a door and a secret of its own",
      counts.browserConfirms === 3 && otherConfig.secret !== second.secret && otherConfig.endpoint !== second.endpoint && browserCommandLineProblems(processesOf("scratch-two"), { profileDir: join(dataDir, "scratch-two", "profile"), secrets: browserSecrets }).length === 0);
    await turn("scratch-one");
    await stateOf("scratch-one", "off", 30_000);
    await gone("scratch-one", 20_000);
    check("Off for one agent leaves the other agent's browser running, with its file",
      processesOf("scratch-one").length === 0 && processesOf("scratch-two").length > 0 && existsSync(other?.path ?? "x") && (await rowOf("scratch-two"))?.state === "on");

    // ── The agent leaves the fleet: its browser goes off by itself ──
    scratchAgents = ["scratch-one"];
    await gone("scratch-two", 30_000);
    const left = await waitFor("the list without the agent", panel, view => view.rows.length === 1, 15_000);
    check("when an agent is gone from the fleet, its browser is turned off and it is no longer listed", processesOf("scratch-two").length === 0 && left.rows[0]!.agent === "scratch-one" && !existsSync(other?.path ?? "x"));
    scratchAgents = ["scratch-one", "scratch-two"];
    await sleep(3_000);

    // ── "Cannot confirm": one unclear look takes no browser away; three do, and nothing can be turned on meanwhile ──
    await turn("scratch-one");
    const third = await stateOf("scratch-one", "on", 60_000);
    readConfig(third?.path ?? "");
    pretendUnproven = true;
    await waitFor("the shell to say Cannot confirm", () => shell.status().state, state => state === "unclear", 30_000);
    // The page hears of it a moment later; it is not waited for long, or the doubt would no longer be a short one.
    const doubt = await waitFor("the page to hear of it", panel, view => view.empty !== "", 1_500).catch(() => panel());
    pretendUnproven = false;
    await waitFor("the fleet to be confirmed again", () => shell.status().state, state => state === "running", 30_000);
    await sleep(2_500);
    check("a short \"Cannot confirm\" leaves the browser on; meanwhile it could be turned off and none could be turned on",
      processesOf("scratch-one").length > 0 && (await rowOf("scratch-one"))?.state === "on" && doubt.empty === "This fleet cannot be confirmed right now, so no browser can be turned on."
      && JSON.stringify(doubt.rows.map(row => [row.agent, row.button, row.disabled])) === JSON.stringify([["scratch-one", "Turn off", false]]), doubt);
    pretendUnproven = true;
    await waitFor("the shell to say Cannot confirm again", () => shell.status().state, state => state === "unclear", 30_000);
    await gone("scratch-one", 40_000);
    const unproven = await waitFor("the panel to empty", panel, view => view.rows.length === 0, 15_000);
    check("a \"Cannot confirm\" that lasts turns the agents' browsers off, and the agents are not listed",
      shell.status().state === "unclear" && processesOf("scratch-one").length === 0 && unproven.empty === "This fleet cannot be confirmed right now, so no browser can be turned on.", { state: shell.status().state, empty: unproven.empty });
    pretendUnproven = false;
    await waitFor("the fleet to be proven again", () => shell.status().state, state => state === "running", 30_000);
    const back = await waitFor("the list to come back", panel, view => view.rows.length === 2, 15_000);
    check("when the fleet is proven again, the agents are listed again and every browser is still off", back.rows.every(row => row.state === "off") && processesOf("scratch-one").length === 0 && processesOf("scratch-two").length === 0, back.rows.map(row => [row.agent, row.state]));

    // ── Back to the dashboard; and one browser left on, for the shell to close when it quits ──
    await turn("scratch-one");
    const last = await stateOf("scratch-one", "on", 60_000);
    readConfig(last?.path ?? "");
    await press("browsers-toggle");
    await waitFor("the dashboard to open again", () => shell.status().dashboard, state => state === "open", 90_000);
    const closedAgain = await waitFor("the panel to close", panel, view => !view.open, 10_000);
    check("Back returns to the dashboard, with the browser still on", closedAgain.toggle === "Agent browsers" && shell.dashboardView.getVisible() && processesOf("scratch-one").length > 0);
    check("the question before the first On was put three times in all: once refused and once for each agent", counts.agentLists > 0 && counts.browserConfirms === 3, counts);
    // The question names the agent with its own name whole; a long given name is cut before it, never the own name.
    check("the On question names each agent by its own name, whole, also beside a long given name", JSON.stringify(browserQuestions) === JSON.stringify(["scratch-one", "scratch-one", `${LONG_GIVEN_NAME.slice(0, 40)}… (scratch-two)`]), browserQuestions);
    // That browser is left on: the runner checks that nothing of it is left once the shell has quit.
  } else if (PHASE === "second") {
    await waitFor("the running fleet to be found", () => shell.status().state, state => state === "running", 30_000);
    check("a fleet that was left running is found running, with no Start", counts.starts === 0, { counts, seen });
    // The runner listed the listening ports while no shell was running. The shell must add none: it listens on nothing.
    const baseline: number[] = JSON.parse(env("E2E_BASELINE_PORTS")) as number[];
    const listening = listeningPorts();
    check("the shell listens on no port: every listening port was there before it started", baseline.includes(port) && listening.includes(port) && listening.every(open => baseline.includes(open)), { listening, baseline });
    await waitFor("the dashboard to open", () => shell.status().dashboard, state => state === "open" || state === "failed" || state === "signin-page", 60_000);
    check("the dashboard opened again", shell.status().dashboard === "open" && shell.dashboardView.getVisible(), shell.status());
    check("it was still signed in: no new code was asked for", codes.length === 0, codes.length);
    const who = await inDashboard<number>(`fetch("/auth/session").then(r => r.status)`);
    check("the dashboard's own session check says signed in", who === 200, who);
    const pid = Number(readFileSync(join(home, "fleet.pid"), "utf-8").trim());

    // ── Stop, declined: nothing happens ──
    confirmAnswer = false;
    await press("stop");
    await sleep(2500);
    check("Stop asks first; declined, nothing is stopped", counts.confirms === 1 && counts.stops === 0 && shell.status().state === "running" && isAlive(pid), { counts, state: shell.status().state });

    // ── Stop, confirmed: this fleet stops, the other one does not ──
    confirmAnswer = true;
    await press("stop");
    await waitFor("the fleet to be stopped", () => shell.status().state, state => state === "stopped" || state === "failed", 90_000);
    check("Stop went through stopping to stopped", seen.includes("stopping") && shell.status().state === "stopped" && counts.stops === 1, { seen, counts, detail: shell.status().detail });
    check("this fleet's process is gone and its port is silent", !isAlive(pid) && !(await healthOf(port)).answering);
    const other = await healthOf(OTHER_PORT);
    check("the other fleet in the container is untouched: same process, still answering", isAlive(OTHER_PID) && other.answering && other.startupComplete, { alive: isAlive(OTHER_PID), other });
    await sleep(500);
    const after = await buttons();
    check("stopped: Start offered again, Stop not, dashboard hidden and emptied", after.state === "stopped" && after.start && !after.stop && !shell.dashboardView.getVisible() && dashboard.getURL() === "about:blank",
      { after, url: dashboard.getURL() === "about:blank" ? "about:blank" : "other" });
    await screenshot("03-stopped-after-stop");
  } else {
    throw new Error(`unknown phase ${PHASE}`);
  }

  writeFileSync(join(OUT, `result-${PHASE}.json`), JSON.stringify({ phase: PHASE, ok: checks.every(entry => entry.ok), checks, seen, counts, codesIssued: codes.length }, null, 2));
  // The end of each phase is what a person does: close the window. The shell quits by itself; the runner then looks at the fleet.
  shell.window.close();
}

const giveUp = (reason: string): void => {
  // Only texts written in this file: the harness never puts a code or a token in one.
  writeFileSync(join(OUT, `result-${PHASE}.json`), JSON.stringify({ phase: PHASE, ok: false, checks, error: reason }, null, 2));
  console.error(`harness failed: ${reason}`);
  app.exit(1);
};
app.disableHardwareAcceleration();          // Xvfb has no GPU
registerShellScheme();
// A phase that has not finished in four minutes never will: say how far it got, and leave.
// The browsers phase starts a browser five times and waits out "Cannot confirm" twice: it gets longer.
const PHASE_LIMIT_S = PHASE === "browsers" ? 420 : 240;
setTimeout(() => giveUp(`the phase did not finish in ${PHASE_LIMIT_S} s`), PHASE_LIMIT_S * 1000).unref();
void app.whenReady().then(main).catch(err => giveUp(String((err as Error).message)));
