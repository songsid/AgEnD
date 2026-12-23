import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("the app's copy of the proof's calculation is AgEnD's own file, byte for byte", () => {
  // The app is built by itself and cannot import from AgEnD's source, so it keeps a copy. A copy that drifts would
  // make the app calculate another proof than the fleet: every fleet would then be "not this fleet".
  const desktop = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const own = readFileSync(join(desktop, "src", "fleet-identity-proof.ts"), "utf-8");
  const agend = readFileSync(join(desktop, "..", "..", "src", "fleet-identity-proof.ts"), "utf-8");
  assert.equal(own, agend);
});
