import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { canHoldHome, claimBrowserHome, homeOwnerAddress, takeBrowserHome } from "../../src/agent-browser/home-owner.js";
import { CONFIG_FILE, removeLeftoverConfigs } from "../../src/agent-browser/session.js";

async function withHome(run: (home: string, root: string) => Promise<void>): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "agd-owner-"));
  try { mkdirSync(join(root, "home")); await run(join(root, "home"), root); } finally { rmSync(root, { recursive: true, force: true }); }
}
/** Windows and Linux: the systems where the name is one process's and goes back when that process ends. */
const HELD_BY_THE_SYSTEM = process.platform === "win32" || process.platform === "linux";

test("one desktop app at a time holds an AgEnD home's agent browsers; the name is the home's real place", { skip: !HELD_BY_THE_SYSTEM }, async () => {
  await withHome(async (home, root) => {
    const first = await claimBrowserHome(home);
    assert.equal(first.owned, true);
    // A second app, whatever its own data folder is: the same home is held, and it is told that somebody answers there.
    const second = await claimBrowserHome(home);
    assert.deepEqual([second.owned, second.why], [false, "held"]);
    second.release();                                   // gives back nothing, and takes nothing from the holder
    assert.equal((await claimBrowserHome(home)).owned, false);
    // The same home under another spelling (a link to it; a junction on Windows) is the same home.
    symlinkSync(home, join(root, "link-to-home"), "junction");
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

test("an app's start, whole: two apps on one AgEnD home, also when one app's data folder IS that home; the second leaves the first one's live file alone", { skip: !HELD_BY_THE_SYSTEM }, async () => {
  await withHome(async home => {
    const linkDir = join(home, "agent-browsers"), live = join(linkDir, "scout", CONFIG_FILE);
    // App A holds the home and has a browser on: its file is there.
    const a = await claimBrowserHome(home);
    mkdirSync(join(linkDir, "scout"), { recursive: true });
    writeFileSync(live, "A's live file\n");
    const swept: string[] = [];
    const sweep = (dir: string): void => { swept.push(dir); removeLeftoverConfigs(dir); };
    // App B starts. Its own data folder is A's AgEnD home, the worst case: `<data folder>/agent-browsers` is then
    // the very folder A's live file is in. The app's start is this one step, and it sweeps nothing but what it holds.
    for (const enabled of [true, false]) {
      const b = await takeBrowserHome(home, enabled, sweep);
      assert.deepEqual([b.owned, b.why], [false, enabled ? "held" : undefined], `browsers ${enabled ? "on" : "switched off"}`);
      assert.deepEqual(swept, []);
      assert.equal(readFileSync(live, "utf-8"), "A's live file\n");
    }
    // An app with its browsers switched off does not even ask: here A has given the home back, so asking would have got it.
    a.release();
    assert.equal((await takeBrowserHome(home, false, sweep)).owned, false);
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
  // And the app's own start does nothing else to such folders: its one sweep is the one handed to that step.
  const app = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "src", "app.ts"), "utf-8");
  assert.equal(app.split("removeLeftoverConfigs").length - 1, 2, "the import, and the one handed to takeBrowserHome");
  assert.ok(app.includes("await takeBrowserHome(options.config.runtime.agendHome, browsersEnabled, removeLeftoverConfigs);"));
  assert.ok(!app.includes("removeLeftoverConfigs("));
});

test("a home whose real place cannot be found out is not held, under any spelling; when it can be looked at again it is one home again", { skip: !HELD_BY_THE_SYSTEM }, async () => {
  await withHome(async (home, root) => {
    const alias = join(root, "alias-of-home");
    symlinkSync(home, alias, "junction");
    let denied = true;
    // For a while the alias cannot be looked at (no right, a drive that is away). Not "not there": that is another answer.
    const real = (path: string): string => {
      if (denied && path.startsWith(alias)) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
      return path.startsWith(alias) ? home + path.slice(alias.length) : path;
    };
    assert.equal(homeOwnerAddress(alias, process.platform, real), null);
    const unknown = await claimBrowserHome(alias, process.platform, real);
    assert.deepEqual([unknown.owned, unknown.why], [false, "unknown"]);
    // Meanwhile another app holds the home under its real spelling.
    const holder = await claimBrowserHome(home, process.platform, real);
    assert.equal(holder.owned, true);
    // The alias can be looked at again: it is the same home, so it is held by the other app, not taken a second time.
    denied = false;
    assert.equal(homeOwnerAddress(alias, process.platform, real), homeOwnerAddress(home, process.platform, real));
    const again = await claimBrowserHome(alias, process.platform, real);
    assert.deepEqual([again.owned, again.why], [false, "held"]);
    holder.release();
    // A part that does not exist yet is taken as written: a home that will be made is one home too.
    assert.equal(typeof homeOwnerAddress(join(root, "not-made-yet", ".agend")), "string");
    const early = await claimBrowserHome(join(root, "not-made-yet", ".agend"));
    assert.equal(early.owned, true);
    early.release();
  });
});

test("the name a home is held under: a pipe on Windows, a socket that is no file on Linux, and none anywhere else", async () => {
  const asWritten = (path: string): string => path;
  assert.match(homeOwnerAddress("C:\\Users\\ann\\.agend", "win32", asWritten)!, /^\\\\\.\\pipe\\agend-agent-browsers-[0-9a-f]{32}$/);
  assert.match(homeOwnerAddress("/home/ann/.agend", "linux", asWritten)!, /^\0agend-agent-browsers-[0-9a-f]{32}$/);
  // The same home has the same name; another home has another. Windows does not tell capital letters apart, Linux does.
  assert.equal(homeOwnerAddress("/home/ann/.agend", "linux", asWritten), homeOwnerAddress("/home/ann/.agend", "linux", asWritten));
  assert.notEqual(homeOwnerAddress("/home/ann/.agend", "linux", asWritten), homeOwnerAddress("/home/bea/.agend", "linux", asWritten));
  assert.notEqual(homeOwnerAddress("/home/ann/.agend", "linux", asWritten), homeOwnerAddress("/home/Ann/.agend", "linux", asWritten));
  assert.equal(homeOwnerAddress("C:\\Users\\Ann\\.agend", "win32", asWritten), homeOwnerAddress("c:\\users\\ann\\.AGEND", "win32", asWritten));
  // A home that cannot be resolved has no name at all.
  assert.equal(homeOwnerAddress("/home/ann/.agend", "linux", () => { throw Object.assign(new Error("ELOOP"), { code: "ELOOP" }); }), null);
  // Any other system has only names that are files, which stay behind when an app ends hard: no name, and no home is
  // held there. No agent browser is offered on such a system yet, and nothing is ever written or removed for it.
  for (const platform of ["darwin", "freebsd", "aix"] as const) {
    assert.equal(canHoldHome(platform), false);
    assert.equal(homeOwnerAddress("/Users/ann/.agend", platform, asWritten), null);
    const claim = await claimBrowserHome("/Users/ann/.agend", platform, asWritten);
    assert.deepEqual([claim.owned, claim.why], [false, "unsupported"]);
    const swept: string[] = [];
    const started = await takeBrowserHome("/Users/ann/.agend", true, dir => { swept.push(dir); }, home => claimBrowserHome(home, platform, asWritten));
    assert.deepEqual([started.owned, started.why, swept], [false, "unsupported", []]);
  }
  assert.deepEqual([canHoldHome("win32"), canHoldHome("linux")], [true, true]);
});
