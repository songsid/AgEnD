/**
 * The app's test main for a real Windows (the GitHub Windows job), and for nothing else: it drives a scratch fleet
 * that the runner (windows-run.mjs) set up in one folder. Two phases, each one run of this file (`E2E_PHASE`):
 *
 *   start   the app opens on a stopped fleet; Start; the dashboard opens signed in; the window is closed with the
 *           fleet running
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
const within = <T>(what: string, work: Promise<T>, ms = 15_000): Promise<T> =>
  Promise.race([work, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what} did not answer in ${ms} ms`)), ms))]);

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
  const counts = { starts: 0, stops: 0, confirms: 0 };
  const wrapRuntime = (inner: DaemonRuntime): DaemonRuntime => ({
    kind: inner.kind, tellsLeftovers: inner.tellsLeftovers, label: inner.label, origin: inner.origin, startLogPath: inner.startLogPath,
    probe: () => inner.probe(),
    start: () => { counts.starts += 1; return inner.start(); },
    stop: generation => { counts.stops += 1; return inner.stop(generation); },
    issueSigninCode: async () => {
      const code = await inner.issueSigninCode();
      codes.push(code.reveal());
      writeFileSync(join(PRIVATE, `codes-${PHASE}.json`), JSON.stringify(codes), { mode: 0o600 });
      return code;
    },
    agents: () => inner.agents(),
  });
  const shell: RunningShell = await startShell(app, {
    config, logDir: join(app.getPath("userData"), "logs"), dataDir: app.getPath("userData"), locale: "en-US", wrapRuntime,
    openExternal: () => { /* nothing leaves the app in this test */ },
    confirmStop: async () => { counts.confirms += 1; return true; },
    confirmBrowserOn: async () => false,
  });
  const origin = shell.runtime.origin;
  // Before anything is pressed: a scratch fleet in the runner's own folder, never a default one.
  if (Number(new URL(origin).port) === LIVE_PORT_FORBIDDEN || !home.toLowerCase().startsWith(SCRATCH.toLowerCase())) throw new Error("this file only drives a scratch fleet");

  const shellPage = shell.window.webContents, dashboard = shell.dashboardView.webContents;
  const inShell = <T>(js: string): Promise<T> => within("the app's page", shellPage.executeJavaScript(js, true) as Promise<T>);
  const bar = (): Promise<{ state: string; start: boolean; stop: boolean; detail: string }> => inShell(`(() => ({ state: document.getElementById("state").dataset.state,
    start: !document.getElementById("start").disabled, stop: !document.getElementById("stop").disabled, detail: document.getElementById("detail").textContent }))()`);
  const press = (id: string): Promise<void> => inShell(`document.getElementById(${JSON.stringify(id)}).click()`);
  const nothingSecretOnScreen = async (): Promise<boolean> => {
    const token = existsSync(join(home, "web.token")) ? readFileSync(join(home, "web.token"), "utf-8").trim() : "";
    const secrets = [...codes, ...codes.map(code => code.replace("-", "")), ...(token ? [token] : [])];
    for (const contents of webContents.getAllWebContents()) {
      if (contents.getURL() === "") continue;
      const shown = await within("a page", contents.executeJavaScript(`JSON.stringify([location.href, document.title, document.documentElement ? document.documentElement.innerText : "",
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
  if (PHASE === "start") {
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
    const after = await bar();
    check("while it runs: Start is not offered, Stop is", after.state === "running" && !after.start && after.stop, after);
    // The window is closed with the fleet running. The runner then looks whether AgEnD is still there.
  } else if (PHASE === "reopen") {
    await waitFor("the running fleet to be found", () => shell.status().state, state => state === "running", 60_000);
    check("a new app finds the fleet that was left running, by its proof, and starts nothing", counts.starts === 0 && (await shell.runtime.probe()).fleet.kind === "verified");
    await waitFor("the dashboard to open", () => shell.status().dashboard, state => state === "open" || state === "failed" || state === "signin-page", 120_000);
    check("the dashboard opens again without a new sign-in code: the session was kept", shell.status().dashboard === "open" && codes.length === 0, { dashboard: shell.status().dashboard, detail: shell.status().dashboardDetail, codes: codes.length });
    await sleep(1500);
    await capture("w3-reopened");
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

  writeFileSync(join(OUT, `result-${PHASE}.json`), JSON.stringify({ phase: PHASE, ok: checks.every(entry => entry.ok), checks, counts, codesIssued: codes.length }, null, 2));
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
app.disableHardwareAcceleration();
registerShellScheme();
setTimeout(() => giveUp("the phase did not finish in 480 s"), 480_000).unref();
void app.whenReady().then(main).catch(err => giveUp(String((err as Error).message)));
