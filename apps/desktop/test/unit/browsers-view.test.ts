import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentBrowserStatus } from "../../src/agent-browser/manager.js";
import { helperEnv } from "../../src/agent-browser/helper-env.js";
import { GIVEN_NAME_SHOWN, LOST_PROOFS_BEFORE_OFF, agentLabel, agentNames, agentSnapshot, agentsWithBrowser, browsersToTurnOff, browsersView, listedAgents, mayTurnOn, shownBrowsers } from "../../src/browsers-view.js";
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
  // One point to a line, so that it is read. Each line is one thing the person agrees to.
  assert.deepEqual(enWords.confirmDetail.split("\n"), [
    "- It can open any website and any service on this computer, and a page may tell it what to do.",
    "- It can already read every file you can read. With a browser, it could also type that into a page.",
    "- It could work around its tools, change your files and gain all your rights on this computer.",
    "- It can use any account you sign in to in that browser. On a PC managed by a company, the browser may sign in to your company account by itself.",
    "",
    '"Read only" cannot be enforced here. To stop, turn the browser off.',
  ]);
  assert.deepEqual(zh.confirmDetail.split("\n"), [
    "- 它可以打開任何網站和這台電腦上的服務，也可能照著網頁上的指示做事。",
    "- 它本來就能讀取你能讀取的所有檔案，之後也可能把內容輸入到網頁裡。",
    "- 它可能繞過自己的工具，更改你的檔案，並取得你在這台電腦上的所有權限。",
    "- 你在那個瀏覽器登入的帳號，它也能使用。在公司管理的電腦上，瀏覽器可能會自動登入你的公司帳號。",
    "",
    "這裡無法限制成「唯讀」。要停止，請關閉這個瀏覽器。",
  ]);
  // The question names the agent it is about.
  assert.deepEqual([enWords.confirmTitle, zh.confirmTitle], ["Let {agent} use its own browser?", "要讓 {agent} 使用自己的瀏覽器嗎？"]);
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

test("S-467: a Windows agent that gets no browser is shown with the reason and without On; one that AgEnD serves by itself is told so", () => {
  const facts = { scout: "automatic", reader: "read-only", pane: "persistent", codex: "other-cli", far: "other-computer", twin: "same-name", linux: "manual", home: "work-folder", unchecked: "detect-again", old: "cli-too-old", out: "sign-in" } as const;
  const shown = [off("scout"), off("reader"), off("pane"), off("codex"), off("far"), off("twin"), off("linux"), off("unlisted"), off("home"), off("unchecked"), off("old"), off("out")];
  for (const strings of [en, stringsFor("zh-TW")]) {
    const words = strings.browsers, rows = Object.fromEntries(browsersView("running", shown, strings, true, true, facts).rows.map(row => [row.agent, row]));
    // An agent the facts do not name ("unlisted") gets no browser: nothing known is never a yes.
    assert.deepEqual(Object.values(rows).map(row => row.action), ["on", null, null, null, null, null, "on", null, null, null, null, null]);
    // An agent AgEnD would attach no browser for, because of what its kept detection says, is not promised one: no On, and what to do.
    assert.deepEqual([rows.unchecked!.detail, rows.old!.detail, rows.out!.detail], [words.blocked["detect-again"], words.blocked["cli-too-old"], words.blocked["sign-in"]]);
    assert.ok(rows.unchecked!.howTo !== words.automatic && rows.old!.howTo !== words.automatic && rows.out!.howTo !== words.automatic);
    assert.deepEqual([rows.reader!.detail, rows.pane!.detail, rows.codex!.detail, rows.far!.detail, rows.twin!.detail, rows.home!.detail, rows.unlisted!.detail],
      [words.blocked["read-only"], words.blocked.persistent, words.blocked["other-cli"], words.blocked["other-computer"], words.blocked["same-name"], words.blocked["work-folder"], words.blocked.unknown]);
    assert.deepEqual([rows.scout!.detail, rows.linux!.detail], ["", ""]);
    // What stands under the file's path: for the agent AgEnD serves, that nothing has to be set up; otherwise the manual steps.
    assert.deepEqual([rows.scout!.howTo, rows.scout!.restartNote], [words.automatic, ""]);
    assert.deepEqual([rows.linux!.howTo, rows.linux!.restartNote], [words.howTo, words.restartNote]);
    // Every reason says what it is, and the read-only one says what the person can do.
    for (const reason of Object.values(words.blocked)) assert.ok(reason.length > 20 && !reason.includes("；"));
  }
  assert.match(en.browsers.blocked["read-only"], /read-only.*workspace-write.*agent's settings/);
  // The button is named as the dashboard names it (src/ui/panel-runtimes.js: "press Detect again on the This PC card").
  assert.match(en.browsers.blocked["detect-again"], /Settings → Runtime.*Detect again.*This PC card/);
  assert.match(en.browsers.blocked["cli-too-old"], /Update Claude Code.*Detect again/);
  assert.match(en.browsers.blocked["sign-in"], /not signed in\. Sign in, then press Detect again/);
  for (const text of [stringsFor("zh-TW").browsers.blocked["detect-again"], stringsFor("zh-TW").browsers.blocked["cli-too-old"], stringsFor("zh-TW").browsers.blocked["sign-in"]]) assert.ok(text.includes("「重新偵測」") && text.includes("「本機」") && text.includes("設定 → Runtime"));
  assert.match(en.browsers.automatic, /next message.*Nothing needs to be set up/);
  // A browser that is still on for an agent that may no longer have one can be turned off, and is turned off by the watch.
  assert.equal(browsersView("running", [on("reader")], en, true, true, facts).rows[0]!.action, "off");
  assert.deepEqual(agentsWithBrowser(["scout", "reader", "pane", "codex", "far", "linux", "unlisted", "home", "unchecked", "old", "out"], facts), ["scout", "linux"]);
  assert.deepEqual(browsersToTurnOff("running", agentsWithBrowser(["scout", "reader"], facts), [on("scout"), on("reader")], 0), ["reader"]);
  // A name that is a word of every object is not taken for a fact: nothing is known of it, so it gets no browser.
  assert.equal(browsersView("running", [off("constructor")], en, true, true, facts).rows[0]!.action, null);
  assert.deepEqual(agentsWithBrowser(["constructor", "toString"], facts), []);
  // While the fleet cannot be confirmed the facts are not read: a browser that is on can be turned off, and no reason is shown.
  assert.deepEqual(browsersView("unclear", [on("reader")], en, true, false, {}).rows.map(row => [row.action, row.detail]), [["off", ""]]);
});

test("S-467: the agents are read once: names, facts and labels are one state of the file, and a failed read gives no browser", () => {
  let reads = 0;
  const runtime = { agents: () => ["scout", "reader"], agentBrowserSnapshot: () => { reads += 1; return { agents: ["scout", "reader"], facts: { scout: "automatic", reader: "read-only" } as const, labels: { scout: "Scout" }, unlisted: 1 }; } };
  assert.deepEqual(agentSnapshot("running", runtime), { agents: ["scout", "reader"], facts: { scout: "automatic", reader: "read-only" }, labels: { scout: "Scout" }, unlisted: 1 });
  assert.equal(reads, 1);
  // Not running: nothing is read at all.
  for (const state of NOT_RUNNING) assert.deepEqual(agentSnapshot(state, runtime), { agents: [], facts: {}, labels: {}, unlisted: 0 });
  assert.equal(reads, 1);
  // A runtime that knows nothing of Windows agents: its agents are all hand-connected.
  assert.deepEqual({ ...agentSnapshot("running", { agents: () => ["scout", "constructor"] }).facts }, { scout: "manual", constructor: "manual" });
  // The file could not be read when the facts were asked for: an empty answer. A row still shown from before gets no On.
  const failed = agentSnapshot("running", { agents: () => ["scout"], agentBrowserSnapshot: () => ({ agents: [], facts: {}, labels: {}, unlisted: 0 }) });
  assert.deepEqual(browsersView("running", [off("scout")], en, true, true, failed.facts).rows.map(row => [row.action, row.detail]), [[null, en.browsers.blocked.unknown]]);
  assert.deepEqual(agentsWithBrowser(["scout"], failed.facts), []);
});

test("S-467: another desktop app holds this AgEnD home's browsers: nothing can be turned on here, and the panel says why", () => {
  for (const strings of [en, stringsFor("zh-TW")]) {
    const view = browsersView("running", [off("scout"), on("mapper")], strings, true, false, { scout: "manual", mapper: "manual" }, {}, 0, "held");
    assert.equal(view.empty, strings.browsers.otherApp);
    assert.deepEqual(view.rows.map(row => row.action), [null, "off"]);
    // Also if the caller said On were allowed: the row's own rule refuses.
    assert.deepEqual(browsersView("running", [off("scout")], strings, true, true, { scout: "manual" }, {}, 0, "held").rows.map(row => row.action), [null]);
    // It could not be made sure that no other app holds them: the same no, in other words.
    const unsure = browsersView("running", [off("scout")], strings, true, true, { scout: "manual" }, {}, 0, "unknown");
    assert.deepEqual([unsure.empty, unsure.rows.map(row => row.action)], [strings.browsers.cannotHold, [null]]);
    assert.ok(!strings.browsers.cannotHold.includes("；") && strings.browsers.cannotHold !== strings.browsers.otherApp);
    // A system that cannot hold a home yet: the same no, and the panel names the system and no cause that is not there.
    const mac = browsersView("running", [off("scout")], strings, true, true, { scout: "manual" }, {}, 0, "unsupported");
    assert.deepEqual([mac.empty, mac.rows.map(row => row.action)], [strings.browsers.notOnThisSystem, [null]]);
    assert.match(strings.browsers.notOnThisSystem, /macOS/);
    assert.deepEqual(browsersView("running", [off("scout")], strings, true, true, { scout: "manual" }, {}, 0, "").rows.map(row => row.action), ["on"]);
    assert.ok(!strings.browsers.otherApp.includes("；") && strings.browsers.otherApp.length > 25);
  }
  assert.match(en.browsers.otherApp, /Another AgEnD desktop app.*Close it first.*open this app again/);
  assert.match(en.browsers.blocked["work-folder"], /cannot use a browser.*work folder overlaps.*Choose another work folder/);
});

test("S-467: a row shows what the person called the agent; the agent's own name stays what the page sends back", () => {
  const id = "windows-0a1b2c3d-1111-2222-3333-444455556666";
  const rows = browsersView("running", [off(id), off("scout"), off("constructor")], en, true, true, undefined, { [id]: "小幫手" }).rows;
  // Two parts: the given name, which the page may cut short, and the agent's own name, which it never does.
  assert.deepEqual(rows.map(row => [row.agent, row.label, row.ownName]), [[id, "小幫手", "windows-0a1b2c3d"], ["scout", "scout", ""], ["constructor", "constructor", ""]]);
  assert.deepEqual(agentNames("scout", { scout: "mapper" }), { label: "mapper", ownName: "scout" });
  assert.equal(agentLabel("scout", {}), "scout");
  // In the On question a long given name is cut, never the own name: the longest name AgEnD lets a person give (80) still shows which agent it is.
  const long = "很長的名字".repeat(16);
  assert.equal([...long].length, 80);
  assert.equal(agentLabel(id, { [id]: long }), `${[...long].slice(0, GIVEN_NAME_SHOWN).join("")}… (windows-0a1b2c3d)`);
  assert.equal(agentLabel(id, { [id]: "x".repeat(GIVEN_NAME_SHOWN) }), `${"x".repeat(GIVEN_NAME_SHOWN)} (windows-0a1b2c3d)`);
  assert.ok(en.browsers.confirmTitle.replace("{agent}", () => agentLabel(id, { [id]: long })).endsWith("(windows-0a1b2c3d) use its own browser?"));
  // The given name can be changed, also at the agent's own request; the agent's own name cannot. So a name that
  // reads as another agent, or as something else in the question, still shows which agent it is.
  assert.equal(agentLabel(id, { [id]: "every agent" }), "every agent (windows-0a1b2c3d)");
  assert.equal(agentLabel("scout", { scout: "mapper" }), "mapper (scout)");
  assert.equal(en.browsers.confirmTitle.replace("{agent}", () => agentLabel(id, { [id]: "小幫手" })), "Let 小幫手 (windows-0a1b2c3d) use its own browser?");
});

test("agents whose name cannot be a folder's name are not listed, and the panel says how many and that they get no browser", () => {
  for (const strings of [en, stringsFor("zh-TW")]) {
    const said = browsersView("running", [off("scout")], strings, true, true, {}, {}, 2).empty;
    assert.equal(said, strings.browsers.unlisted.replace("{count}", "2"));
    assert.match(said, /2/);
    // With no agent listed at all, both sentences are there.
    assert.equal(browsersView("running", [], strings, true, true, {}, {}, 1).empty, `${strings.browsers.none} ${strings.browsers.unlisted.replace("{count}", "1")}`);
    assert.equal(browsersView("running", [off("scout")], strings, true, true, {}, {}, 0).empty, "");
    // Before the fleet is proven and running its agents are not read, so nothing is said of them.
    assert.equal(browsersView("stopped", [], strings, true, true, {}, {}, 3).empty, strings.browsers.notRunning);
  }
});

test("S-599: a row that turns blocked while its browser is on shows the reason and Off, and neither the file nor the steps for setting it up by hand", () => {
  const blocked = ["read-only", "persistent", "other-cli", "other-computer", "same-name", "work-folder", "detect-again", "cli-too-old", "sign-in", "unknown"] as const;
  const facts = { ...Object.fromEntries(blocked.map(fact => [`a-${fact}`, fact])), scout: "automatic", linux: "manual" } as Record<string, (typeof blocked)[number] | "automatic" | "manual">;
  for (const strings of [en, stringsFor("zh-TW")]) {
    const words = strings.browsers, rows = Object.fromEntries(browsersView("running", [...blocked.map(fact => on(`a-${fact}`)), on("scout"), on("linux")], strings, true, true, facts).rows.map(row => [row.agent, row]));
    for (const fact of blocked) {
      const row = rows[`a-${fact}`]!;
      assert.deepEqual([row.action, row.detail, row.configPath, row.howTo, row.restartNote], ["off", words.blocked[fact], "", "", ""], fact);
    }
    // A browser that is on for an agent that may have one is shown as before: the file, and what stands under it.
    assert.deepEqual([rows.scout!.configPath, rows.scout!.howTo, rows.scout!.restartNote], [on("scout").configPath, words.automatic, ""]);
    assert.deepEqual([rows.linux!.configPath, rows.linux!.howTo, rows.linux!.restartNote], [on("linux").configPath, words.howTo, words.restartNote]);
  }
});

test("S-599: while the fleet is not known to be running, a browser that is still on has Off and nothing else: no file, no steps", () => {
  // The facts are not read in that state, so an agent that AgEnD serves by itself must not be shown the steps for setting it up by hand.
  const facts = { scout: "automatic", linux: "manual" } as const;
  for (const strings of [en, stringsFor("zh-TW")]) {
    for (const row of browsersView("unclear", [on("scout"), on("linux")], strings, true, true, facts).rows)
      assert.deepEqual([row.action, row.configPath, row.howTo, row.restartNote, row.detail], ["off", "", "", "", ""], row.agent);
    // Proven and running again: each row is back as it was.
    const rows = Object.fromEntries(browsersView("running", [on("scout"), on("linux")], strings, true, true, facts).rows.map(row => [row.agent, row]));
    assert.deepEqual([rows.scout!.configPath, rows.scout!.howTo], [on("scout").configPath, strings.browsers.automatic]);
    assert.deepEqual([rows.linux!.configPath, rows.linux!.howTo, rows.linux!.restartNote], [on("linux").configPath, strings.browsers.howTo, strings.browsers.restartNote]);
  }
});
