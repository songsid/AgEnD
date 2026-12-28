// S-602 and M-5763: the FORM of what Claude Code prints when its sign-in is started on Windows, for several versions.
// Nobody signs in: the sign-in is started with an empty config folder of its own, nothing is entered, and it is ended
// after 12 seconds.
//
//   node signin-shape.mjs <test folder> <source checkout>
//
// The versions: the test folder's own program (2.1.355, already checked and unpacked by make-test-folder.mjs), and
// three more that are fetched here from the npm registry. Each of those is compared with its SHA-512 BEFORE anything
// of it is unpacked or started (the registry's own values, looked up on 2026-12-28), and only claude.exe is unpacked.
//   2.1.319  the version AgEnD's reader of the sign-in screen was measured with (src/runtime-signin.ts)
//   2.1.354  AgEnD's own pin (src/runtime-cli-install.ts)
//   2.1.358  the version in which the link was seen on a line of its own, on Linux
//
// For each version: every line with its length and how it ended, and what the two readers would make of it. THE
// LINK IS NEVER PRINTED OR KEPT: every line goes through cut-links.mjs first, so of an address only the host and
// path stay, and a line that still looks like a piece of one is shown by its form only.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { gunzipSync } from "node:zlib";
import { holdsLinkQuery, linkShape, safeText } from "./cut-links.mjs";

const FETCHED = [
  { version: "2.1.319", sha512: "wncPKSYL/zvjs84k7wZEj+IGQx/LjqQNhgnQhzDEibP0yAVBguAs4p8nBfFAEDbDdUc4Z2co+OaKZV1t02xINA==" },
  { version: "2.1.354", sha512: "X+y1l/wcy1xKjwT8hQmXp2zsD4BbX2wOSrJkopQ8Iodc7mvrf+RNM7Iqhtw5qT8PjMfYfnnmjtfTgyoP35owbw==" },
  { version: "2.1.358", sha512: "b9yS5gEnQTGbNsu3FIhbqlgQ9g7Yplc9VCZWuOHR2Y4Wc996iZ/u8+3BE8W2IkPGn0+iqnaX/7gQ+NZbL3OHGA==" },
];
const WATCH_MS = 12_000;

const [testArg, srcArg] = process.argv.slice(2);
if (!testArg || !srcArg) { console.error("usage: node signin-shape.mjs <test folder> <source checkout>"); process.exit(2); }
if (process.platform !== "win32" || process.env.GITHUB_ACTIONS !== "true") { console.error("this check is for GitHub's Windows machine only"); process.exit(2); }
const test = resolve(testArg), src = resolve(srcArg), out = resolve(process.env.OUT ?? "s602-checks"), kept = join(out, "signin-shape.txt");
mkdirSync(out, { recursive: true });
rmSync(kept, { force: true });
const lines = [];
const say = text => { lines.push(text); console.log(text); };
const checks = [];
const check = (name, ok, info = "") => { checks.push({ name, ok: ok === true, info: String(info) }); say(`${ok === true ? "PASS" : "FAIL"} ${name}${info === "" ? "" : ` (${info})`}`); };
const sleep = ms => new Promise(done => setTimeout(done, ms));
const yesNo = value => (value ? "yes" : "no");
const scratch = mkdtempSync(join(tmpdir(), "s602-shape-"));
const taskkill = join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");

// The sign-in's words are AgEnD's own, and so is the reader whose view is reported.
const signin = await import(pathToFileURL(join(src, "dist", "runtime-signin.js")).href);
const words = [...signin.CLAUDE_LOGIN_ARGV, signin.CLAUDE_LOGIN_METHOD_FLAGS.subscription];
// The environment is the test folder's own, read from its settings: what Claude Code writes stays in that folder.
const folderEnv = JSON.parse(readFileSync(join(test, "desktop.json"), "utf8")).runtime.env;
const folderExe = join(test, "data", "appdata", "npm", "node_modules", "@anthropic-ai", "claude-code-win32-x64", "claude.exe");

/** claude.exe out of the platform package's archive: the one file, from bytes whose SHA-512 was compared first. */
async function fetched({ version, sha512 }) {
  const file = `claude-code-win32-x64-${version}.tgz`;
  const answer = await fetch(`https://registry.npmjs.org/@anthropic-ai/claude-code-win32-x64/-/${file}`, { redirect: "error", signal: AbortSignal.timeout(600_000) });
  if (!answer.ok) throw new Error(`${file} could not be downloaded (HTTP ${answer.status})`);
  const bytes = Buffer.from(await answer.arrayBuffer());
  if (createHash("sha512").update(bytes).digest("base64") !== sha512) throw new Error(`${file} is not the file this script expects (its SHA-512 differs); nothing of it was unpacked or started`);
  const tar = gunzipSync(bytes);
  const text = (from, length) => { const part = tar.subarray(from, from + length); const end = part.indexOf(0); return part.subarray(0, end < 0 ? length : end).toString("utf8"); };
  for (let at = 0; at + 512 <= tar.length;) {
    const name = text(at, 100), size = parseInt(text(at + 124, 12).trim() || "0", 8), type = String.fromCharCode(tar[at + 156] || 48);
    if (name === "package/claude.exe" && (type === "0" || type === "\0")) {
      const exe = join(scratch, version, "claude.exe");
      mkdirSync(join(scratch, version), { recursive: true });
      writeFileSync(exe, tar.subarray(at + 512, at + 512 + size));
      return exe;
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error(`${file} holds no claude.exe`);
}

const ANSI = /\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[@-Z\\-_]/g;
const SENTENCE = /^If the browser didn't open, visit:\s*(.*)$/, PROMPT = "Paste code here if prompted";
const isLink = text => /^https:\/\/[\x21-\x7e]+$/.test(text);

/** The programs running with a Claude address in their command line: their names, never their command lines. Null: could not be listed. */
function startedWithAddress() {
  const asked = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "@(Get-CimInstance Win32_Process | Where-Object { $_.Name -ne 'powershell.exe' -and $_.CommandLine -and ($_.CommandLine.Contains('claude.ai/') -or $_.CommandLine.Contains('claude.com/')) } | ForEach-Object { $_.Name }) -join ','"],
    { encoding: "utf8", timeout: 120_000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
  return asked.status === 0 ? (String(asked.stdout ?? "").trim() || "none") : null;
}

async function look(version, exe, note) {
  say("");
  say(`== Claude Code ${version} (${note}) ==`);
  const configDir = join(scratch, version, "config"), cwd = join(scratch, version, "cwd");
  mkdirSync(configDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });
  const env = { ...folderEnv, CLAUDE_CONFIG_DIR: configDir, BROWSER: "true" };
  const told = spawnSync(exe, ["--version"], { env, cwd, encoding: "utf8", timeout: 60_000, windowsHide: true });
  say(`it says its version is: ${safeText(String(told.stdout ?? "").trim().slice(0, 60)) || "nothing"}`);
  const before = startedWithAddress();
  // In memory only, for these 12 seconds: what it printed, in the order it came, and per stream only the size.
  let raw = "", outBytes = 0, errorBytes = 0;
  const child = spawn(exe, words, { cwd, env, shell: false, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  child.stdout.on("data", chunk => { outBytes += chunk.length; raw = (raw + chunk.toString("utf8")).slice(-64 * 1024); });
  child.stderr.on("data", chunk => { errorBytes += chunk.length; raw = (raw + chunk.toString("utf8")).slice(-64 * 1024); });
  for (const stream of [child.stdin, child.stdout, child.stderr]) stream.on("error", () => { /* the report says what came */ });
  child.on("error", () => { /* the same */ });
  const began = Date.now();
  while (Date.now() - began < WATCH_MS && child.exitCode === null) await sleep(250);
  const endedByItself = child.exitCode !== null, exitCode = child.exitCode;
  // Was a browser, or anything else, started with a Claude address? Counted and named by program, never listed.
  const opened = startedWithAddress();
  if (!endedByItself) { spawnSync(taskkill, ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore", timeout: 30_000 }); await sleep(1500); }
  say(`the sign-in ended by itself within ${WATCH_MS / 1000} s: ${yesNo(endedByItself)}${endedByItself ? `, exit code ${exitCode}` : "; it was ended here, and nothing was entered"}`);
  say(`standard output: ${outBytes} bytes; standard error: ${errorBytes} bytes`);
  say(`programs running with a Claude address in their command line, before this sign-in was started: ${before ?? "could not be listed"}; while it ran: ${opened ?? "could not be listed"}`);

  // Every line as it came: its length without colour and cursor codes, how it ended, and its text through the filter.
  const pieces = raw.split(/(\r\n|\n|\r)/);
  let shown = 0;
  for (let at = 0; at < pieces.length; at += 2) {
    const piece = pieces[at], ending = pieces[at + 1];
    const plain = piece.replace(ANSI, ""), codes = (piece.match(ANSI) ?? []).length;
    if (plain === "" && codes === 0 && ending === undefined) continue;
    shown += 1;
    if (shown > 60) continue;
    say(`line ${shown}: ${plain.length} characters${codes > 0 ? `, ${codes} colour or cursor codes` : ""}, ended by ${ending === undefined ? "nothing (the last piece)" : JSON.stringify(ending)}: ${JSON.stringify(safeText(plain))}`);
  }
  if (shown > 60) say(`(${shown - 60} more lines are not shown)`);

  // What the readers make of it. Lines as AgEnD's reader and s602-run.mjs take them: codes out, \r as a line end, trimmed, empty ones left out.
  const read = raw.replace(ANSI, "").replace(/\r/g, "\n").split("\n").map(line => line.trim()).filter(line => line !== "");
  const at = read.findIndex(line => SENTENCE.test(line));
  const sameLine = at >= 0 ? SENTENCE.exec(read[at])[1] : "";
  const linkLine = at < 0 ? "" : sameLine !== "" ? sameLine : (read[at + 1] ?? "");
  say(`the sentence "If the browser didn't open, visit:" is among the lines: ${yesNo(at >= 0)}`);
  say(`the link stands on the sentence's own line: ${yesNo(at >= 0 && isLink(sameLine))}`);
  say(`the link is the whole next line that is not empty: ${yesNo(at >= 0 && sameLine === "" && isLink(read[at + 1] ?? ""))}`);
  say(`the line after the link begins with "${PROMPT}": ${yesNo(at >= 0 && String(read[at + (sameLine !== "" ? 1 : 2)] ?? "").startsWith(PROMPT))}`);
  if (isLink(linkLine)) { const shape = linkShape(linkLine); say(`the link: host ${shape.host}, path ${shape.path}, ${shape.length} characters, ${shape.queryParts} parts in its query, to claude.com or claude.ai itself: ${yesNo(shape.claudeOwn)}`); }
  else say("the link: none was found in either place");
  let reduced = "";
  try { reduced = String(signin.reduceClaudeLoginScreen(raw)); } catch { reduced = ""; }
  say(`AgEnD's own reader (reduceClaudeLoginScreen, src/runtime-signin.ts) finds the link: ${yesNo(reduced.includes(signin.REDUCED_URL_PREFIX))}; finds the code prompt: ${yesNo(reduced.includes(signin.REDUCED_CODE_PROMPT))}`);
  reduced = ""; raw = "";

  // Afterwards: nobody is signed in, and no sign-in file is in that config folder.
  const status = spawnSync(exe, ["auth", "status"], { env, cwd, encoding: "utf8", timeout: 60_000, windowsHide: true });
  let signedIn = null;
  for (const match of String(status.stdout ?? "").matchAll(/\{[^{}]*\}/g)) { try { const answer = JSON.parse(match[0]); if (typeof answer.loggedIn === "boolean") signedIn = answer.loggedIn; } catch { /* not the answer */ } }
  check(`${version}: afterwards Claude Code says it is not signed in, and its config folder holds no sign-in file`, signedIn === false && !existsSync(join(configDir, ".credentials.json")), `signed in: ${signedIn === null ? "could not be told" : yesNo(signedIn)}`);
}

try {
  if (existsSync(folderExe)) await look("2.1.355", folderExe, "the test folder's own program");
  else check("the test folder's own Claude Code is there", false);
  for (const entry of FETCHED) {
    let exe = null;
    try { exe = await fetched(entry); } catch (error) { check(`${entry.version}: the program was fetched and is the expected file`, false, String(error?.message ?? error).slice(0, 200)); }
    if (exe !== null) { await look(entry.version, exe, "fetched here, SHA-512 compared first"); try { rmSync(join(scratch, entry.version, "claude.exe"), { force: true }); } catch { /* the machine is thrown away */ } }
  }
} catch (error) { check("the check ran to its end", false, safeText(String(error?.message ?? error).slice(0, 200))); }
try { rmSync(scratch, { recursive: true, force: true }); } catch { /* the machine is thrown away */ }

const text = `${lines.join("\n")}\n`;
const clean = !holdsLinkQuery(text);
check("nothing of a link's query is in what was printed or kept", clean);
if (clean) writeFileSync(kept, `${lines.join("\n")}\n`);
const failed = checks.filter(entry => !entry.ok).map(entry => entry.name);
writeFileSync(join(out, "signin-shape-result.json"), `${JSON.stringify({ ok: failed.length === 0, total: checks.length, failed, checks }, null, 2)}\n`);
console.log(failed.length === 0 ? `the sign-in shape check ended: ${checks.length} of ${checks.length} safety checks passed` : `the sign-in shape check FAILED: ${failed.length} of ${checks.length}`);
process.exit(failed.length === 0 ? 0 : 1);
