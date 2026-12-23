// The commands for the test PC, run once on GitHub's Windows machine before they touch that PC (S-447).
//
// It takes every step out of test-pc-steps.md itself, so that exactly those bytes run, and sends each one as the
// real thing: `powershell -NoProfile -NonInteractive -EncodedCommand <text>`, started through cmd.exe as an ssh
// server starts a command, with an input that is not a console. The order is the whole one: step 0 to 9, with
// short-run.mjs in step 8, then the clean-up. Before the real clean-up two refusals are shown: one program of the
// folder still running, and the list of names from before missing. Nothing here is on the test PC's side of the
// steps: this file only plays the part of the computer that sends them.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  return { code: ran.status, out: String(ran.stdout ?? ""), err: plain(ran.stderr ?? "") };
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

  // ── Step 0 ──
  const look = send("Step 0", textOf("Step 0"));
  const says = (label, answer) => look.out.split(/\r?\n/).some(line => line.startsWith(`${label}: ${answer}`));
  check("step 0 ends with exit code 0 and answers only with yes or no", look.code === 0 && look.out.split(/\r?\n/).filter(Boolean).every(line => /: (yes|no)( |$)/.test(line)), { err: look.err.slice(0, 400) });
  check("step 0: a plain path, not inside OneDrive, no link, no folder yet, Chrome, both ports free",
    says("the folder's path has only plain characters", "yes") && says("the folder would be inside a OneDrive folder", "no") && says("the profile folder is a link", "no") && says("the test folder is there already", "no")
    && says("Chrome is installed", "yes") && [19480, 19481].every(port => says(`port ${port} has a listener`, "no") && says(`something answers on port ${port} over HTTP`, "no")));
  check("step 0 wrote nothing: there is no test folder", !existsSync(folder));

  // ── Steps 1 to 7 ──
  for (const name of ["Step 1", "Step 2", "Step 3", "Step 4", "Step 5", "Step 6", "Step 7"]) {
    const ran = send(name, textOf(name));
    check(`${name} ends with exit code 0`, ran.code === 0, { err: ran.err.slice(0, 900), out: ran.out.slice(-600) });
    if (ran.code !== 0) throw new Error(`${name} failed; the later steps were not sent`);
  }
  check("step 1 left the list of names from before in the folder, and it is never printed", existsSync(join(folder, "before.txt")));
  check("step 7 made the folder the user opens, from the approved commit", readFileSync(join(folder, "test", "commit.txt"), "utf8").trim() === APPROVED);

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
  check("step 9: nothing new in the profile folder or the two application-data folders", /new names in the other three places: 0/.test(again.out), { out: again.out.slice(-900) });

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
  check("the clean-up: nothing new in the profile folder or the two application-data folders", /new names in the other three places: 0/.test(cleaned.out), { out: cleaned.out.slice(-900) });
  exit = checks.every(entry => entry.ok) ? 0 : 1;
} catch (err) {
  check("the run reached its end", false, String(err?.message ?? err).slice(0, 400));
} finally {
  if (stillRunning !== null) { try { stillRunning.kill(); } catch { /* gone */ } }
  rmSync(neighbour, { force: true });
  // The kept output is searched for AgEnD's web token before it can be uploaded: a file with a hit is deleted.
  let leaked = 0;
  for (const name of readdirSync(logs)) {
    const file = join(logs, name);
    let bytes;
    try { bytes = readFileSync(file); } catch { rmSync(file, { force: true }); leaked += 1; continue; }
    if (secrets.some(secret => bytes.includes(Buffer.from(secret, "utf8")) || bytes.includes(Buffer.from(secret, "utf16le")))) { rmSync(file, { force: true }); leaked += 1; }
  }
  check("no kept output holds AgEnD's web token", leaked === 0, { deleted: leaked });
  if (!checks.every(entry => entry.ok)) exit = 1;
  const failed = checks.filter(entry => !entry.ok).map(entry => entry.name);
  writeFileSync(join(logs, "result.json"), `${JSON.stringify({ ok: exit === 0, total: checks.length, failed, checks }, null, 2)}\n`);
  console.log(`RESULT: ${exit === 0 ? "PASS" : "FAIL"} (${checks.length - failed.length}/${checks.length})`);
}
process.exit(exit);
