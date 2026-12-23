import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { claimBrowserHome, homeOwnerAddress, takeBrowserHome } from "../../src/agent-browser/home-owner.js";
import { CONFIG_FILE, removeLeftoverConfigs } from "../../src/agent-browser/session.js";

async function withHome(run: (home: string, root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "agd-owner-"));
  try { mkdirSync(join(root, "home")); await run(join(root, "home"), root); } finally { rmSync(root, { recursive: true, force: true }); }
}

test("one desktop app at a time holds an AgEnD home's agent browsers; the name is the home's real place", async () => {
  await withHome(async (home, root) => {
    const first = await claimBrowserHome(home);
    assert.equal(first.owned, true);
    // A second app, whatever its own data folder is: the same home is held.
    const second = await claimBrowserHome(home);
    assert.equal(second.owned, false);
    second.release();                                   // gives back nothing, and takes nothing from the holder
    assert.equal((await claimBrowserHome(home)).owned, false);
    // The same home under another spelling (a link to it) is the same home.
    symlinkSync(home, join(root, "link-to-home"));
    assert.equal(homeOwnerAddress(join(root, "link-to-home")), homeOwnerAddress(home));
    assert.equal((await claimBrowserHome(join(root, "link-to-home"))).owned, false);
    // Another home is another name.
    mkdirSync(join(root, "other"));
    const other = await claimBrowserHome(join(root, "other"));
    assert.equal(other.owned, true);
    other.release();
    // Given back (or its process ended): the next app holds it.
    first.release();
    first.release();
    const next = await claimBrowserHome(home);
    assert.equal(next.owned, true);
    next.release();
  });
});

test("two apps with different data folders on one AgEnD home: the second leaves the first one's live file alone", async () => {
  await withHome(async home => {
    const linkDir = join(home, "agent-browsers"), live = join(linkDir, "scout", CONFIG_FILE);
    // App A holds the home and has a browser on: its file is there.
    const a = await claimBrowserHome(home);
    mkdirSync(join(linkDir, "scout"), { recursive: true });
    writeFileSync(live, "A's live file\n");
    // App B starts, by the app's own start step: it asks for the home first, and sweeps only when it holds it.
    const swept: string[] = [];
    const sweep = (dir: string): void => { swept.push(dir); removeLeftoverConfigs(dir); };
    const b = await takeBrowserHome(home, true, sweep);
    assert.equal(b.owned, false);
    assert.deepEqual(swept, []);
    assert.equal(readFileSync(live, "utf-8"), "A's live file\n");
    // App B with its browsers switched off in its settings: it does not even ask, and sweeps nothing. Here A has
    // given the home back for a moment, so asking would have got it.
    a.release();
    const off = await takeBrowserHome(home, false, sweep);
    assert.equal(off.owned, false);
    assert.deepEqual(swept, []);
    assert.equal(readFileSync(live, "utf-8"), "A's live file\n");
    const stillFree = await claimBrowserHome(home);
    assert.equal(stillFree.owned, true, "an app with its browsers off took nothing");
    stillFree.release();
    // A is gone for good (the system takes the name back with the process): B's next start holds the home, and what
    // is there now is a leftover.
    const later = await takeBrowserHome(home, true, sweep);
    assert.equal(later.owned, true);
    assert.deepEqual(swept, [linkDir]);
    assert.equal(existsSync(live), false);
    later.release();
  });
});

test("the name a home is held under: a pipe on Windows, no file on Linux, a short socket file elsewhere; and a file nobody listens on is no holder", async () => {
  const asWritten = (path: string): string => path;
  assert.match(homeOwnerAddress("C:\\Users\\ann\\.agend", "win32", asWritten), /^\\\\\.\\pipe\\agend-agent-browsers-[0-9a-f]{32}$/);
  assert.match(homeOwnerAddress("/home/ann/.agend", "linux", asWritten), /^\0agend-agent-browsers-[0-9a-f]{32}$/);
  assert.match(homeOwnerAddress("/Users/ann/.agend", "darwin", asWritten, "/tmp"), /^\/tmp\/agend-ab-[0-9a-f]{16}\.sock$/);
  // Windows and macOS do not tell capital letters apart in a path; Linux does.
  assert.equal(homeOwnerAddress("/Users/Ann/.agend", "darwin", asWritten, "/tmp"), homeOwnerAddress("/users/ann/.AGEND", "darwin", asWritten, "/tmp"));
  assert.notEqual(homeOwnerAddress("/home/Ann/.agend", "linux", asWritten), homeOwnerAddress("/home/ann/.agend", "linux", asWritten));
  // A home that cannot be resolved is taken as written, and still has one name.
  const unknown = (): string => { throw Object.assign(new Error("EACCES"), { code: "EACCES" }); };
  assert.equal(homeOwnerAddress("/home/ann/.agend", "linux", unknown), homeOwnerAddress("/home/ann/.agend", "linux", asWritten));

  // The socket-file kind, as on macOS: a file left by a process that ended hard is removed and the home is held.
  await withHome(async (home, root) => {
    const address = homeOwnerAddress(home, "darwin", undefined, root);
    // Another process listens there and is killed: it ends without removing its file.
    const dead = spawn(process.execPath, ["-e", "require(\"node:net\").createServer().listen(process.argv[1], () => console.log(\"listening\"))", address], { stdio: ["ignore", "pipe", "ignore"] });
    await new Promise<void>(done => dead.stdout.once("data", () => done()));
    assert.equal((await claimBrowserHome(home, "darwin", undefined, root)).owned, false, "held while that process lives");
    const gone = new Promise<void>(done => dead.once("exit", () => done()));
    dead.kill("SIGKILL");
    await gone;
    assert.equal(existsSync(address), true, "the socket file is left behind");
    const held = await claimBrowserHome(home, "darwin", undefined, root);
    assert.equal(held.owned, true);
    // While it is held, a second app does not take it, and does not remove the live file.
    assert.equal((await claimBrowserHome(home, "darwin", undefined, root)).owned, false);
    assert.equal(existsSync(address), true);
    held.release();
    assert.equal(existsSync(address), false);
  });
});
