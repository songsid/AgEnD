// The end-to-end test, as it runs INSIDE the test container (test/e2e/docker-run.sh starts it there).
//
// It refuses to run anywhere else: it starts real AgEnD fleets, and the one way that goes badly wrong is a "scratch"
// fleet reaching a real one. Here that cannot happen twice over: the container has no network but loopback and no
// home of this computer, and each fleet still goes through AgEnD's own scratch-run gate (dist/e2e-isolation.js).
//
// What it shows, in order:
//   0. a look-alike on fleet A's address, with a stale pid file whose number is a living unrelated process, is not
//      taken for the fleet: no dashboard, no Start, no Stop, and no token or cookie is sent to it;
//   1. the shell, pointed at scratch fleet A, starts it, reports its state and opens the dashboard signed in;
//   2. closing the window leaves A running;
//   3. a Stop that AgEnD refuses leaves A running, and the reason is readable above the open dashboard;
//   4. a new shell finds A running, opens the dashboard without a new code, and Stop stops A and not fleet B;
//   5. the production entry refuses to start with a debugging port or with the sandbox off, and by itself starts nothing;
//   6. the web tokens and the sign-in codes appear in no command line, no log, no output and no file of the shell.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, "..", "..");
const repo = path.resolve(desktop, "..", "..");
const OUT = "/out";
const LIVE_PORT = 19280;

if (process.env.AGEND_DESKTOP_E2E_CONTAINER !== "1" || !fs.existsSync("/.dockerenv")) {
  console.error("Refused: this test starts real fleets and runs only inside its container. Use test/e2e/docker-run.sh.");
  process.exit(2);
}

const { assertScratchRun, checkScratchFleetConfig, planTeardown } = await import(pathToFileURL(path.join(repo, "dist", "e2e-isolation.js")).href);

const checks = [];
function check(name, ok, info) {
  checks.push({ name, ok: !!ok, ...(info === undefined ? {} : { info }) });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${!ok && info !== undefined ? ` ${JSON.stringify(info)}` : ""}`);
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(what, read, good, timeoutMs) {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (good(value)) return value;
    if (performance.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(200);
  }
}
const isAlive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function health(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) });
    const body = await response.json().catch(() => null);
    return { answering: true, startupComplete: body?.startupComplete === true };
  } catch { return { answering: false, startupComplete: false }; }
}
const canConnect = port => new Promise(resolve => {
  const socket = net.connect({ host: "127.0.0.1", port });
  socket.once("connect", () => { socket.destroy(); resolve(true); });
  socket.once("error", () => resolve(false));
});
/** TCP ports in LISTEN state in this container (it has only loopback). */
function listeningPorts() {
  const ports = new Set();
  for (const file of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, "utf-8").split("\n").slice(1)) {
      const fields = line.trim().split(/\s+/);
      if (fields[3] === "0A" && fields[1]) ports.add(parseInt(fields[1].split(":").pop(), 16));
    }
  }
  return [...ports].sort((x, y) => x - y);
}
/** A port with its neighbour free too (a fleet also listens on port + 1), and never a real fleet's. */
async function freePort() {
  for (let attempt = 0; attempt < 50; attempt++) {
    const port = await new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => { const { port: chosen } = server.address(); server.close(() => resolve(chosen)); });
    });
    if (port < 20000 || port > 60000 || port === LIVE_PORT || port + 1 === LIVE_PORT) continue;
    if (await canConnect(port) || await canConnect(port + 1)) continue;
    return port;
  }
  throw new Error("no free port");
}

// ── Command lines seen while the test runs, for the secret scan ──
const cmdlines = new Set();
const sampler = setInterval(() => {
  for (const entry of fs.readdirSync("/proc")) {
    if (!/^[0-9]+$/.test(entry)) continue;
    try { cmdlines.add(fs.readFileSync(`/proc/${entry}/cmdline`, "latin1")); } catch { /* the process ended */ }
  }
}, 100);

const fleets = [];
const children = [];
let xvfb = null;

/** One scratch fleet: its directory, the plan AgEnD's gate gives for it, and its fleet.yaml. Nothing is started. */
function prepareFleet(name, port, selected) {
  const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), "agd-"));
  const request = command => ({ scratchDir, parentEnv: process.env, healthPort: port, command });
  // The gate is asked about both commands the fleet will be given; each refusal throws.
  assertScratchRun(request([selected.node, selected.entry, "fleet", "stop"]));
  let plan = assertScratchRun(request([selected.node, selected.entry, "fleet", "start"]));
  for (const dir of [plan.layout.agendHome, plan.layout.userHome, plan.layout.tmuxTmpdir]) fs.mkdirSync(dir, { mode: 0o700 });
  const config = { health_port: port, defaults: { backend: "mock", tips: false, daily_summary: { enabled: false }, hang_detector: { enabled: false } }, instances: {} };
  const violations = checkScratchFleetConfig(config, plan);
  if (violations.length > 0) throw new Error(`fleet.yaml refused: ${JSON.stringify(violations)}`);
  fs.writeFileSync(path.join(plan.layout.agendHome, "fleet.yaml"),
    `health_port: ${port}\ndefaults:\n  backend: mock\n  tips: false\n  daily_summary:\n    enabled: false\n  hang_detector:\n    enabled: false\ninstances: {}\n`, { mode: 0o600 });
  // Asked again now that the directories exist, as the gate's own header requires before anything runs.
  plan = assertScratchRun(request([selected.node, selected.entry, "fleet", "start"]));
  const fleet = { name, port, scratchDir, plan, home: plan.layout.agendHome };
  fleets.push(fleet);
  return fleet;
}
const pidOf = fleet => {
  try { return Number(fs.readFileSync(path.join(fleet.home, "fleet.pid"), "utf-8").trim()); } catch { return null; }
};

const electronDist = path.join(desktop, "node_modules", "electron", "dist");
const scratchDirs = [];

/**
 * The shell laid out as a packaged app is: its own files at `resources/app` beside the Electron binary, so that
 * `main.cjs` is the program's real entry and runs before Chromium starts its services. (`electron <folder>` goes
 * through Electron's development launcher instead, which loads the entry later.) The binary is copied, because it
 * finds its resources beside its real path; everything else is linked.
 */
function packagedShell() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agd-pkg-"));
  scratchDirs.push(dir);
  for (const name of fs.readdirSync(electronDist)) {
    if (name === "resources") continue;
    if (name === "electron") fs.copyFileSync(path.join(electronDist, name), path.join(dir, name));
    else fs.symlinkSync(path.join(electronDist, name), path.join(dir, name));
  }
  fs.chmodSync(path.join(dir, "electron"), 0o755);
  fs.mkdirSync(path.join(dir, "resources"));
  fs.symlinkSync(desktop, path.join(dir, "resources", "app"));
  return path.join(dir, "electron");
}

function runElectron(args, env, logName, binary = path.join(electronDist, "electron")) {
  const log = fs.openSync(path.join(OUT, "logs", logName), "a");
  const child = spawn(binary, args, { env, stdio: ["ignore", log, log] });
  fs.closeSync(log);
  children.push(child);
  const exited = new Promise(resolve => child.once("exit", (code, signal) => resolve({ code, signal })));
  return { child, exited };
}
const within = (promise, ms) => Promise.race([promise, sleep(ms).then(() => null)]);
/** How a shell run ended, or null if it had to be killed: a shell left running would disturb everything after it. */
async function endOf(run, ms) {
  const exit = await within(run.exited, ms);
  if (exit !== null) return exit;
  run.child.kill("SIGKILL");
  await within(run.exited, 10_000);
  return null;
}

function filesUnder(root) {
  const out = [];
  const walk = dir => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(full);
    }
  };
  walk(root);
  return out;
}
/** Which of `secrets` (label → value) occur in `buffer`. Labels only: a value is never returned or printed. */
const found = (buffer, secrets) => Object.entries(secrets).filter(([, value]) => buffer.includes(value)).map(([label]) => label);
function scanFiles(roots, secrets, skip = []) {
  const hits = [];
  let scanned = 0;
  for (const root of roots) {
    for (const file of filesUnder(root)) {
      if (skip.includes(file)) continue;
      let data;
      try { if (fs.statSync(file).size > 64 * 1024 * 1024) continue; data = fs.readFileSync(file); } catch { continue; }
      scanned += 1;
      const labels = found(data, secrets);
      if (labels.length > 0) hits.push({ file, labels });
    }
  }
  return { scanned, hits };
}

/** For reading afterwards: the end of each fleet's own log, and the shell's log of the start command. */
function copyFleetLogs() {
  for (const fleet of fleets) {
    for (const name of ["fleet.log", "daemon.log"]) {
      try {
        const lines = fs.readFileSync(path.join(fleet.home, name), "utf-8").split("\n");
        fs.writeFileSync(path.join(OUT, "logs", `fleet-${fleet.name}-${name}`), lines.slice(-200).join("\n"));
      } catch { /* this fleet wrote no such log */ }
    }
  }
}

/**
 * The shell suite: everything about the window, the fleet and the dashboard. Returns what the secret scan needs.
 */
async function shellSuite(display) {
  // ── Which Node and CLI does this AgEnD run on? Asked from its launcher, as the shell does. ──
  const launcher = path.join(repo, "launcher", "agend");
  const selected = JSON.parse(execFileSync(launcher, ["--agend-select-json"], { env: { PATH: process.env.PATH ?? "/usr/bin:/bin" }, encoding: "utf-8" }));
  check("AgEnD's launcher names its own bundled Node and the built CLI", selected.source !== undefined && fs.existsSync(selected.node) && selected.entry === path.join(repo, "dist", "cli.js"), { source: selected.source });

  const a = prepareFleet("A", await freePort(), selected);
  const b = prepareFleet("B", await freePort(), selected);
  check("two scratch fleets passed AgEnD's scratch-run gate, on ports that are not a real fleet's",
    a.port !== b.port && ![a.port, a.port + 1, b.port, b.port + 1].includes(LIVE_PORT) && a.plan.socketName !== b.plan.socketName, { a: a.port, b: b.port });

  // ── Fleet B is started by the test itself; the shell never hears of it ──
  const bLog = fs.openSync(path.join(b.scratchDir, "start.log"), "a", 0o600);
  const bChild = spawn(selected.node, [selected.entry, "fleet", "start"], { env: b.plan.childEnv, cwd: b.home, detached: true, stdio: ["ignore", bLog, bLog] });
  fs.closeSync(bLog);
  bChild.unref();
  await waitFor("fleet B to finish starting", () => health(b.port), state => state.startupComplete, 150_000);
  const bPid = pidOf(b);
  check("fleet B is running", bPid !== null && isAlive(bPid));

  // ── The shell is pointed at fleet A by a configuration file ──
  const configPath = path.join(a.scratchDir, "desktop.json");
  fs.writeFileSync(configPath, JSON.stringify({ runtime: { kind: "local", agendHome: a.home, agendCommand: launcher, env: a.plan.childEnv } }), { mode: 0o600 });
  const privateDir = path.join(a.scratchDir, "private");
  fs.mkdirSync(privateDir, { mode: 0o700 });
  const shellEnv = { ...a.plan.childEnv, DISPLAY: display, AGEND_DESKTOP_CONFIG: configPath };
  const harnessEnv = (phase, extra = {}) => ({ ...shellEnv, E2E_PHASE: phase, E2E_OUT: OUT, E2E_PRIVATE: privateDir, E2E_EXPECT_NODE: selected.node, E2E_OTHER_PORT: String(b.port), E2E_OTHER_PID: String(bPid), ...extra });
  const harness = path.join(desktop, "dist-test", "test", "e2e", "harness.js");
  const readResult = phase => {
    try { return JSON.parse(fs.readFileSync(path.join(OUT, `result-${phase}.json`), "utf-8")); } catch { return { ok: false, checks: [], error: "no result file" }; }
  };

  // ── 0. A look-alike on the fleet's address, and a stale pid file whose number is alive ──
  // The stand-in answers every request as a fleet that finished starting, and writes down what it was sent. The pid
  // file names Xvfb: alive, of this user, and no fleet. The token file is what a wrong shell would send.
  const pidFile = path.join(a.home, "fleet.pid"), tokenFile = path.join(a.home, "web.token");
  const fakeToken = randomBytes(24).toString("hex");
  const received = [];
  const squatter = http.createServer((req, res) => {
    received.push({ method: req.method, url: req.url, credential: ["x-agend-token", "cookie", "authorization"].filter(name => req.headers[name] !== undefined) });
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ status: "ok", startupComplete: true, code: "ABCD-EFGH" }));
  });
  await new Promise((resolve, reject) => { squatter.once("error", reject); squatter.listen(a.port, "127.0.0.1", resolve); });
  fs.writeFileSync(pidFile, `${xvfb.pid}\n`, { mode: 0o600 });
  fs.writeFileSync(tokenFile, `${fakeToken}\n`, { mode: 0o600 });
  const squat = runElectron([harness], harnessEnv("squatter"), "shell-squatter.log");
  const squatExit = await endOf(squat, 300_000);
  const squatResult = readResult("squatter");
  for (const entry of squatResult.checks) checks.push({ ...entry, name: `[look-alike] ${entry.name}` });
  check("look-alike run: every check passed and the shell quit by itself",
    squatResult.ok === true && squatExit !== null && squatExit.code === 0, { exit: squatExit, error: squatResult.error, failed: squatResult.checks.filter(entry => !entry.ok).map(entry => entry.name) });
  check("the look-alike was asked only for /health, and was sent no token, cookie or other credential",
    received.length >= 2 && received.every(entry => entry.method === "GET" && entry.url === "/health" && entry.credential.length === 0),
    { requests: received.length, other: received.filter(entry => entry.url !== "/health" || entry.credential.length > 0).slice(0, 5) });
  check("the unrelated process named by the stale pid file was not signalled", isAlive(xvfb.pid) && xvfb.exitCode === null);
  await new Promise(resolve => { squatter.closeAllConnections(); squatter.close(resolve); });
  fs.rmSync(tokenFile);             // the real fleet makes its own; the stale pid file stays, for the next step

  // ── 1. Start, state, dashboard, window limits ──
  check("before Start: the stale pid file is still there, naming the unrelated living process", fs.readFileSync(pidFile, "utf-8").trim() === String(xvfb.pid) && !(await health(a.port)).answering);
  const first = runElectron([harness], harnessEnv("first"), "shell-first.log");
  const firstExit = await endOf(first, 300_000);
  const firstResult = readResult("first");
  for (const entry of firstResult.checks) checks.push({ ...entry, name: `[shell 1] ${entry.name}` });
  check("first shell run: every check passed and the shell quit by itself when its window was closed",
    firstResult.ok === true && firstExit !== null && firstExit.code === 0, { exit: firstExit, error: firstResult.error, failed: firstResult.checks.filter(entry => !entry.ok).map(entry => entry.name) });

  // ── 2. Closing the window left the fleet running ──
  const aPid = pidOf(a);
  await sleep(2000);
  const afterClose = await health(a.port);
  check("after the window was closed and the shell quit, fleet A is still running: same process, still answering",
    firstExit !== null && aPid !== null && isAlive(aPid) && afterClose.answering && afterClose.startupComplete, { aPid: aPid !== null, afterClose });

  // ── 3. Stop, confirmed by the person and refused by AgEnD ──
  // `fleet stop` refuses, without --yes, when it is started from a fleet agent's session, which it tells by this
  // variable. The shell never passes --yes, so with the variable in its commands' environment every Stop is refused.
  const refusedConfig = path.join(a.scratchDir, "desktop-refused.json");
  fs.writeFileSync(refusedConfig, JSON.stringify({ runtime: { kind: "local", agendHome: a.home, agendCommand: launcher, env: { ...a.plan.childEnv, AGEND_INSTANCE_NAME: "e2e-shell" } } }), { mode: 0o600 });
  const refusedRun = runElectron([harness], harnessEnv("refused", { AGEND_DESKTOP_CONFIG: refusedConfig }), "shell-refused-stop.log");
  const refusedExit = await endOf(refusedRun, 300_000);
  const refusedResult = readResult("refused");
  for (const entry of refusedResult.checks) checks.push({ ...entry, name: `[refused stop] ${entry.name}` });
  check("refused-stop run: every check passed and the shell quit by itself",
    refusedResult.ok === true && refusedExit !== null && refusedExit.code === 0, { exit: refusedExit, error: refusedResult.error, failed: refusedResult.checks.filter(entry => !entry.ok).map(entry => entry.name) });
  check("after the refused Stop, fleet A is still the same process and still answers", aPid !== null && isAlive(aPid) && pidOf(a) === aPid && (await health(a.port)).startupComplete);

  // ── The smallest window, a long folder name and a dashboard that could not be opened ──
  const narrowRun = runElectron([harness], harnessEnv("narrow"), "shell-narrow.log");
  const narrowExit = await endOf(narrowRun, 300_000);
  const narrowResult = readResult("narrow");
  for (const entry of narrowResult.checks) checks.push({ ...entry, name: `[narrow window] ${entry.name}` });
  check("narrow-window run: every check passed and the shell quit by itself",
    narrowResult.ok === true && narrowExit !== null && narrowExit.code === 0, { exit: narrowExit, error: narrowResult.error, failed: narrowResult.checks.filter(entry => !entry.ok).map(entry => entry.name) });

  // ── The agents' browsers, in the shell's own window ──
  // Needs the pinned Chromium, which is mounted only when the browser suite runs too. Without it this part is
  // skipped, and says so: a shell-only run then proves nothing about the panel.
  const chromium = findChromium();
  if (chromium === null) console.log("info: the browser panel was NOT tested in this run: no Chromium is mounted (run the shell and browser suites together)");
  else {
    const panelConfig = path.join(a.scratchDir, "desktop-browsers.json");
    fs.writeFileSync(panelConfig, JSON.stringify({ runtime: { kind: "local", agendHome: a.home, agendCommand: launcher, env: a.plan.childEnv }, agentBrowser: { chromium } }), { mode: 0o600 });
    const panelRun = runElectron([harness], harnessEnv("browsers", { AGEND_DESKTOP_CONFIG: panelConfig }), "shell-browsers.log");
    const panelExit = await endOf(panelRun, 480_000);
    const panelResult = readResult("browsers");
    for (const entry of panelResult.checks) checks.push({ ...entry, name: `[browser panel] ${entry.name}` });
    check("browser-panel run: every check passed and the shell quit by itself",
      panelResult.ok === true && panelExit !== null && panelExit.code === 0, { exit: panelExit, error: panelResult.error, failed: panelResult.checks.filter(entry => !entry.ok).map(entry => entry.name) });
    // One browser was left on when the window was closed. Its processes are looked for by the folder they were given.
    const leftovers = () => fs.readdirSync("/proc").filter(entry => /^[0-9]+$/.test(entry)).filter(entry => {
      try { return fs.readFileSync(`/proc/${entry}/cmdline`, "latin1").includes("/agent-browsers/"); } catch { return false; }
    });
    await waitFor("the agents' browsers to be gone after the shell quit", () => leftovers().length, count => count === 0, 20_000).catch(() => undefined);
    // Looked for in both places: the shell's data, where the profiles are, and the fleet's own home, where the config files are written (S-467).
    const configsLeft = [...filesUnder(a.plan.layout.userHome), ...filesUnder(a.home)].filter(file => file.includes("/agent-browsers/") && file.endsWith(".json") && !file.includes("/profile/"));
    check("after the shell quit with a browser still on, no browser process and no config file of an agent is left", leftovers().length === 0 && configsLeft.length === 0, { processes: leftovers().length, configs: configsLeft.length });
    check("after the browser panel, fleet A is still the same process and still answers", aPid !== null && isAlive(aPid) && pidOf(a) === aPid && (await health(a.port)).startupComplete);
  }

  // ── 4. A new shell finds it, opens the dashboard, and stops only A ──
  // No shell is running now: what listens at this moment is the two fleets'. The second shell must add nothing.
  const baseline = listeningPorts();
  const second = runElectron([harness], harnessEnv("second", { E2E_BASELINE_PORTS: JSON.stringify(baseline) }), "shell-second.log");
  const secondExit = await endOf(second, 300_000);
  const secondResult = readResult("second");
  for (const entry of secondResult.checks) checks.push({ ...entry, name: `[shell 2] ${entry.name}` });
  check("second shell run: every check passed and the shell quit by itself",
    secondResult.ok === true && secondExit !== null && secondExit.code === 0, { exit: secondExit, error: secondResult.error, failed: secondResult.checks.filter(entry => !entry.ok).map(entry => entry.name) });
  check("seen from outside the shell: fleet A is down, fleet B is the same process and still answers",
    aPid !== null && !isAlive(aPid) && !(await health(a.port)).answering && isAlive(bPid) && pidOf(b) === bPid && (await health(b.port)).startupComplete);

  // ── 5. The production entry, laid out as a packaged app ──
  const packaged = packagedShell();
  // `watchPort`: whether the test also requires that the port never accepts a connection. Not for --inspect: Node
  // opens its inspector before any app code runs, so the shell can only refuse and exit (see src/main.cts).
  for (const [flag, name, watchPort] of [["--remote-debugging-port=", "remote-debugging-port", true], ["--inspect=", "inspect", false], ["--no-sandbox", "no-sandbox", false]]) {
    const port = flag.endsWith("=") ? await freePort() : null;
    const logName = `shell-refused-${name}.log`;
    let opened = false;
    const watch = watchPort ? setInterval(() => { void canConnect(port).then(yes => { opened ||= yes; }); }, 20) : null;
    const refused = runElectron([`${flag}${port ?? ""}`], shellEnv, logName, packaged);
    const exit = await within(refused.exited, 30_000);
    if (watchPort) await sleep(300);
    if (watch) clearInterval(watch);
    if (exit === null) refused.child.kill("SIGKILL");
    const said = fs.readFileSync(path.join(OUT, "logs", logName), "utf-8");
    check(`the shell refuses to start with --${name}: exit 64, says why${watchPort ? ", and the port never accepts a connection" : ""}`,
      exit !== null && exit.code === 64 && said.includes(`--${name}`) && said.includes("does not start") && !opened, { exit, opened });
  }
  check("refused launches started nothing: fleet A is still down", !(await health(a.port)).answering && pidOf(a) === null);

  const plain = runElectron([], shellEnv, "shell-production.log", packaged);
  await sleep(6000);
  const plainAlive = plain.child.exitCode === null;
  if (plainAlive) execFileSync("import", ["-display", display, "-window", "root", path.join(OUT, "04-production-entry.png")]);
  check("the production entry opens its window and, by itself, starts nothing", plainAlive && !(await health(a.port)).answering && pidOf(a) === null);
  plain.child.kill("SIGTERM");
  const plainExit = await within(plain.exited, 15_000);
  check("the production entry quits on SIGTERM", plainExit !== null, plainExit);
  return { a, b, privateDir, fakeToken };
}

// The pinned Chromium mounted into the container: .browsers/chromium-<revision>/chrome-linux<…>/chrome
function findChromium() {
  const root = path.join(desktop, ".browsers");
  try {
    for (const build of fs.readdirSync(root).filter(name => /^chromium-\d+$/.test(name)).sort()) {
      for (const folder of fs.readdirSync(path.join(root, build)).filter(name => name.startsWith("chrome-linux"))) {
        const binary = path.join(root, build, folder, "chrome");
        if (fs.existsSync(binary)) return binary;
      }
    }
  } catch { /* not mounted */ }
  return null;
}

/**
 * The agent-browser suite (test/e2e/browser-suite.ts): real Chromium, real Playwright MCP, no Electron and no fleet.
 */
async function browserSuite(display) {
  const chromium = findChromium();
  // A missing browser is a failure with a name, never a silent skip.
  check("the pinned Chromium for the agent browser is mounted", chromium !== null);
  if (chromium === null) throw new Error("no Chromium under apps/desktop/.browsers");
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "agd-br-"));
  scratchDirs.push(scratch);
  fs.mkdirSync(path.join(scratch, "hm"), { mode: 0o700 });
  const { runBrowserSuite } = await import(pathToFileURL(path.join(desktop, "dist-test", "test", "e2e", "browser-suite.js")).href);
  const result = await runBrowserSuite({
    out: OUT, scratch, chromium, display,
    node: process.execPath,
    mcpCli: path.join(desktop, "node_modules", "@playwright", "mcp", "cli.js"),
    check: (name, ok, info) => check(`[agent browser] ${name}`, ok, info),
  });
  return { secrets: result.secrets, scratch, extraRoots: result.extraRoots };
}

/** Which suites this run does: the words in /out/suites, which the wrapper writes; both when it wrote none. */
function chosenSuites() {
  try {
    const words = fs.readFileSync(path.join(OUT, "suites"), "utf-8").split(/\s+/).filter(Boolean);
    if (words.length > 0 && words.every(word => word === "shell" || word === "browser")) return words;
    if (words.length > 0) throw new Error(`unknown suite in ${JSON.stringify(words)}`);
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }
  return ["shell", "browser"];
}

let failure = null;
try {
  fs.mkdirSync(path.join(OUT, "logs"), { recursive: true });
  const suites = chosenSuites();
  console.log(`suites: ${suites.join(", ")}`);

  // ── A display ──
  const display = ":99";
  xvfb = spawn("Xvfb", [display, "-screen", "0", "1280x860x24", "-nolisten", "tcp"], { stdio: "ignore", env: { PATH: process.env.PATH ?? "/usr/bin:/bin" } });
  await waitFor("Xvfb", () => fs.existsSync("/tmp/.X11-unix/X99"), Boolean, 15_000);

  const shell = suites.includes("shell") ? await shellSuite(display) : null;
  const browser = suites.includes("browser") ? await browserSuite(display) : null;

  // ── Secrets ──
  clearInterval(sampler);
  const read = file => { try { return fs.readFileSync(file, "utf-8").trim(); } catch { return ""; } };
  const secrets = {};
  /** Folders whose every file must be free of every secret. */
  const cleanRoots = [OUT];
  const lines = [...cmdlines];

  if (shell !== null) {
    const { a, b, privateDir, fakeToken } = shell;
    const tokenA = read(path.join(a.home, "web.token")), tokenB = read(path.join(b.home, "web.token"));
    const codes = ["squatter", "first", "refused", "narrow", "second"].flatMap(phase => { try { return JSON.parse(fs.readFileSync(path.join(privateDir, `codes-${phase}.json`), "utf-8")); } catch { return []; } });
    // Only a value that exists is looked for: an empty one "occurs" in every file and would mean nothing.
    for (const [label, value] of [["token A", tokenA], ["token B", tokenB], ["the token left for the look-alike", fakeToken]]) if (value.length >= 16) secrets[label] = value;
    codes.forEach((code, index) => { if (code.length >= 8) { secrets[`code ${index + 1}`] = code; secrets[`code ${index + 1} without dash`] = code.replace("-", ""); } });
    // The secrets of the browsers the panel turned on, when that part ran.
    let panelSecrets = [];
    try { panelSecrets = JSON.parse(fs.readFileSync(path.join(privateDir, "browser-secrets-browsers.json"), "utf-8")); } catch { /* the panel was not tested in this run */ }
    panelSecrets.forEach((secret, index) => { if (secret.length >= 16) secrets[`panel browser secret ${index + 1}`] = secret; });
    if (findChromium() !== null) check("the panel's browser secrets to look for are real: one per On, 43 characters each", panelSecrets.length >= 5 && new Set(panelSecrets).size === panelSecrets.length && panelSecrets.every(value => /^[A-Za-z0-9_-]{43}$/.test(value)), { count: panelSecrets.length });
    const secretsReal = /^[0-9a-f]{48}$/.test(tokenA) && /^[0-9a-f]{48}$/.test(tokenB) && tokenA !== tokenB && tokenA !== fakeToken && codes.length >= 1 && codes.every(code => /^[A-Za-z0-9]{4}-?[A-Za-z0-9]{4}$/.test(code));
    check("the secrets to look for are real: two 48-character tokens and at least one code", secretsReal, { codes: codes.length });
    if (!secretsReal) throw new Error("without the real token and a real code, a clean scan would prove nothing");

    // The scanner must be able to find them where they are known to be, or a clean result means nothing.
    const control = scanFiles([a.home, privateDir], secrets);
    check("control: the scan finds token A in web.token and the code in the test's private file",
      control.hits.some(hit => hit.file === path.join(a.home, "web.token") && hit.labels.includes("token A")) && control.hits.some(hit => hit.file.startsWith(privateDir) && hit.labels.includes("code 1")));
    check("the fleet's own command line was among those sampled", lines.some(line => line.includes("fleet\0start")));

    // What leaves the container is copied to the results BEFORE the scan, so the scan covers every file that is kept.
    const startLog = filesUnder(a.plan.layout.userHome).find(file => file.endsWith(path.join("logs", "fleet-start.log")));
    check("the shell kept the start command's output in a file of its own, readable by its owner only", startLog !== undefined && fs.statSync(startLog).size > 0 && (fs.statSync(startLog).mode & 0o077) === 0);
    if (startLog) fs.copyFileSync(startLog, path.join(OUT, "logs", "fleet-start.log"));
    copyFleetLogs();
    // Everything the shell wrote: its profile (cookies, storage, caches), its log of the start command, its output.
    cleanRoots.push(a.plan.layout.userHome);
  }

  if (browser !== null) {
    Object.assign(secrets, browser.secrets);
    const real = Object.values(browser.secrets);
    check("the agent browsers' secrets to look for are real: one per session, 43 characters each", real.length >= 3 && new Set(real).size === real.length && real.every(value => /^[A-Za-z0-9_-]{43}$/.test(value)), { count: real.length });
    if (real.length === 0) throw new Error("without the real secrets, a clean scan would prove nothing");
    // Everything the agent browsers wrote: their profiles and logs. The config files were deleted at Off, and must be gone.
    cleanRoots.push(browser.scratch, ...browser.extraRoots);
    check("no agent's config file is left behind after Off", !filesUnder(browser.scratch).some(file => file.endsWith("playwright-mcp.json")));
  }

  const inCmdlines = lines.flatMap(line => found(Buffer.from(line, "latin1"), secrets));
  check("no token, code or agent-browser secret was in any command line while the test ran", lines.length > 20 && Object.keys(secrets).length > 0 && inCmdlines.length === 0, { sampled: lines.length, inCmdlines });

  // Every file the shell and the agent browsers wrote, and everything in the results folder: check results, logs,
  // the fleets' log ends and the screenshots.
  const written = scanFiles(cleanRoots, secrets);
  const kept = filesUnder(OUT).map(file => path.relative(OUT, file));
  check("no token, code or agent-browser secret is in any file that was written, or in any result, log or screenshot that is kept",
    written.scanned > 10 && written.hits.length === 0 && (shell === null || (kept.includes(path.join("logs", "fleet-A-daemon.log")) && kept.includes("02-running-dashboard.png"))),
    { scanned: written.scanned, hits: written.hits, kept: kept.length });

  if (shell !== null) {
    // What AgEnD itself keeps in the fleet's folder is AgEnD's business; reported, not judged here.
    const agendFiles = scanFiles([shell.a.home], secrets, [path.join(shell.a.home, "web.token")]);
    console.log(`info: in fleet A's own folder, outside web.token: ${agendFiles.hits.length} file(s) hold a token or code ${JSON.stringify(agendFiles.hits)}`);
    fs.writeFileSync(path.join(OUT, "agend-home-scan.json"), JSON.stringify(agendFiles, null, 2));
  }
} catch (err) {
  failure = err;
  check("the test ran to its end", false, String(err?.message ?? err));
} finally {
  clearInterval(sampler);
  copyFleetLogs();   // again here, for a run that failed before it reached the scan
  for (const child of children) { try { if (child.exitCode === null) child.kill("SIGKILL"); } catch { /* gone */ } }
  // Every fleet is stopped through its own CLI, then its tmux server is killed by the one command the gate allows.
  const tmux = (() => { try { return JSON.parse(fs.readFileSync(path.join(repo, ".agend-tmux.json"), "utf-8")).tmuxPath; } catch { return null; } })();
  for (const fleet of fleets) {
    try {
      const pid = pidOf(fleet);
      if (pid !== null && isAlive(pid)) {
        const selected = JSON.parse(execFileSync(path.join(repo, "launcher", "agend"), ["--agend-select-json"], { env: { PATH: process.env.PATH ?? "/usr/bin:/bin" }, encoding: "utf-8" }));
        execFileSync(selected.node, [selected.entry, "fleet", "stop"], { env: fleet.plan.childEnv, stdio: "ignore", timeout: 60_000 });
      }
    } catch { /* the container's end takes it */ }
    try {
      const teardown = planTeardown(fleet.plan);
      if (teardown.ok && tmux && fs.existsSync(fleet.plan.tmuxSocketPath)) execFileSync(tmux, teardown.argv.slice(1), { env: fleet.plan.childEnv, stdio: "ignore", timeout: 15_000 });
      if (teardown.ok) fs.rmSync(teardown.removeDir, { recursive: true, force: true });
    } catch { /* the container's end takes it */ }
  }
  for (const dir of scratchDirs) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the container's end takes it */ } }
  try { xvfb?.kill("SIGTERM"); } catch { /* gone */ }
}

const failed = checks.filter(entry => !entry.ok);
fs.writeFileSync(path.join(OUT, "result.json"), JSON.stringify({ ok: failed.length === 0, total: checks.length, failed: failed.map(entry => entry.name), checks }, null, 2));
console.log(`\n${checks.length - failed.length} of ${checks.length} checks passed${failed.length ? `; FAILED: ${failed.map(entry => entry.name).join(" | ")}` : ""}`);
if (failure) console.error(failure);
process.exit(failed.length === 0 ? 0 : 1);
