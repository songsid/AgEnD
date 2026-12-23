// What a test folder was made from, and whether that is still what it would run.
//
// A test folder does not hold AgEnD's and the app's built files: it names them where they are, in the checkout it was
// made from. So two things have to hold for `commit.txt` to say what the folder runs:
//   - when the folder is made, the build's inputs are exactly the commit's files: nothing changed, and no file beside
//     them that git does not know (an untracked or ignored file in a source folder is compiled or copied like any other)
//   - when the folder is started, the built files are still the ones that were built for it: building the checkout
//     again, at another commit or the same, changes what every folder made from it would run
// The first is `uncleanInputs`, asked by make-test-folder.mjs before it builds. The second is a record of the built
// files written when the folder is made (`recordOf`), and compared when the app is started from the folder:
//   node build-record.mjs verify <record.json>      exit 0 when nothing changed, 1 with one sentence when something did
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The folders whose every file goes into the build, from the repository's root. */
export const BUILD_INPUTS = ["src", "scripts", "apps/desktop/src", "apps/desktop/scripts", "apps/desktop/test"];

/**
 * Files that would go into the build without being the commit's: untracked ones anywhere in the checkout that git
 * does not ignore, and ignored ones inside the build's input folders. Null when git cannot say.
 */
export function uncleanInputs(repo) {
  const list = (...args) => {
    const ran = spawnSync("git", ["ls-files", "--others", "-z", ...args], { cwd: repo, encoding: "utf8", timeout: 120_000, maxBuffer: 256 * 1024 * 1024 });
    return ran.status === 0 ? String(ran.stdout ?? "").split("\0").filter(Boolean) : null;
  };
  const untracked = list("--exclude-standard"), ignored = list("--ignored", "--exclude-standard", "--", ...BUILD_INPUTS);
  return untracked === null || ignored === null ? null : [...new Set([...untracked, ...ignored])].sort();
}

/** One folder of built files as a count and one SHA-256 over every file's path, size and content. A link counts by where it points. */
export function digestOf(dir) {
  const hash = createHash("sha256");
  let files = 0;
  const walk = (at, from) => {
    for (const name of readdirSync(at).sort()) {
      const path = join(at, name), rel = from === "" ? name : `${from}/${name}`, stat = lstatSync(path);
      if (stat.isDirectory()) { walk(path, rel); continue; }
      files += 1;
      if (stat.isSymbolicLink()) { hash.update(`link\0${rel}\0${readlinkSync(path)}\0`); continue; }
      hash.update(`file\0${rel}\0${stat.size}\0`).update(createHash("sha256").update(readFileSync(path)).digest());
    }
  };
  walk(dir, "");
  return { files, sha256: hash.digest("hex") };
}

/** The record a folder keeps: its commit, and each folder of built files as it was when the folder was made. */
export function recordOf(commit, dirs) {
  return { commit, built: dirs.map(dir => ({ dir, ...digestOf(dir) })) };
}

/** The folders of a record whose built files are not the recorded ones any more (changed, added to, or gone). */
export function changedSince(record) {
  return record.built.filter(entry => {
    try { const now = digestOf(entry.dir); return now.files !== entry.files || now.sha256 !== entry.sha256; } catch { return true; }
  }).map(entry => entry.dir);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] !== "verify" || process.argv[3] === undefined) { console.error("usage: build-record.mjs verify <record.json>"); process.exit(2); }
  let changed;
  try { changed = changedSince(JSON.parse(readFileSync(process.argv[3], "utf8"))); } catch { changed = null; }
  if (changed !== null && changed.length === 0) process.exit(0);
  // For the person who double-clicked start-app.cmd: Traditional Chinese, with English below.
  console.error(changed === null
    ? "這個測試資料夾的建置紀錄讀不到，所以沒有啟動。請重新建立測試資料夾。\nThis test folder's record of what it was built from cannot be read, so nothing was started. Make the folder again."
    : "這個測試資料夾要執行的程式，在資料夾建立之後被重新建置過，已經和 commit.txt 記的不一樣，所以沒有啟動。請重新建立測試資料夾。\nThe programs this test folder runs were built again after the folder was made, so they are no longer what commit.txt says. Nothing was started. Make the folder again.");
  process.exit(1);
}
