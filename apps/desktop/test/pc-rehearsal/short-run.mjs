// short-run.mjs: the short run on the test PC, without a window.
//
// It starts AgEnD from the test folder, asks its health, stops it, and checks that nothing is left: its process is
// gone, its lock is gone, both of its ports are silent. Then it asks Claude Code's status script, which must say
// that nobody is signed in.
//
//   node short-run.mjs <test folder> <source checkout> <port>
//
// It is started with the folder's own environment already applied (env.cmd) and with the folder's own Node.
// It ends only the one process it started itself. It prints none of what AgEnD or Claude Code write: AgEnD's
// output goes to files in the folder's temp folder, which nobody prints. Exit code 0: passed. 1: failed.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, openSync, readFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";

const [test, src, portText] = process.argv.slice(2);
const port = Number(portText);
if (!test || !src || !Number.isInteger(port) || port < 1024 || port > 65534) {
  console.error("usage: node short-run.mjs <test folder> <source checkout> <port>");
  process.exit(2);
}
const say = line => console.log(line);
const yesNo = value => (value ? "yes" : "no");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const failed = [];
/** Stops before anything was started. */
const refuse = why => { say(`${why}; nothing was started`); process.exit(1); };

const home = join(test, "data", "agend-home"), temp = join(test, "data", "temp");
const lock = join(home, "fleet.lock"), cli = join(src, "dist", "cli.js"), statusFile = join(test, "claude-status.cmd");

// -- Before anything is started --
// The folder's environment: without it AgEnD would use its default home in the real profile and its default port.
const samePath = (a, b) => (process.platform === "win32" ? String(a).toLowerCase() === String(b).toLowerCase() : a === b);
if (!samePath(process.env.AGEND_HOME, home) || !samePath(process.env.CLAUDE_CONFIG_DIR, join(test, "data", "claude"))) refuse("the folder's environment is not applied");
for (const [what, path] of [["AgEnD's built entry", cli], ["fleet.yaml", join(home, "fleet.yaml")], ["claude-status.cmd", statusFile], ["the folder's temp folder", temp]]) {
  if (!existsSync(path)) refuse(`${what} is missing`);
}
const named = /^health_port:\s*(\d+)\s*$/m.exec(readFileSync(join(home, "fleet.yaml"), "utf8"));
if (named === null || Number(named[1]) !== port) refuse("fleet.yaml does not name the port this run was given");

/** Whether something accepts a connection there. */
const connects = (host, where) => new Promise(resolve => {
  const socket = net.connect({ host, port: where });
  const done = value => { socket.destroy(); resolve(value); };
  socket.setTimeout(2000, () => done(false));
  socket.once("connect", () => done(true));
  socket.once("error", () => done(false));
});
/** Whether anything answers over HTTP there, whatever it answers. */
const answers = async where => { try { await fetch(`http://127.0.0.1:${where}/health`, { signal: AbortSignal.timeout(3000) }); return true; } catch { return false; } };
const inUse = async where => (await connects("127.0.0.1", where)) || (await connects("::1", where)) || (await answers(where));
/** Whether AgEnD says there that it has finished starting. */
const started = async () => { try { const answer = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(4000) }); return (await answer.json()).startupComplete === true; } catch { return false; } };
/** The process id in the lock. Nothing else of the lock is read. 0: no lock, or not readable. */
const holder = () => { try { const pid = JSON.parse(readFileSync(lock, "utf8")).pid; return Number.isInteger(pid) ? pid : 0; } catch { return 0; } };

// AgEnD opens the next port too, for previews: both must be free.
for (const where of [port, port + 1]) if (await inUse(where)) refuse(`port ${where} is in use before AgEnD starts`);
if (existsSync(lock)) refuse("the test folder already has a lock");

// -- Start --
const child = spawn(process.execPath, [cli, "fleet", "start"], {
  env: process.env, cwd: home, windowsHide: true,
  stdio: ["ignore", openSync(join(temp, "short-start.out"), "w"), openSync(join(temp, "short-start.err"), "w")],
});
let ended = false;
const end = new Promise(resolve => {
  child.once("exit", () => { ended = true; resolve(); });
  child.once("error", () => { ended = true; resolve(); });
});
try {
  let up = false;
  for (let look = 0; look < 60 && !ended && !up; look += 1) { await sleep(2000); up = await started(); }
  say(`AgEnD answers on port ${port}: ${yesNo(up)}`);
  if (!up) failed.push(ended ? "AgEnD ended before it came up" : "AgEnD did not come up in two minutes");
  // The lock should name the process started here. If it names another one, that one is left alone.
  const pid = holder();
  if (up && pid !== child.pid) {
    say("the lock names the process started here: no");
    failed.push("the lock names another process than the one started here; it was left alone");
  }
  // -- Stop, with AgEnD's own command --
  const stop = spawnSync(process.execPath, [cli, "fleet", "stop", "--yes"], {
    env: process.env, cwd: home, windowsHide: true, timeout: 60_000,
    stdio: ["ignore", openSync(join(temp, "short-stop.out"), "w"), openSync(join(temp, "short-stop.err"), "w")],
  });
  if (stop.error) failed.push("fleet stop did not end in 60 s and was ended");
  else if (stop.status !== 0) failed.push(`fleet stop ended with exit code ${stop.status}`);
  const gone = await Promise.race([end.then(() => true), sleep(30_000).then(() => false)]);
  say(`its process ended by itself within 30 s: ${yesNo(gone)}`);
  if (!gone) failed.push("AgEnD was still running 30 s after fleet stop");
} finally {
  // Never left behind: exactly the process this program started, and nothing else.
  if (!ended) {
    child.kill("SIGKILL");
    await Promise.race([end, sleep(10_000)]);
    say(`ended by force, the process started here: ${yesNo(ended)}`);
    if (!ended) failed.push("the process started here could not be ended");
  }
}

// -- Nothing is left --
const lockGone = !existsSync(lock);
say(`its lock is gone: ${yesNo(lockGone)}`);
if (!lockGone) failed.push("the lock is still there");
for (const where of [port, port + 1]) {
  const silent = !(await inUse(where));
  say(`port ${where} is silent again: ${yesNo(silent)}`);
  if (!silent) failed.push(`port ${where} is still in use`);
}

// -- Claude Code's status: 0 is signed in, 1 is not signed in, 2 is unknown. Here it must be 1, with its sentence. --
const status = process.platform === "win32"
  ? spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", statusFile], { env: process.env, encoding: "utf8", timeout: 120_000, windowsHide: true })
  : spawnSync(statusFile, [], { env: process.env, encoding: "utf8", timeout: 120_000 });
const notSignedIn = status.status === 1 && String(status.stdout ?? "").includes("Not signed in.");
say(`Claude Code's status script says "Not signed in." and ends with exit code 1: ${yesNo(notSignedIn)} (exit code ${status.status ?? "none"})`);
if (!notSignedIn) failed.push("the status script did not say that nobody is signed in");

if (failed.length > 0) { say(`the short run failed: ${failed.join("; ")}`); process.exit(1); }
say("the short run passed");
process.exit(0);
