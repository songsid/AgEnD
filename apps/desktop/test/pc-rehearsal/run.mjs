// The commands for the test PC, run once on GitHub's Windows machine before they touch that PC (S-447).
//
// It takes every step out of test-pc-steps.md itself, so that exactly those bytes run, and sends each one as the
// real thing: `powershell -NoProfile -NonInteractive -EncodedCommand <text>`, started through cmd.exe as an ssh
// server starts a command, with an input that is not a console.
//
// First, on a small made-up folder of the same name: the clean-up with each of its two switches on, and with a
// folder that cannot be deleted at once. Then the whole order on the real folder: step 0 to 9, with short-run.mjs in
// step 8; two refusals of the clean-up (one program of the folder still running; the list of names from before
// missing); and last the real clean-up. Nothing here is on the test PC's side of the steps: this file only plays the
// part of the computer that sends them.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir, uptime } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const APPROVED = "4763177e49fbbf465c644786a387c93bac82d19c";
const LIMIT = 8191;                          // cmd.exe's longest command line
const here = dirname(fileURLToPath(import.meta.url));
const logs = process.env.OUT ?? join(here, "logs");
if (process.platform !== "win32" || process.env.GITHUB_ACTIONS !== "true") { console.error("this runs on GitHub's Windows machine only"); process.exit(2); }
rmSync(logs, { recursive: true, force: true });
mkdirSync(logs, { recursive: true });

// ── The steps, by their titles in the text ──
const blocks = new Map();
{
  const whole = readFileSync(join(here, "test-pc-steps.md"), "utf8");
  console.log(`test-pc-steps.md: SHA-256 ${createHash("sha256").update(whole).digest("hex")}; ${whole.split("\n", 1)[0]}`);
  console.log(`short-run.mjs:    SHA-256 ${createHash("sha256").update(readFileSync(join(here, "short-run.mjs"))).digest("hex")}`);
  // The bytes that were reviewed have plain line ends and plain characters in every step. A checkout that changed them is not it.
  if (whole.includes("\r")) { console.error("test-pc-steps.md was checked out with changed line ends"); process.exit(2); }
  let title = null, lines = null;
  for (const line of whole.split("\n")) {
    if (line.startsWith("## ")) title = line.slice(3);
    else if (line.startsWith("```powershell")) lines = [];
    else if (line.startsWith("```") && lines !== null) { blocks.set(title, `${lines.join("\n")}\n`); lines = null; }
    else if (lines !== null) lines.push(line);
  }
}
const titled = start => { const found = [...blocks.keys()].filter(title => title.startsWith(start)); if (found.length !== 1) throw new Error(`not exactly one step begins with "${start}"`); return blocks.get(found[0]); };
const firstLines = titled("The first lines");
const textOf = name => (name === "Step 0" || name === "The clean-up" ? titled(name) : firstLines + titled(`${name}.`)).replaceAll("<approved commit>", APPROVED);

const checks = [];
const check = (name, ok, detail) => { checks.push({ name, ok: Boolean(ok) }); console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || detail === undefined ? "" : `\n       ${JSON.stringify(detail).slice(0, 1200)}`}`); };
/** What PowerShell wrote to its error output, out of its XML wrapping. */
const plain = text => String(text).replace(/_x000D__x000A_/g, "\n").replace(/<[^>]+>/g, " ").replace(/[ \t]+/g, " ").trim();
let sent = 0;
/** Sends one step as its real command line and keeps what it wrote. */
function send(name, text, timeoutMs = 1_200_000) {
  const line = `powershell -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(text, "utf16le").toString("base64")}`;
  check(`${name}: its command line is ${line.length} characters, within cmd.exe's ${LIMIT}`, line.length <= LIMIT);
  const began = Date.now();
  const ran = spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", `"${line}"`], { windowsVerbatimArguments: true, input: "", encoding: "utf8", timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  sent += 1;
  const file = join(logs, `${String(sent).padStart(2, "0")}-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`);
  writeFileSync(`${file}.out.txt`, ran.stdout ?? "");
  writeFileSync(`${file}.err.txt`, plain(ran.stderr ?? ""));
  console.log(`---- ${name}: exit code ${ran.status}, ${Math.round((Date.now() - began) / 1000)} s`);
  for (const said of String(ran.stdout ?? "").split(/\r?\n/).filter(Boolean)) console.log(`     | ${said}`);
  timeline.push({ sent: name, from: new Date(began).toISOString(), to: new Date().toISOString() });
  lookOutside(name);
  return { code: ran.status, out: String(ran.stdout ?? ""), err: plain(ran.stderr ?? "") };
}

// ── What appears outside the test folder, looked at after every command that is sent ──
// The first run found a folder "Mozilla" in both application-data folders at its end and could not say when it
// came. So the names are looked at after every command. For a new one: the command it was first seen after, when
// Windows says it was created, what is directly in it, how long the machine had been up, and, read only, the
// machine's scheduled tasks and running programs that name the same thing.
const timeline = [];
const outsidePlaces = { profile: process.env.USERPROFILE, appdata: process.env.APPDATA, localappdata: process.env.LOCALAPPDATA, temp: tmpdir() };
const namesIn = dir => { try { return readdirSync(dir); } catch { return []; } };
const namesAtStart = Object.fromEntries(Object.entries(outsidePlaces).map(([place, dir]) => [place, new Set(namesIn(dir))]));
/** The two names this run puts into the profile folder itself. */
const ourOwn = (place, name) => place === "profile" && (name === "agend3-test" || name === "agend3-test-neighbour");
const appeared = [];
function lookOutside(after) {
  for (const [place, dir] of Object.entries(outsidePlaces)) for (const name of namesIn(dir)) {
    if (namesAtStart[place].has(name) || ourOwn(place, name) || appeared.some(entry => entry.place === place && entry.name === name)) continue;
    let created = "";
    try { created = statSync(join(dir, name)).birthtime.toISOString(); } catch { /* gone again, or not readable */ }
    const entry = { place, name, firstSeenAfter: after, seenAt: new Date().toISOString(), created, machineUpForSeconds: Math.round(uptime()), holds: namesIn(join(dir, name)).slice(0, 30), tasks: [], programs: [] };
    const words = [name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ")[0]].filter(word => word.length >= 4);
    if (words.includes("mozilla")) words.push("firefox");
    if (words.length > 0 && place !== "temp") {
      const about = text => words.some(word => text.toLowerCase().includes(word));
      const tasks = spawnSync("schtasks", ["/query", "/v", "/fo", "csv"], { encoding: "utf8", timeout: 120_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
      const programs = spawnSync("tasklist", ["/v", "/fo", "csv"], { encoding: "utf8", timeout: 120_000, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
      entry.tasks = String(tasks.stdout ?? "").split(/\r?\n/).filter(about).map(line => line.slice(0, 700)).slice(0, 12);
      entry.programs = String(programs.stdout ?? "").split(/\r?\n/).filter(about).map(line => line.slice(0, 300)).slice(0, 12);
    }
    appeared.push(entry);
  }
}
/** The fields of one line that schtasks prints as CSV. Its columns begin: HostName, TaskName, Next Run Time, Status, Logon Mode, Last Run Time, Last Result, Author, Task To Run. */
const fieldsOf = line => [...line.matchAll(/"((?:[^"]|"")*)"/g)].map(found => found[1]);
/**
 * Counted as known on GitHub's machine, and only in this runner: a folder "Mozilla" in one of the two application-data
 * folders, when this run itself shows that the machine made it. The showing: a scheduled task of the machine that
 * names Mozilla or Firefox last ran at most a minute after and at most five minutes before the folder was created.
 * (Firefox is installed on that machine and keeps tasks of its own; nothing of ours starts it.) Without that showing
 * the name is not known and the check fails. The commands for the PC are not touched by this: they print the name.
 * Returns the task and its time, or null.
 */
function madeByTheMachine(entry) {
  if (entry.name !== "Mozilla" || (entry.place !== "appdata" && entry.place !== "localappdata") || entry.created === "") return null;
  const created = Date.parse(entry.created);
  for (const line of entry.tasks) {
    const fields = fieldsOf(line), lastRun = Date.parse(fields[5] ?? "");
    if (!/mozilla|firefox/i.test(`${fields[1] ?? ""} ${fields[8] ?? ""}`) || Number.isNaN(lastRun)) continue;
    if (created >= lastRun - 60_000 && created <= lastRun + 300_000) return `${fields[1]}, last run ${fields[5]}`;
  }
  return null;
}
/** The names a step printed as new in the profile folder and the two application-data folders that this run cannot put down to the machine. */
function unexplained(out) {
  const lines = out.split(/\r?\n/), at = lines.findIndex(line => /^new names in the other three places: \d+/.test(line));
  if (at < 0) return ["the step printed no count"];
  return lines.slice(at + 1).filter(line => /^(profile|appdata|localappdata)\t/.test(line)).filter(line => {
    const [place, name] = line.split("\t");
    const entry = appeared.find(seen => seen.place === place && seen.name === name);
    return entry === undefined || madeByTheMachine(entry) === null;
  });
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
/** Whether a step's error output says a sentence. PowerShell breaks its lines where it likes, so spaces are not compared. */
const errSays = (ran, sentence) => ran.err.replace(/\s+/g, "").includes(sentence.replace(/\s+/g, ""));

const folder = join(process.env.USERPROFILE, "agend3-test"), neighbour = join(process.env.USERPROFILE, "agend3-test-neighbour");
let exit = 1, stillRunning = null;
const secrets = [];
try {
  // A file next to the folder, there before anything starts: the clean-up must leave it alone.
  writeFileSync(neighbour, "next to the test folder; the clean-up must not touch this\n");
  // Which PowerShell answers when a command is sent this way. Asked once.
  const version = send("PowerShell's version", "$PSVersionTable.PSVersion.ToString()\n", 120_000);
  check("the steps are run by Windows PowerShell 5.1", version.code === 0 && /^5\.1\./.test(version.out.trim()), { out: version.out.trim().slice(0, 60) });

  // ── On a small made-up folder of the same name: the two switches, and a folder that cannot be deleted at once ──
  {
    const cleanUp = textOf("The clean-up");
    const switchedOn = name => {
      const off = "$" + name + " = $false";
      if (cleanUp.split(off).length !== 2) throw new Error("the clean-up does not have exactly one line: " + off);
      return cleanUp.replace(off, "$" + name + " = $true");
    };
    mkdirSync(join(folder, "tmp"), { recursive: true });
    mkdirSync(join(folder, "node"));
    copyFileSync(process.execPath, join(folder, "node", "node.exe"));
    writeFileSync(join(folder, "tmp", "a-file.txt"), "made up\n");
    // The list of names from before, as step 1 writes it: taken after the folder exists.
    const places = { profile: process.env.USERPROFILE, appdata: process.env.APPDATA, localappdata: process.env.LOCALAPPDATA, temp: tmpdir() };
    writeFileSync(join(folder, "before.txt"), Object.entries(places).flatMap(([place, dir]) => readdirSync(dir).map(name => `${place}\t${name}`)).join("\r\n") + "\r\n");
    // One program whose own file lies in the folder, and one from elsewhere that keeps a folder inside it in use
    // (as its working directory) without naming it: the clean-up cannot see that one, and the delete cannot finish.
    const ours = spawn(join(folder, "node", "node.exe"), ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
    let oursEnded = false;
    ours.once("exit", () => { oursEnded = true; });
    stillRunning = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: join(folder, "tmp"), stdio: "ignore", windowsHide: true });
    await sleep(3000);
    const ended = send("Made-up folder: EndOurProcesses on, a folder in use", switchedOn("EndOurProcesses"));
    await sleep(500);
    check("made-up folder, EndOurProcesses on: the program of the folder is ended, and no other", ended.out.includes("ended: node.exe") && oursEnded && stillRunning.exitCode === null, { out: ended.out.slice(-700), oursEnded });
    check("made-up folder, a folder in use: the names are compared first, then \"the folder is gone: no\", and the call fails",
      ended.code !== 0 && ended.out.includes("the folder is gone: no") && /new names in the other three places: \d+/.test(ended.out) && errSays(ended, "the folder is still there") && existsSync(join(folder, "tmp")),
      { code: ended.code, out: ended.out.slice(-700), err: ended.err.slice(0, 500) });
    if (!oursEnded) { try { ours.kill(); } catch { /* gone */ } }
    const listGone = !existsSync(join(folder, "before.txt"));
    const refused = send("Made-up folder: the list was deleted by the first try", cleanUp);
    check("made-up folder, the list now gone and the switches off: the clean-up refuses and deletes nothing", listGone && refused.code !== 0 && errSays(refused, "before.txt is missing or broken") && existsSync(join(folder, "tmp")),
      { listGone, code: refused.code, err: refused.err.slice(0, 500) });
    stillRunning.kill();
    await sleep(3000);
    stillRunning = null;
    const allowed = send("Made-up folder: AllowWithoutList on", switchedOn("AllowWithoutList"));
    check("made-up folder, AllowWithoutList on: the folder is deleted and nothing is compared or printed",
      allowed.code === 0 && allowed.out.includes("the folder is gone: yes") && allowed.out.includes("no list from before") && !/new names in/.test(allowed.out) && !existsSync(folder) && existsSync(neighbour),
      { code: allowed.code, out: allowed.out.slice(-500), err: allowed.err.slice(0, 500) });
    if (existsSync(folder)) throw new Error("the made-up folder is still there; the real order was not started");
  }

  // ── Step 0 ──
  const look = send("Step 0", textOf("Step 0"));
  const says = (label, answer) => look.out.split(/\r?\n/).some(line => line.startsWith(`${label}: ${answer}`));
  check("step 0 ends with exit code 0 and answers only with yes or no", look.code === 0 && look.out.split(/\r?\n/).filter(Boolean).every(line => /: (yes|no)( |$)/.test(line)), { err: look.err.slice(0, 400) });
  check("step 0: a plain path, not inside OneDrive, no link, no folder yet, Chrome, both ports free",
    says("the folder's path has only plain characters", "yes") && says("the folder would be inside a OneDrive folder", "no") && says("the profile folder is a link", "no") && says("the test folder is there already", "no")
    && says("Chrome is installed", "yes") && [19480, 19481].every(port => says(`port ${port} has a listener`, "no") && says(`something answers on port ${port} over HTTP`, "no")));
  check("step 0: no variable for Claude Code is set on this machine", says("a variable for Claude Code is set for this account", "no"));
  check("step 0 wrote nothing: there is no test folder", !existsSync(folder));

  // ── Steps 1 to 7 ──
  for (const name of ["Step 1", "Step 2", "Step 3", "Step 4", "Step 5", "Step 6", "Step 7"]) {
    const ran = send(name, textOf(name));
    check(`${name} ends with exit code 0`, ran.code === 0, { err: ran.err.slice(0, 900), out: ran.out.slice(-600) });
    if (ran.code !== 0) throw new Error(`${name} failed; the later steps were not sent`);
  }
  check("step 1 left the list of names from before in the folder, and it is never printed", existsSync(join(folder, "before.txt")));
  check("step 7 made the folder the user opens, from the approved commit", readFileSync(join(folder, "test", "commit.txt"), "utf8").trim() === APPROVED);
  check("step 7: the agents' browsers are switched on in the folder's settings", JSON.parse(readFileSync(join(folder, "test", "desktop.json"), "utf8")).agentBrowser?.enabled === true);

  // ── Step 8: the program is copied first, as the sending computer does, then started by its command ──
  const program = join(here, "short-run.mjs");
  const programHash = createHash("sha256").update(readFileSync(program)).digest("hex");
  copyFileSync(program, join(folder, "tmp", "short-run.mjs"));
  const short = send("Step 8", textOf("Step 8"));
  try { const token = readFileSync(join(folder, "test", "data", "agend-home", "web.token"), "utf8").trim(); if (token.length >= 16) secrets.push(token); } catch { /* AgEnD never started */ }
  check("step 8: the short run passed", short.code === 0 && short.out.includes("the short run passed"), { programHash, err: short.err.slice(0, 900), out: short.out.slice(-900) });

  // ── Step 9 ──
  const again = send("Step 9", textOf("Step 9"));
  check("step 9 ends with exit code 0 and counts the new names", again.code === 0 && /new names in the real temp folder: \d+/.test(again.out) && /new names in the other three places: \d+/.test(again.out), { err: again.err.slice(0, 600) });
  check("step 9: nothing new in the profile folder or the two application-data folders, beyond what this run shows the machine made", unexplained(again.out).length === 0, { unexplained: unexplained(again.out), out: again.out.slice(-600) });

  // ── Refusal 1: exactly one program of the folder is still running ──
  stillRunning = spawn(join(folder, "node", "node.exe"), ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });
  await sleep(3000);
  const refusedRunning = send("Clean-up with one program running", textOf("The clean-up"));
  check("with exactly one program of the folder still running, the clean-up refuses and deletes nothing",
    refusedRunning.code !== 0 && refusedRunning.out.includes("still running from the folder: node.exe") && errSays(refusedRunning, "nothing was deleted") && existsSync(join(folder, "before.txt")) && existsSync(join(folder, "test", "commit.txt")),
    { code: refusedRunning.code, out: refusedRunning.out.slice(-500), err: refusedRunning.err.slice(0, 500) });
  stillRunning.kill();
  await sleep(3000);
  stillRunning = null;

  // ── Refusal 2: the list of names from before is missing ──
  const listFile = join(folder, "before.txt"), list = readFileSync(listFile);
  rmSync(listFile);
  const refusedNoList = send("Clean-up without the list", textOf("The clean-up"));
  check("without before.txt, the clean-up refuses and deletes nothing", refusedNoList.code !== 0 && errSays(refusedNoList, "before.txt is missing or broken") && existsSync(join(folder, "test", "commit.txt")),
    { code: refusedNoList.code, out: refusedNoList.out.slice(-500), err: refusedNoList.err.slice(0, 500) });
  writeFileSync(listFile, list);

  // ── The real clean-up ──
  const cleaned = send("The clean-up", textOf("The clean-up"));
  check("the clean-up ends with exit code 0 and says that the folder is gone", cleaned.code === 0 && cleaned.out.includes("the folder is gone: yes"), { code: cleaned.code, err: cleaned.err.slice(0, 900), out: cleaned.out.slice(-600) });
  check("the test folder is gone", !existsSync(folder));
  check("the file next to it is still there", existsSync(neighbour) && readFileSync(neighbour, "utf8").startsWith("next to the test folder"));
  check("the clean-up: nothing new in the profile folder or the two application-data folders, beyond what this run shows the machine made", unexplained(cleaned.out).length === 0, { unexplained: unexplained(cleaned.out), out: cleaned.out.slice(-600) });
  exit = checks.every(entry => entry.ok) ? 0 : 1;
} catch (err) {
  check("the run reached its end", false, String(err?.message ?? err).slice(0, 400));
} finally {
  if (stillRunning !== null) { try { stillRunning.kill(); } catch { /* gone */ } }
  rmSync(neighbour, { force: true });
  // What appeared outside the folder, with the order of the commands. Written to a kept file first, so that it goes
  // through the search below like every other kept file; it is printed only after that search, and only if it passed.
  try { lookOutside("the end of the run"); } catch { /* the lists could not be read */ }
  const outsideFile = join(logs, "outside-names.json");
  const outsideText = `${JSON.stringify({ appeared: appeared.map(entry => ({ ...entry, madeByTheMachine: madeByTheMachine(entry) })), timeline }, null, 2)}\n`;
  writeFileSync(outsideFile, outsideText);
  // The kept output is searched for AgEnD's web token before it can be uploaded: a file with a hit is deleted.
  let leaked = 0;
  for (const name of readdirSync(logs)) {
    const file = join(logs, name);
    let bytes;
    try { bytes = readFileSync(file); } catch { rmSync(file, { force: true }); leaked += 1; continue; }
    if (secrets.some(secret => bytes.includes(Buffer.from(secret, "utf8")) || bytes.includes(Buffer.from(secret, "utf16le")))) { rmSync(file, { force: true }); leaked += 1; }
  }
  check("no kept output holds AgEnD's web token", leaked === 0, { deleted: leaked });
  if (existsSync(outsideFile)) console.log(`what appeared outside the test folder, and the order of the commands:\n${outsideText}`);
  if (!checks.every(entry => entry.ok)) exit = 1;
  const failed = checks.filter(entry => !entry.ok).map(entry => entry.name);
  writeFileSync(join(logs, "result.json"), `${JSON.stringify({ ok: exit === 0, total: checks.length, failed, checks }, null, 2)}\n`);
  console.log(`RESULT: ${exit === 0 ? "PASS" : "FAIL"} (${checks.length - failed.length}/${checks.length})`);
}
process.exit(exit);
