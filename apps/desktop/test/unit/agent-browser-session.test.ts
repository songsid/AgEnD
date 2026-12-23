import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { WebSocket } from "ws";
import { agentProfileDir, chooseBrowser, chromeCandidates, isAgentName, personalProfileRoots, type HostFacts } from "../../src/agent-browser/browser-path.js";
import { CdpPipe } from "../../src/agent-browser/pipe.js";
import { AgentBrowserSession, CONFIG_FILE, KEEP_DRAWING_SWITCHES, NO_AUTH_SERVER, browserArgs, browserHasPage, removeLeftoverConfigs, type SpawnedBrowser } from "../../src/agent-browser/session.js";

const linux = (exists: (path: string) => boolean = () => false): HostFacts => ({ platform: "linux", env: {}, homedir: "/home/ann", exists });

test("the browser is the installed Chrome; a pinned Chromium only where there is none; never anything else", () => {
  assert.deepEqual(chooseBrowser(linux(path => path === "/usr/bin/google-chrome"), "/opt/chromium/chrome"), { path: "/usr/bin/google-chrome", kind: "chrome" });
  assert.deepEqual(chooseBrowser(linux(path => path === "/opt/chromium/chrome"), "/opt/chromium/chrome"), { path: "/opt/chromium/chrome", kind: "chromium" });
  assert.equal(chooseBrowser(linux(() => false), "/opt/chromium/chrome"), null);
  assert.equal(chooseBrowser(linux()), null);
  assert.equal(chooseBrowser(linux(path => path === "relative/chrome"), "relative/chrome"), null);
  // Edge is on every Windows PC and is never a candidate.
  const windows = { platform: "win32" as const, env: { PROGRAMFILES: "C:\\Program Files", "PROGRAMFILES(X86)": "C:\\Program Files (x86)", LOCALAPPDATA: "C:\\Users\\ann\\AppData\\Local" }, homedir: "C:\\Users\\ann" };
  const candidates = [...chromeCandidates(windows), ...chromeCandidates(linux()), ...chromeCandidates({ platform: "darwin", env: {}, homedir: "/Users/ann" })];
  assert.equal(candidates.length, 8);
  assert.ok(candidates.every(path => /chrome/i.test(path) && !/edge|msedge/i.test(path)));
  assert.equal(chooseBrowser({ ...windows, exists: path => /msedge\.exe$/i.test(path) || /Edge/.test(path) }), null);
});

test("an agent's name is a plain name, and nothing that could leave its folder", () => {
  for (const name of ["scout", "agent-1", "a.b_c-9", "A"]) assert.ok(isAgentName(name), name);
  for (const name of ["", ".", "..", "a/b", "a\\b", "../x", "a..b", "-rf", ".hidden", "a b", "é", "x".repeat(65), 5, null, undefined]) assert.ok(!isAgentName(name), String(name));
});

test("an agent's profile is its own folder under the shell's data, never one of the person's browser profiles", () => {
  assert.equal(agentProfileDir("/home/ann/.config/AgEnD/agent-browsers", "scout", linux()), "/home/ann/.config/AgEnD/agent-browsers/scout/profile");
  assert.throws(() => agentProfileDir("/data", "../x", linux()), /agent name/);
  assert.throws(() => agentProfileDir("relative", "scout", linux()), /absolute/);
  const roots = personalProfileRoots(linux());
  assert.ok(roots.includes("/home/ann/.config/google-chrome") && roots.includes("/home/ann/.config/chromium") && roots.includes("/home/ann/.config/microsoft-edge"));
  // The data folder pointed into, at, or above the person's own profile.
  for (const dataDir of ["/home/ann/.config/google-chrome", "/home/ann/.config/google-chrome/Default", "/home/ann/.config/chromium/x/y", "/home/ann/snap/chromium/common/chromium/agents"]) {
    assert.throws(() => agentProfileDir(dataDir, "scout", linux()), /person's own browser profiles/, dataDir);
  }
  assert.throws(() => agentProfileDir("/home/ann/.config", "google-chrome", linux()), /person's own browser profiles/);
  // Where the person's profiles are follows XDG_CONFIG_HOME, and so does the refusal.
  const moved = { platform: "linux" as const, env: { XDG_CONFIG_HOME: "/home/ann/custom" }, homedir: "/home/ann" };
  assert.throws(() => agentProfileDir("/home/ann/custom/chromium", "scout", moved), /person's own browser profiles/);
  assert.equal(agentProfileDir("/home/ann/.config/chromium-of-agents", "scout", moved), "/home/ann/.config/chromium-of-agents/scout/profile");
  // A folder whose name merely begins like a profile folder is not inside it.
  assert.equal(agentProfileDir("/home/ann/.config/google-chrome-agents", "scout", linux()), "/home/ann/.config/google-chrome-agents/scout/profile");
  // Windows and macOS file names ignore case.
  const windows = { platform: "win32" as const, env: { LOCALAPPDATA: "C:\\Users\\ann\\AppData\\Local" }, homedir: "C:\\Users\\ann" };
  assert.ok(personalProfileRoots(windows).includes("C:\\Users\\ann\\AppData\\Local\\Microsoft\\Edge\\User Data"));
});

test("the browser's command line: the pipe, its own profile, no automatic Windows sign-in, and no secret or port", () => {
  const args = browserArgs("/data/scout/profile", null);
  assert.deepEqual(args, ["--remote-debugging-pipe", "--user-data-dir=/data/scout/profile", "--no-first-run", "--no-default-browser-check", `--auth-server-allowlist=${NO_AUTH_SERVER}`, "--password-store=basic",
    "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", "about:blank"]);
  assert.ok(!args.some(arg => /remote-debugging-port|no-sandbox|disable-web-security|headless/.test(arg)));
  // A browser behind other windows must keep drawing, or clicks through the protocol wait for frames that never come.
  assert.deepEqual([...KEEP_DRAWING_SWITCHES], ["--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"]);
  assert.ok(KEEP_DRAWING_SWITCHES.every(name => args.includes(name) && browserArgs("/data/scout/profile", 41234).includes(name)));
  assert.match(NO_AUTH_SERVER, /\.invalid$/);
  // With the address guard, every request goes through the guard's proxy, loopback ones included.
  const guarded = browserArgs("/data/scout/profile", 41234);
  assert.ok(guarded.includes("--proxy-server=http://127.0.0.1:41234") && guarded.includes("--proxy-bypass-list=<-loopback>"));
});

interface FakeBrowser { spawned: SpawnedBrowser; args: string[]; file: string; env: Record<string, string>; received: () => string[]; exit: () => void; signals: string[] }

/**
 * A stand-in browser: it "quits" when it is sent Browser.close, unless `stubborn`. Asked for its targets it names one
 * page, as a browser with its window open does; `pageAfter` questions are answered with no page first.
 */
function fakeBrowser(stubborn = false, pageAfter = 0): { spawn: (file: string, args: readonly string[], logPath: string, env: Record<string, string>) => SpawnedBrowser; last: () => FakeBrowser } {
  let last: FakeBrowser | null = null;
  return {
    last: () => last!,
    spawn: (file, args, _logPath, env) => {
      const toBrowser = new PassThrough(), fromBrowser = new PassThrough();
      let written = "", asked = 0, read = 0;
      let exit!: () => void;
      const exited = new Promise<void>(resolve => { exit = () => { fromBrowser.destroy(); resolve(); }; });
      const signals: string[] = [];
      toBrowser.on("data", (chunk: Buffer) => {
        written += chunk.toString("utf-8");
        for (let end = written.indexOf("\0", read); end !== -1; end = written.indexOf("\0", read)) {
          const message = JSON.parse(written.slice(read, end)) as { id?: number; method?: string };
          read = end + 1;
          if (message.method !== "Target.getTargets" || pageAfter < 0) continue;
          asked += 1;
          fromBrowser.write(`${JSON.stringify({ id: message.id, result: { targetInfos: asked > pageAfter ? [{ targetId: "T1", type: "page", url: "about:blank" }] : [{ targetId: "B1", type: "browser" }] } })}\0`);
        }
        if (!stubborn && written.includes('"Browser.close"')) exit();
      });
      const spawned: SpawnedBrowser = { pid: 31337, toBrowser, fromBrowser, exited, kill: signal => { signals.push(signal); if (signal === "SIGKILL" || !stubborn) exit(); } };
      last = { spawned, args: [...args], file, env, received: () => written.split("\0").filter(Boolean), exit, signals };
      return spawned;
    },
  };
}

async function withSession(run: (dataDir: string) => Promise<void>): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), "agd-unit-"));
  try { await run(join(dataDir, "agent-browsers")); } finally { rmSync(dataDir, { recursive: true, force: true }); }
}
const host = { platform: "linux" as const, env: { PATH: "/usr/bin", HOME: "/home/ann", ELECTRON_RUN_AS_NODE: "1", AGEND_DESKTOP_CONFIG: "/x.json", AGEND_HOME: "/fleet", NODE_OPTIONS: "--inspect" }, homedir: "/home/ann" };
const chrome = { path: "/usr/bin/google-chrome", kind: "chrome" as const };
const dial = (url: string, headers: Record<string, string>): Promise<WebSocket | number> => new Promise(resolve => {
  const socket = new WebSocket(url, { headers, perMessageDeflate: false });
  socket.once("open", () => resolve(socket));
  socket.once("unexpected-response", (_req, res) => { resolve(res.statusCode ?? 0); socket.terminate(); });
  socket.once("error", () => resolve(0));
});

test("On: a browser with its own profile, a config file for its owner only, and a door that the file's secret opens", async () => {
  await withSession(async dataDir => {
    const fake = fakeBrowser();
    const session = await AgentBrowserSession.start({ agent: "scout", dataDir, browser: chrome, host, spawn: fake.spawn, quitGraceMs: 200 });
    try {
      const browser = fake.last();
      assert.equal(browser.file, "/usr/bin/google-chrome");
      assert.ok(browser.args.includes(`--user-data-dir=${join(dataDir, "scout", "profile")}`) && browser.args.includes("--remote-debugging-pipe"));
      // The browser gets the person's environment without Electron's, this app's or the fleet's variables.
      assert.deepEqual(browser.env, { PATH: "/usr/bin", HOME: "/home/ann" });
      assert.equal(session.configPath, join(dataDir, "scout", "playwright-mcp.json"));
      assert.equal(statSync(session.configPath).mode & 0o777, 0o600);
      for (const dir of [dataDir, join(dataDir, "scout"), session.profileDir]) assert.equal(statSync(dir).mode & 0o777, 0o700, dir);
      const config = JSON.parse(readFileSync(session.configPath, "utf-8")) as { browser: { cdpEndpoint: string; cdpHeaders: { Authorization: string } } };
      assert.deepEqual(Object.keys(config), ["browser"]);
      assert.match(config.browser.cdpEndpoint, new RegExp(`^ws://127\\.0\\.0\\.1:${session.port}/[0-9a-f]{32}$`));
      assert.match(config.browser.cdpHeaders.Authorization, /^Bearer [A-Za-z0-9_-]{43}$/);
      // The file says where the browser is and nothing else. In particular it never switches off the tool's own
      // refusal of file:// addresses (`allowUnrestrictedFileAccess`), which container run 2 showed at work.
      assert.deepEqual(Object.keys(config), ["browser"]);
      assert.deepEqual(Object.keys(config.browser).sort(), ["cdpEndpoint", "cdpHeaders"]);
      assert.ok(!readFileSync(session.configPath, "utf-8").includes("allowUnrestrictedFileAccess"));
      // The secret is in the file and nowhere on the command line or in the environment.
      const secret = config.browser.cdpHeaders.Authorization.slice("Bearer ".length);
      assert.ok(![...browser.args, browser.file, ...Object.values(browser.env)].some(text => text.includes(secret)));
      // What the file says works, and nothing less does.
      assert.equal(await dial(config.browser.cdpEndpoint, {}), 403);
      const inside = await dial(config.browser.cdpEndpoint, config.browser.cdpHeaders);
      assert.ok(inside instanceof WebSocket);
      inside.send('{"id":1,"method":"Browser.getVersion"}');
      await new Promise(resolve => setTimeout(resolve, 30));
      // Before the door opened the session asked the browser for its pages, once here; then only what the client sent.
      assert.deepEqual(browser.received(), ['{"id":1,"method":"Target.getTargets"}', '{"id":1,"method":"Browser.getVersion"}']);
      inside.terminate();
    } finally {
      await session.stop();
    }
  });
});

test("Off: the config file is gone, the door is closed, the browser was asked to quit, and the profile stays", async () => {
  await withSession(async dataDir => {
    const fake = fakeBrowser();
    const session = await AgentBrowserSession.start({ agent: "scout", dataDir, browser: chrome, host, spawn: fake.spawn, quitGraceMs: 200 });
    const config = JSON.parse(readFileSync(session.configPath, "utf-8")) as { browser: { cdpEndpoint: string; cdpHeaders: Record<string, string> } };
    let ended = 0;
    session.onEnd = () => { ended += 1; };
    await Promise.all([session.stop(), session.stop()]);
    assert.equal(existsSync(session.configPath), false);
    assert.equal(await dial(config.browser.cdpEndpoint, config.browser.cdpHeaders), 0);     // nothing listens there
    assert.ok(fake.last().received().some(message => message.includes('"Browser.close"')));
    assert.deepEqual(fake.last().signals, []);
    assert.equal(existsSync(session.profileDir), true);
    assert.equal(ended, 1);
    // The door's log of refused commands stays, for looking at afterwards: it holds names and no secret.
    assert.deepEqual(readdirSync(join(dataDir, "scout")).sort(), ["door.log", "profile"]);
    assert.equal(readFileSync(join(dataDir, "scout", "door.log"), "utf-8"), "");
  });
});

test("a browser that does not quit is told to, and then made to; one that goes away by itself ends the session", async () => {
  await withSession(async dataDir => {
    const stubborn = fakeBrowser(true);
    const session = await AgentBrowserSession.start({ agent: "scout", dataDir, browser: chrome, host, spawn: stubborn.spawn, quitGraceMs: 60 });
    await session.stop();
    assert.deepEqual(stubborn.last().signals, ["SIGTERM", "SIGKILL"]);

    const fake = fakeBrowser();
    const closedByPerson = await AgentBrowserSession.start({ agent: "mapper", dataDir, browser: chrome, host, spawn: fake.spawn, quitGraceMs: 60 });
    const ended = new Promise<void>(resolve => { closedByPerson.onEnd = resolve; });
    fake.last().exit();              // the person closed the browser window
    await ended;
    assert.equal(existsSync(closedByPerson.configPath), false);
  });
});

test("every On has a new secret and a new address; a leftover config file of an earlier run is replaced", async () => {
  await withSession(async dataDir => {
    const read = (path: string): { cdpEndpoint: string; cdpHeaders: { Authorization: string } } => (JSON.parse(readFileSync(path, "utf-8")) as { browser: { cdpEndpoint: string; cdpHeaders: { Authorization: string } } }).browser;
    const first = await AgentBrowserSession.start({ agent: "scout", dataDir, browser: chrome, host, spawn: fakeBrowser().spawn, quitGraceMs: 100 });
    const before = read(first.configPath);
    await first.stop();
    writeFileSync(first.configPath, '{"browser":{"cdpEndpoint":"ws://127.0.0.1:1/old","cdpHeaders":{"Authorization":"Bearer stale"}}}', { mode: 0o644 });
    const second = await AgentBrowserSession.start({ agent: "scout", dataDir, browser: chrome, host, spawn: fakeBrowser().spawn, quitGraceMs: 100 });
    try {
      const after = read(second.configPath);
      assert.notEqual(after.cdpHeaders.Authorization, before.cdpHeaders.Authorization);
      assert.notEqual(after.cdpEndpoint, before.cdpEndpoint);
      assert.ok(!after.cdpHeaders.Authorization.includes("stale"));
      assert.equal(statSync(second.configPath).mode & 0o777, 0o600);
      // The earlier session's secret does not open the new door.
      assert.equal(await dial(after.cdpEndpoint, before.cdpHeaders), 403);
    } finally {
      await second.stop();
    }
  });
});

test("two agents: two profiles, two doors, and one agent's secret does not open the other's", async () => {
  await withSession(async dataDir => {
    const a = await AgentBrowserSession.start({ agent: "scout", dataDir, browser: chrome, host, spawn: fakeBrowser().spawn, quitGraceMs: 100 });
    const b = await AgentBrowserSession.start({ agent: "mapper", dataDir, browser: chrome, host, spawn: fakeBrowser().spawn, quitGraceMs: 100 });
    try {
      const read = (path: string): { cdpEndpoint: string; cdpHeaders: Record<string, string> } => (JSON.parse(readFileSync(path, "utf-8")) as { browser: { cdpEndpoint: string; cdpHeaders: Record<string, string> } }).browser;
      const [ca, cb] = [read(a.configPath), read(b.configPath)];
      assert.notEqual(a.profileDir, b.profileDir);
      assert.notEqual(a.port, b.port);
      assert.equal(await dial(cb.cdpEndpoint, ca.cdpHeaders), 403);
      assert.equal(await dial(ca.cdpEndpoint, cb.cdpHeaders), 403);
      // Turning one off leaves the other on.
      await a.stop();
      const stillIn = await dial(cb.cdpEndpoint, cb.cdpHeaders);
      assert.ok(stillIn instanceof WebSocket);
      stillIn.terminate();
    } finally {
      await a.stop();
      await b.stop();
    }
  });
});

test("a session is not started for a name that is not a plain name, or into the person's own profile", async () => {
  await withSession(async dataDir => {
    const fake = fakeBrowser();
    await assert.rejects(AgentBrowserSession.start({ agent: "../escape", dataDir, browser: chrome, host, spawn: fake.spawn }), /agent name/);
    await assert.rejects(AgentBrowserSession.start({ agent: "scout", dataDir: "/home/ann/.config/google-chrome", browser: chrome, host, spawn: fake.spawn }), /person's own browser profiles/);
    assert.throws(() => fake.last().file);        // no browser was ever started
  });
});

test("config files left by a run that ended hard are removed when the app starts, and nothing else is", () => {
  const dir = mkdtempSync(join(tmpdir(), "agd-leftover-"));
  try {
    const data = join(dir, "agent-browsers");
    for (const agent of ["scout", "mapper", "quiet"]) mkdirSync(join(data, agent, "profile"), { recursive: true });
    writeFileSync(join(data, "scout", "playwright-mcp.json"), '{"browser":{"cdpHeaders":{"Authorization":"Bearer dead"}}}');
    writeFileSync(join(data, "mapper", "playwright-mcp.json"), "{}");
    writeFileSync(join(data, "mapper", "door.log"), "");
    writeFileSync(join(data, "scout", "profile", "Cookies"), "x");
    assert.deepEqual(removeLeftoverConfigs(data).sort(), ["mapper", "scout"]);
    assert.deepEqual(readdirSync(join(data, "scout")).sort(), ["profile"]);
    assert.deepEqual(readdirSync(join(data, "mapper")).sort(), ["door.log", "profile"]);
    assert.deepEqual(readdirSync(join(data, "scout", "profile")), ["Cookies"], "a profile is never touched");
    // Nothing left: nothing to do. No folder at all: the same.
    assert.deepEqual(removeLeftoverConfigs(data), []);
    assert.deepEqual(removeLeftoverConfigs(join(dir, "never-made")), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a start that fails after the browser was started takes everything down again: the browser is not left running", async () => {
  await withSession(async dataDir => {
    // The config file cannot be written: something takes its place between the look and the write.
    const fake = fakeBrowser();
    const spawn: typeof fake.spawn = (file, args, logPath, env) => { mkdirSync(join(dataDir, "scout", CONFIG_FILE, "in-the-way"), { recursive: true }); return fake.spawn(file, args, logPath, env); };
    await assert.rejects(AgentBrowserSession.start({ agent: "scout", dataDir, browser: chrome, host, spawn, quitGraceMs: 60 }));
    assert.ok(fake.last().received().some(message => message.includes('"Browser.close"')), "the browser was asked to quit");
    await fake.last().spawned.exited;                         // and it is gone
    assert.equal(fake.last().spawned.toBrowser.destroyed, true, "the pipe was closed");

    // The same with a browser that does not quit by itself: it is told to, and then made to.
    rmSync(join(dataDir, "scout", CONFIG_FILE), { recursive: true, force: true });
    const stubborn = fakeBrowser(true);
    const again: typeof fake.spawn = (file, args, logPath, env) => { mkdirSync(join(dataDir, "scout", CONFIG_FILE, "in-the-way"), { recursive: true }); return stubborn.spawn(file, args, logPath, env); };
    await assert.rejects(AgentBrowserSession.start({ agent: "scout", dataDir, browser: chrome, host, spawn: again, quitGraceMs: 60 }));
    assert.deepEqual(stubborn.last().signals, ["SIGTERM", "SIGKILL"]);
  });
});

test("Off runs every step even when one fails: a browser that cannot be told to end is still made to, and nothing is left open", async () => {
  await withSession(async dataDir => {
    const stubborn = fakeBrowser(true);
    // Telling the browser to end fails (the process cannot be signalled): the steps after it must still run.
    const spawn: typeof stubborn.spawn = (file, args, logPath, env) => {
      const spawned = stubborn.spawn(file, args, logPath, env), kill = spawned.kill.bind(spawned);
      spawned.kill = signal => { if (signal === "SIGTERM") { stubborn.last().signals.push(signal); throw new Error("the process cannot be signalled"); } kill(signal); };
      return spawned;
    };
    const session = await AgentBrowserSession.start({ agent: "scout", dataDir, browser: chrome, host, spawn, quitGraceMs: 60 });
    const config = JSON.parse(readFileSync(session.configPath, "utf-8")) as { browser: { cdpEndpoint: string; cdpHeaders: Record<string, string> } };
    let ended = 0;
    session.onEnd = () => { ended += 1; };
    await session.stop();                                     // and it does not reject
    assert.equal(existsSync(session.configPath), false, "its config file is gone");
    assert.equal(await dial(config.browser.cdpEndpoint, config.browser.cdpHeaders), 0, "the door is closed");
    assert.ok(stubborn.last().received().some(message => message.includes('"Browser.close"')));
    assert.deepEqual(stubborn.last().signals, ["SIGTERM", "SIGKILL"], "after the failed step the next one still ran");
    assert.equal(stubborn.last().spawned.toBrowser.destroyed, true, "and the pipe was closed");
    assert.equal(ended, 1);
    // A listener that throws does not undo any of it.
    const fake = fakeBrowser();
    const other = await AgentBrowserSession.start({ agent: "mapper", dataDir, browser: chrome, host, spawn: fake.spawn, quitGraceMs: 60 });
    other.onEnd = () => { throw new Error("listener"); };
    await other.stop();
    assert.equal(existsSync(other.configPath), false);
  });
});

test("losing the pipe to a browser that keeps running ends the whole session, not only the door", async () => {
  await withSession(async dataDir => {
    const stubborn = fakeBrowser(true);
    const session = await AgentBrowserSession.start({ agent: "scout", dataDir, browser: chrome, host, spawn: stubborn.spawn, quitGraceMs: 60 });
    const ended = new Promise<void>(resolve => { session.onEnd = resolve; });
    stubborn.last().spawned.fromBrowser.destroy();            // the pipe is lost; the process is still there
    await ended;
    assert.equal(existsSync(session.configPath), false, "its config file is gone");
    assert.deepEqual(stubborn.last().signals, ["SIGTERM", "SIGKILL"], "and the browser was not left running");

    // Lost while the session was still being started: the start fails, and the browser is taken down.
    const early = fakeBrowser(true);
    const spawn: typeof early.spawn = (file, args, logPath, env) => { const spawned = early.spawn(file, args, logPath, env); spawned.fromBrowser.destroy(); return spawned; };
    await assert.rejects(AgentBrowserSession.start({ agent: "mapper", dataDir, browser: chrome, host, spawn, quitGraceMs: 60 }), /did not show a page/);
    assert.deepEqual(early.last().signals, ["SIGTERM", "SIGKILL"]);
    assert.equal(existsSync(join(dataDir, "mapper", CONFIG_FILE)), false);
  });
});

test("On waits for the browser's first page: no door and no file before it, and a browser that never shows one is taken down", async () => {
  await withSession(async dataDir => {
    // A browser that takes commands before its window is open: two answers without a page, then one with it.
    const slow = fakeBrowser(false, 2);
    const starting = AgentBrowserSession.start({ agent: "scout", dataDir, browser: chrome, host, spawn: slow.spawn, quitGraceMs: 60 });
    await new Promise(resolve => setTimeout(resolve, 120));
    assert.equal(existsSync(join(dataDir, "scout", CONFIG_FILE)), false, "no file for the agent while the browser has no page");
    const session = await starting;
    assert.equal(existsSync(session.configPath), true);
    assert.ok(session.firstPageMs >= 400, `it waited for the third answer (${session.firstPageMs} ms)`);
    // One question at a time, each with its own number, and nothing else was sent.
    assert.deepEqual(slow.last().received(), [1, 2, 3].map(id => JSON.stringify({ id, method: "Target.getTargets" })));
    await session.stop();

    // A browser that answers but never shows a page: On fails at the limit, the browser is ended, no file is left.
    const never = fakeBrowser(true, Number.MAX_SAFE_INTEGER);
    await assert.rejects(AgentBrowserSession.start({ agent: "mapper", dataDir, browser: chrome, host, spawn: never.spawn, quitGraceMs: 60, firstPageMs: 300 }), /did not show a page/);
    assert.deepEqual(never.last().signals, ["SIGTERM", "SIGKILL"]);
    assert.equal(existsSync(join(dataDir, "mapper", CONFIG_FILE)), false);

    // A browser that does not answer at all: the same, and only one question was ever open.
    const silent = fakeBrowser(true, -1);
    await assert.rejects(AgentBrowserSession.start({ agent: "mapper", dataDir, browser: chrome, host, spawn: silent.spawn, quitGraceMs: 60, firstPageMs: 300 }), /did not show a page/);
    assert.deepEqual(silent.last().received().filter(message => message.includes("Target.getTargets")), ['{"id":1,"method":"Target.getTargets"}']);
  });
});

test("a start that is cancelled while it waits for the first page takes the browser down in order, and fails", async () => {
  await withSession(async dataDir => {
    // A browser that answers but has no page yet, and does not quit when asked: the whole take-down is needed.
    const stubborn = fakeBrowser(true, Number.MAX_SAFE_INTEGER), cancel = new AbortController();
    const starting = AgentBrowserSession.start({ agent: "scout", dataDir, browser: chrome, host, spawn: stubborn.spawn, quitGraceMs: 60, cancel: cancel.signal });
    await new Promise(resolve => setTimeout(resolve, 150));
    const began = Date.now();
    cancel.abort();
    await assert.rejects(starting, /The start was cancelled/);
    assert.ok(Date.now() - began < 2000, "it did not wait for the 45 seconds");
    assert.ok(stubborn.last().received().some(message => message.includes('"Browser.close"')), "the browser was asked to quit");
    assert.deepEqual(stubborn.last().signals, ["SIGTERM", "SIGKILL"], "and ended when it did not");
    assert.equal(existsSync(join(dataDir, "scout", CONFIG_FILE)), false);
    // One that quits when asked needs no signal.
    const polite = fakeBrowser(false, Number.MAX_SAFE_INTEGER), again = new AbortController();
    const second = AgentBrowserSession.start({ agent: "scout", dataDir, browser: chrome, host, spawn: polite.spawn, quitGraceMs: 60, cancel: again.signal });
    await new Promise(resolve => setTimeout(resolve, 100));
    again.abort();
    await assert.rejects(second, /The start was cancelled/);
    assert.deepEqual(polite.last().signals, []);
    // Cancelled before it began to wait: the same.
    const early = fakeBrowser(false, 0), before = new AbortController();
    before.abort();
    await assert.rejects(AgentBrowserSession.start({ agent: "scout", dataDir, browser: chrome, host, spawn: early.spawn, quitGraceMs: 60, cancel: before.signal }), /The start was cancelled/);
    assert.ok(early.last().received().some(message => message.includes('"Browser.close"')));
  });
});

test("the wait for the first page reads only the answer to its own question", async () => {
  const toBrowser = new PassThrough(), fromBrowser = new PassThrough();
  const pipe = new CdpPipe(toBrowser, fromBrowser);
  const waiting = browserHasPage(pipe, 2000, 20);
  // An event, an answer with another number, and text that is no message: none of them ends the wait.
  fromBrowser.write('{"method":"Target.targetCreated","params":{"targetInfo":{"type":"page"}}}\0{"id":7,"result":{"targetInfos":[{"type":"page"}]}}\0not json\0');
  await new Promise(resolve => setTimeout(resolve, 60));
  fromBrowser.write('{"id":1,"result":{"targetInfos":[{"type":"page"}]}}\0');
  assert.equal(typeof await waiting, "number");
  // Afterwards nobody listens until the door does: a late message is dropped.
  fromBrowser.write('{"id":2,"result":{}}\0');
  pipe.close();
  // A pipe that is lost ends the wait at once.
  const lost = new CdpPipe(new PassThrough(), new PassThrough()), began = Date.now(), ended = browserHasPage(lost, 5000, 20);
  lost.close();
  assert.equal(await ended, null);
  assert.ok(Date.now() - began < 1000);
});

test("a session removes only the config file it wrote itself: a file someone else put at that path stays as it is", async () => {
  await withSession(async dataDir => {
    const path = join(dataDir, "scout", CONFIG_FILE);
    // Before this session could write its own: another writer's file is there. The start fails, and that file stays.
    const fake = fakeBrowser();
    const spawn: typeof fake.spawn = (file, args, logPath, env) => { writeFileSync(path, "another writer's file\n"); return fake.spawn(file, args, logPath, env); };
    await assert.rejects(AgentBrowserSession.start({ agent: "scout", dataDir, browser: chrome, host, spawn, quitGraceMs: 60 }));
    assert.equal(readFileSync(path, "utf-8"), "another writer's file\n", "the failed start did not delete it");
    await fake.last().spawned.exited;                         // the browser it had started is gone all the same

    // In its place afterwards: the session's own file was replaced by another one. Off leaves that one alone.
    rmSync(path);
    const other = fakeBrowser();
    const session = await AgentBrowserSession.start({ agent: "scout", dataDir, browser: chrome, host, spawn: other.spawn, quitGraceMs: 60 });
    const config = JSON.parse(readFileSync(session.configPath, "utf-8")) as { browser: { cdpEndpoint: string; cdpHeaders: Record<string, string> } };
    rmSync(session.configPath);
    writeFileSync(session.configPath, "a later writer's file\n");
    await session.stop();
    assert.equal(readFileSync(session.configPath, "utf-8"), "a later writer's file\n");
    assert.equal(await dial(config.browser.cdpEndpoint, config.browser.cdpHeaders), 0, "the door is closed all the same");
    await other.last().spawned.exited;
  });
});

test("S-467: with a folder of AgEnD's home named, the config file goes there under the agent's name; the profile and the logs stay with the app", async () => {
  await withSession(async dataDir => {
    const linkDir = join(dataDir, "..", "agend-home", "agent-browsers");
    const fake = fakeBrowser();
    const session = await AgentBrowserSession.start({ agent: "scout", dataDir, linkDir, browser: chrome, host, spawn: fake.spawn, quitGraceMs: 60 });
    assert.equal(session.configPath, join(linkDir, "scout", CONFIG_FILE));
    assert.deepEqual(readdirSync(join(linkDir, "scout")), [CONFIG_FILE], "only that file is in AgEnD's home");
    // A file's mode keeps other users out on Linux and macOS only; Windows has no such mode to read back.
    if (process.platform !== "win32") {
      assert.equal(statSync(session.configPath).mode & 0o777, 0o600);
      assert.equal(statSync(join(linkDir, "scout")).mode & 0o777, 0o700);
    }
    // Exactly the two things AgEnD accepts in that file, and nothing more.
    const written = JSON.parse(readFileSync(session.configPath, "utf-8")) as { browser: Record<string, unknown> };
    assert.deepEqual([Object.keys(written), Object.keys(written.browser), Object.keys(written.browser.cdpHeaders as object)], [["browser"], ["cdpEndpoint", "cdpHeaders"], ["Authorization"]]);
    assert.match(String(written.browser.cdpEndpoint), /^ws:\/\/127\.0\.0\.1:[0-9]+\/[0-9a-f]{32}$/);
    assert.match(String((written.browser.cdpHeaders as { Authorization: string }).Authorization), /^Bearer [A-Za-z0-9_-]{43}$/);
    // With the app: the profile, the browser's log and the door's log. No config file there.
    assert.equal(session.profileDir, join(dataDir, "scout", "profile"));
    assert.equal(session.doorLogPath, join(dataDir, "scout", "door.log"));
    assert.deepEqual(readdirSync(join(dataDir, "scout")).sort(), ["door.log", "profile"]);
    await session.stop();
    assert.equal(existsSync(session.configPath), false, "Off removes it from AgEnD's home");
    // A leftover there is cleared like one beside the profile.
    writeFileSync(join(linkDir, "scout", CONFIG_FILE), "left by a run that ended hard");
    assert.deepEqual(removeLeftoverConfigs(linkDir), ["scout"]);
    assert.equal(existsSync(join(linkDir, "scout", CONFIG_FILE)), false);
    // A folder that is not absolute and normalised is refused before anything is written.
    await assert.rejects(AgentBrowserSession.start({ agent: "scout", dataDir, linkDir: "relative/agent-browsers", browser: chrome, host, spawn: fakeBrowser().spawn, quitGraceMs: 60 }), /absolute, normalised/);
  });
});
