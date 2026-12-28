// S-602: the run program for the test PC (s602-run.mjs, byte for byte), rehearsed on GitHub's Windows machine as far
// as it goes without an account. Nobody signs in and no code is entered.
//
//   node rehearse-run.mjs <test folder> <source checkout> <port>
//
// The program is started as on the PC: through cmd.exe, with the test folder's own env.cmd and its own Node, and
// with its input on a pipe. This script plays the leader's part on that pipe:
//   1. it waits for READY FOR SIGN-IN and writes the line GO;
//   2. the program must then find the sign-in link that Claude Code prints, and wait for the code;
//   3. it writes one line that does not have the form of a code, which the program must refuse by itself;
//   4. it ends the input. The program must then say "no GO came", run its end, and exit with code 1.
// Expected is a FAILED run of the program with a clean end: that is this rehearsal's pass.
//
// THE LINK NEVER REACHES THE LOG. Every line the program prints goes through cut-links.mjs before it is printed or
// kept: of an address only the host and path stay, and a line that still looks like a piece of one is shown by its
// form only. What is kept is searched for pieces of a link's query at the end.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { holdsLinkQuery, linkShape, safeText } from "./cut-links.mjs";

const APPROVED = "2a47be7f6b5f9b75297967cd04861fa7e709f981fa65daf39c9ad115e93c06dc";
/** A line with a space and an exclamation mark: the program takes only the characters a code has. */
const NOT_A_CODE = "this line is not a code!";

const [testArg, srcArg, portText] = process.argv.slice(2);
const port = Number(portText);
if (!testArg || !srcArg || !Number.isInteger(port)) { console.error("usage: node rehearse-run.mjs <test folder> <source checkout> <port>"); process.exit(2); }
if (process.platform !== "win32" || process.env.GITHUB_ACTIONS !== "true") { console.error("this rehearsal is for GitHub's Windows machine only"); process.exit(2); }
const test = resolve(testArg), src = resolve(srcArg), out = resolve(process.env.OUT ?? "s602-checks");
const program = join(src, "apps", "desktop", "test", "pc-rehearsal", "s602-run.mjs");
const envCmd = join(test, "env.cmd"), node = join(test, "node", "node.exe"), log = join(out, "rehearsal-output.txt");
mkdirSync(out, { recursive: true });
rmSync(log, { force: true });

const checks = [];
const check = (name, ok, info = "") => { checks.push({ name, ok: ok === true, info: String(info) }); console.log(`${ok === true ? "PASS" : "FAIL"} ${name}${info === "" ? "" : ` (${info})`}`); };
const sleep = ms => new Promise(done => setTimeout(done, ms));
const finish = () => {
  const failed = checks.filter(entry => !entry.ok).map(entry => entry.name);
  writeFileSync(join(out, "rehearsal-result.json"), `${JSON.stringify({ ok: failed.length === 0, total: checks.length, failed, checks }, null, 2)}\n`);
  console.log(failed.length === 0 ? `the rehearsal passed: ${checks.length} of ${checks.length}` : `the rehearsal FAILED: ${failed.length} of ${checks.length}`);
  process.exit(failed.length === 0 ? 0 : 1);
};

// -- Before anything is started --
for (const path of [program, envCmd, node]) if (!existsSync(path)) { check("everything the rehearsal starts is there", false, `missing: ${path}`); finish(); }
// The paths go into one cmd.exe line, each in quotation marks. A character that cmd reads inside them is refused.
for (const path of [program, envCmd, node, test, src]) if (/[%"'&^<>|!]/.test(path)) { check("the paths can stand in a cmd.exe line", false, path); finish(); }
const sha256 = createHash("sha256").update(readFileSync(program)).digest("hex");
check("s602-run.mjs here is the approved file, byte for byte", sha256 === APPROVED, sha256);
if (sha256 !== APPROVED) finish();

// -- The program, started as step 8b starts it on the PC (shape B), without the hash comparison done above --
const line = `"call "${envCmd}" && "${node}" "${program}" "${test}" "${src}" ${port}"`;
// The program gets this job's environment without what marks the machine as a CI machine. On the PC nothing says
// so, and a program that looks for such a mark (Claude Code may) would act here as it does not act there.
const asOnAPc = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:CI|GITHUB_.*|RUNNER_.*|ACTIONS_.*)$/i.test(name)));
const child = spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", line], { env: asOnAPc, windowsVerbatimArguments: true, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
const seen = [], links = [];
let rest = "", errorBytes = 0, errorRaw = "", exited = false, exitCode = null, notACodeEchoed = false;
/** One line of the program: what is printed and kept is the cut form. The line as it came is not stored anywhere. */
const take = raw => {
  const text = raw.replace(/\r$/, "");
  if (text.includes(NOT_A_CODE)) notACodeEchoed = true;
  if (/^\s*[a-z][a-z0-9+.-]*:\/\//i.test(text)) links.push(linkShape(text));
  const shown = safeText(text);
  seen.push(shown);
  console.log(`  | ${shown}`);
  appendFileSync(log, `${shown}\n`);
};
child.stdout.on("data", chunk => { rest += chunk.toString("utf8"); for (let at = rest.indexOf("\n"); at >= 0; at = rest.indexOf("\n")) { take(rest.slice(0, at)); rest = rest.slice(at + 1); } });
// The error output is held in memory only, and shown line by line through the same filter if there is any.
child.stderr.on("data", chunk => { errorBytes += chunk.length; errorRaw = (errorRaw + chunk.toString("utf8")).slice(-4000); });
for (const stream of [child.stdin, child.stdout, child.stderr]) stream.on("error", () => { /* the checks below say what is missing */ });
const closed = new Promise(done => child.on("close", code => { if (rest !== "") { take(rest); rest = ""; } exitCode = code; exited = true; done("closed"); }));
child.on("error", () => { exited = true; });

let cursor = 0;
/** The first of `patterns` that a new line matches: its place in the list. -1: the program ended first. -2: the time ran out. */
const waitFor = async (patterns, ms) => {
  const until = Date.now() + ms;
  for (;;) {
    const ended = exited;
    for (; cursor < seen.length; cursor += 1) {
      const hit = patterns.findIndex(pattern => pattern.test(seen[cursor]));
      if (hit >= 0) { cursor += 1; return hit; }
    }
    if (ended) return -1;
    if (Date.now() > until) return -2;
    await sleep(200);
  }
};
const why = code => (code === -1 ? "the program ended first" : code === -2 ? "the time ran out" : "");
const write = text => new Promise(done => { try { child.stdin.write(text, () => done()); } catch { done(); } });

const ready = await waitFor([/^READY FOR SIGN-IN \(attempt 1 of 3\)/], 300_000);
check("the program came to READY FOR SIGN-IN", ready === 0, why(ready));
if (ready === 0) {
  await write("GO\n");
  const next = await waitFor([/^WAITING FOR THE CODE/, /^READY FOR SIGN-IN \(attempt 2 of 3\)/], 240_000);
  check("after GO the program found Claude Code's sign-in link and waits for the code", next === 0, next === 1 ? "it found no link and offers a second attempt" : why(next));
  if (next === 0) {
    await write(`${NOT_A_CODE}\n`);
    const again = await waitFor([/^READY FOR SIGN-IN \(attempt 2 of 3\)/], 180_000);
    check("after a line that is no code the program offers a second attempt", again === 0, why(again));
  }
}
// The end of the input: the program must say "no GO came" (or have stopped already), run its end, and exit.
try { child.stdin.end(); } catch { /* closed already */ }
const how = await Promise.race([closed, sleep(360_000).then(() => "late")]);
if (how === "late") {
  spawnSync(join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 30_000 });
  await Promise.race([closed, sleep(10_000)]);
}
check("the program ended by itself within 6 minutes of the end of its input", how === "closed");

// -- What it printed --
const has = pattern => seen.some(text => pattern.test(text));
const last = [...seen].reverse().find(text => text.trim() !== "") ?? "";
check("a. at the start Claude Code says it is not signed in", has(/^a\. Claude Code says it is signed in: no$/));
check("b. AgEnD answers on its port", has(new RegExp(`^b\\. AgEnD answers on port ${port}: yes$`)));
check("the output says that no browser is behind the door", has(/^\s+no browser behind the door: a stand-in$/));
const counted = seen.map(text => /^programs on this PC that were started with the sign-in address: (.*)$/.exec(text)).find(Boolean);
check("no program on this machine was started with the sign-in address", counted?.[1] === "0", counted ? `the program counted: ${counted[1]}` : "the program printed no count");
check("the link is one unbroken line of its own, to claude.com or claude.ai", links.length === 1 && links[0].claudeOwn && links[0].unbroken,
  links.length === 0 ? "no line that is an address" : links.map(shape => `host ${shape.host}, path ${shape.path}, ${shape.length} characters, ${shape.queryParts} parts in its query`).join(" | "));
check("the program refused the line that is no code, by itself", has(/^the line did not have the form of a sign-in code; it was not sent$/));
check("the program did not print that line", !notACodeEchoed);
check("e. after the refused line: signed in: no", has(/^e\. signed in: no$/));
for (const sentence of ["Claude Code is signed in after the sign-out: no", "the sign-in file is gone from our folder: yes", "AgEnD has ended: yes", "its lock is gone: yes", `port ${port} is silent again: yes`, `port ${port + 1} is silent again: yes`]) {
  check(`the end says: ${sentence}`, seen.includes(sentence));
}
check("the program's last line is \"the run failed: no GO came\"", last === "the run failed: no GO came", last.slice(0, 120));
check("the program's exit code is 1", exitCode === 1, `exit code ${exitCode}`);
// When only the last 4000 characters were held, the first line of them may be half a line: it is left out.
const errorShown = errorRaw.split(/\r?\n/).slice(errorBytes > 4000 ? 1 : 0).map(safeText).join(" / ").slice(-800);
check("the program wrote nothing to its error output", errorBytes === 0, errorBytes === 0 ? "" : `${errorBytes} bytes; its last whole lines: ${errorShown}`);

// -- What is left on the machine --
check("no sign-in file is in the test folder", !existsSync(join(test, "data", "claude", ".credentials.json")));
const left = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
  `@(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne ${process.pid} -and $_.Name -ne 'powershell.exe' -and $_.CommandLine -and $_.CommandLine.Contains('${test}') } | ForEach-Object { $_.Name }) -join ','`],
  { encoding: "utf8", timeout: 120_000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
const names = String(left.stdout ?? "").trim();
check("no program started from the test folder is still running", left.status === 0 && names === "", left.status === 0 ? names : "the programs could not be listed");

// -- What is kept --
const kept = existsSync(log) ? readFileSync(log, "utf8") : "";
const clean = !holdsLinkQuery(kept) && !holdsLinkQuery(errorShown);
if (!clean) rmSync(log, { force: true });
check("nothing of a link's query is in what was printed or kept", clean);
finish();
