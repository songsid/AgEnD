// S-426: does a fleet with no WSL start, serve its dashboard, stop cleanly and start again after being killed?
// Runs the built dist/ on a scratch AgEnD home and port. It never prints or saves the web token or a sign-in code.
// Usage: OUT=<folder for logs> node scripts/ci/native-windows-fleet-check.mjs
import { spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const cli = resolve("dist/cli.js"), port = 19381, base = `http://127.0.0.1:${port}`;
const out = resolve(process.env.OUT ?? "native-windows-check");
mkdirSync(out, { recursive: true });
const scratch = mkdtempSync(join(tmpdir(), "agend-native-")), home = join(scratch, "home");
mkdirSync(home, { mode: 0o700 });
writeFileSync(join(home, "fleet.yaml"), `health_port: ${port}\ndefaults: {}\ninstances: {}\n`, { mode: 0o600 });

// An allowlist: nothing else of the runner's environment reaches the fleet.
const keep = ["PATH", "SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "TEMP", "TMP", "USERPROFILE", "HOMEDRIVE", "HOMEPATH",
  "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles", "USERNAME", "HOME", "LANG", "AGEND_TMUX_BIN"];
const env = { AGEND_HOME: home };
for (const [key, value] of Object.entries(process.env)) if (keep.some(k => k.toLowerCase() === key.toLowerCase())) env[key] = value;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const token = () => { try { return readFileSync(join(home, "web.token"), "utf8").trim(); } catch { return ""; } };
const ask = (path, init = {}) => fetch(base + path, { redirect: "manual", signal: AbortSignal.timeout(5000), ...init });
const live = new Set();
function run(name, args) {
  const child = spawn(process.execPath, [cli, ...args], { env, cwd: scratch, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const file = createWriteStream(join(out, `${name}.log`));
  let text = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", d => { text += d; file.write(d); });
  live.add(child);
  const ended = new Promise(done => child.once("close", (code, signal) => { live.delete(child); file.end(); done({ code, signal }); }));
  return { child, ended, text: () => text };
}
const within = (promise, ms) => Promise.race([promise, sleep(ms).then(() => null)]);
async function ready(fleet) {
  const until = Date.now() + 60_000;
  while (Date.now() < until) {
    if (fleet.child.exitCode !== null) throw new Error(`the fleet exited with ${fleet.child.exitCode}`);
    // A failed start can leave the process running (its handler keeps a fleet alive after an unhandled rejection).
    const failed = /Unhandled rejection[^\n]*/.exec(fleet.text()); if (failed) throw new Error(failed[0].slice(0, 300));
    if (fleet.text().includes("Fleet started")) { try { return (await ask("/health")).status; } catch { /* not listening yet */ } }
    await sleep(250);
  }
  throw new Error("the fleet was not ready within 60 s");
}
const results = [];
async function step(name, work) {
  const at = Date.now();
  try { results.push({ name, ok: true, detail: (await work()) ?? "", ms: Date.now() - at }); }
  catch (error) { results.push({ name, ok: false, detail: error.message, ms: Date.now() - at }); throw error; }
  finally { const r = results.at(-1); console.log(`${r.ok ? "PASS" : "FAIL"} ${name} (${r.ms} ms) ${r.detail}`); }
}
const must = (ok, message) => { if (!ok) throw new Error(message); };

let fleet;
try {
  await step("an empty fleet starts", async () => { fleet = run("start-1", ["fleet", "start"]); return `health ${await ready(fleet)}`; });
  await step("the dashboard answers", async () => {
    const page = await ask("/", { headers: { Accept: "text/html" } });
    must(page.status < 400, `status ${page.status}`);
    const code = await ask("/auth/issue-code", { method: "POST", headers: { "X-Agend-Token": token() } });
    must(code.ok && typeof (await code.json()).code === "string", `sign-in code refused: ${code.status}`);
    return `page ${page.status}, sign-in code issued`;
  });
  await step("a second start is refused", async () => {
    const second = run("start-second", ["fleet", "start"]), end = await within(second.ended, 40_000);
    must(end, "the second start did not end"); must(end.code !== 0, "the second start exited with 0");
    must(/already running/i.test(second.text()), "refused for another reason; see start-second.log");
  });
  await step("a stop request without the token is refused", async () => {
    const answer = await ask("/host/stop", { method: "POST" });
    must(answer.status >= 400, `status ${answer.status}`); must(fleet.child.exitCode === null, "the fleet stopped");
    return `status ${answer.status}`;
  });
  await step("fleet stop closes it cleanly", async () => {
    const stop = run("stop-1", ["fleet", "stop", "--yes"]), asked = await within(stop.ended, 20_000);
    must(asked?.code === 0, `fleet stop: ${JSON.stringify(asked)}`);
    const end = await within(fleet.ended, 20_000);
    must(end?.code === 0, `fleet ended with ${JSON.stringify(end)}`);
    must(fleet.text().includes("Stopping fleet"), "the shutdown handler did not run");
    must(!existsSync(join(home, "fleet.lock")), "fleet.lock was left behind");
  });
  await step("it starts again after being killed", async () => {
    fleet = run("start-2", ["fleet", "start"]); await ready(fleet);
    fleet.child.kill("SIGKILL"); must(await within(fleet.ended, 10_000), "the killed fleet did not end");
    must(existsSync(join(home, "fleet.lock")), "no lock was left, so this proves nothing");
    fleet = run("start-3", ["fleet", "start"]); return `health ${await ready(fleet)}`;
  });
  await step("and stops cleanly again", async () => {
    const asked = await within(run("stop-2", ["fleet", "stop", "--yes"]).ended, 20_000), end = await within(fleet.ended, 20_000);
    must(asked?.code === 0 && end?.code === 0, JSON.stringify({ asked, end }));
  });
} catch { process.exitCode = 1; } finally {
  for (const child of live) child.kill("SIGKILL");
  writeFileSync(join(out, "result.json"), JSON.stringify({ platform: process.platform, node: process.version, results }, null, 2));
  // The fleet's own log helps to explain a failure; the home itself (token, databases) is never uploaded.
  const secret = token();
  for (const log of ["daemon.log", "fleet.log", "fleet-fatal.log"]) {
    try { const text = readFileSync(join(home, log), "utf8"); writeFileSync(join(out, log), secret ? text.replaceAll(secret, "[token]") : text); } catch { /* not written */ }
  }
  await sleep(500);
  try { rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { console.log("The scratch home could not be removed."); }
}
