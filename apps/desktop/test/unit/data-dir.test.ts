import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { configuredDataDir, settingsReadAtLaunch, useConfiguredDataDir } from "../../src/data-dir.cjs";

test("the data folder the settings name is made ready and given to the app; none named means none set", () => {
  const scratch = mkdtempSync(join(tmpdir(), "agd-datadir-"));
  try {
    const settings = join(scratch, "desktop.json"), wanted = join(scratch, "data", "app");
    const set: Array<[string, string]> = [];
    const app = { setPath: (name: "userData" | "sessionData", path: string): void => { set.push([name, path]); } };
    writeFileSync(settings, JSON.stringify({ dataDir: wanted, runtime: {} }));
    assert.equal(useConfiguredDataDir(app, { AGEND_DESKTOP_CONFIG: settings }), wanted);
    assert.deepEqual(set, [["userData", wanted], ["sessionData", wanted]]);
    assert.ok(existsSync(wanted));
    assert.deepEqual(readdirSync(wanted), [], "the test file it writes to see that the folder can be used is removed again");

    // No settings file named, or a file that names no folder: nothing is set.
    set.length = 0;
    writeFileSync(settings, JSON.stringify({ runtime: {} }));
    for (const env of [{}, { AGEND_DESKTOP_CONFIG: "" }, { AGEND_DESKTOP_CONFIG: settings }]) assert.equal(useConfiguredDataDir(app, env), null);
    assert.deepEqual(set, []);

    // Named and not usable: said, and never replaced by another place.
    for (const bad of ["data/app", 5, `${scratch}/data/../app`]) {
      writeFileSync(settings, JSON.stringify({ dataDir: bad }));
      assert.throws(() => configuredDataDir({ AGEND_DESKTOP_CONFIG: settings }), /must be an absolute, normalised path/, String(bad));
    }
    const inTheWay = join(scratch, "a-file");
    writeFileSync(inTheWay, "x");
    writeFileSync(settings, JSON.stringify({ dataDir: join(inTheWay, "app") }));
    assert.throws(() => useConfiguredDataDir(app, { AGEND_DESKTOP_CONFIG: settings }), /cannot be used/);
    assert.deepEqual(set, []);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("a file a person keeps in the data folder is never emptied or removed by the look at whether the folder can be used", () => {
  const scratch = mkdtempSync(join(tmpdir(), "agd-datadir-"));
  try {
    const settings = join(scratch, "desktop.json"), wanted = join(scratch, "data");
    writeFileSync(settings, JSON.stringify({ dataDir: wanted }));
    assert.equal(configuredDataDir({ AGEND_DESKTOP_CONFIG: settings }), wanted);
    // The name an earlier version wrote to and deleted, and two more a person might have.
    const kept = { ".can-write": "a person's own notes\n", "notes.txt": "more\n", ".agend-can-write": "also theirs\n" };
    for (const [name, text] of Object.entries(kept)) writeFileSync(join(wanted, name), text);
    for (let i = 0; i < 3; i += 1) assert.equal(configuredDataDir({ AGEND_DESKTOP_CONFIG: settings }), wanted);
    assert.deepEqual(readdirSync(wanted).sort(), Object.keys(kept).sort(), "nothing was added and nothing is gone");
    for (const [name, text] of Object.entries(kept)) assert.equal(readFileSync(join(wanted, name), "utf-8"), text, name);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("a named settings file that cannot be read, or is not JSON, stops the start before any folder is chosen; a good one is read once", () => {
  const scratch = mkdtempSync(join(tmpdir(), "agd-datadir-"));
  try {
    const settings = join(scratch, "desktop.json"), wanted = join(scratch, "data");
    const set: Array<[string, string]> = [];
    const app = { setPath: (name: "userData" | "sessionData", path: string): void => { set.push([name, path]); } };
    // Named and not there; named and a folder; named and not JSON. None of them falls back to "no folder named".
    assert.throws(() => useConfiguredDataDir(app, { AGEND_DESKTOP_CONFIG: join(scratch, "missing.json") }), /settings file that AGEND_DESKTOP_CONFIG names cannot be read/);
    assert.throws(() => useConfiguredDataDir(app, { AGEND_DESKTOP_CONFIG: scratch }), /cannot be read/);
    writeFileSync(settings, "{ not json");
    assert.throws(() => useConfiguredDataDir(app, { AGEND_DESKTOP_CONFIG: settings }), /is not JSON/);
    assert.deepEqual(set, [], "no folder was set");
    assert.equal(settingsReadAtLaunch(), null, "and no text is handed on");
    assert.deepEqual(readdirSync(scratch), ["desktop.json"], "nothing was written anywhere");
    // The words say nothing of the path or of the file.
    try { configuredDataDir({ AGEND_DESKTOP_CONFIG: settings }); assert.fail("it did not throw"); }
    catch (err) { assert.ok(!(err as Error).message.includes(scratch) && !(err as Error).message.includes("not json")); }

    // A good file: the text that chose the folder is the text the rest of the app gets, also when the file changes afterwards.
    const text = JSON.stringify({ dataDir: wanted, runtime: { kind: "local" } });
    writeFileSync(settings, text);
    assert.equal(useConfiguredDataDir(app, { AGEND_DESKTOP_CONFIG: settings }), wanted);
    writeFileSync(settings, JSON.stringify({ dataDir: join(scratch, "another"), runtime: {} }));
    assert.equal(settingsReadAtLaunch(), text);
    assert.equal(existsSync(join(scratch, "another")), false);
    // No file named: nothing is handed on, so the settings are read from where they always were.
    assert.equal(useConfiguredDataDir(app, {}), null);
    assert.equal(settingsReadAtLaunch(), null);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
