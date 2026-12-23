import assert from "node:assert/strict";
import { test } from "node:test";
import type { FromHelper, ToHelper } from "../../src/agent-browser/helper.js";
import { AgentBrowsers, NO_BROWSER, START_TIMEOUT_MS, type HelperHandle } from "../../src/agent-browser/manager.js";
import { FIRST_PAGE_MS } from "../../src/agent-browser/session.js";

interface FakeHelper { handle: HelperHandle; sent: ToHelper[]; say: (message: FromHelper) => void; exit: () => void; killed: number }

function setup(options: { browser?: null; startHelper?: () => HelperHandle; linkDir?: string } = {}) {
  const helpers: FakeHelper[] = [];
  const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
  const manager = new AgentBrowsers({
    dataDir: "/data/agent-browsers",
    ...(options.linkDir === undefined ? {} : { linkDir: options.linkDir }),
    browser: options.browser === null ? null : { path: "/usr/bin/google-chrome", kind: "chrome" },
    startHelper: options.startHelper ?? (() => {
      let onMessage: (message: FromHelper) => void = () => { /* not listening yet */ };
      let onExit: () => void = () => { /* not listening yet */ };
      const helper: FakeHelper = {
        sent: [], killed: 0,
        say: message => onMessage(message),
        exit: () => onExit(),
        handle: { send: message => { helper.sent.push(message); }, onMessage: listener => { onMessage = listener; }, onExit: listener => { onExit = listener; }, kill: () => { helper.killed += 1; } },
      };
      helpers.push(helper);
      return helper.handle;
    }),
    setTimer: (fn, ms) => { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer; },
    clearTimer: timer => { (timer as { cleared: boolean }).cleared = true; },
  });
  let news = 0;
  manager.subscribe(() => { news += 1; });
  const state = (agent: string): string => manager.list([agent])[0]!.state;
  const fire = (): void => { for (const timer of timers.filter(entry => !entry.cleared)) { timer.cleared = true; timer.fn(); } };
  return { manager, helpers, timers, state, fire, news: () => news };
}

test("every agent's browser is off until a person turns it on, and nothing is started before that", () => {
  const { manager, helpers } = setup();
  assert.deepEqual(manager.list(["scout", "mapper"]), [{ agent: "scout", state: "off", configPath: "", detail: "" }, { agent: "mapper", state: "off", configPath: "", detail: "" }]);
  assert.equal(helpers.length, 0);
  // A name that is not a plain name is not an agent here.
  assert.deepEqual(manager.list(["../x", "scout"]).map(entry => entry.agent), ["scout"]);
});

test("On starts one helper for that agent and shows where its config file is; the secret never passes through here", () => {
  const { manager, helpers, state } = setup();
  manager.turnOn("scout");
  assert.equal(state("scout"), "starting");
  assert.deepEqual(helpers[0]!.sent, [{ type: "start", agent: "scout", dataDir: "/data/agent-browsers", browser: { path: "/usr/bin/google-chrome", kind: "chrome" } }]);
  helpers[0]!.say({ type: "started", agent: "scout", configPath: "/data/agent-browsers/scout/playwright-mcp.json", profileDir: "/data/agent-browsers/scout/profile" });
  assert.deepEqual(manager.list(["scout"]), [{ agent: "scout", state: "on", configPath: "/data/agent-browsers/scout/playwright-mcp.json", detail: "" }]);
  // On again while it is on, or while another start is under way, starts nothing more.
  manager.turnOn("scout");
  assert.equal(helpers.length, 1);
  // Another agent gets a helper of its own.
  manager.turnOn("mapper");
  assert.equal(helpers.length, 2);
  assert.equal((helpers[1]!.sent[0] as { agent: string }).agent, "mapper");
  assert.equal(state("mapper"), "starting");
});

test("Off asks the helper to stop, shows stopping, and is off when the helper is gone; one that lingers is ended", () => {
  const { manager, helpers, state, fire } = setup();
  manager.turnOn("scout");
  helpers[0]!.say({ type: "started", agent: "scout", configPath: "/c.json", profileDir: "/p" });
  manager.turnOff("scout");
  assert.equal(state("scout"), "stopping");
  assert.deepEqual(helpers[0]!.sent.at(-1), { type: "stop" });
  manager.turnOff("scout");                  // twice: nothing more is sent
  assert.equal(helpers[0]!.sent.filter(message => message.type === "stop").length, 1);
  helpers[0]!.exit();
  assert.deepEqual(manager.list(["scout"]), [{ agent: "scout", state: "off", configPath: "", detail: "" }]);
  assert.equal(helpers[0]!.killed, 0);

  manager.turnOn("scout");
  helpers[1]!.say({ type: "started", agent: "scout", configPath: "/c.json", profileDir: "/p" });
  manager.turnOff("scout");
  fire();                                    // the helper did not end in time
  assert.equal(helpers[1]!.killed, 1);
  helpers[1]!.exit();
  assert.equal(state("scout"), "off");
});

test("a browser that the person closed, or that crashed, shows as off without anyone pressing Off", () => {
  const { manager, helpers, state } = setup();
  manager.turnOn("scout");
  helpers[0]!.say({ type: "started", agent: "scout", configPath: "/c.json", profileDir: "/p" });
  helpers[0]!.say({ type: "ended", agent: "scout" });
  helpers[0]!.exit();
  assert.equal(state("scout"), "off");
  assert.equal(manager.list(["scout"])[0]!.configPath, "");
});

test("a start that fails says why, in the helper's fixed words, and can be tried again", () => {
  const { manager, helpers, timers, state, fire } = setup();
  manager.turnOn("scout");
  helpers[0]!.say({ type: "failed", agent: "scout", message: "The browser could not be started" });
  helpers[0]!.exit();
  assert.deepEqual(manager.list(["scout"]), [{ agent: "scout", state: "failed", configPath: "", detail: "The browser could not be started" }]);
  // A helper that dies without a word while starting is a failure too.
  manager.turnOn("scout");
  assert.equal(helpers.length, 2);
  helpers[1]!.exit();
  assert.equal(state("scout"), "failed");
  // One that never reports is given up on and ended. The app's limit on a whole start is longer than the session's
  // wait for the browser's first page, so a browser that shows no page fails by that wait, in its own words.
  manager.turnOn("scout");
  assert.equal(timers.at(-1)!.ms, START_TIMEOUT_MS);
  assert.ok(START_TIMEOUT_MS >= FIRST_PAGE_MS + 10_000, `${START_TIMEOUT_MS} against ${FIRST_PAGE_MS}`);
  fire();
  assert.deepEqual([state("scout"), manager.list(["scout"])[0]!.detail, helpers[2]!.killed], ["failed", "The browser did not start in time", 1]);
  // A message for another agent, or from a helper that was replaced, changes nothing.
  manager.turnOn("scout");
  helpers[3]!.say({ type: "started", agent: "mapper", configPath: "/wrong.json", profileDir: "/p" });
  helpers[1]!.say({ type: "started", agent: "scout", configPath: "/stale.json", profileDir: "/p" });
  assert.equal(state("scout"), "starting");
});

test("with no browser on this computer nothing is started, and the reason is shown", () => {
  const { manager, helpers } = setup({ browser: null });
  manager.turnOn("scout");
  assert.deepEqual(manager.list(["scout"]), [{ agent: "scout", state: "failed", configPath: "", detail: NO_BROWSER }]);
  assert.equal(helpers.length, 0);
  const broken = setup({ startHelper: () => { throw new Error("spawn EACCES /secret/path"); } });
  broken.manager.turnOn("scout");
  assert.equal(broken.manager.list(["scout"])[0]!.detail, "The browser's helper process could not be started");
});

test("a name that is not a plain agent name is never turned on; quitting turns every browser off", () => {
  const { manager, helpers, state } = setup();
  for (const name of ["../x", "", "a/b", ".hidden"]) manager.turnOn(name);
  assert.equal(helpers.length, 0);
  manager.turnOn("scout");
  manager.turnOn("mapper");
  helpers[0]!.say({ type: "started", agent: "scout", configPath: "/c.json", profileDir: "/p" });
  manager.turnAllOff();
  assert.deepEqual([state("scout"), state("mapper")], ["stopping", "stopping"]);
  assert.ok(helpers.every(helper => helper.sent.at(-1)?.type === "stop"));
});

test("listeners hear every change", () => {
  const { manager, helpers, news } = setup();
  manager.turnOn("scout");
  helpers[0]!.say({ type: "started", agent: "scout", configPath: "/c.json", profileDir: "/p" });
  manager.turnOff("scout");
  helpers[0]!.exit();
  assert.equal(news(), 4);                   // starting, on, stopping, off
});

test("the browsers this shell has turned on are known by name, whatever their state now, and no others", () => {
  const { manager, helpers } = setup();
  assert.deepEqual(manager.known(), []);
  manager.turnOn("alpha");
  manager.turnOn("beta");
  helpers[0]!.say({ type: "started", agent: "alpha", configPath: "/data/agent-browsers/alpha/playwright-mcp.json", profileDir: "/data/agent-browsers/alpha/profile" });
  assert.deepEqual(manager.known().map(status => [status.agent, status.state]), [["alpha", "on"], ["beta", "starting"]]);
  manager.turnOff("alpha");
  helpers[0]!.exit();
  // Still known after Off, as off: the shell's rules decide from the state, and an agent never turned on is not here.
  assert.deepEqual(manager.known().map(status => [status.agent, status.state]), [["alpha", "off"], ["beta", "starting"]]);
  assert.deepEqual(manager.list(["gamma"]).map(status => status.state), ["off"]);
  assert.ok(!manager.known().some(status => status.agent === "gamma"));
});

test("S-467: with a folder of AgEnD's home named, the helper is told to write the config file there", () => {
  const { manager, helpers } = setup({ linkDir: "/home/ann/.agend/agent-browsers" });
  manager.turnOn("scout");
  assert.deepEqual(helpers[0]!.sent, [{ type: "start", agent: "scout", dataDir: "/data/agent-browsers", linkDir: "/home/ann/.agend/agent-browsers", browser: { path: "/usr/bin/google-chrome", kind: "chrome" } }]);
});
