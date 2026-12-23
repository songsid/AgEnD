import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentBrowserStatus } from "../../src/agent-browser/manager.js";
import { helperEnv } from "../../src/agent-browser/helper-env.js";
import { LOST_PROOFS_BEFORE_OFF, browsersToTurnOff, browsersView, listedAgents, mayTurnOn, shownBrowsers } from "../../src/browsers-view.js";
import type { FleetState } from "../../src/controller.js";
import { stringsFor } from "../../src/strings.js";

const en = stringsFor("en");
const off = (agent: string): AgentBrowserStatus => ({ agent, state: "off", configPath: "", detail: "" });
const on = (agent: string): AgentBrowserStatus => ({ agent, state: "on", configPath: `/data/agent-browsers/${agent}/playwright-mcp.json`, detail: "" });
const NOT_RUNNING: FleetState[] = ["stopped", "starting", "stopping", "failed", "foreign", "unclear"];

test("the fleet's agents are read only while the proven fleet is running", () => {
  let asked = 0;
  const agents = (): string[] => { asked += 1; return ["alpha", "beta"]; };
  for (const state of NOT_RUNNING) assert.deepEqual(listedAgents(state, agents), [], state);
  assert.equal(asked, 0, "the list was read for a fleet that is not proven and running");
  assert.deepEqual(listedAgents("running", agents), ["alpha", "beta"]);
  assert.equal(asked, 1);
});

test("every agent starts off, with one button that turns its browser on", () => {
  const view = browsersView("running", [off("alpha"), off("beta")], en);
  assert.equal(view.empty, "");
  assert.deepEqual(view.rows.map(row => [row.agent, row.state, row.stateText, row.action, row.actionText, row.configPath]), [
    ["alpha", "off", "Off", "on", "Turn on", ""],
    ["beta", "off", "Off", "on", "Turn on", ""],
  ]);
});

test("a browser that is on shows its config file and can be turned off; one that is changing has no button to press", () => {
  const starting: AgentBrowserStatus = { agent: "beta", state: "starting", configPath: "", detail: "" };
  const stopping: AgentBrowserStatus = { agent: "gamma", state: "stopping", configPath: "/left/over.json", detail: "" };
  const failed: AgentBrowserStatus = { agent: "delta", state: "failed", configPath: "/left/over.json", detail: "The browser could not be started" };
  const rows = browsersView("running", [on("alpha"), starting, stopping, failed], en).rows;
  assert.deepEqual(rows.map(row => [row.agent, row.action, row.actionText]), [["alpha", "off", "Turn off"], ["beta", null, "Turn on"], ["gamma", null, "Turn on"], ["delta", "on", "Turn on"]]);
  // A path is shown for a browser that is on and for no other: the file exists only then.
  assert.deepEqual(rows.map(row => row.configPath), ["/data/agent-browsers/alpha/playwright-mcp.json", "", "", ""]);
  assert.deepEqual(rows.map(row => row.detail), ["", "", "", "The browser could not be started"]);
});

test("what is shown: the fleet's agents while it runs, only the browsers still on while it cannot be confirmed, nothing otherwise", () => {
  const listed = [on("alpha"), off("beta")];
  const known = [on("alpha"), off("gone"), { ...on("epsilon"), state: "stopping" as const }, { agent: "zeta", state: "failed" as const, configPath: "", detail: "x" }];
  assert.deepEqual(shownBrowsers("running", listed, known).map(status => status.agent), ["alpha", "beta"]);
  assert.deepEqual(shownBrowsers("unclear", [], known).map(status => status.agent), ["alpha", "epsilon"]);
  for (const state of NOT_RUNNING.filter(candidate => candidate !== "unclear")) assert.deepEqual(shownBrowsers(state, listed, known), [], state);
});

test("while the fleet cannot be confirmed a browser can be turned off and none can be turned on, and the page says so", () => {
  const view = browsersView("unclear", [on("alpha"), off("beta"), { agent: "delta", state: "failed", configPath: "", detail: "x" }], en);
  assert.equal(view.empty, "This fleet cannot be confirmed right now, so no browser can be turned on.");
  assert.deepEqual(view.rows.map(row => [row.agent, row.action]), [["alpha", "off"], ["beta", null], ["delta", null]]);
  for (const state of NOT_RUNNING.filter(candidate => candidate !== "unclear")) assert.equal(browsersView(state, [], en).empty, en.browsers.notRunning, state);
  assert.equal(browsersView("running", [], en).empty, en.browsers.none);
});

test("a browser is turned off at once when its fleet has stopped, another program answers, or its agent has left", () => {
  const known = [on("alpha"), on("beta"), off("gamma"), { ...on("delta"), state: "starting" as const }, { ...on("eta"), state: "stopping" as const }];
  assert.deepEqual(browsersToTurnOff("running", ["alpha", "beta", "gamma", "delta"], known, 0), []);
  assert.deepEqual(browsersToTurnOff("running", ["alpha", "gamma"], known, 0), ["beta", "delta"], "an agent that left");
  for (const state of NOT_RUNNING.filter(candidate => candidate !== "unclear")) assert.deepEqual(browsersToTurnOff(state, [], known, 0), ["alpha", "beta", "delta"], state);
});

test("one unclear look takes no browser away: only when it has lasted three looks are they turned off", () => {
  const known = [on("alpha"), { ...on("delta"), state: "starting" as const }];
  assert.equal(LOST_PROOFS_BEFORE_OFF, 3);
  assert.deepEqual(browsersToTurnOff("unclear", [], known, 1), []);
  assert.deepEqual(browsersToTurnOff("unclear", [], known, 2), []);
  assert.deepEqual(browsersToTurnOff("unclear", [], known, 3), ["alpha", "delta"]);
  assert.deepEqual(browsersToTurnOff("unclear", [], known, 9), ["alpha", "delta"]);
  // And no new On meanwhile: the list a browser may be turned on for is empty from the first unclear look.
  assert.deepEqual(listedAgents("unclear", () => ["alpha"]), []);
});

test("both languages have every word of the panel, and the confirmation says what turning on means", () => {
  for (const language of ["en", "zh-TW"]) {
    const words = stringsFor(language).browsers;
    for (const [name, text] of Object.entries({ ...words, ...words.state })) {
      if (typeof text === "string") assert.ok(text.length > 0 && !text.includes("；"), `${language} ${name}`);
    }
    assert.ok(words.confirmTitle.includes("{agent}"), language);
    assert.notEqual(words.turnOn, words.turnOff);
  }
  const enWords = stringsFor("en").browsers, zh = stringsFor("zh-TW").browsers;
  // The whole text, word for word as it was decided, in the order it was decided.
  assert.equal(enWords.confirmDetail, 'This agent can then open any website, and services on this computer. "Read only" cannot be enforced in this browser. '
    + "An agent that works around its tool can also read and change your files, and could gain all your rights on this computer that way. "
    + "It can also use any account you sign in to in that browser. On a PC managed by a company, this browser may be signed in with your company account by itself. Turn it off to end this.");
  assert.equal(zh.confirmDetail, "開啟後，這個 Agent 可以打開任何網站，以及這台電腦上的服務。這個瀏覽器無法強制「唯讀」。"
    + "Agent 若繞過自己的工具，也能讀取和更改你的檔案，並可能因此取得你在這台電腦上的所有權限。"
    + "你在那個瀏覽器登入的帳號，它也能使用。在公司管理的電腦上，這個瀏覽器可能會自動以你的公司帳號登入。關閉瀏覽器即可停止。");
  // AgEnD writes "Agent" in Chinese, in every text of the shell.
  assert.doesNotMatch(JSON.stringify(stringsFor("zh-TW")).replaceAll("{agent}", ""), /agent/);
  assert.match(enWords.restartNote, /restart the agent's Playwright MCP/);
  assert.match(zh.restartNote, /重新啟動這個 Agent 的 Playwright MCP/);
});

test("the browser's helper inherits what a browser needs and none of the shell's secrets", () => {
  const shellEnv = {
    PATH: "/usr/bin", HOME: "/home/someone", DISPLAY: ":99", LANG: "zh_TW.UTF-8", LC_ALL: "C", XDG_RUNTIME_DIR: "/run/user/1000", TMPDIR: "/tmp",
    AGEND_DISCORD_TOKEN: "secret-1", AGEND_BOT_TOKEN: "secret-2", ANTHROPIC_API_KEY: "secret-3", AWS_SECRET_ACCESS_KEY: "secret-4", GITHUB_TOKEN: "secret-5",
    MADE_UP_SERVICE_TOKEN: "secret-6", HTTPS_PROXY: "http://user:password@proxy:8080", AGEND_HOME: "/home/someone/.agend", AGEND_DESKTOP_CONFIG: "/x.json", ELECTRON_RUN_AS_NODE: "1", NODE_OPTIONS: "--inspect", LD_PRELOAD: "/evil.so",
    UNSET: undefined,
  };
  const kept = helperEnv(shellEnv, "linux");
  assert.deepEqual(Object.keys(kept).sort(), ["DISPLAY", "HOME", "LANG", "LC_ALL", "PATH", "TMPDIR", "XDG_RUNTIME_DIR"]);
  assert.ok(!JSON.stringify(kept).includes("secret") && !JSON.stringify(kept).includes("password"));
  // Windows names are matched whatever their case, and keep the case they came with.
  assert.deepEqual(helperEnv({ Path: "C:\\Windows", SystemRoot: "C:\\Windows", LocalAppData: "C:\\Users\\x\\AppData\\Local", Agend_Bot_Token: "secret" }, "win32"),
    { Path: "C:\\Windows", SystemRoot: "C:\\Windows", LocalAppData: "C:\\Users\\x\\AppData\\Local" });
  assert.deepEqual(helperEnv({ path: "/usr/bin" }, "linux"), {}, "elsewhere `path` is not PATH");
});

test("switched off in the settings: nothing is offered for any agent, whatever the fleet's state or a browser's", () => {
  for (const state of ["running", "unclear", "stopped"] as const) {
    const view = browsersView(state, [on("alpha"), off("beta")], en, false);
    assert.equal(view.enabled, false, state);
    assert.deepEqual(view.rows, [], state);
    assert.equal(view.intro + view.empty + view.howTo + view.restartNote, "", state);
  }
  // Not said: on, as before.
  assert.equal(browsersView("running", [off("alpha")], en).enabled, true);
  assert.equal(browsersView("running", [off("alpha")], en, true).rows.length, 1);
});

test("three lost proofs in a row end the browsers whatever is shown, and a new On needs the latest look's own proof", () => {
  const known = [on("alpha"), { ...on("delta"), state: "starting" as const }];
  // The window may still say running (two looks with different reasons do not change it): the count decides.
  assert.deepEqual(browsersToTurnOff("running", ["alpha", "delta"], known, 2), []);
  assert.deepEqual(browsersToTurnOff("running", ["alpha", "delta"], known, 3), ["alpha", "delta"]);
  assert.deepEqual(browsersToTurnOff("running", ["alpha", "delta"], known, 12), ["alpha", "delta"]);
  // On: shown as running is not enough, and neither is a proven fleet that the person did not choose.
  assert.equal(mayTurnOn({ state: "running", proven: true }, true), true);
  assert.equal(mayTurnOn({ state: "running", proven: false }, true), false, "the latest look did not prove it");
  assert.equal(mayTurnOn({ state: "running", proven: true }, false), false, "another choice is active");
  for (const state of NOT_RUNNING) assert.equal(mayTurnOn({ state, proven: true }, true), false, state);
});

test("the panel offers On by the same rule the main process decides it by; Off stays", () => {
  const shown = [off("alpha"), on("beta"), { agent: "gamma", state: "failed" as const, configPath: "", detail: "x" }];
  assert.deepEqual(browsersView("running", shown, en, true, true).rows.map(row => row.action), ["on", "off", "on"]);
  // The window still says running, and the latest look did not prove the fleet: no On is offered, as none would be done.
  assert.deepEqual(browsersView("running", shown, en, true, false).rows.map(row => row.action), [null, "off", null]);
  assert.deepEqual(browsersView("running", shown, en).rows.map(row => row.action), ["on", "off", "on"], "not said: as the state alone");
  assert.deepEqual(browsersView("unclear", [on("beta")], en, true, true).rows.map(row => row.action), ["off"]);
});
