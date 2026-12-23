import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { cleaner, cleanValue, keepResults } from "./keep.mjs";
import { closeShell, confirmRoot, median, namesProfile, pageProblem, processTree, sampleProblem, shellProcesses, sizeOf, stopShell, summary, warmUp } from "./measure.mjs";

const row = (pid, parent, started = String(pid)) => ({ pid, parent, started });
test("the tree holds the shell and everything below it, and nothing else", () => {
  const rows = [row(1, 0), row(10, 1), row(11, 10), row(12, 11), row(20, 1), row(21, 20)];
  assert.deepEqual(processTree(10, rows).map(r => r.pid), [10, 11, 12]);
  assert.deepEqual(processTree(99, rows), []);
});
test("a process whose parent id was reused is not counted", () => {
  // 30 is older than the shell 40 that now has its dead parent's id.
  assert.deepEqual(processTree(40, [row(40, 1, "5"), row(30, 40, "3"), row(41, 40, "6")]).map(r => r.pid), [40, 41]);
});
test("medians and ranges", () => {
  assert.equal(median([3, 1, 2]), 2); assert.equal(median([4, 1, 2, 3]), 2.5); assert.equal(median([]), null);
  assert.deepEqual(summary([5, 1, 3]), { median: 3, min: 1, max: 5, runs: 3 });
});

const PROFILE = "C:\\Temp\\agend-compare-x\\tauri-1\\profile";
const mem = (pid, parent, command = "", started = String(pid)) => ({ pid, parent, started, command, own: 1, commit: 1 });
test("a WebView2 process that lost its parent is found by the shell's profile folder", () => {
  const rows = [mem(10, 1, "shell.exe"), mem(12, 11, `webview.exe --user-data-dir="${PROFILE.toUpperCase()}\\EBWebView"`), mem(13, 12, "webview.exe --type=renderer"), mem(50, 1, "webview.exe --user-data-dir=C:\\Other")];
  assert.deepEqual(processTree(10, rows).map(r => r.pid), [10]);
  assert.deepEqual(shellProcesses(10, PROFILE, rows).map(r => r.pid), [10, 12, 13]);
});
test("an incomplete sample is refused, with its reason", () => {
  const good = [mem(10, 1, "shell.exe"), mem(13, 10, "webview.exe --type=renderer --x")];
  assert.equal(sampleProblem(10, "10", good), null);
  assert.match(sampleProblem(10, "10", good.slice(1)), /own process is gone/);
  assert.match(sampleProblem(10, "9", good), /another process/);
  assert.match(sampleProblem(10, "10", good.slice(0, 1)), /no renderer/);
  assert.match(sampleProblem(10, "10", [good[0], { ...good[1], own: null }]), /no memory/);
});

test("a profile is recognised in both spellings Windows uses, and only as a whole folder", () => {
  const short = "C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\agend-compare-Ab12\\tauri-1\\profile", long = short.replace("RUNNER~1", "runneradmin");
  for (const command of [`crash.exe --database="${long}\\EBWebView\\Crashpad"`, `x --user-data-dir=${short}`, `x "${long}" --y`, `x ${long.replaceAll("\\", "/")}/a`]) assert.equal(namesProfile(command, short), true, command);
  for (const command of [`x ${long}-old\\a`, `x ${long.replace("tauri-1", "tauri-11")}`, `x ${long.replace("Ab12", "Ab13")}`, "x C:\\profile", null]) assert.equal(namesProfile(command, short), false, String(command));
});
const fakeRun = over => ({ name: "shell", profile: PROFILE, ended: null, started: "5", child: { pid: 10, unref() {} }, ...over });
test("stopping: the child must have exited, not only have been told to", { timeout: 30_000 }, async () => {
  const killed = [], run = fakeRun({});
  await stopShell(run, { processes: () => (run.ended === null ? [mem(10, 1, "shell.exe", "5")] : []), kill: pid => { killed.push(pid); run.ended = 0; } });
  assert.deepEqual(killed, [10]);
  await assert.rejects(stopShell(fakeRun({}), { processes: () => [mem(10, 1, "shell.exe", "5")], kill() {} }, 2500), /its own process still runs/);
});
test("stopping: a process that only has the old id is left alone, an orphan with the profile is ended", { timeout: 30_000 }, async () => {
  const killed = []; let orphan = true;
  await stopShell(fakeRun({ ended: 0 }), { processes: () => [mem(10, 1, "other.exe", "9"), ...(orphan ? [mem(12, 11, `w.exe --user-data-dir=${PROFILE}`)] : [])], kill: pid => { killed.push(pid); orphan = false; } });
  assert.deepEqual(killed, [12]);
});

test("a shell that ends while a picture is taken is noticed although Node has not reported its exit yet", () => {
  const run = fakeRun({ started: null });
  confirmRoot(run, { processes: () => [mem(10, 1, "shell.exe", "5")] });
  assert.equal(run.started, "5");
  assert.equal(run.ended, null);      // the exit is still waiting to be reported
  assert.throws(() => confirmRoot(run, { processes: () => [] }), /own process is gone/);
  assert.throws(() => confirmRoot(run, { processes: () => [mem(10, 1, "other.exe", "9")] }), /another process/);
});

const TOKEN = "0123456789abcdef".repeat(3), clean = cleaner(TOKEN);
test("the token and every form of a sign-in code are removed from text", () => {
  for (const secret of [TOKEN, "ABCD-2345", "ABCD2345", "2345-6723", "23456723"]) assert.ok(!clean(`a ${secret} b`).includes(secret), secret);
  for (const kept of ["run 1: start 2345 ms, 234.5 MiB", "page 1280x860@1", "electron-bare", "chrome.exe", "a23456723b"]) assert.equal(clean(kept), kept);
});
test("in JSON the numbers stay and the strings are cleaned", () => {
  assert.deepEqual(cleanValue({ n: 23456723, list: ["23456723", { [TOKEN]: true }], none: null }, clean), { n: 23456723, list: ["[code]", { "[removed]": true }], none: null });
});
test("only cleaned files are kept, and one that cannot be cleaned is not kept", () => {
  const work = mkdtempSync(join(tmpdir(), "keep-test-")), out = join(work, "..", `${work.split(/[\\/]/).at(-1)}-out`);
  writeFileSync(join(work, "fleet.log"), `code 23456723 ${TOKEN}`); writeFileSync(join(work, "good.json"), '{"ms":23456723,"said":"ABCD-2345"}');
  writeFileSync(join(work, "broken.json"), `{"said":"${TOKEN}`); writeFileSync(join(work, "x.png"), "picture"); writeFileSync(join(work, "other.txt"), TOKEN); mkdirSync(join(work, "dir.log"));
  assert.deepEqual(keepResults(work, out, clean).sort(), ["broken.json", "dir.log", "other.txt"]);
  assert.equal(readFileSync(join(out, "fleet.log"), "utf8"), "code [code] [removed]");
  assert.deepEqual(JSON.parse(readFileSync(join(out, "good.json"), "utf8")), { ms: 23456723, said: "[code]" });
  assert.ok(existsSync(join(out, "x.png")) && !existsSync(join(out, "broken.json")) && !existsSync(join(out, "other.txt")));
});

test("a shell that has ended is never confirmed, even when another process has its id by then", () => {
  const run = fakeRun({ started: null, ended: 1 });
  assert.throws(() => confirmRoot(run, { processes: () => [mem(10, 1, "other.exe", "9")] }), /has ended/);
  assert.equal(run.started, null);
});
test("stopping: no kill begins after the time is over", { timeout: 30_000 }, async () => {
  const kills = [], begin = Date.now(), rows = Array.from({ length: 8 }, (_, i) => mem(20 + i, 11, `w.exe --user-data-dir=${PROFILE}`));
  const slowKill = () => { kills.push(Date.now() - begin); while (Date.now() - begin < kills.length * 400); };
  await assert.rejects(stopShell(fakeRun({ ended: 0 }), { processes: () => rows, kill: slowKill }, 1000), /processes are left/);
  assert.ok(kills.length < 8 && kills.every(at => at < 1000), String(kills));
  assert.ok(Date.now() - begin < 2000);
});
test("shells with windows of different sizes are not compared", () => {
  assert.equal(pageProblem({ a: [{ page: "960x620@1" }], b: [{ page: "960x620@1" }] }), null);
  assert.match(pageProblem({ a: [{ page: "1008x707@1" }], b: [{ page: "1028x749@1" }] }), /different sizes: 1008x707@1, 1028x749@1/);
});
test("the size of the app's files counts every file in a folder", () => {
  const folder = mkdtempSync(join(tmpdir(), "size-test-"));
  writeFileSync(join(folder, "a"), "12345"); mkdirSync(join(folder, "sub")); writeFileSync(join(folder, "sub", "b"), "123");
  assert.equal(sizeOf(folder), 8);
  assert.equal(sizeOf(join(folder, "a")), 5);
});
test("stopping: the shell itself is not killed either when the list alone used up the time", { timeout: 30_000 }, async () => {
  const killed = [], slowList = () => { const begin = Date.now(); while (Date.now() - begin < 600); return [mem(10, 1, "shell.exe", "5")]; };
  await assert.rejects(stopShell(fakeRun({}), { processes: slowList, kill: pid => killed.push(pid) }, 500), /its own process still runs/);
  assert.deepEqual(killed, []);
});
test("closing: the shell and its browser must end by themselves, normally and in time", { timeout: 30_000 }, async () => {
  const asked = [], browser = mem(12, 11, `w.exe --user-data-dir=${PROFILE}`);
  let looks = 0; const good = fakeRun({});
  await closeShell(good, { processes: () => (looks++ < 1 ? [browser] : []), close: pid => { asked.push(pid); good.ended = 0; } }, 5000);
  assert.deepEqual(asked, [10]); assert.equal(looks, 2);             // it waited for the browser too
  await assert.rejects(closeShell(fakeRun({}), { processes: () => [], close() {} }, 1200), /did not close by itself/);
  const stays = fakeRun({}); await assert.rejects(closeShell(stays, { processes: () => [browser], close: () => { stays.ended = 0; } }, 1200), /did not close by itself/);
  const crash = fakeRun({}); await assert.rejects(closeShell(crash, { processes: () => [], close: () => { crash.ended = 3; } }, 5000), /did not end normally/);
  await assert.rejects(closeShell(fakeRun({ ended: 1 }), { processes: () => [], close() { assert.fail("asked a shell that is gone"); } }), /ended before/);
});
test("page sizes are compared across both series", () => {
  assert.match(pageProblem({ first: [{ page: "960x620@1" }], again: [{ page: "960x620@1.25" }] }), /different sizes/);
});
test("the process list is asked for again when Windows is slow at first, but not for ever", () => {
  let asked = 0;
  assert.equal(warmUp(() => { if (++asked < 3) throw new Error("the process list failed: ETIMEDOUT"); }).length, 3);
  asked = 0;
  assert.throws(() => warmUp(() => { asked++; throw new Error("the process list failed: ETIMEDOUT"); }), /ETIMEDOUT, 3 times/);
  assert.equal(asked, 3);
});
