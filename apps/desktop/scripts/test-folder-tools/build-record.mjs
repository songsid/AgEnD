// What a test folder was made from, and whether that is still what it would run.
//
// A test folder does not hold AgEnD's and the app's built files: it names them where they are, in the checkout it was
// made from. So two things have to hold for `commit.txt` to say what the folder runs:
//   - when the folder is made, the build's inputs are exactly the commit's files: nothing changed, and no file beside
//     them that git does not know (an untracked or ignored file in a source folder is compiled or copied like any other)
//   - when the folder is started, the built files are still the ones that were built for it: building the checkout
//     again, at another commit or the same, changes what every folder made from it would run
// The first is `uncleanInputs`, asked by make-test-folder.mjs before it builds. The second is a record of the built
// files written when the folder is made (`recordOf`), and compared when the app is started from the folder
// (`problemWith`, run by verify-build.mjs, a program of its own that does nothing else).
// This file only offers these to others. It never acts by being started: whether a file "was started" cannot be told
// reliably from its own path (a link or another spelling of the folder makes the two paths differ).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";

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

/**
 * Why a folder must not be started from its record, or null when it may: "unreadable" (the record is not there, is
 * not a complete record of the two build folders, or names another commit than the `commit.txt` beside it), or
 * "changed" (a build folder is not the recorded one any more). Anything that is not plainly right is a reason.
 */
export function problemWith(recordFile) {
  let record, commit;
  try {
    record = JSON.parse(readFileSync(recordFile, "utf8"));
    commit = readFileSync(join(dirname(recordFile), "commit.txt"), "utf8").trim();
  } catch { return "unreadable"; }
  const whole = typeof record === "object" && record !== null && /^[0-9a-f]{40}$/.test(String(record.commit)) && Array.isArray(record.built) && record.built.length === 2
    && record.built.every(entry => typeof entry === "object" && entry !== null && typeof entry.dir === "string" && isAbsolute(entry.dir) && Number.isInteger(entry.files) && entry.files > 0 && /^[0-9a-f]{64}$/.test(String(entry.sha256)))
    && record.built[0].dir !== record.built[1].dir;
  if (!whole || record.commit !== commit) return "unreadable";
  return changedSince(record).length === 0 ? null : "changed";
}
