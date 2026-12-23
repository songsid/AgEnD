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
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { app, BrowserWindow, session, webContents } from "electron";
import { BAR_HEIGHT, REASON_HEIGHT, SHELL_PAGE, dashboardPartition, registerShellScheme, startShell, type RunningShell } from "../../src/app.js";
import { loadShellConfig } from "../../src/config.js";
import { RuntimeError, type DaemonRuntime } from "../../src/daemon-runtime.js";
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
  const config = loadShellConfig({ env: process.env, homedir: homedir(), readFile: path => readFileSync(path, "utf-8") });
  const home = config.runtime.agendHome;

  const codes: string[] = [];
  const counts = { starts: 0, stops: 0, confirms: 0 };
  const external: string[] = [];
  let confirmAnswer = false;
  // The narrow phase stands in a long folder name, and a fleet that refuses the sign-in, so that the bar has to show
  // a reason and "Try again" next to the longest label it will meet.
  const LONG_LABEL = `/home/someone-with-a-long-name/Documents/projects/${"a-rather-long-folder-name/".repeat(4)}fleet`;
  const wrapRuntime = (inner: DaemonRuntime): DaemonRuntime => ({
    kind: inner.kind, label: PHASE === "narrow" ? LONG_LABEL : inner.label, origin: inner.origin, startLogPath: inner.startLogPath,
    probe: () => inner.probe(),
    start: () => { counts.starts += 1; return inner.start(); },
    stop: generation => { counts.stops += 1; return inner.stop(generation); },
    issueSigninCode: async () => {
      if (PHASE === "narrow") throw new RuntimeError("The fleet refused the sign-in request (HTTP 401)");
      const code = await inner.issueSigninCode();
      codes.push(code.reveal());
      writeFileSync(join(PRIVATE, `codes-${PHASE}.json`), JSON.stringify(codes), { mode: 0o600 });
      return code;
    },
  });

  const shell: RunningShell = await startShell(app, {
    config,
    logDir: join(app.getPath("userData"), "logs"),
    locale: "en-US",
    wrapRuntime,
    openExternal: url => { external.push(url); },
    confirmStop: async () => { counts.confirms += 1; return confirmAnswer; },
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
    const secrets = [...codes, ...codes.map(code => code.replace("-", "")), ...(token ? [token] : [])];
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
    check(`${name}: no code or token is on screen when the screenshot is taken`, await nothingSecretOnScreen());
    await sleep(400);
    await run("import", ["-display", DISPLAY, "-window", "root", join(OUT, `${name}.png`)]);
  };

  // ── Both phases: the shell's own page is isolated ──
  check("shell page is the app's own page", shellPage.getURL() === SHELL_PAGE, shellPage.getURL());
  check("shell page has no Node and only the five bridge calls", JSON.stringify(await inShell(`[typeof require, typeof process, typeof module, Object.keys(window.agendShell).sort().join(",")]`))
    === JSON.stringify(["undefined", "undefined", "undefined", "get,onStatus,retryDashboard,start,stop"]));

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
setTimeout(() => giveUp("the phase did not finish in 240 s"), 240_000).unref();
void app.whenReady().then(main).catch(err => giveUp(String((err as Error).message)));
