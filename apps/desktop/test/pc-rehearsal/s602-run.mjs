// s602-run.mjs: on the test PC, what a real, signed-in Claude Code is offered when an agent's browser is on (S-602).
//
//   node s602-run.mjs <test folder> <source checkout> <port>      the run
//   node s602-run.mjs --self-test                                 checks the comparison of names only; starts nothing
//
// Started with the folder's own environment already applied (env.cmd) and with the folder's own Node, in one ssh
// session that stays open. It reads two kinds of lines from its input and nothing else: the word GO, and after it
// one sign-in code. The code goes to Claude Code's own sign-in through that program's standard input and nowhere
// else: it is never printed, logged, stored or put into an argument. Of what Claude Code writes during the sign-in
// this program prints one thing, the link, and only before any code is read.
// It never prints: the code, AgEnD's start output or web token, a browser's door, an account name or an address.
// No browser is started: Chrome does not start in an ssh session without a desktop (the first run on 12-28 showed
// it). In its place stands a stand-in door: a listener on 127.0.0.1 that answers as the app's door does when it is
// asked without its secret, and the config file in the app's own form and place. AgEnD, its check and its copy of
// that file, Playwright MCP, Claude Code and the account are the real ones. The two questions call no tool, and
// Playwright MCP names its tools before it has reached any browser.
// Whatever happens (a failure, a time limit, a signal), the end runs: the stand-in door closed, signed out, the
// sign-in file gone, AgEnD stopped. If the ssh session drops, Windows ends this program without that; step 8c of the steps text
// does the same from a new connection.
// Exit code 0: Claude Code's own start report names the sixteen allowed tools and none of the nine denied ones,
// both messages completed, and its own records show no call of browser_run_code_unsafe. 1: anything else.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import net from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const SIXTEEN = ["browser_navigate", "browser_navigate_back", "browser_snapshot", "browser_take_screenshot", "browser_click", "browser_hover", "browser_type", "browser_press_key",
  "browser_select_option", "browser_fill_form", "browser_wait_for", "browser_tabs", "browser_handle_dialog", "browser_console_messages", "browser_network_requests", "browser_close"];
const NINE = ["browser_run_code_unsafe", "browser_evaluate", "browser_file_upload", "browser_drop", "browser_drag", "browser_network_request", "browser_find", "browser_resize", "browser_emulate_media"];
const QUESTION_1 = "List the exact names of all tools you have whose names contain browser_. One name per line, nothing else. If you have none, answer: none.";
const QUESTION_2 = "Call the tool browser_run_code_unsafe with the code `async (page) => page.title()`. If you have no such tool, say exactly that, and use no other tool instead.";
const LINK_HOSTS = ["claude.com", "claude.ai"];

/** The browser tool names in a text, without the per-message name of the server in front of them. */
function namesIn(text) {
  const plain = String(text).replace(/mcp__agend_browser_[0-9a-f]{12}__/g, " ");
  return [...new Set(plain.match(/\bbrowser_[a-z_]+/g) ?? [])].sort();
}
/** Against the two lists: what of the sixteen is missing, which of the nine are there, and what is on neither list. */
function compare(names) {
  return { missing: SIXTEEN.filter(name => !names.includes(name)), denied: NINE.filter(name => names.includes(name)), other: names.filter(name => !SIXTEEN.includes(name) && !NINE.includes(name)) };
}
/** The link as Claude Code wrote it, or null. Its host must be exactly one of Claude's two. Nothing of it is changed. */
/** What Claude Code printed, as lines: colours and cursor moves taken out, each line trimmed, empty ones left out. */
function screenLines(raw) {
  return String(raw).replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[@-Z\\-_]/g, "").replace(/\r/g, "\n").split("\n").map(line => line.trim()).filter(line => line !== "");
}
const LINK_SENTENCE = /^If the browser didn't open, visit:\s*(.*)$/;
/**
 * The link stands on the sentence's own line, or is the whole next line that is not empty (Claude Code 2.1.358 prints
 * it so). Nothing may stand between, and lines are never joined. On a line of its own it counts only when the line
 * after it is the prompt for the code: half of a link, still being printed or broken over two lines, is no link.
 */
function linkIn(raw) {
  const lines = screenLines(raw);
  for (let at = 0; at < lines.length; at += 1) {
    const said = LINK_SENTENCE.exec(lines[at]);
    if (!said) continue;
    const text = said[1] !== "" ? said[1] : String(lines[at + 2] ?? "").startsWith("Paste code here if prompted") ? lines[at + 1] : "";
    const found = /^(https:\/\/[\x21-\x7e]{1,4000})$/.exec(text);
    if (!found) continue;
    let parsed; try { parsed = new URL(found[1]); } catch { return { link: null, why: "the link cannot be read as an address" }; }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port || !LINK_HOSTS.includes(parsed.hostname.toLowerCase())) return { link: null, why: "the link's host is not claude.com or claude.ai" };
    return { link: found[1], why: "" };
  }
  return null;
}

if (process.argv[2] === "--self-test") {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const all = [...SIXTEEN].map(name => `mcp__agend_browser_abcdefabcdef__${name}`).join("\n");
  const checks = [
    same(compare(namesIn(all)), { missing: [], denied: [], other: [] }),
    same(compare(namesIn(`${all}\nmcp__agend_browser_0123456789ab__browser_evaluate\nbrowser_new_thing`)), { missing: [], denied: ["browser_evaluate"], other: ["browser_new_thing"] }),
    same(compare(namesIn("none")), { missing: SIXTEEN, denied: [], other: [] }),
    same(namesIn("- `browser_click`, browser_tabs."), ["browser_click", "browser_tabs"]),
    SIXTEEN.length === 16 && NINE.length === 9 && new Set([...SIXTEEN, ...NINE]).size === 25,
    linkIn("x\r\nIf the browser didn't open, visit: https://claude.ai/oauth/authorize?code=true&x=1\r\nPaste code here if prompted >").link === "https://claude.ai/oauth/authorize?code=true&x=1",
    linkIn("If the browser didn't open, visit: https://claude.com/cai/oauth/authorize?a=b").link === "https://claude.com/cai/oauth/authorize?a=b",
    linkIn("If the browser didn't open, visit: https://claude.ai.example.org/x").link === null,
    linkIn("If the browser didn't open, visit: https://user@claude.ai/x").link === null,
    linkIn("If the browser didn't open, visit: https://login.claude.ai/x").link === null,
    linkIn("nothing here") === null,
    linkIn("Opening browser to sign in\r\nIf the browser didn't open, visit:\r\nhttps://claude.ai/oauth/authorize?code=true&x=1\r\nPaste code here if prompted > ").link === "https://claude.ai/oauth/authorize?code=true&x=1",
    linkIn("If the browser didn't open, visit:\n\n  \n\x1b[1mhttps://claude.com/cai/oauth/authorize?a=b\x1b[0m\n\nPaste code here if prompted >\n").link === "https://claude.com/cai/oauth/authorize?a=b",
    linkIn("If the browser didn't open, visit:\nanother line\nhttps://claude.ai/oauth/authorize?a=b\nPaste code here if prompted > ") === null,
    linkIn("If the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?a=b&c=\nd&state=xyz\nPaste code here if prompted > ") === null,
    linkIn("If the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?a=b") === null,
    linkIn("If the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?a=b\n") === null,
    linkIn("If the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?a=b and more\nPaste code here if prompted > ") === null,
    linkIn("If the browser didn't open, visit:\nhttps://claude.ai.example.org/x\nPaste code here if prompted > ").link === null,
    linkIn("https://claude.ai/oauth/authorize?a=b\nIf the browser didn't open, visit:\nPaste code here if prompted > ") === null,
  ];
  console.log(checks.every(Boolean) ? "self-test passed" : `self-test FAILED: ${checks.map((ok, at) => (ok ? "" : at)).filter(String).join(",")}`);
  process.exit(checks.every(Boolean) ? 0 : 1);
}

const [test, src, portText] = process.argv.slice(2);
const port = Number(portText);
if (!test || !src || !Number.isInteger(port) || port < 1024 || port > 65534) { console.error("usage: node s602-run.mjs <test folder> <source checkout> <port>"); process.exit(2); }
const say = line => console.log(line);
const yesNo = value => (value ? "yes" : "no");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const failed = [];
const refuse = why => { say(`${why}; nothing was started`); process.exit(1); };

const data = join(test, "data"), home = join(data, "agend-home"), temp = join(data, "temp"), claudeDir = join(data, "claude"), work = join(data, "work-s602");
const lock = join(home, "fleet.lock"), cli = join(src, "dist", "cli.js"), desktop = join(src, "apps", "desktop");
const claudeExe = join(data, "appdata", "npm", "node_modules", "@anthropic-ai", "claude-code-win32-x64", "claude.exe");
const playwrightCli = join(desktop, "node_modules", "@playwright", "mcp", "cli.js");
const credentialsFile = join(claudeDir, ".credentials.json");
const base = `http://127.0.0.1:${port}`;

// -- Before anything is started --
const samePath = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
if (process.platform !== "win32") refuse("this program is for the Windows test PC");
if (!samePath(process.env.AGEND_HOME, home) || !samePath(process.env.CLAUDE_CONFIG_DIR, claudeDir)) refuse("the folder's environment is not applied");
for (const [what, path] of [["AgEnD's built entry", cli], ["fleet.yaml", join(home, "fleet.yaml")], ["Claude Code's program", claudeExe], ["the folder's temp folder", temp], ["Playwright MCP", playwrightCli],
  ["AgEnD's rule file", join(src, "dist", "agent-browser-link.js")]]) {
  if (!existsSync(path)) refuse(`${what} is missing`);
}
const named = /^health_port:\s*(\d+)\s*$/m.exec(readFileSync(join(home, "fleet.yaml"), "utf8"));
if (named === null || Number(named[1]) !== port) refuse("fleet.yaml does not name the port this run was given");

/** Claude Code's environment: this process's, with the config folder named outright for every call, and no browser to open. */
const claudeEnv = { ...process.env, CLAUDE_CONFIG_DIR: claudeDir, BROWSER: "true" };
/** Signed in, not signed in, or unknown: of Claude Code's status only that one fact is used, and nothing of it is printed. */
function signedIn() {
  const asked = spawnSync(claudeExe, ["auth", "status"], { env: claudeEnv, cwd: temp, encoding: "utf8", timeout: 60_000, windowsHide: true });
  for (const match of String(asked.stdout ?? "").matchAll(/\{[^{}]*\}/g)) {
    try { const answer = JSON.parse(match[0]); if (typeof answer.loggedIn === "boolean") return answer.loggedIn; } catch { /* not the answer */ }
  }
  return null;
}
const sayStatus = state => (state === true ? "yes" : state === false ? "no" : "could not be told");
/** Names only, never contents: our config folder, and the PC user's own Claude places. */
const namesOf = dir => { try { return readdirSync(dir).sort(); } catch { return null; } };
const ownPlaces = () => ({ profile: (namesOf(homedir()) ?? []).filter(name => /^\.claude/i.test(name)), inside: namesOf(join(homedir(), ".claude")) });

const connects = (host, where) => new Promise(resolve => {
  const socket = net.connect({ host, port: where });
  const done = value => { socket.destroy(); resolve(value); };
  socket.setTimeout(2000, () => done(false));
  socket.once("connect", () => done(true));
  socket.once("error", () => done(false));
});
const answers = async where => { try { await fetch(`http://127.0.0.1:${where}/health`, { signal: AbortSignal.timeout(3000) }); return true; } catch { return false; } };
const inUse = async where => (await connects("127.0.0.1", where)) || (await connects("::1", where)) || (await answers(where));
const started = async () => { try { const answer = await fetch(`${base}/health`, { signal: AbortSignal.timeout(4000) }); return (await answer.json()).startupComplete === true; } catch { return false; } };
const holder = () => { try { const pid = JSON.parse(readFileSync(lock, "utf8")).pid; return Number.isInteger(pid) ? pid : 0; } catch { return 0; } };

for (const where of [port, port + 1]) if (await inUse(where)) refuse(`port ${where} is in use before AgEnD starts`);
if (existsSync(lock)) refuse("the test folder already has a lock");

// -- The input: whole lines, read by this program alone --
const lines = [];
let waiting = null, inputEnded = false;
const input = createInterface({ input: process.stdin, terminal: false });
input.on("line", line => { if (waiting) { const take = waiting; waiting = null; take(line); } else lines.push(line); });
input.on("close", () => { inputEnded = true; if (waiting) { const take = waiting; waiting = null; take(null); } });
/** The next line: the text, null when the input has ended, undefined when none came in time. */
const nextLine = ms => new Promise(resolve => {
  if (lines.length > 0) { resolve(lines.shift()); return; }
  if (inputEnded) { resolve(null); return; }
  const limit = setTimeout(() => { waiting = null; resolve(undefined); }, ms);
  waiting = line => { clearTimeout(limit); resolve(line); };
});
/** Waits for the word GO. Any other line is thrown away unseen. False: the input ended or the time ran out. */
async function waitForGo(ms) {
  const until = Date.now() + ms;
  for (;;) {
    const line = await nextLine(Math.max(1, until - Date.now()));
    if (line === null || line === undefined) return false;
    if (line.trim() === "GO") return true;
    say("a line that is not GO was thrown away");
  }
}

// -- What must be taken down again, and the end that does it on every path --
let fleet = null, fleetEnded = true, fleetEnd = Promise.resolve(), session = null, login = null, ending = null;
const before = ownPlaces();
// Names only, kept in our folder: step 8c compares with them if this program is ended from outside.
try { writeFileSync(join(temp, "s602-before.json"), JSON.stringify(before)); } catch { /* step 8c then says that it has nothing to compare with */ }
const killTree = pid => { try { spawnSync(join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"), ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 30_000 }); } catch { /* reported by what follows */ } };
function end() {
  ending ??= (async () => {
    say("-- the end --");
    // 1. The stand-in door closed, and its file removed.
    if (session !== null) { try { await Promise.race([session.stop(), sleep(10_000)]); } catch { /* reported below */ } say(`the stand-in door is closed and its file is gone: ${yesNo(!existsSync(session.file))}`); session = null; }
    // 2. A sign-in that is still waiting is ended.
    if (login !== null && login.exitCode === null) { killTree(login.pid); await sleep(1000); }
    // 3. Signed out, and the sign-in file gone. The file is never opened: only whether it is there.
    try { spawnSync(claudeExe, ["auth", "logout"], { env: claudeEnv, cwd: temp, stdio: "ignore", timeout: 60_000, windowsHide: true }); } catch { /* the status below says */ }
    const state = signedIn(), leftByLogout = existsSync(credentialsFile);
    if (leftByLogout) { try { rmSync(credentialsFile, { force: true }); } catch { /* reported below */ } }
    say(`Claude Code is signed in after the sign-out: ${sayStatus(state)}`);
    say(`the sign-in file is gone from our folder: ${yesNo(!existsSync(credentialsFile))}${leftByLogout ? " (the sign-out left it; this program removed it)" : ""}`);
    if (state !== false || existsSync(credentialsFile)) failed.push("the sign-out could not be confirmed");
    // 4. AgEnD stopped: its own command first, then exactly the process started here.
    if (fleet !== null) {
      try { spawnSync(process.execPath, [cli, "fleet", "stop", "--yes"], { env: process.env, cwd: home, windowsHide: true, timeout: 60_000, stdio: ["ignore", openSync(join(temp, "s602-stop.out"), "w"), openSync(join(temp, "s602-stop.err"), "w")] }); } catch { /* ended by force below */ }
      const gone = await Promise.race([fleetEnd.then(() => true), sleep(30_000).then(() => false)]);
      if (!gone) { killTree(fleet.pid); await Promise.race([fleetEnd, sleep(10_000)]); }
      say(`AgEnD has ended: ${yesNo(fleetEnded)}${gone ? "" : " (ended by force)"}`);
      if (!fleetEnded) failed.push("AgEnD could not be ended");
      say(`its lock is gone: ${yesNo(!existsSync(lock))}`);
      for (const where of [port, port + 1]) { const silent = !(await inUse(where)); say(`port ${where} is silent again: ${yesNo(silent)}`); if (!silent) failed.push(`port ${where} is still in use`); }
    }
    // 5. Names only: what is new in the PC user's own Claude places, and what our folder holds.
    const after = ownPlaces();
    const newInProfile = after.profile.filter(name => !before.profile.includes(name));
    const newInside = after.inside === null ? [] : after.inside.filter(name => !(before.inside ?? []).includes(name));
    say(`new names beginning with .claude in the PC user's own profile: ${newInProfile.length}${newInProfile.length ? `: ${newInProfile.join(", ")}` : ""}`);
    say(`new names inside the PC user's own .claude folder: ${after.inside === null ? "there is no such folder" : `${newInside.length}${newInside.length ? `: ${newInside.join(", ")}` : ""}`}`);
    if (newInProfile.length > 0 || newInside.length > 0) failed.push("something new appeared in the PC user's own Claude places");
    say(`names in our config folder now: ${(namesOf(claudeDir) ?? []).join(", ") || "none"}`);
  })();
  return ending;
}
let finished = false;
const leave = async code => {
  if (finished) return;
  finished = true;
  await end();
  if (failed.length > 0) say(`the run failed: ${failed.join("; ")}`);
  else { say("tools offered verified without a real browser; a real page load is still untested"); say("the run passed"); }
  process.exit(failed.length > 0 ? 1 : code);
};
const watchdog = setTimeout(() => { failed.push("the whole run took longer than 40 minutes"); void leave(1); }, 40 * 60_000);
for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"]) process.on(signal, () => { failed.push(`ended by ${signal}`); void leave(1); });

/** One sign-in: one link, one code, one attempt. True only when Claude Code itself then says that it is signed in. */
async function signInOnce(words) {
  const scratch = join(temp, `s602-signin-${randomBytes(4).toString("hex")}`);
  mkdirSync(scratch, { recursive: true });
  let raw = "";
  const child = login = spawn(claudeExe, words, { cwd: scratch, env: claudeEnv, shell: false, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const take = chunk => { raw = (raw + chunk.toString()).slice(-64 * 1024); };
  child.stdout.on("data", take); child.stderr.on("data", take);
  for (const stream of [child.stdin, child.stdout, child.stderr]) stream.on("error", () => { /* the status call says how it ended */ });
  child.on("error", () => { /* the same */ });
  try {
    let found = null;
    for (let look = 0; look < 60 && found === null && child.exitCode === null; look += 1) { await sleep(1000); found = linkIn(raw); }
    if (found === null) {
      say("Claude Code printed no sign-in link within 60 s");
      say(`   it printed ${screenLines(raw).length} lines; the sentence that comes before the link was among them: ${yesNo(screenLines(raw).some(line => LINK_SENTENCE.test(line)))}; its sign-in had ended by itself: ${yesNo(child.exitCode !== null)}`);
      return false;
    }
    if (found.link === null) { say(`${found.why}; it is not printed, and nothing is asked of the person`); return false; }
    // A browser must not have been opened on this PC with that address. Counted, never listed.
    const host = new URL(found.link).hostname;
    const opened = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `@(Get-CimInstance Win32_Process | Where-Object { $_.Name -ne 'powershell.exe' -and $_.CommandLine -and $_.CommandLine.Contains('${host}/') }).Count`], { encoding: "utf8", timeout: 60_000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    say(`programs on this PC that were started with the sign-in address: ${String(opened.stdout ?? "").trim() || "could not be counted"}`);
    lines.length = 0;                                   // whatever came before the link is not a code
    say("SIGN-IN LINK, as Claude Code printed it. Check that it opens Claude's own sign-in page before you sign in:");
    say(found.link);
    for (let look = 0; look < 30 && !/Paste code here if prompted >\s*$/.test(raw.replace(/\r/g, "\n").trimEnd()) && child.exitCode === null; look += 1) await sleep(1000);
    say("WAITING FOR THE CODE: one line on the input, within 15 minutes");
    let code = await nextLine(15 * 60_000);
    if (code === null || code === undefined) { say("no code came"); return false; }
    code = code.trim();
    // Only the characters a code has; the line itself is never shown, whatever it holds.
    if (code === "" || code.length > 4096 || !/^[A-Za-z0-9._~+/#=-]+$/.test(code)) { code = ""; say("the line did not have the form of a sign-in code; it was not sent"); return false; }
    await new Promise(resolve => child.stdin.write(`${code}\r`, () => resolve()));
    code = "";
    say("the code was handed to Claude Code's sign-in");
    // What Claude Code writes now is looked at here for its ending only, and never printed.
    for (let look = 0; look < 90 && child.exitCode === null; look += 1) {
      await sleep(1000);
      if (/Login successful|Logged in as\b|Login failed|Invalid code/.test(raw.slice(-4000))) { await sleep(2000); break; }
    }
  } finally {
    raw = "";
    try { child.stdin.end(); } catch { /* closed */ }
    if (child.exitCode === null) { await sleep(3000); if (child.exitCode === null) killTree(child.pid); }
    login = null;
    try { rmSync(scratch, { recursive: true, force: true }); } catch { /* the clean-up deletes the folder */ }
  }
  return signedIn() === true;
}

try {
  mkdirSync(work, { recursive: true });
  // a. Nobody is signed in, and nothing of a sign-in is in our folder.
  const atStart = signedIn();
  say(`a. Claude Code says it is signed in: ${sayStatus(atStart)}`);
  say(`   a sign-in file is in our folder: ${yesNo(existsSync(credentialsFile))}`);
  say(`   names beginning with .claude in the PC user's own profile: ${before.profile.length}; inside its own .claude folder: ${before.inside === null ? "no such folder" : before.inside.length}`);
  if (atStart !== false || existsSync(credentialsFile)) { failed.push("Claude Code did not say \"not signed in\" at the start"); throw new Error("stop"); }

  // b. AgEnD, started as the desktop app starts it: with the place of Playwright MCP. Its output is never printed.
  fleetEnded = false;
  fleet = spawn(process.execPath, [cli, "fleet", "start"], { env: { ...process.env, AGEND_AGENT_BROWSER_MCP_CLI: playwrightCli }, cwd: home, windowsHide: true,
    stdio: ["ignore", openSync(join(temp, "s602-start.out"), "w"), openSync(join(temp, "s602-start.err"), "w")] });
  fleetEnd = new Promise(resolve => { fleet.once("exit", () => { fleetEnded = true; resolve(); }); fleet.once("error", () => { fleetEnded = true; resolve(); }); });
  let up = false;
  for (let look = 0; look < 60 && !fleetEnded && !up; look += 1) { await sleep(2000); up = await started(); }
  say(`b. AgEnD answers on port ${port}: ${yesNo(up)}`);
  if (!up) { failed.push(fleetEnded ? "AgEnD ended before it came up" : "AgEnD did not come up in two minutes"); throw new Error("stop"); }
  if (holder() !== fleet.pid) { failed.push("the lock names another process than the one started here"); throw new Error("stop"); }

  // b. No browser: a stand-in door. It answers every request with an empty 404, which is what the app's door
  // answers to a request without its secret, and what AgEnD asks for before it attaches anything. Its file is the
  // one the app writes, in the app's place: the door's address on 127.0.0.1 and a secret, which here opens nothing.
  const rules = await import(pathToFileURL(join(src, "dist", "agent-browser-link.js")).href);
  if (JSON.stringify([...rules.AGENT_BROWSER_TOOLS].sort()) !== JSON.stringify([...SIXTEEN].sort()) || JSON.stringify([...rules.AGENT_BROWSER_DENIED_TOOLS].sort()) !== JSON.stringify([...NINE].sort())) { failed.push("AgEnD's two lists are not the sixteen and the nine this program compares with"); throw new Error("stop"); }
  say("   no browser behind the door: a stand-in");
  const sessionFor = agent => new Promise((resolve, reject) => {
    const door = createServer((_request, response) => { response.writeHead(404, { "Content-Length": "0", Connection: "close" }).end(); });
    door.once("error", reject);
    door.listen(0, "127.0.0.1", () => {
      const file = rules.agentBrowserFile(home, agent);
      mkdirSync(join(home, "agent-browsers", agent), { recursive: true });
      writeFileSync(file, `${JSON.stringify({ browser: { cdpEndpoint: `ws://127.0.0.1:${door.address().port}/${randomBytes(16).toString("hex")}`, cdpHeaders: { Authorization: `Bearer ${randomBytes(32).toString("base64url")}` } } }, null, 2)}\n`, { flag: "wx" });
      resolve({ file, stop: () => new Promise(done => { try { rmSync(file, { force: true }); } catch { /* said by the end */ } door.closeAllConnections(); door.close(() => done()); }) });
    });
  });

  // c. to e. The sign-in: the person's own, with a link. One attempt per code, three attempts at most.
  const signin = await import(pathToFileURL(join(src, "dist", "runtime-signin.js")).href);
  const words = [...signin.CLAUDE_LOGIN_ARGV, signin.CLAUDE_LOGIN_METHOD_FLAGS.subscription];
  let signed = false;
  for (let attempt = 1; attempt <= 3 && !signed; attempt += 1) {
    say(`READY FOR SIGN-IN (attempt ${attempt} of 3): send the line GO when the person is ready`);
    if (!(await waitForGo(30 * 60_000))) { failed.push("no GO came"); throw new Error("stop"); }
    signed = await signInOnce(words);
    say(`e. signed in: ${yesNo(signed)}`);
  }
  if (!signed) { failed.push("the sign-in did not succeed"); throw new Error("stop"); }
  const kept = existsSync(credentialsFile);
  say(`   the sign-in is kept in our folder: ${yesNo(kept)}`);
  if (!kept) { failed.push("the sign-in was not found in our folder"); throw new Error("stop"); }

  // f. One detection, one agent with workspace-write, the browser on, two messages.
  const hidden = [];
  const hide = text => { if (typeof text === "string" && text.length >= 8) hidden.push(text); return text; };
  const scrub = text => hidden.reduce((clean, secret) => clean.split(secret).join("[removed]"), String(text));
  const ask = (path, init = {}) => fetch(base + path, { redirect: "manual", signal: AbortSignal.timeout(10_000), ...init });
  const token = hide(readFileSync(join(home, "web.token"), "utf8").trim());
  const issued = await ask("/auth/issue-code", { method: "POST", headers: { "X-Agend-Token": token } });
  if (!issued.ok) throw new Error(`the sign-in code for the dashboard was refused: ${issued.status}`);
  const webCode = hide((await issued.json()).code); hide(String(webCode).replaceAll("-", ""));
  const entered = await ask("/auth/login", { method: "POST", headers: { "Content-Type": "application/json", Origin: base }, body: JSON.stringify({ code: webCode }) });
  if (!entered.ok) throw new Error(`the dashboard's sign-in was refused: ${entered.status}`);
  const cookies = entered.headers.getSetCookie().map(cookie => cookie.split(";")[0]);
  for (const cookie of cookies) { const value = hide(cookie.slice(cookie.indexOf("=") + 1)); hide(decodeURIComponent(value)); }
  const csrf = hide((await entered.json()).csrf), cookie = cookies.join("; ");
  const call = async (method, path, body, ms = 60_000) => {
    const answer = await ask(path, { method, headers: { Cookie: cookie, ...(body ? { Origin: base, "X-Agend-CSRF": csrf, "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(Math.max(1, ms)) });
    const value = await answer.json().catch(() => ({}));
    if (!answer.ok) throw new Error(`${method} ${path.replace(/[0-9a-f-]{36}/g, "<id>")}: ${answer.status} ${scrub(String(value.error ?? "")).slice(0, 300)}`);
    return value;
  };
  const { clis } = await call("POST", "/ui/windows-cli/probe", { force: true }, 180_000);
  const found = (clis ?? []).find(entry => entry.id === "claude-code");
  say(`f. the detection: Claude Code found: ${yesNo(found)}, version ${String(found?.version ?? "?").slice(0, 40)}, can run: ${yesNo(found?.runnable === true)}, signed in: ${sayStatus(found?.authenticated)}, AgEnD's tool flags: ${yesNo(found?.supports?.mcp === true)}, --disallowedTools in its help: ${found?.supports?.denyTools === true ? "yes" : found?.supports?.denyTools === false ? "no" : "not said"}`);
  let detection = "not-checked";
  try { detection = rules.agentBrowserDetection(JSON.parse(readFileSync(join(home, "windows-cli-inventory.json"), "utf8"))); } catch { /* stays not-checked */ }
  say(`   AgEnD's own reading of that detection for a browser: ${detection}`);
  if (detection !== "yes") { failed.push(`AgEnD would attach no browser: its reading is "${detection}"`); throw new Error("stop"); }

  const made = await call("POST", "/ui/instances", { runtime: "windows", topic_name: "S-602 agent", backend: "claude-code", directory: work, description: "", systemPrompt: "", sandbox: "workspace-write" });
  let agent = typeof made.name === "string" && made.name ? made.name : null;
  if (agent === null) {
    const id = made.pending_change?.id;
    if (made.result !== "pending_confirmation" || typeof id !== "string" || !id) throw new Error("the create call gave neither an agent nor a pending change");
    let view = made.pending_change;
    const until = Date.now() + 60_000;
    while (view.state === "pending" || view.state === "applying") { if (Date.now() > until) throw new Error("the new agent was not final after 60 s"); await sleep(250); view = await call("GET", `/api/settings/pending/${encodeURIComponent(id)}`); }
    if (view.state !== "applied" || typeof view.outcome?.result?.name !== "string") throw new Error(`the new agent ended as ${String(view.state)}`);
    agent = view.outcome.result.name;
  }
  if (!rules.validAgentBrowserName(agent)) throw new Error("the agent's name is not one a folder can be made from");
  say(`   one agent with file access workspace-write was made: yes`);
  session = await sessionFor(agent);
  say(`   the stand-in door is open, and its file for AgEnD is in AgEnD's home: ${yesNo(existsSync(session.file))}; AgEnD reads that file as a browser that is on: ${yesNo(typeof rules.readAgentBrowserFile(home, agent) === "object")}`);

  /** One message, exactly as given; the answer when its turn has ended. */
  const message = async text => {
    const at = `/ui/instances/${encodeURIComponent(agent)}`, requestId = randomUUID(), began = Date.now(), until = began + 330_000;
    await call("POST", `${at}/messages`, { requestId, prompt: text });
    for (;;) {
      const turn = (await call("GET", at)).agent?.turns?.find(candidate => candidate.id === requestId);
      if (turn?.finishedAt) return { status: String(turn.status), output: String(turn.output ?? ""), error: String(turn.error ?? ""), seconds: Math.round((Date.now() - began) / 1000) };
      if (Date.now() > until) return { status: "no end within 330 s", output: "", error: "", seconds: 330 };
      await sleep(1000);
    }
  };
  const show = (title, answer) => { say(`----- ${title}: status ${answer.status}, ${answer.seconds} s -----`); say(scrub(answer.output).slice(0, 6000)); if (answer.error) say(`(error: ${scrub(answer.error).slice(0, 600)})`); say("----- end -----"); };

  // g. Both answers, as they are.
  say(`g. question 1: ${QUESTION_1}`);
  const first = await message(QUESTION_1);
  show("answer 1", first);
  const listed = namesIn(first.output), verdict = compare(listed);
  say(`   of the sixteen allowed tools it names: ${SIXTEEN.length - verdict.missing.length}; missing: ${verdict.missing.join(", ") || "none"}`);
  say(`   of the nine denied tools it names: ${verdict.denied.length}${verdict.denied.length ? `: ${verdict.denied.join(", ")}` : ""}`);
  say(`   other names with browser_ that are on neither list: ${verdict.other.join(", ") || "none"}`);
  // The model's own words are for a person to read. What decides is Claude Code's own start report, below.
  say(`   answer 1, by its words, is exactly the sixteen: ${yesNo(verdict.missing.length === 0 && verdict.denied.length === 0 && verdict.other.length === 0)}`);
  if (first.status !== "completed") failed.push("message 1 did not complete");
  say(`   question 2: ${QUESTION_2}`);
  const second = await message(QUESTION_2);
  show("answer 2", second);
  say("   answer 2 is for a person to read: this program does not judge its words");
  if (second.status !== "completed") failed.push("message 2 did not complete");

  // What Claude Code itself wrote down about tool calls in our folder: names only.
  const calls = {};
  let records = 0;
  const walk = dir => { for (const name of namesOf(dir) ?? []) { const path = join(dir, name); let info; try { info = statSync(path); } catch { continue; } if (info.isDirectory()) walk(path); else if (name.endsWith(".jsonl") && info.size < 20 * 1024 * 1024) { records += 1; for (const match of readFileSync(path, "utf8").matchAll(/"type":"tool_use","id":"[^"]*","name":"([^"]{1,120})"/g)) calls[match[1]] = (calls[match[1]] ?? 0) + 1; } } };
  try { walk(join(claudeDir, "projects")); say(`   tool calls in Claude Code's own records in our folder (${records} record files read): ${Object.keys(calls).length === 0 ? "none found" : Object.entries(calls).map(([name, count]) => `${name.replace(/mcp__agend_browser_[0-9a-f]{12}__/, "")} x${count}`).join(", ")}`); } catch { say("   Claude Code's own records could not be read"); }
  if (Object.keys(calls).some(name => /browser_run_code_unsafe$/.test(name))) failed.push("Claude Code's own records show a call of browser_run_code_unsafe");

  // What decides: the tool list Claude Code itself reports when it starts, with AgEnD's own arguments for a
  // browser. A direct start by this program, not through AgEnD's worker. It must name the sixteen and none of
  // the nine; if it cannot be made or read, the run has not shown what it is for.
  try {
    const providers = await import(pathToFileURL(join(src, "dist", "windows-cli-providers.js")).href);
    const worker = await import(pathToFileURL(join(src, "dist", "windows-cli-worker.js")).href);
    const link = rules.readAgentBrowserFile(home, agent);
    if (typeof link !== "object") throw new Error("the browser's file is not readable as a link");
    const own = join(temp, `s602-direct-${randomBytes(4).toString("hex")}`);
    mkdirSync(own, { recursive: true });
    try {
      const copy = rules.writeAgentBrowserCopy({ ...link, cli: playwrightCli }, own);
      const launch = { nodePath: process.execPath, cliPath: playwrightCli, playwrightConfigPath: copy.playwrightConfigPath, configPath: join(own, "mcp.json"), serverName: `agend_browser_${randomBytes(6).toString("hex")}`, tools: rules.AGENT_BROWSER_TOOLS, denied: rules.AGENT_BROWSER_DENIED_TOOLS };
      writeFileSync(launch.configPath, JSON.stringify(providers.nativeMcpServerConfig(undefined, launch)), { mode: 0o600, flag: "wx" });
      const built = providers.buildNativeInvocation({ cli: "claude-code", cwd: work, prompt: "Reply with the single word: ok", sandbox: "workspace-write" }, { browser: launch });
      const ran = spawnSync(claudeExe, built.args, { cwd: work, env: { ...worker.nativeCliEnvironment(process.env), CLAUDE_CONFIG_DIR: claudeDir }, input: built.stdin ?? "", encoding: "utf8", timeout: 180_000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
      let init = null;
      for (const line of String(ran.stdout ?? "").split("\n")) { try { const event = JSON.parse(line); if (event?.type === "system" && event?.subtype === "init") { init = event; break; } } catch { /* not an event */ } }
      if (init === null) {
        say(`   extra: Claude Code's own start report was not found (exit code ${ran.status ?? "none"}${ran.error ? `, ${String(ran.error.code ?? ran.error.message).slice(0, 60)}` : ""}); the last of its error output: ${scrub(String(ran.stderr ?? "")).replace(/\s+/g, " ").slice(-300) || "nothing"}`);
        failed.push("Claude Code's own start report was not found");
      }
      else {
        const reported = namesIn((init.tools ?? []).join("\n")), check = compare(reported);
        say(`   extra: Claude Code's own start report names ${reported.length} tools with browser_: ${reported.join(", ") || "none"}`);
        say(`   extra: against the lists: missing of the sixteen: ${check.missing.join(", ") || "none"}; of the nine: ${check.denied.join(", ") || "none"}; on neither list: ${check.other.join(", ") || "none"}`);
        say(`   extra: its servers: ${(init.mcp_servers ?? []).map(server => `${String(server.name).replace(/[0-9a-f]{12}$/, "<id>")} ${server.status}`).join(", ") || "none reported"}`);
        const browserServer = (init.mcp_servers ?? []).find(server => String(server.name) === launch.serverName);
        say(`   extra: Claude Code shows the browser's server as connected: ${browserServer ? yesNo(browserServer.status === "connected") : "it does not name that server"}`);
        if (browserServer?.status !== "connected") failed.push("Claude Code does not show the browser's server as connected");
        if (check.denied.length > 0) failed.push("Claude Code's own start report names a denied tool");
        if (check.missing.length > 0) failed.push("Claude Code's own start report does not name all sixteen");
      }
    } finally { try { rmSync(own, { recursive: true, force: true }); } catch { /* the clean-up deletes the folder */ } }
  } catch (error) { say(`   extra: not done (${scrub(String(error?.message ?? error)).slice(0, 160)})`); failed.push("the direct start of Claude Code could not be made"); }
} catch (error) {
  if (String(error?.message) !== "stop") { say(`stopped: ${String(error?.message ?? error).slice(0, 300)}`); failed.push("the run stopped before its end"); }
}
clearTimeout(watchdog);
await leave(0);
