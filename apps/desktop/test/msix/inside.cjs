// S-487: a small helper of the MSIX run. The run starts it with the package's own Node, so that what it does is done
// "from inside the package", as AgEnD does it there; and with a Node outside, where the same has to be seen from outside.
//   node inside.cjs <job.json>      the job names one thing to do and the file the answer goes to
// It knows three things: look at paths, write a small file at paths, and run one program. Nothing else.
"use strict";
const { spawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } = require("node:fs");
const { dirname } = require("node:path");

const job = JSON.parse(readFileSync(process.argv[2], "utf8"));
const answer = value => writeFileSync(job.answer, JSON.stringify(value, null, 2));
const sleep = ms => new Promise(done => setTimeout(done, ms));

/** What is at a path: nothing, a file (its size, and its SHA-256 if asked), or a folder (its first names). */
function look(path, hash) {
  try {
    const stat = statSync(path);
    if (stat.isDirectory()) return { path, kind: "folder", names: readdirSync(path).slice(0, 60) };
    return { path, kind: "file", size: stat.size, ...(hash ? { sha256: createHash("sha256").update(readFileSync(path)).digest("hex") } : {}) };
  } catch (error) { return { path, kind: "nothing", why: error.code ?? "error" }; }
}
/** Writes a small file, and the folders above it. */
function write(path, text) {
  try { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); return { path, written: true }; }
  catch (error) { return { path, written: false, why: error.code ?? "error" }; }
}
/**
 * Runs one program and waits for its end. With "hold", its input stays open, its process number is written to a file,
 * and it is ended when the "release" file appears (or after 30 s): the time in which the run asks Windows about it.
 */
function run({ file, args = [], env, cwd, input, timeoutMs = 60_000, hold }) {
  return new Promise(done => {
    const out = [], err = [];
    let child;
    try { child = spawn(file, args, { env: env ? { ...process.env, ...env } : process.env, cwd, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }); }
    catch (error) { done({ started: false, why: error.code ?? String(error.message) }); return; }
    const limit = setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, timeoutMs);
    child.stdout.on("data", part => out.push(part)); child.stderr.on("data", part => err.push(part));
    child.once("error", error => { clearTimeout(limit); done({ started: false, why: error.code ?? String(error.message) }); });
    child.once("exit", (code, signal) => { clearTimeout(limit); setTimeout(() => done({ started: true, pid: child.pid, code, signal,
      stdout: Buffer.concat(out).toString("utf8").slice(0, 6000), stderr: Buffer.concat(err).toString("utf8").slice(0, 6000) }), 100); });
    child.stdin.on("error", () => { /* it ended before it read */ });
    if (hold) {
      child.once("spawn", async () => {
        writeFileSync(hold.pidFile, String(child.pid));
        const until = Date.now() + 30_000;
        while (!existsSync(hold.releaseFile) && Date.now() < until) await sleep(200);
        try { child.stdin.end(); } catch { /* gone */ }
        setTimeout(() => { try { child.kill(); } catch { /* gone */ } }, 3000);
      });
    } else child.stdin.end(input ?? "");
  });
}

(async () => {
  if (job.op === "look") answer(job.paths.map(path => look(path, job.hash === true)));
  else if (job.op === "write") answer(job.paths.map(path => write(path, job.text ?? "written by the MSIX test\n")));
  else if (job.op === "run") answer(await run(job));
  else { answer({ error: "unknown job" }); process.exitCode = 2; }
})().catch(error => { try { answer({ error: String(error?.message ?? error) }); } catch { /* nowhere to say it */ } process.exitCode = 1; });
