import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

// The test folder's own tool (a plain .mjs, copied into every test folder), loaded from where it is kept.
const tool = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "scripts", "test-folder-tools", "build-record.mjs");
interface BuildRecord { commit: string; built: Array<{ dir: string; files: number; sha256: string }> }
interface Tool {
  BUILD_INPUTS: string[];
  uncleanInputs(repo: string): string[] | null;
  digestOf(dir: string): { files: number; sha256: string };
  recordOf(commit: string, dirs: string[]): BuildRecord;
  changedSince(record: BuildRecord): string[];
}
const load = async (): Promise<Tool> => await import(pathToFileURL(tool).href) as Tool;
const put = (file: string, text: string): void => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); };

test("a checkout is the commit's own only when no file git does not know would go into the build", async () => {
  const { uncleanInputs, BUILD_INPUTS } = await load();
  const repo = mkdtempSync(join(tmpdir(), "agd-record-"));
  try {
    const git = (...args: string[]): void => { const ran = spawnSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: repo, encoding: "utf8" }); assert.equal(ran.status, 0, `git ${args[0]}: ${ran.stderr}`); };
    git("init", "-q");
    put(join(repo, ".gitignore"), "node_modules/\ndist/\n*.log\n");
    put(join(repo, "src", "a.ts"), "export const a = 1;\n");
    put(join(repo, "apps", "desktop", "src", "b.ts"), "export const b = 1;\n");
    git("add", ".");
    git("commit", "-q", "-m", "first");
    assert.deepEqual(uncleanInputs(repo), []);
    assert.ok(BUILD_INPUTS.includes("src") && BUILD_INPUTS.includes("apps/desktop/src"));

    // Build output and installed packages are ignored and are not inputs: they do not count.
    put(join(repo, "dist", "a.js"), "x");
    put(join(repo, "node_modules", "pkg", "index.js"), "x");
    put(join(repo, "apps", "desktop", "dist", "b.js"), "x");
    assert.deepEqual(uncleanInputs(repo), []);

    // An untracked file in a folder the build copies: the earlier check ("no uncommitted changes") did not see it.
    put(join(repo, "src", "ui", "extra.js"), "x");
    assert.deepEqual(uncleanInputs(repo), ["src/ui/extra.js"]);
    rmSync(join(repo, "src", "ui"), { recursive: true });
    // An ignored file inside an input folder is copied or compiled all the same.
    put(join(repo, "src", "left.log"), "x");
    put(join(repo, "apps", "desktop", "src", "dist", "old.js"), "x");
    assert.deepEqual(uncleanInputs(repo), ["apps/desktop/src/dist/old.js", "src/left.log"]);
    rmSync(join(repo, "src", "left.log"));
    rmSync(join(repo, "apps", "desktop", "src", "dist"), { recursive: true });
    // An untracked file elsewhere that git does not ignore: the checkout is not the commit's alone.
    put(join(repo, "notes.txt"), "x");
    assert.deepEqual(uncleanInputs(repo), ["notes.txt"]);
    rmSync(join(repo, "notes.txt"));
    assert.deepEqual(uncleanInputs(repo), []);
    // Where git cannot say, nothing is assumed.
    assert.equal(uncleanInputs(join(repo, "no-such-folder")), null);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("the record of a folder's built files no longer fits once anything in them was changed, added or removed", async () => {
  const { recordOf, changedSince, digestOf } = await load();
  const scratch = mkdtempSync(join(tmpdir(), "agd-record-"));
  try {
    const one = join(scratch, "dist"), two = join(scratch, "app", "dist"), recordFile = join(scratch, "build-record.json");
    put(join(one, "cli.js"), "console.log(1);\n");
    put(join(one, "ui", "page.js"), "page\n");
    put(join(two, "main.cjs"), "main\n");
    const record = recordOf("c".repeat(40), [one, two]);
    writeFileSync(recordFile, JSON.stringify(record));
    assert.deepEqual([record.commit, record.built.map(entry => entry.files)], ["c".repeat(40), [2, 1]]);
    const verify = (): { status: number | null; said: string } => { const ran = spawnSync(process.execPath, [tool, "verify", recordFile], { encoding: "utf8" }); return { status: ran.status, said: `${ran.stdout}${ran.stderr}` }; };
    assert.deepEqual([changedSince(record), verify().status], [[], 0]);

    // Built again with one file different, in the same number of bytes: the kind of change a rebuild at another commit makes.
    put(join(one, "cli.js"), "console.log(2);\n");
    assert.deepEqual(changedSince(record), [one]);
    const refused = verify();
    assert.equal(refused.status, 1);
    assert.match(refused.said, /built again after the folder was made/);
    assert.match(refused.said, /重新建立測試資料夾/);
    assert.ok(!refused.said.includes(scratch), "it names no path");
    put(join(one, "cli.js"), "console.log(1);\n");
    assert.equal(verify().status, 0, "the same bytes again are the same build");

    // A file more, a file fewer, a file under another name, a whole folder gone.
    put(join(two, "extra.js"), "x");
    assert.deepEqual(changedSince(record), [two]);
    rmSync(join(two, "extra.js"));
    rmSync(join(one, "ui", "page.js"));
    assert.deepEqual(changedSince(record), [one]);
    put(join(one, "ui", "page2.js"), "page\n");
    assert.deepEqual(changedSince(record), [one], "the same content under another name is not the same build");
    rmSync(one, { recursive: true });
    assert.deepEqual([changedSince(record), verify().status], [[one], 1]);
    // The same files give the same record wherever they are: it is the files that are recorded, not the place.
    put(join(scratch, "copy", "main.cjs"), "main\n");
    assert.deepEqual(digestOf(join(scratch, "copy")), digestOf(two));

    // A record that cannot be read starts nothing either, and says so.
    writeFileSync(recordFile, "{ not json");
    const unreadable = verify();
    assert.equal(unreadable.status, 1);
    assert.match(unreadable.said, /cannot be read/);
    assert.equal(spawnSync(process.execPath, [tool, "verify"], { encoding: "utf8" }).status, 2);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
