import assert from "node:assert/strict";
import { fork, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { FromHelper } from "../../src/agent-browser/helper.js";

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

interface Rig { dir: string; dataDir: string; browser: string; helper: ChildProcess; messages: FromHelper[]; next: (type: FromHelper["type"]) => Promise<FromHelper>; exited: Promise<number | null> }

function rig(): Rig {
  const dir = mkdtempSync(join(tmpdir(), "agd-unit-"));
  const browser = join(dir, "fake-chrome");
  writeFileSync(browser, FAKE_BROWSER);
  chmodSync(browser, 0o755);
  const helper = fork(helperPath, ["--agend-agent-browser-helper"], { stdio: ["ignore", "ignore", "ignore", "ipc"], env: { PATH: process.env.PATH ?? "", HOME: dir } });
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
    assert.equal(statSync(started.configPath).mode & 0o777, 0o600);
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
    rmSync(r.dir, { recursive: true, force: true });
  }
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
    rmSync(r.dir, { recursive: true, force: true });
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
    rmSync(closed.dir, { recursive: true, force: true });
  }
  const bad = rig();
  try {
    bad.helper.send({ type: "start", agent: "../escape", dataDir: bad.dataDir, browser: { path: bad.browser, kind: "chromium" } });
    assert.deepEqual(await bad.next("failed"), { type: "failed", agent: "../escape", message: "not an agent name" });
    assert.equal(await bad.exited, 1);
    assert.equal(existsSync(bad.dataDir), false);
  } finally {
    bad.helper.kill("SIGKILL");
    rmSync(bad.dir, { recursive: true, force: true });
  }
});
