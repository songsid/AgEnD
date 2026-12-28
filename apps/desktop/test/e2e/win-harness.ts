/**
 * The app's test main for a real Windows (the GitHub Windows job), and for nothing else: it drives a scratch fleet
 * that the runner (windows-run.mjs) set up in one folder. Three phases, each one run of this file (`E2E_PHASE`):
 *
 *   start   the app opens on a stopped fleet; Start; the dashboard opens signed in; the window is closed with the
 *           fleet running
 *   kill    a new app turns an agent's browser on and then waits to be ended hard by the runner, which looks
 *           whether the browser ends with it
 *   reopen  a new app finds that fleet by its proof of identity, opens the dashboard without a new sign-in code;
 *           Stop; the fleet is down
 *
 * Pictures are of the app's own pages (`capturePage`), never of the desktop. Before each one, every page's address,
 * text and form fields are searched for the web token and every sign-in code.
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { app, webContents } from "electron";
import { SHELL_PAGE, registerShellScheme, startShell, type RunningShell } from "../../src/app.js";
import { loadShellConfig } from "../../src/config.js";
import { useConfiguredDataDir } from "../../src/data-dir.cjs";
import type { DaemonRuntime } from "../../src/daemon-runtime.js";

const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
};
const PHASE = env("E2E_PHASE");
const OUT = env("E2E_OUT");
const PRIVATE = env("E2E_PRIVATE");
const SCRATCH = env("E2E_SCRATCH");
/** AgEnD's default port: a real fleet's. This file refuses to drive anything on it. */
const LIVE_PORT_FORBIDDEN = 19280;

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
    await sleep(250);
  }
}
const within = <T>(what: string | (() => string), work: Promise<T>, ms = 15_000): Promise<T> =>
  Promise.race([work, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${typeof what === "function" ? what() : what} did not answer in ${ms} ms`)), ms))]);
/**
 * Which page it was, for the error of a page that did not answer: whether it was still loading at that moment, and
 * its address without query and fragment (a sign-in code would stand there). Asked only when the time has run out.
 * No longer time and no second try go with this: a page that does not answer is to be seen, not hidden.
 */
const pageSeen = (contents: { getURL(): string; isLoading(): boolean }) => (): string => {
  let at = "an address that cannot be read", loading = "loading or not: not known";
  try { const url = new URL(contents.getURL()); at = `${url.origin}${url.pathname}`; } catch { /* as said */ }
  try { loading = contents.isLoading() ? "still loading" : "not loading"; } catch { /* the page is gone */ }
  return `a page (${loading}, at ${at})`;
};

/**
 * What is known at the moment something goes wrong, written to files: this machine is seen only through them. The
 * state the app showed, what its bar said, the last look at the fleet, where the dashboard was, and pictures of the
 * app's pages. Nothing here holds the token or a code: the pictures are taken only when no page shows one.
 */
let failureNotes: (() => Promise<void>) | null = null;

async function main(): Promise<void> {
  const config = loadShellConfig({ env: process.env, homedir: homedir(), readFile: path => readFileSync(path, "utf-8"), isFile: path => existsSync(path) && statSync(path).isFile() });
  const home = config.runtime.agendHome;
  const codes: string[] = [];
  const counts = { starts: 0, stops: 0, confirms: 0, looks: 0 };
  /** The secrets of the agent browsers' doors this run turned on. */
  const browserSecrets: string[] = [];
  /** The random paths of those doors: the other half of what opens one. */
  const doorPaths: string[] = [];
  /** The values of the dashboard's session cookie that this run saw: a secret like the others, read from the app's own jar. */
  const sessions: string[] = [];
  /**
   * This phase's own record of every secret it made or saw, for the runner's search of what is kept. Written now,
   * empty, and again at once whenever one is learnt: a phase that ran has a record even when it is ended hard, and
   * no phase writes over another's.
   */
  /** Whether the dashboard's cookie jar answered at the last look into it. A look that failed is not "no session". */
  let jarAsked = false;
  /**
   * Set for good when, with the dashboard signed in, a look into the jar failed or gave no session. A picture may
   * have been wanted at that moment, and what a picture shows cannot be searched for afterwards: a later look that
   * succeeds does not make that moment known. The record then says the jar was not asked, to the end of the phase.
   */
  let missedWhileSignedIn = false;
  /** How often a browser was seen to be on. Each time must leave a secret and a path below, or the record is not whole. */
  let seenOn = 0;
  const record = (): void => writeFileSync(join(PRIVATE, `secrets-${PHASE}.json`), JSON.stringify({ phase: PHASE, codes, doors: browserSecrets, paths: doorPaths, sessions, jarAsked: jarAsked && !missedWhileSignedIn, seenOn }), { mode: 0o600 });
  record();
  const wrapRuntime = (inner: DaemonRuntime): DaemonRuntime => ({
    kind: inner.kind, tellsLeftovers: inner.tellsLeftovers, label: inner.label, origin: inner.origin, startLogPath: inner.startLogPath,
    probe: () => { counts.looks += 1; return inner.probe(); },
    start: stillWanted => { counts.starts += 1; return inner.start(stillWanted); },
    stop: (generation, stillWanted) => { counts.stops += 1; return inner.stop(generation, stillWanted); },
    // The scratch fleet has no agents. One made-up name stands in, so that the panel has a row to turn on.
    agents: () => (process.env.E2E_AGENT_BROWSER === "1" ? ["scratch-one"] : inner.agents()),
    issueSigninCode: async () => {
      const code = await inner.issueSigninCode();
      codes.push(code.reveal());
      record();
      return code;
    },
  });
  const shell: RunningShell = await startShell(app, {
    config, logDir: join(app.getPath("userData"), "logs"), dataDir: app.getPath("userData"), locale: "en-US", wrapRuntime,
    openExternal: () => { /* nothing leaves the app in this test */ },
    confirmStop: async () => { counts.confirms += 1; return true; },
    confirmBrowserOn: async () => process.env.E2E_AGENT_BROWSER === "1",
  });
  const origin = shell.runtime.origin;
  // Before anything is pressed: a scratch fleet in the runner's own folder, never a default one.
  if (Number(new URL(origin).port) === LIVE_PORT_FORBIDDEN || !home.toLowerCase().startsWith(SCRATCH.toLowerCase())) throw new Error("this file only drives a scratch fleet");

  const shellPage = shell.window.webContents, dashboard = shell.dashboardView.webContents;
  const inShell = <T>(js: string): Promise<T> => within("the app's page", shellPage.executeJavaScript(js, true) as Promise<T>);
  const bar = (): Promise<{ state: string; start: boolean; stop: boolean; detail: string }> => inShell(`(() => ({ state: document.getElementById("state").dataset.state,
    start: !document.getElementById("start").disabled, stop: !document.getElementById("stop").disabled, detail: document.getElementById("detail").textContent }))()`);
  const press = (id: string): Promise<void> => inShell(`document.getElementById(${JSON.stringify(id)}).click()`);
  /** Whatever session the dashboard holds right now goes into this phase's record. Asked before every look at the screen, and at the phase's end. */
  const noteSession = async (): Promise<void> => {
    let now = 0;
    try {
      for (const cookie of await dashboard.session.cookies.get({ url: origin })) if (cookie.name.startsWith("agend_session_") && cookie.value !== "") { now += 1; if (!sessions.includes(cookie.value)) sessions.push(cookie.value); }
      jarAsked = true;
    } catch { jarAsked = false; }
    // Before the sign-in an empty jar is what is expected, and stops nothing.
    if (shell.status().dashboard === "open" && (!jarAsked || now === 0)) missedWhileSignedIn = true;
    record();
  };
  const nothingSecretOnScreen = async (): Promise<boolean> => {
    await noteSession();
    // The look for the session's value needs that value, read just now. A jar that did not answer, or a signed-in
    // dashboard whose session was not read at this look or at an earlier one, means the screen cannot be shown to be
    // clean: no picture, also none of a failure.
    if (!jarAsked || missedWhileSignedIn) return false;
    const token = existsSync(join(home, "web.token")) ? readFileSync(join(home, "web.token"), "utf-8").trim() : "";
    const secrets = [...codes, ...codes.map(code => code.replace("-", "")), ...(token ? [token] : []), ...browserSecrets, ...doorPaths, ...sessions];
    for (const contents of webContents.getAllWebContents()) {
      if (contents.getURL() === "") continue;
      const shown = await within(pageSeen(contents), contents.executeJavaScript(`JSON.stringify([location.href, document.title, document.documentElement ? document.documentElement.innerText : "",
        ...Array.from(document.querySelectorAll("input,textarea")).map(el => el.value)])`, true) as Promise<string>);
      if (secrets.some(secret => shown.includes(secret) || contents.getURL().includes(secret))) return false;
    }
    return true;
  };
  const capture = async (name: string): Promise<void> => {
    const clean = await nothingSecretOnScreen();
    check(`${name}: no token or sign-in code is on any page, so the picture is taken`, clean);
    // A page that shows a secret is not pictured at all: the check above has failed, and that is all that is kept.
    if (!clean) return;
    writeFileSync(join(OUT, `${name}-app.png`), (await shellPage.capturePage()).toPNG());
    if (shell.dashboardView.getVisible()) writeFileSync(join(OUT, `${name}-dashboard.png`), (await dashboard.capturePage()).toPNG());
  };

  shellPage.on("console-message", (_event, level, message) => { if (level >= 2) console.log(`[app page] ${String(message).slice(0, 300)}`); });
  const seen: string[] = [shell.status().state];
  shell.controller.subscribe(snapshot => { seen.push(snapshot.detail ? `${snapshot.state} (${snapshot.detail})` : snapshot.state); });
  failureNotes = async () => {
    const notes: Record<string, unknown> = { phase: PHASE, platform: process.platform, statesSeen: seen.slice(-30), status: shell.status(), counts, codesIssued: codes.length };
    try { notes["bar"] = await bar(); } catch (err) { notes["bar"] = `not readable: ${(err as Error).message}`; }
    // The look, without the lock's own random value: nobody needs that in a kept file.
    try {
      const look = await shell.runtime.probe();
      notes["lastLook"] = { answering: look.answering, startupComplete: look.startupComplete, listenerIsFleet: look.listenerIsFleet, fleet: look.fleet.kind,
        ...(look.fleet.kind === "unknown" ? { reason: look.fleet.reason } : {}), ...(look.fleet.kind === "verified" ? { pidFile: look.fleet.pidFile } : {}) };
    } catch (err) { notes["lastLook"] = `failed: ${(err as Error).message}`; }
    try { const at = new URL(dashboard.getURL() || "about:blank"); notes["dashboardAt"] = `${at.origin}${at.pathname}`; notes["dashboardVisible"] = shell.dashboardView.getVisible(); } catch { /* no address */ }
    notes["filesInAgendHome"] = existsSync(home) ? readdirSync(home).slice(0, 60) : "the folder does not exist";
    writeFileSync(join(OUT, `failure-${PHASE}.json`), JSON.stringify(notes, null, 2));
    try {
      if (await nothingSecretOnScreen()) {
        writeFileSync(join(OUT, `failure-${PHASE}-app.png`), (await shellPage.capturePage()).toPNG());
        writeFileSync(join(OUT, `failure-${PHASE}-dashboard.png`), (await dashboard.capturePage()).toPNG());
      }
    } catch { /* a page that cannot be pictured */ }
  };

  check("the app's page is its own page, with no Node in it", shellPage.getURL() === SHELL_PAGE && await inShell<string>("typeof require + typeof process") === "undefinedundefined", shellPage.getURL());
  check("this system does not read other programs' command lines, and the app knows it", shell.runtime.tellsLeftovers === (process.platform === "linux"), { platform: process.platform, tellsLeftovers: shell.runtime.tellsLeftovers });

  try {
  interface SetupPage { open: boolean; title: string; intro: string; options: Array<{ where: string; name: string; text: string; button: string }>; note: string; steps: number; pc: Array<[string, string]>; toggleHidden: boolean }
  const setupPage = (): Promise<SetupPage> => inShell(`(() => ({ open: !document.getElementById("setup").hidden, title: document.getElementById("setup-title").textContent, intro: document.getElementById("setup-intro").textContent,
    options: Array.from(document.querySelectorAll(".setup-option")).map(card => ({ where: card.dataset.where, name: card.querySelector(".setup-name").textContent, text: card.querySelector(".setup-text").textContent, button: card.querySelector(".setup-use").textContent })),
    note: document.getElementById("setup-wsl-note").hidden ? "" : document.getElementById("setup-wsl-note").textContent, steps: document.querySelectorAll("#setup-wsl-steps li").length,
    pc: Array.from(document.querySelectorAll("#setup-pc dt")).map(dt => [dt.textContent, dt.nextElementSibling.textContent]), toggleHidden: document.getElementById("setup-toggle").hidden }))()`);

  const browserRow = (): Promise<{ state: string; button: string; path: string; detail: string } | null> => inShell(`(() => { const row = document.querySelector('.browser-row[data-agent="scratch-one"]'); if (!row) return null;
    return { state: row.dataset.state, button: row.querySelector(".browser-turn").textContent, path: row.querySelector(".browser-path") ? row.querySelector(".browser-path").textContent : "",
      detail: row.querySelector(".browser-detail") ? row.querySelector(".browser-detail").textContent : "" }; })()`);
  /** The door of a browser that is on, without its path; its secret is noted where the runner looks for secrets. */
  const noteDoor = (configFile: string): string => {
    const config = JSON.parse(readFileSync(configFile, "utf-8")) as { browser: { cdpEndpoint: string; cdpHeaders?: { Authorization?: string } } };
    const doorSecret = String(config.browser.cdpHeaders?.Authorization ?? "").replace(/^Bearer /, "");
    const doorPath = /^ws:\/\/127\.0\.0\.1:[0-9]+\/([0-9a-f]{32})$/.exec(config.browser.cdpEndpoint)?.[1] ?? "";
    // This is called when a browser was seen to be on. Whatever of its door can be read is noted; what cannot leaves
    // the record short of `seenOn`, and the runner then takes the secrets for not known.
    seenOn += 1;
    if (doorSecret !== "") browserSecrets.push(doorSecret);
    if (doorPath !== "") doorPaths.push(doorPath);
    record();
    return config.browser.cdpEndpoint.replace(/^(ws:\/\/127\.0\.0\.1:[0-9]+)\/.*/, "$1");
  };

  if (PHASE === "start") {
    // ── The first page: nothing is started or looked at before the person chooses ──
    const first = await waitFor("the first page with what was found on this PC", setupPage, page => page.open && page.pc.length === 6 && page.pc[0]![1] !== "", 60_000);
    check("the app opens on the first page: the question, both choices with their words, and what was found on this PC",
      first.title === "Where should AgEnD run on this PC?" && first.options.length === 2 && first.options[0]!.button === "Use Windows" && first.options[1]!.button === "Use WSL"
      && first.options[0]!.text.includes("without WSL") && first.options[1]!.text.includes("WSL 2") && first.toggleHidden, { title: first.title, options: first.options.map(option => option.button) });
    check("\"This PC\" names the system, WSL, Chrome, AgEnD, Codex and Claude, each with what was found", JSON.stringify(first.pc.map(line => line[0])) === JSON.stringify(["Windows", "WSL 2", "Chrome", "AgEnD", "Codex", "Claude"])
      && first.pc.every(line => line[1] !== ""), first.pc);
    check("before a choice nothing was looked at and nothing started", counts.looks === 0 && counts.starts === 0 && !existsSync(join(home, "fleet.lock")), counts);
    await capture("w0-first-page");
    // WSL: the page stays and says what it would do; still nothing is looked at.
    await inShell(`document.querySelector('.setup-option[data-where="wsl"] .setup-use').click()`);
    const wsl = await waitFor("the WSL steps", setupPage, page => page.steps > 0, 15_000);
    check("choosing WSL shows that this version cannot connect yet, and the steps it would take; nothing is looked at", wsl.open && wsl.note.includes("cannot connect to AgEnD in WSL yet") && wsl.steps === 4 && counts.looks === 0, { note: wsl.note, steps: wsl.steps, looks: counts.looks });
    await capture("w0-wsl-chosen");
    await inShell(`document.querySelector('.setup-option[data-where="windows"] .setup-use').click()`);
    const closed = await waitFor("the first page to close", setupPage, page => !page.open, 15_000);
    check("choosing Windows closes the page and leaves a way back to it in the bar", !closed.open && !closed.toggleHidden && existsSync(join(app.getPath("userData"), "install-choice.json")));

    await waitFor("the first look", () => shell.status().state, state => state === "stopped", 30_000);
    const before = await bar();
    check("on a folder with no fleet running: Stopped, Start offered, Stop not", before.state === "stopped" && before.start && !before.stop, before);
    await capture("w1-stopped");
    await press("start");
    await waitFor("the fleet to run", () => shell.status().state, state => state === "running" || state === "failed", 240_000);
    check("Start started AgEnD with the Node and entry named in the configuration, and it runs", shell.status().state === "running" && counts.starts === 1, { state: shell.status().state, detail: shell.status().detail });
    const look = await shell.runtime.probe();
    check("the running fleet proved who it is", look.fleet.kind === "verified" && look.listenerIsFleet === true, { fleet: look.fleet.kind, listenerIsFleet: look.listenerIsFleet });
    await waitFor("the dashboard to open", () => shell.status().dashboard, state => state === "open" || state === "failed" || state === "signin-page", 120_000);
    const page = new URL(dashboard.getURL());
    check("the dashboard is open, signed in, on the fleet's own address", shell.status().dashboard === "open" && page.origin === origin && page.pathname.startsWith("/ui") && shell.dashboardView.getVisible() && codes.length === 1,
      { dashboard: shell.status().dashboard, detail: shell.status().dashboardDetail, path: page.pathname, codes: codes.length });
    check("the dashboard's address, and what it shows, carry no sign-in code", !codes.some(code => dashboard.getURL().includes(code)));
    await sleep(1500);
    await capture("w2-running");
    // ── What the person does after signing in to the CLI: Settings, Runtime, then the button on this PC's card that
    // looks for the CLIs again. Here nobody is signed in: Claude Code in the folder must be found, with its version,
    // and shown as not signed in. (The second Windows run showed exactly that; since then it is required.)
    if (process.env.E2E_RUNTIME_CARD === "1") {
      const inDashboard = <T>(js: string): Promise<T> => within("the dashboard", dashboard.executeJavaScript(js, true) as Promise<T>, 20_000);
      const card = (): Promise<{ button: boolean; disabled: boolean | null; text: string }> => inDashboard(`(() => { const button = document.querySelector(".runtime-probe"), area = document.querySelector(".runtime-settings") || document.body;
        return { button: !!button, disabled: button ? button.disabled : null, text: area.innerText.replace(/\\s+/g, " ").slice(0, 1500) }; })()`);
      await dashboard.loadURL(`${origin}/settings/runtimes`);
      const before = await waitFor("the Runtime settings with their button", card, seen => seen.button && seen.disabled === false, 60_000);
      await inDashboard(`document.querySelector(".runtime-probe").click()`);
      const found = await waitFor("Claude Code on this PC's card", card, seen => seen.button && seen.disabled === false && /Claude Code/.test(seen.text) && /2\.1\.355/.test(seen.text), 120_000).catch(() => card());
      check("Settings, Runtime: the card's button finds Claude Code in the folder, with its version, as not signed in",
        before.button && /Claude Code/.test(found.text) && /2\.1\.355/.test(found.text) && /Not signed in/.test(found.text),
        { card: found.text.slice(found.text.indexOf("Computers and CLIs"), found.text.indexOf("Computers and CLIs") + 260) });
      await sleep(800);
      await capture("w5-runtime-card");
      // Back to the dashboard's first page, where the person would be.
      try { await dashboard.loadURL(`${origin}/ui`); await sleep(1500); } catch { /* it stays where it is */ }
    }
    const after = await bar();
    check("while it runs: Start is not offered, Stop is", after.state === "running" && !after.start && after.stop, after);
    // The window is closed with the fleet running. The runner then looks whether AgEnD is still there.
  } else if (PHASE === "kill") {
    // ── A browser is on, and the app is ended hard (not closed): the runner does that, and looks at what is left ──
    await waitFor("the running fleet to be found", () => shell.status().state, state => state === "running", 60_000);
    await press("browsers-toggle");
    await waitFor("the agent in the panel", browserRow, seen => seen !== null, 20_000);
    await inShell(`document.querySelector('.browser-row[data-agent="scratch-one"] .browser-turn').click()`);
    const on = await waitFor("the browser to be on", browserRow, seen => seen !== null && (seen.state === "on" || seen.state === "failed"), 90_000);
    if (on?.state !== "on") throw new Error(`the browser did not go on: ${on?.detail ?? "no reason given"}`);
    noteDoor(on.path);
    await noteSession();
    // Said to the runner: this process, the file, and the profile a browser of this agent would name.
    writeFileSync(join(PRIVATE, "kill-me.json"), JSON.stringify({ pid: process.pid, config: on.path, profile: join(app.getPath("userData"), "agent-browsers", "scratch-one", "profile") }), { mode: 0o600 });
    console.log("ready to be ended");
    await new Promise<void>(() => { /* until the runner ends this process */ });
  } else if (PHASE === "reopen") {
    const again = await setupPage();
    check("the choice was kept: a new app does not ask again, and offers Setup in the bar", !again.open && !again.toggleHidden, { open: again.open, toggleHidden: again.toggleHidden });
    await waitFor("the running fleet to be found", () => shell.status().state, state => state === "running", 60_000);
    check("a new app finds the fleet that was left running, by its proof, and starts nothing", counts.starts === 0 && (await shell.runtime.probe()).fleet.kind === "verified");
    await waitFor("the dashboard to open", () => shell.status().dashboard, state => state === "open" || state === "failed" || state === "signin-page", 120_000);
    check("the dashboard opens again without a new sign-in code: the session was kept", shell.status().dashboard === "open" && codes.length === 0, { dashboard: shell.status().dashboard, detail: shell.status().dashboardDetail, codes: codes.length });
    await sleep(1500);
    await capture("w3-reopened");
    // ── An agent's browser, with the Chrome that is installed on this PC: on, its file inside the app's own data
    // folder, and off again. (The second Windows run showed it working; since then it is required.)
    if (process.env.E2E_AGENT_BROWSER === "1") {
      const killed = (() => { try { return JSON.parse(readFileSync(join(PRIVATE, "kill-me.json"), "utf-8")) as { config: string }; } catch { return null; } })();
      if (killed !== null) check("the config file left by the app that was ended hard was deleted when this app started", !existsSync(killed.config));
      await press("browsers-toggle");
      await waitFor("the agent in the panel", browserRow, seen => seen !== null, 20_000);
      await inShell(`document.querySelector('.browser-row[data-agent="scratch-one"] .browser-turn').click()`);
      const on = await waitFor("the browser to be on, or to say why not", browserRow, seen => seen !== null && (seen.state === "on" || seen.state === "failed"), 90_000);
      const door = on?.state === "on" ? noteDoor(on.path) : "";
      // S-467: the config file is written into AgEnD's own home, under the agent's name, where AgEnD looks for it at
      // each message. Nothing of it is beside the profile any more, where it was before.
      const linkPlace = join(home, "agent-browsers", "scratch-one", "playwright-mcp.json"), oldPlace = join(app.getPath("userData"), "agent-browsers", "scratch-one", "playwright-mcp.json");
      check("an agent's browser goes on with the Chrome installed on this PC, and its file is in AgEnD's home under the agent's name, with none at the old place beside the profile",
        on?.state === "on" && /^ws:\/\/127\.0\.0\.1:[0-9]+$/.test(door) && on.path.toLowerCase() === linkPlace.toLowerCase() && existsSync(linkPlace) && !existsSync(oldPlace),
        { state: on?.state, detail: on?.detail, door, inAgendHome: on?.path.toLowerCase() === linkPlace.toLowerCase(), fileThere: existsSync(linkPlace), atTheOldPlace: existsSync(oldPlace) });
      await capture("w6-agent-browser-on");
      await inShell(`document.querySelector('.browser-row[data-agent="scratch-one"] .browser-turn').click()`);
      const offAgain = await waitFor("the browser to be off", browserRow, seen => seen !== null && seen.state === "off", 60_000).catch(() => browserRow());
      check("Off: the browser is off and its config file is deleted", offAgain?.state === "off" && on !== null && on !== undefined && !existsSync(on.path), { state: offAgain?.state });
      try { if (await inShell<boolean>(`!document.getElementById("browsers").hidden`)) await press("browsers-toggle"); } catch { /* the panel stays */ }
      await sleep(1500);
    }
    await press("stop");
    await waitFor("the fleet to stop", () => shell.status().state, state => state === "stopped" || state === "failed", 180_000);
    const stopped = await bar();
    check("Stop asked once and stopped the fleet", shell.status().state === "stopped" && counts.confirms === 1 && counts.stops === 1 && stopped.start && !stopped.stop, { state: shell.status().state, detail: shell.status().detail, counts });
    check("with the fleet stopped the dashboard is gone", !shell.dashboardView.getVisible() && shell.status().dashboard === "closed");
    await capture("w4-stopped");
  } else {
    throw new Error(`unknown phase ${PHASE}`);
  }
  } catch (err) {
    // A step that never came: said as a failed check, with everything known at this moment kept in files.
    check("every step of this phase was reached", false, String((err as Error).message).slice(0, 400));
  }
  if (!checks.every(entry => entry.ok)) await failureNotes();

  await noteSession();
  writeFileSync(join(OUT, `result-${PHASE}.json`), JSON.stringify({ phase: PHASE, ok: checks.every(entry => entry.ok), checks, counts, codesIssued: codes.length, doorsNoted: browserSecrets.length, pathsNoted: doorPaths.length, sessionsNoted: sessions.length }, null, 2));
  shell.window.close();
}

const giveUp = (reason: string): void => {
  // Only texts written in this file: it never puts a code or a token in one.
  writeFileSync(join(OUT, `result-${PHASE}.json`), JSON.stringify({ phase: PHASE, ok: false, checks, error: reason }, null, 2));
  console.error(`the test main failed: ${reason}`);
  const leave = (): void => app.exit(1);
  if (failureNotes === null) leave();
  else void Promise.race([failureNotes(), new Promise(resolve => setTimeout(resolve, 20_000))]).then(leave, leave);
};
process.on("uncaughtException", err => { console.error(`uncaught: ${String(err?.message ?? err).slice(0, 400)}`); });
// As the app's own entry does, before anything else: everything the app keeps goes where the settings say.
useConfiguredDataDir(app, process.env);
app.disableHardwareAcceleration();
registerShellScheme();
setTimeout(() => giveUp("the phase did not finish in 480 s"), 480_000).unref();
void app.whenReady().then(main).catch(err => giveUp(String((err as Error).message)));
