// S-481: how does the pinned Claude Code open a browser for its sign-in on Windows? One measurement, on GitHub's
// Windows machine only, on a side branch that is never merged. Nobody signs in: each case starts the sign-in with an
// empty config folder of its own, enters nothing, and ends it after 20 seconds.
//
//   node measure.mjs <source checkout>
//
// The cases:
//   1a, 1b  BROWSER names a recorder of ours (recorder.cs): as a real program, and as a .cmd file that starts it
//   2a, 2b  the same two, in a folder whose name has a space
//   3       BROWSER=true, as AgEnD's sign-in for a paired computer sets it (src/runtime-signin.ts)
//   4       BROWSER not set: whatever Claude Code starts by itself. A real browser may open on the runner and load
//           Claude's public sign-in page; nobody is there, and the machine is thrown away.
//
// WHAT IS NEVER PRINTED OR KEPT: a sign-in address or any part of one, and anything a child wrote. Claude Code, the
// recorder, the watcher, cmd and the compiler write to pipes that are read in memory, or to nothing. This script
// prints fixed sentences with yes or no, numbers, program names, and words out of the recorder's fixed lists. The
// one kept file holds the same lines and is searched before the upload, as UTF-8 and as UTF-16.
//
// Ending programs: first the tree of the Claude Code this script started, while that root runs and is this script's
// own child (taskkill /T). After that only the watcher ends anything (watch.cs): programs it saw start, proven to be
// under that root, each through the handle it has held since. A browser that cannot be proven ours is left alone.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

const VERSION = "2.1.355";
const WORDS = ["auth", "login", "--claudeai"];   // src/runtime-signin.ts: CLAUDE_LOGIN_ARGV and the subscription method's flag
const WINDOW_MS = 20_000;
const MARKER = "set-by-the-measurement";

const [srcArg] = process.argv.slice(2);
if (!srcArg) { console.error("usage: node measure.mjs <source checkout>"); process.exit(2); }
if (process.platform !== "win32" || process.env.GITHUB_ACTIONS !== "true") { console.error("this measurement is for GitHub's Windows machine only"); process.exit(2); }
const src = resolve(srcArg), here = dirname(fileURLToPath(import.meta.url));
const out = resolve(process.env.OUT ?? "s481-out"), kept = join(out, "s481-measure.txt");
mkdirSync(out, { recursive: true });
rmSync(kept, { force: true });

const lines = [];
const say = text => { lines.push(text); console.log(text); };
let failed = 0;
const check = (name, ok) => { if (ok !== true) failed += 1; say(`${ok === true ? "PASS" : "FAIL"} ${name}`); };
const sleep = ms => new Promise(done => setTimeout(done, ms));
const yesNo = value => (value === true ? "yes" : "no");
const sys = process.env.SystemRoot ?? "C:\\Windows";
const taskkill = join(sys, "System32", "taskkill.exe"), cmdExe = join(sys, "System32", "cmd.exe");
const scratch = mkdtempSync(join(tmpdir(), "s481-"));

// ── Only what this script may print about a record or a program ──
const number = value => (Number.isInteger(value) && value >= 0 && value < 1_000_000 ? String(value) : "not a number");
const programName = value => (typeof value === "string" && /^[A-Za-z0-9._?-]{1,40}$/.test(value) ? value : value === "ended" || value === "not known" ? value : "(a name that cannot be shown)");
// The recorder's own three lists (recorder.cs), held here a second time: this script shows a word only when it is in
// one of them, or is "(N characters)". Whatever else a record holds is not shown.
const HOSTS = ["claude.ai", "claude.com", "platform.claude.com", "console.anthropic.com", "anthropic.com", "www.anthropic.com"];
const PATH_WORDS = ["oauth", "authorize", "login", "signin", "sign-in", "auth", "cai", "v1", "device", "activate", "callback", "code"];
const QUERY_NAMES = ["code", "client_id", "response_type", "redirect_uri", "scope", "code_challenge", "code_challenge_method", "state", "login_hint", "login_method", "organization_uuid", "orgUUID", "returnTo", "selectAccount"];
const listed = (value, list) => (typeof value === "string" && (list.includes(value) || /^\(\d{1,5} characters\)$/.test(value)) ? value : "(cannot be shown)");
const listedPath = value => (value === "/" ? "/" : typeof value === "string" && value.startsWith("/") && value.length <= 400 ? value.slice(1).split("/").map(piece => `/${listed(piece, PATH_WORDS)}`).join("") : "(cannot be shown)");
const oneOf = (value, allowed) => (allowed.includes(value) ? value : "(cannot be shown)");

// ── The search of what is kept: an address, or a value after one of the query's names. In UTF-8 and in UTF-16. ──
const ADDRESS = [/:\/\//, /claude\.(?:ai|com)\//i, /anthropic\.com\//i, /(?:code|state|code_challenge|client_id)=\S/i];
function holdsAnAddress(bytes) {
  const texts = [bytes.toString("latin1"), bytes.toString("utf16le"), bytes.subarray(1).toString("utf16le")];
  return texts.some(text => ADDRESS.some(pattern => pattern.test(text)));
}

// ── The two small programs, compiled here with Windows' own compiler: no variable steers them ──
function compiled(name) {
  const csc = join(sys, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"), exe = join(scratch, "bin", `${name}.exe`);
  mkdirSync(join(scratch, "bin"), { recursive: true });
  const made = spawnSync(csc, ["/nologo", "/target:exe", "/optimize+", `/out:${exe}`, join(here, `${name}.cs`)], { encoding: "utf8", timeout: 120_000, windowsHide: true });
  const ok = made.status === 0 && existsSync(exe);
  check(`${name}.cs was compiled with Windows' own csc.exe`, ok);
  if (!ok) {
    // The compiler's complaints about this branch's own source: their numbers and places only.
    for (const line of String(made.stdout ?? "").split(/\r?\n/).filter(line => /error CS\d{4}/.test(line)).slice(0, 20)) say(`  ${(/\((\d+),(\d+)\): error (CS\d{4})/.exec(line) ?? []).slice(1).join(" ") || "an error with no place"}`);
    return null;
  }
  return exe;
}

/** claude.exe out of the pinned platform package: its SHA-512 is the one make-test-folder.mjs holds, compared before anything is unpacked. */
async function claudeProgram() {
  const file = `claude-code-win32-x64-${VERSION}.tgz`;
  const pin = new RegExp(`file: "${file.replace(/\./g, "\\.")}", sha512: "([A-Za-z0-9+/=]{88})"`).exec(readFileSync(join(src, "apps", "desktop", "scripts", "make-test-folder.mjs"), "utf8"));
  if (!pin) throw new Error("make-test-folder.mjs holds no SHA-512 for the pinned Claude Code");
  const answer = await fetch(`https://registry.npmjs.org/@anthropic-ai/claude-code-win32-x64/-/${file}`, { redirect: "error", signal: AbortSignal.timeout(600_000) });
  if (!answer.ok) throw new Error(`the pinned Claude Code could not be downloaded (HTTP ${answer.status})`);
  const bytes = Buffer.from(await answer.arrayBuffer());
  if (createHash("sha512").update(bytes).digest("base64") !== pin[1]) throw new Error("the downloaded file is not the pinned Claude Code (its SHA-512 differs); nothing of it was unpacked or started");
  const tar = gunzipSync(bytes);
  const text = (from, length) => { const part = tar.subarray(from, from + length); const end = part.indexOf(0); return part.subarray(0, end < 0 ? length : end).toString("utf8"); };
  for (let at = 0; at + 512 <= tar.length;) {
    const name = text(at, 100), size = parseInt(text(at + 124, 12).trim() || "0", 8), type = String.fromCharCode(tar[at + 156] || 48);
    if (name === "package/claude.exe" && (type === "0" || type === "\0")) {
      const exe = join(scratch, "claude", "claude.exe");
      mkdirSync(join(scratch, "claude"), { recursive: true });
      writeFileSync(exe, tar.subarray(at + 512, at + 512 + size));
      return exe;
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error("the pinned package holds no claude.exe");
}

/** What the test folder gives Claude Code (make-test-folder.mjs): Windows' own folders and the case's own three, nothing else of the machine. */
function caseEnv(root) {
  const env = {
    PATH: [join(sys, "System32"), sys, join(sys, "System32", "WindowsPowerShell", "v1.0")].join(";"),
    SystemRoot: sys, SystemDrive: process.env.SystemDrive ?? "C:", windir: sys, ComSpec: cmdExe, PATHEXT: ".COM;.EXE;.BAT;.CMD",
    USERPROFILE: process.env.USERPROFILE ?? "", USERNAME: process.env.USERNAME ?? "",
    ...Object.fromEntries(["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "ProgramData"].filter(name => process.env[name]).map(name => [name, process.env[name]])),
    APPDATA: join(root, "appdata"), LOCALAPPDATA: join(root, "localappdata"), TEMP: join(root, "temp"), TMP: join(root, "temp"),
    CLAUDE_CONFIG_DIR: join(root, "config"), DISABLE_AUTOUPDATER: "1", S481_MARKER: MARKER,
  };
  for (const name of ["appdata", "localappdata", "temp", "config", "cwd", "browser", "watch"]) mkdirSync(join(root, name), { recursive: true });
  return env;
}

/**
 * One program started under the watcher, with pipes, for at most `windowMs`. Its output is read in memory and
 * answered with yes or no; nothing of it is returned.
 */
async function watched({ root, program, args, verbatim = false, env, windowMs }) {
  const watchDir = join(root, "watch"), rootFile = join(watchDir, "root.txt"), stopFile = join(watchDir, "stop"), resultFile = join(watchDir, "result.json");
  const watcher = spawn(watchExe, [rootFile, stopFile, resultFile], { stdio: "ignore", windowsHide: true });
  watcher.on("error", () => { /* the result file says what came */ });
  for (let waited = 0; waited < 15_000 && !existsSync(`${resultFile}.ready`) && watcher.exitCode === null; waited += 50) await sleep(50);
  const watching = existsSync(`${resultFile}.ready`);

  let raw = "", outBytes = 0, errorBytes = 0, started = false;
  const child = spawn(program, args, { cwd: join(root, "cwd"), env, shell: false, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, windowsVerbatimArguments: verbatim });
  child.on("error", () => { /* `started` says it */ });
  for (const stream of [child.stdin, child.stdout, child.stderr]) stream?.on("error", () => { /* the same */ });
  child.stdout?.on("data", chunk => { outBytes += chunk.length; raw = (raw + chunk.toString("utf8")).slice(-256 * 1024); });
  child.stderr?.on("data", chunk => { errorBytes += chunk.length; raw = (raw + chunk.toString("utf8")).slice(-256 * 1024); });
  if (Number.isInteger(child.pid)) {
    started = true;
    writeFileSync(`${rootFile}.part`, String(child.pid));
    renameSync(`${rootFile}.part`, rootFile);
  }
  const running = () => started && child.exitCode === null && child.signalCode === null;
  const began = Date.now();
  while (Date.now() - began < windowMs && running()) await sleep(100);
  const endedByItself = started && !running();
  // The tree of the program this script started, while that program runs and is this script's own child.
  if (running()) spawnSync(taskkill, ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 30_000 });
  await sleep(1500);
  // The watcher takes its last look, ends what is proven to be under the root, writes its result and goes.
  writeFileSync(stopFile, "stop");
  for (let waited = 0; waited < 20_000 && watcher.exitCode === null; waited += 100) await sleep(100);
  if (watcher.exitCode === null) watcher.kill();
  for (const stream of [child.stdin, child.stdout, child.stderr]) stream?.destroy();

  const plain = raw.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[@-Z\\-_]/g, "");
  raw = "";
  const output = {
    outBytes, errorBytes,
    address: /https:\/\/[\x21-\x7e]*(?:claude\.ai|claude\.com|anthropic\.com)/i.test(plain),
    sentence: plain.includes("If the browser didn't open"),
    wrong: /\b(?:error|failed|failure|unable|could not|couldn't|cannot|can't)\b/i.test(plain),
  };
  let seen = null;
  try { seen = JSON.parse(readFileSync(resultFile, "utf8")); } catch { /* reported as missing */ }
  const records = [];
  for (const name of readdirSync(join(root, "browser")).filter(name => /^record-\d+-\d+\.json$/.test(name)).sort()) {
    try { records.push(JSON.parse(readFileSync(join(root, "browser", name), "utf8"))); } catch { records.push(null); }
  }
  return { watching, started, endedByItself, exitCode: endedByItself ? child.exitCode : null, output, seen, records };
}

function report(result, what) {
  say(`${what} started: ${yesNo(result.started)}; ended by itself: ${yesNo(result.endedByItself)}${result.endedByItself ? `, exit code ${number(result.exitCode)}` : result.started ? "; it was ended here with its tree, and nothing was entered" : ""}`);
  const o = result.output;
  say(`its output: ${number(o.outBytes)} bytes on standard output, ${number(o.errorBytes)} on standard error; a sign-in address was printed: ${yesNo(o.address)}; the sentence "If the browser didn't open" was printed: ${yesNo(o.sentence)}; one of the words error, failed, failure, unable, could not, cannot was printed: ${yesNo(o.wrong)}`);
  say(`the recorder wrote ${result.records.length} record(s)`);
  result.records.slice(0, 10).forEach((record, index) => {
    if (record === null || typeof record !== "object") { say(`  record ${index + 1}: could not be read`); return; }
    const names = Array.isArray(record.queryNames) ? record.queryNames.slice(0, 30).map(name => listed(name, QUERY_NAMES)).join(", ") : "(cannot be shown)";
    say(`  record ${index + 1}: through the .cmd: ${yesNo(record.viaCmd)}; arguments: ${number(record.arguments)}; the first is ${number(record.firstLength)} characters long, is an https address: ${yesNo(record.firstIsHttps && record.firstIsAnAddress)}, has a quotation mark in it: ${yesNo(record.firstHasAQuote)}`);
    say(`    host: ${listed(record.host, HOSTS)}; path: ${listedPath(record.path)}; the query's parts: ${names || "none"}; state has a value: ${yesNo(record.stateHasValue)}; code_challenge has a value: ${yesNo(record.codeChallengeHasValue)}`);
    const where = ["the case's own", "another", "not set"];
    say(`    APPDATA: ${oneOf(record.APPDATA, where)}; LOCALAPPDATA: ${oneOf(record.LOCALAPPDATA, where)}; TEMP: ${oneOf(record.TEMP, where)}; our marker variable was seen: ${yesNo(record.markerSeen)}; started by: ${programName(record.startedBy)}`);
  });
  if (result.seen === null || typeof result.seen !== "object" || !Array.isArray(result.seen.started)) { say("the watcher's list: missing"); return; }
  const seen = result.seen, mine = seen.started.filter(one => one?.underClaudeCode !== "no"), others = seen.started.filter(one => one?.underClaudeCode === "no");
  say(`the watcher: knew the root: ${yesNo(seen.rootKnown)}, saw it: ${yesNo(seen.rootSeen)}; looks: ${number(seen.looks)}, of which failed: ${number(seen.looksThatFailed)}; ended here: ${number(seen.endedHere)}; not known and left running: ${number(seen.notKnownAndLeftRunning)}`);
  say(`programs that started while it watched: ${seen.started.length}; under the root or not known: ${mine.length}`);
  for (const one of mine.slice(0, 60)) say(`  ${programName(one.name)}, started by ${programName(one.startedBy)}; under the root: ${oneOf(one.underClaudeCode, ["yes", "not known"])}; handle held: ${yesNo(one.handleHeld)}; running at the end: ${yesNo(one.runningAtTheEnd)}; ended here: ${yesNo(one.endedHere)}`);
  const counts = new Map();
  for (const one of others) counts.set(programName(one.name), (counts.get(programName(one.name)) ?? 0) + 1);
  say(`  not under the root (started by a program that was there before): ${[...counts].slice(0, 40).map(([name, count]) => `${name} x${count}`).join(", ") || "none"}`);
}

// ── The run ──
let watchExe = null;
try {
  say(`S-481: how Claude Code ${VERSION} opens a browser for its sign-in on Windows. Started with pipes and no terminal, as AgEnD's sign-in for a paired computer starts it; the test folder's own script starts it in a terminal, which this run does not show.`);
  check("the search finds a made-up address as UTF-8 and as UTF-16, and a value after the word state, and not this file's own sentences", holdsAnAddress(Buffer.from("see https" + "://example.invalid/x", "utf8")) && holdsAnAddress(Buffer.from("see claude.ai" + "/oauth", "utf16le")) && holdsAnAddress(Buffer.from("x state" + "=abc", "utf16le")) && !holdsAnAddress(Buffer.from("host: claude.ai; path: /oauth/authorize; state has a value: yes", "utf8")));
  const recorderExe = compiled("recorder");
  watchExe = compiled("watch");
  if (recorderExe === null || watchExe === null) throw new Error("a program could not be compiled");

  /** The case's own copy of the recorder, in both forms. The .cmd hands on whatever it was given, untouched. */
  const placed = root => {
    copyFileSync(recorderExe, join(root, "browser", "recorder.exe"));
    writeFileSync(join(root, "browser", "recorder.cmd"), `@echo off\r\n"%~dp0recorder.exe" --via-cmd %*\r\n`);
  };

  // Controls with a made-up address, so that "the recorder wrote nothing" in a case below can be believed, and so
  // that a cut address is known to show. The address is this script's own invention and leads nowhere.
  const madeUp = "https" + "://claude.ai/oauth/authorize?code=true&client_id=made-up&state=made-up&code_challenge=made-up";
  say("");
  say("== control A: cmd starts the recorder with a made-up address in quotation marks ==");
  const rootA = join(scratch, "s481-case-control-a"), envA = caseEnv(rootA);
  placed(rootA);
  const a = await watched({ root: rootA, program: cmdExe, args: ["/d", "/s", "/c", `""${join(rootA, "browser", "recorder.exe")}" "${madeUp}""`], verbatim: true, env: envA, windowMs: 15_000 });
  report(a, "cmd");
  const ra = a.records[0];
  check("control A: the recorder got the address whole: one argument, four query parts, state and code_challenge with values, the case's own three folders, our marker, started by cmd.exe",
    a.records.length === 1 && ra?.arguments === 1 && ra.firstLength === madeUp.length && ra.host === "claude.ai" && ra.path === "/oauth/authorize" && Array.isArray(ra.queryNames) && ra.queryNames.join(",") === "code,client_id,state,code_challenge"
    && ra.stateHasValue === true && ra.codeChallengeHasValue === true && ra.APPDATA === "the case's own" && ra.LOCALAPPDATA === "the case's own" && ra.TEMP === "the case's own" && ra.markerSeen === true && String(ra.startedBy).toLowerCase() === "cmd.exe");
  check("control A: the watcher saw the recorder start under the root, and nothing of it was left running", a.watching && a.seen?.rootSeen === true && a.seen.started.some(one => String(one.name).toLowerCase() === "recorder.exe" && one.underClaudeCode === "yes") && a.seen.started.every(one => one.underClaudeCode !== "yes" || one.runningAtTheEnd === false));

  say("");
  say("== control B: the same without quotation marks, which is the fault a shell would cause ==");
  const rootB = join(scratch, "s481-case-control-b"), envB = caseEnv(rootB);
  placed(rootB);
  const b = await watched({ root: rootB, program: cmdExe, args: ["/d", "/s", "/c", `""${join(rootB, "browser", "recorder.exe")}" ${madeUp}"`], verbatim: true, env: envB, windowMs: 15_000 });
  report(b, "cmd");
  const rb = b.records[0];
  check("control B: the record shows the cut: the first argument is shorter, one query part only, no state", b.records.length === 1 && rb?.firstLength < madeUp.length && Array.isArray(rb.queryNames) && rb.queryNames.join(",") === "code" && rb.stateHasValue === false && rb.codeChallengeHasValue === false);

  const claudeExe = await claudeProgram();
  const told = spawnSync(claudeExe, ["--version"], { env: caseEnv(join(scratch, "s481-case-version")), cwd: scratch, encoding: "utf8", timeout: 60_000, windowsHide: true });
  check(`the program says it is Claude Code ${VERSION}`, String(told.stdout ?? "").trim() === `${VERSION} (Claude Code)`);

  const CASES = [
    { id: "1a", folder: "s481-case-1a", browser: "recorder.exe", what: "BROWSER names the recorder, a real program" },
    { id: "1b", folder: "s481-case-1b", browser: "recorder.cmd", what: "BROWSER names a .cmd file that starts the recorder" },
    { id: "2a", folder: "s481-case-2a with a space", browser: "recorder.exe", what: "BROWSER names the recorder, a real program, in a folder whose name has a space" },
    { id: "2b", folder: "s481-case-2b with a space", browser: "recorder.cmd", what: "BROWSER names a .cmd file that starts the recorder, in a folder whose name has a space" },
    { id: "3", folder: "s481-case-3", browser: "true", what: "BROWSER=true, as AgEnD's sign-in for a paired computer sets it" },
    { id: "4", folder: "s481-case-4", browser: null, what: "BROWSER is not set" },
  ];
  for (const one of CASES) {
    say("");
    say(`== case ${one.id}: ${one.what} ==`);
    const root = join(scratch, one.folder), env = caseEnv(root);
    placed(root);
    if (one.browser === "true") env.BROWSER = "true";
    else if (one.browser !== null) env.BROWSER = join(root, "browser", one.browser);
    const result = await watched({ root, program: claudeExe, args: WORDS, env, windowMs: WINDOW_MS });
    report(result, "Claude Code");
    check(`case ${one.id}: Claude Code was started under the watcher, and the watcher's list is there`, result.started && result.watching && result.seen?.rootSeen === true);
  }
} catch (err) {
  failed += 1;
  // This script's own sentences only: every `throw` above is one.
  say(`FAIL the measurement stopped: ${err instanceof Error && /^[A-Za-z0-9 .,;:()'-]{1,200}$/.test(err.message) ? err.message : "an error whose text is not shown"}`);
}

// ── The one kept file: written, then searched; a hit deletes it and fails the job ──
say("");
say(`${failed === 0 ? "every check of the measurement's own machinery passed" : `${failed} check(s) of the measurement's own machinery failed`}. What the cases show is a finding, not a pass or a fail.`);
writeFileSync(kept, `${lines.join("\n")}\n`);
if (holdsAnAddress(readFileSync(kept))) {
  rmSync(kept, { force: true });
  console.log("FAIL the kept file held an address or a value of one: it was deleted, and nothing is uploaded");
  failed += 1;
}
try { rmSync(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 500 }); } catch { /* a browser left running may hold a file; the machine is thrown away */ }
process.exit(failed === 0 ? 0 : 1);
