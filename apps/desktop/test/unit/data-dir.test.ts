import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { configuredDataDir, useConfiguredDataDir } from "../../src/data-dir.cjs";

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

    // No settings file named, a file that names no folder, a file that cannot be read: nothing is set.
    set.length = 0;
    writeFileSync(settings, JSON.stringify({ runtime: {} }));
    for (const env of [{}, { AGEND_DESKTOP_CONFIG: "" }, { AGEND_DESKTOP_CONFIG: settings }, { AGEND_DESKTOP_CONFIG: join(scratch, "missing.json") }]) assert.equal(useConfiguredDataDir(app, env), null);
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
