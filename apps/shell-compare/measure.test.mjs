import assert from "node:assert/strict";
import test from "node:test";
import { confirmRoot, median, namesProfile, processTree, sampleProblem, shellProcesses, stopShell, summary } from "./measure.mjs";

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
