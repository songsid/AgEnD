import assert from "node:assert/strict";
import { fork, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { FromHelper } from "../../src/agent-browser/helper.js";
import { assertMode } from "./paths.js";

const helperPath = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "agent-browser", "helper.js");

/**
 * A stand-in browser: it notes its process id beside its profile, and quits when it reads Browser.close on descriptor 3.
 * Asked for its targets it names one page on descriptor 4, as a browser with its window open does.
 */
const FAKE_BROWSER = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const profile = process.argv.find(arg => arg.startsWith("--user-data-dir=")).slice("--user-data-dir=".length);
fs.writeFileSync(path.join(path.dirname(profile), "browser.pid"), String(process.pid));
const input = fs.createReadStream(null, { fd: 3 });
let seen = "";
let read = 0;
input.on("data", chunk => {
  seen += chunk;
  for (let end = seen.indexOf("\\0", read); end !== -1; end = seen.indexOf("\\0", read)) {
    const message = JSON.parse(seen.slice(read, end));
    read = end + 1;
    if (message.method === "Target.getTargets") fs.writeSync(4, JSON.stringify({ id: message.id, result: { targetInfos: [{ targetId: "T1", type: "page", url: "about:blank" }] } }) + "\\0");
  }
  if (seen.includes("Browser.close")) process.exit(0);
});
input.on("end", () => process.exit(0));
setInterval(() => {}, 1000);
`;

/**
 * A stand-in browser that is still starting: it never names a page, and it does not leave when its pipe ends. It
 * leaves only when it is told to (Browser.close), and notes that beside its profile. Whoever stops it must say so.
 * It has a lifetime of its own, longer than the test's limit: if the helper ever leaves it behind again, it ends by
 * itself and cannot outlive the suite. The test also ends it by its process id, whatever the test found.
 */
const STARTING_BROWSER = `#!/usr/bin/env node
const fs = require("fs"), path = require("path");
const profile = process.argv.find(arg => arg.startsWith("--user-data-dir=")).slice("--user-data-dir=".length);
fs.writeFileSync(path.join(path.dirname(profile), "browser.pid"), String(process.pid));
const input = fs.createReadStream(null, { fd: 3 });
let seen = "";
input.on("data", chunk => { seen += chunk; if (seen.includes("Browser.close")) { fs.writeFileSync(path.join(path.dirname(profile), "asked-to-quit"), "yes"); process.exit(0); } });
input.on("end", () => { /* nobody is there any more: this one stays, as a browser might */ });
process.on("SIGTERM", () => { fs.writeFileSync(path.join(path.dirname(profile), "ended-by-signal"), "yes"); process.exit(0); });
setTimeout(() => process.exit(0), 45000);
`;

/**
 * The stand-in browsers are scripts with a "#!" line, which Windows does not start as a program. There this is loaded
 * into the helper before its own code (S-500): the start of exactly that file becomes a start of Node with that file.
 * The arguments, the environment and the pipes stay the ones the helper gives. Elsewhere nothing is loaded.
 */
const startThroughNode = (browser: string): string => `
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
const spawn = childProcess.spawn, browser = ${JSON.stringify(browser)};
childProcess.spawn = (file, args, options) => file === browser ? spawn(process.execPath, [file, ...args], options) : spawn(file, args, options);
syncBuiltinESMExports();
`;
const STARTS_SCRIPTS = process.platform !== "win32";
/** Windows lets go of a process's files a moment after its end. */
const remove = (dir: string): void => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });

interface Rig { dir: string; dataDir: string; browser: string; helper: ChildProcess; messages: FromHelper[]; next: (type: FromHelper["type"]) => Promise<FromHelper>; exited: Promise<number | null> }

function rig(source: string = FAKE_BROWSER): Rig {
  const dir = mkdtempSync(join(tmpdir(), "agd-unit-"));
  const browser = join(dir, "fake-chrome");
  writeFileSync(browser, source);
  chmodSync(browser, 0o755);
  const preload = join(dir, "start-through-node.mjs");
  if (!STARTS_SCRIPTS) writeFileSync(preload, startThroughNode(browser));
  const execArgv = [...process.execArgv, ...(STARTS_SCRIPTS ? [] : ["--import", pathToFileURL(preload).href])];
  const helper = fork(helperPath, ["--agend-agent-browser-helper"], { execArgv, stdio: ["ignore", "ignore", "ignore", "ipc"], env: { PATH: process.env.PATH ?? "", HOME: dir } });
  const messages: FromHelper[] = [];
  const waiting: Array<{ type: string; resolve: (message: FromHelper) => void }> = [];
  helper.on("message", message => {
    messages.push(message as FromHelper);
    for (const waiter of waiting.splice(0)) {
      if (waiter.type === (message as FromHelper).type) waiter.resolve(message as FromHelper);
      else waiting.push(waiter);
    }
  });
  const next = (type: FromHelper["type"]): Promise<FromHelper> => {
    const already = messages.find(message => message.type === type);
    return already ? Promise.resolve(already) : new Promise(resolve => waiting.push({ type, resolve }));
  };
  const exited = new Promise<number | null>(resolve => helper.once("exit", code => resolve(code)));
  return { dir, dataDir: join(dir, "agent-browsers"), browser, helper, messages, next, exited };
}
const isAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (what: () => boolean, ms = 5000): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (what()) return true; await new Promise(resolve => setTimeout(resolve, 25)); }
  return what();
};
/** The stand-in browser's process id, once it has started far enough to note it. */
async function browserPidIn(dataDir: string): Promise<number> {
  const file = join(dataDir, "scout", "browser.pid");
  assert.ok(await until(() => existsSync(file) && readFileSync(file, "utf-8") !== ""), "the stand-in browser did not start");
  return Number(readFileSync(file, "utf-8"));
}

test("the helper starts the agent's browser, reports the config file's path and nothing secret, and stops on request", async () => {
  const r = rig();
  try {
    r.helper.send({ type: "start", agent: "scout", dataDir: r.dataDir, browser: { path: r.browser, kind: "chromium" } });
    const started = await r.next("started") as Extract<FromHelper, { type: "started" }>;
    assert.deepEqual(started, { type: "started", agent: "scout", configPath: join(r.dataDir, "scout", "playwright-mcp.json"), profileDir: join(r.dataDir, "scout", "profile") });
    assertMode(started.configPath, 0o600);
    const secret = (JSON.parse(readFileSync(started.configPath, "utf-8")) as { browser: { cdpHeaders: { Authorization: string } } }).browser.cdpHeaders.Authorization.slice(7);
    assert.ok(secret.length === 43 && !JSON.stringify(r.messages).includes(secret), "the secret crossed the channel");
    const browserPid = await browserPidIn(r.dataDir);
    assert.ok(isAlive(browserPid));
    // A second start to the same helper is ignored: one browser per helper.
    r.helper.send({ type: "start", agent: "mapper", dataDir: r.dataDir, browser: { path: r.browser, kind: "chromium" } });
    r.helper.send({ type: "stop" });
    assert.deepEqual(await r.next("ended"), { type: "ended", agent: "scout" });
    assert.equal(await r.exited, 0);
    assert.ok(await until(() => !isAlive(browserPid)));
    assert.equal(existsSync(started.configPath), false);
    assert.equal(existsSync(join(r.dataDir, "mapper")), false);
  } finally {
    r.helper.kill("SIGKILL");
    remove(r.dir);
  }
});

test("Off while the browser is still starting: the browser is told to quit and is gone before the helper says it ended", async () => {
  for (const how of ["stop", "parent gone"] as const) {
    const r = rig(STARTING_BROWSER);
    let browserPid = 0;
    try {
      r.helper.send({ type: "start", agent: "scout", dataDir: r.dataDir, browser: { path: r.browser, kind: "chromium" } });
      browserPid = await browserPidIn(r.dataDir);
      await new Promise(resolve => setTimeout(resolve, 300));          // the start is waiting for the first page
      assert.equal(r.messages.length, 0, "nothing was reported yet: no session exists");
      if (how === "stop") r.helper.send({ type: "stop" });
      else r.helper.disconnect();
      const code = await r.exited;
      // When the helper is gone, so is the browser: it was told to quit, not left to notice a lost pipe.
      const gone = !isAlive(browserPid);
      // Seen gone: its number is forgotten, so that the clean-up below never sends a signal to a number that by
      // then could be another process's.
      if (gone) browserPid = 0;
      assert.equal(gone, true, `${how}: the browser outlived its helper`);
      assert.equal(existsSync(join(r.dataDir, "scout", "asked-to-quit")), true, `${how}: the browser was asked to quit`);
      assert.equal(existsSync(join(r.dataDir, "scout", "ended-by-signal")), false);
      assert.equal(code, 0);
      if (how === "stop") assert.deepEqual(r.messages, [{ type: "ended", agent: "scout" }], "ended, and never 'started' or 'failed'");
      assert.equal(existsSync(join(r.dataDir, "scout", "playwright-mcp.json")), false);
    } finally {
      r.helper.kill("SIGKILL");
      // Whatever the test found: the stand-in is not left running. It ignores a lost pipe on purpose, so it is ended by its id.
      if (browserPid > 0) { try { process.kill(browserPid, "SIGKILL"); } catch { /* gone already, as it should be */ } }
      remove(r.dir);
    }
  }
});

test("the test's own stand-in browser cannot outlive the suite: a helper that leaves it behind is cleaned up after, and the stand-in ends by itself", { skip: process.platform === "win32" && "on Windows a killed helper normally takes the browser it started with it, so there is none left to clean up" }, async () => {
  // What a return of the fault would look like: the helper is gone at once (here: killed), and the stand-in, which
  // ignores a lost pipe, is still there.
  const r = rig(STARTING_BROWSER);
  let browserPid = 0;
  try {
    r.helper.send({ type: "start", agent: "scout", dataDir: r.dataDir, browser: { path: r.browser, kind: "chromium" } });
    browserPid = await browserPidIn(r.dataDir);
    r.helper.kill("SIGKILL");
    await r.exited;
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal(isAlive(browserPid), true, "left behind, as this stand-in is made to be");
  } finally {
    r.helper.kill("SIGKILL");
    if (browserPid > 0) { try { process.kill(browserPid, "SIGKILL"); } catch { /* gone */ } }
    remove(r.dir);
  }
  // The same clean-up the test above runs in every case leaves nothing.
  assert.ok(await until(() => !isAlive(browserPid)), "the stand-in was ended by the clean-up");
  // And without any clean-up it would end by itself: its lifetime is its own, and it is longer than a test may take (30 s).
  assert.match(STARTING_BROWSER, /setTimeout\(\(\) => process\.exit\(0\), 45000\)/);
  assert.ok(!STARTING_BROWSER.includes("setInterval"));
});

test("when the shell goes away, the helper ends the browser and deletes the secret", async () => {
  const r = rig();
  try {
    r.helper.send({ type: "start", agent: "scout", dataDir: r.dataDir, browser: { path: r.browser, kind: "chromium" } });
    const started = await r.next("started") as Extract<FromHelper, { type: "started" }>;
    const browserPid = await browserPidIn(r.dataDir);
    r.helper.disconnect();           // what the helper sees when its parent is gone
    await r.exited;
    assert.ok(await until(() => !isAlive(browserPid)), "the browser outlived the shell");
    assert.equal(existsSync(started.configPath), false);
  } finally {
    r.helper.kill("SIGKILL");
    remove(r.dir);
  }
});

test("a browser that goes away by itself ends the helper; a start that cannot work is reported in fixed words", async () => {
  const closed = rig();
  try {
    closed.helper.send({ type: "start", agent: "scout", dataDir: closed.dataDir, browser: { path: closed.browser, kind: "chromium" } });
    const started = await closed.next("started") as Extract<FromHelper, { type: "started" }>;
    process.kill(await browserPidIn(closed.dataDir), "SIGKILL");     // the person closed the window
    assert.deepEqual(await closed.next("ended"), { type: "ended", agent: "scout" });
    assert.equal(await closed.exited, 0);
    assert.equal(existsSync(started.configPath), false);
  } finally {
    closed.helper.kill("SIGKILL");
    remove(closed.dir);
  }
  const bad = rig();
  try {
    bad.helper.send({ type: "start", agent: "../escape", dataDir: bad.dataDir, browser: { path: bad.browser, kind: "chromium" } });
    assert.deepEqual(await bad.next("failed"), { type: "failed", agent: "../escape", message: "not an agent name" });
    assert.equal(await bad.exited, 1);
    assert.equal(existsSync(bad.dataDir), false);
  } finally {
    bad.helper.kill("SIGKILL");
    remove(bad.dir);
  }
});
