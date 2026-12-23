import assert from "node:assert/strict";
import { test } from "node:test";
import { CONFIG_ENV, ConfigError, inheritedDaemonEnv, loadShellConfig, parseShellConfig } from "../../src/config.js";

/** The files that exist, for the configuration's one path that must name a file. */
const isFile = (path: string): boolean => path === "/opt/chromium/chrome";

const noFile = (): string => { throw new Error("no file should be read"); };

test("with no configuration the shell is pointed at the person's own fleet", () => {
  assert.deepEqual(loadShellConfig({ env: {}, homedir: "/home/ann", readFile: noFile, isFile }),
    { runtime: { kind: "local", agendHome: "/home/ann/.agend", agendCommand: "agend" } });
  assert.deepEqual(loadShellConfig({ env: { AGEND_HOME: "/srv/fleet" }, homedir: "/home/ann", readFile: noFile, isFile }).runtime.agendHome, "/srv/fleet");
  assert.throws(() => loadShellConfig({ env: { AGEND_HOME: "relative/home" }, homedir: "/home/ann", readFile: noFile, isFile }), ConfigError);
});

test("a configuration file replaces the default, and is read from the named path only", () => {
  const read: string[] = [];
  const config = loadShellConfig({
    env: { [CONFIG_ENV]: "/tmp/x/desktop.json", AGEND_HOME: "/ignored" },
    homedir: "/home/ann",
    readFile: path => { read.push(path); return JSON.stringify({ runtime: { kind: "local", agendHome: "/tmp/x/ag", agendCommand: "/repo/launcher/agend", env: { PATH: "/usr/bin", HOME: "/tmp/x/hm" } } }); },
    isFile,
  });
  assert.deepEqual(read, ["/tmp/x/desktop.json"]);
  assert.deepEqual(config, { runtime: { kind: "local", agendHome: "/tmp/x/ag", agendCommand: "/repo/launcher/agend", env: { PATH: "/usr/bin", HOME: "/tmp/x/hm" } } });
});

test("a broken configuration is refused, never replaced by the default fleet", () => {
  const sources = (text: string | Error) => ({
    env: { [CONFIG_ENV]: "/tmp/x/desktop.json" }, homedir: "/home/ann",
    readFile: (): string => { if (text instanceof Error) throw text; return text; },
    isFile,
  });
  const bad: Array<[string, string | Error]> = [
    ["unreadable", new Error("ENOENT")],
    ["not JSON", "{"],
    ["not an object", "[]"],
    ["no runtime", "{}"],
    ["unknown top key", JSON.stringify({ runtime: { kind: "local", agendHome: "/a" }, extra: 1 })],
    ["misspelt key", JSON.stringify({ runtime: { kind: "local", agendHome: "/a", agendHomee: "/b" } })],
    ["other kind", JSON.stringify({ runtime: { kind: "wsl", agendHome: "/a" } })],
    ["relative home", JSON.stringify({ runtime: { kind: "local", agendHome: "a/b" } })],
    ["home with ..", JSON.stringify({ runtime: { kind: "local", agendHome: "/a/../b" } })],
    ["missing home", JSON.stringify({ runtime: { kind: "local" } })],
    ["shell line as command", JSON.stringify({ runtime: { kind: "local", agendHome: "/a", agendCommand: "agend; rm -rf /" } })],
    ["relative command", JSON.stringify({ runtime: { kind: "local", agendHome: "/a", agendCommand: "./agend" } })],
    ["env not strings", JSON.stringify({ runtime: { kind: "local", agendHome: "/a", env: { A: 1 } } })],
    // A name no system allows. (A name with a space or a parenthesis is a name: Windows has `ProgramFiles(x86)`.)
    ["env bad name", JSON.stringify({ runtime: { kind: "local", agendHome: "/a", env: { "A=B": "x" } } })],
  ];
  for (const [what, text] of bad) assert.throws(() => loadShellConfig(sources(text)), ConfigError, what);
  assert.throws(() => loadShellConfig({ env: { [CONFIG_ENV]: "relative.json" }, homedir: "/home/ann", readFile: noFile, isFile }), ConfigError);
});

test("an error about the configuration names the file, not its contents", () => {
  try {
    parseShellConfig('{"runtime": {"kind": "local", "agendHome": "/a", "env": {"TOKEN": 5}}}', "/tmp/x/desktop.json", isFile);
    assert.fail("should have thrown");
  } catch (err) {
    assert.ok(err instanceof ConfigError);
    assert.match(err.message, /\/tmp\/x\/desktop\.json/);
    assert.ok(!err.message.includes("TOKEN"));
  }
});

test("a daemon that inherits the shell's environment gets none of Electron's or the shell's own variables", () => {
  const out = inheritedDaemonEnv({
    PATH: "/usr/bin", HOME: "/home/ann", LANG: "zh_TW.UTF-8", NODE_OPTIONS: "--max-old-space-size=4096",
    ELECTRON_RUN_AS_NODE: "1", ELECTRON_ENABLE_LOGGING: "1", AGEND_DESKTOP_CONFIG: "/x.json", CHROME_DESKTOP: "agend.desktop",
    ORIGINAL_XDG_CURRENT_DESKTOP: "GNOME", UNSET: undefined, AGEND_HOME: "/elsewhere",
  });
  assert.deepEqual(out, { PATH: "/usr/bin", HOME: "/home/ann", LANG: "zh_TW.UTF-8", NODE_OPTIONS: "--max-old-space-size=4096", AGEND_HOME: "/elsewhere" });
});

test("a Chromium for agents' browsers may be named, by absolute path, and nothing else about them is configurable", () => {
  const base = '"runtime": {"kind": "local", "agendHome": "/a"}';
  assert.equal(parseShellConfig(`{${base}}`, "/x.json", isFile).agentBrowser, undefined);
  assert.deepEqual(parseShellConfig(`{${base}, "agentBrowser": {}}`, "/x.json", isFile).agentBrowser, {});
  assert.deepEqual(parseShellConfig(`{${base}, "agentBrowser": {"chromium": "/opt/chromium/chrome"}}`, "/x.json", isFile).agentBrowser, { chromium: "/opt/chromium/chrome" });
  for (const bad of ['{"chromium": "chrome"}', '{"chromium": "./chrome"}', '{"chromium": 5}', '{"chromium": "/opt/../chrome"}', '{"userDataDir": "/home/x/.config/google-chrome"}', '{"on": ["alpha"]}', '[]', '"yes"']) {
    assert.throws(() => parseShellConfig(`{${base}, "agentBrowser": ${bad}}`, "/x.json", isFile), ConfigError, bad);
  }
  // A path that names no file is refused with the reason, and never replaced by something else in silence.
  assert.throws(() => parseShellConfig(`{${base}, "agentBrowser": {"chromium": "/opt/chromium/missing"}}`, "/x.json", isFile),
    (err: unknown) => err instanceof ConfigError && err.message === "/x.json: agentBrowser.chromium names /opt/chromium/missing, which is not a file");
  assert.throws(() => parseShellConfig(`{${base}, "agentBrowser": {"chromium": "/opt/chromium"}}`, "/x.json", isFile), ConfigError, "a folder is not a file");
});

test("Node and the entry are named together, by absolute path, or not at all", () => {
  const withRuntime = (extra: string): string => `{"runtime": {"kind": "local", "agendHome": "/a"${extra}}}`;
  const both = parseShellConfig(withRuntime(', "node": "/opt/node/bin/node", "entry": "/opt/agend/dist/cli.js"'), "/x.json", isFile).runtime;
  assert.deepEqual([both.node, both.entry], ["/opt/node/bin/node", "/opt/agend/dist/cli.js"]);
  assert.deepEqual([parseShellConfig(withRuntime(""), "/x.json", isFile).runtime.node, parseShellConfig(withRuntime(""), "/x.json", isFile).runtime.entry], [undefined, undefined]);
  for (const bad of [', "node": "/opt/node/bin/node"', ', "entry": "/opt/agend/dist/cli.js"', ', "node": "node", "entry": "/opt/agend/dist/cli.js"', ', "node": "/opt/node/bin/node", "entry": "dist/cli.js"', ', "node": 5, "entry": "/e"']) {
    assert.throws(() => parseShellConfig(withRuntime(bad), "/x.json", isFile), ConfigError, bad);
  }
});

test("the daemon's environment may hold every name a system allows, and none it does not", () => {
  const withEnv = (env: Record<string, unknown> | unknown[]): string => JSON.stringify({ runtime: { kind: "local", agendHome: "/a", env } });
  // Windows' own: the first run of the app on Windows was refused for the first of these.
  const windows = { "ProgramFiles(x86)": "C:\\Program Files (x86)", Path: "C:\\Windows", "CommonProgramFiles(x86)": "C:\\x", "A-B.C": "1", _: "", "1ST": "x" };
  assert.deepEqual(parseShellConfig(withEnv(windows), "/x.json", isFile).runtime.env, windows);
  for (const bad of [{ "": "x" }, { "A=B": "x" }, { "A\0B": "x" }, { A: "x\0y" }, { A: 5 }, { A: null }, ["A"]]) {
    assert.throws(() => parseShellConfig(withEnv(bad), "/x.json", isFile), ConfigError, JSON.stringify(bad));
  }
});

test("the agents' browsers can be switched off altogether in the settings, by true or false and nothing else", () => {
  const withBrowser = (value: string): string => `{"runtime": {"kind": "local", "agendHome": "/a"}, "agentBrowser": ${value}}`;
  assert.deepEqual(parseShellConfig(withBrowser('{"enabled": false}'), "/x.json", isFile).agentBrowser, { enabled: false });
  assert.deepEqual(parseShellConfig(withBrowser('{"enabled": true, "chromium": "/opt/chromium/chrome"}'), "/x.json", isFile).agentBrowser, { chromium: "/opt/chromium/chrome", enabled: true });
  assert.deepEqual(parseShellConfig(withBrowser("{}"), "/x.json", isFile).agentBrowser, {});
  for (const bad of ['{"enabled": "off"}', '{"enabled": 0}', '{"enabled": null}', '{"on": false}']) assert.throws(() => parseShellConfig(withBrowser(bad), "/x.json", isFile), ConfigError, bad);
});

test("the app's data folder may be named in the settings, by absolute path", () => {
  const withDir = (value: string): string => `{"dataDir": ${value}, "runtime": {"kind": "local", "agendHome": "/a"}}`;
  assert.equal(parseShellConfig(withDir('"/opt/test/data/app"'), "/x.json", isFile).dataDir, "/opt/test/data/app");
  assert.equal(parseShellConfig('{"runtime": {"kind": "local", "agendHome": "/a"}}', "/x.json", isFile).dataDir, undefined);
  for (const bad of ['"data/app"', '"/opt/../app"', "5", "null", '""']) assert.throws(() => parseShellConfig(withDir(bad), "/x.json", isFile), ConfigError, bad);
});
