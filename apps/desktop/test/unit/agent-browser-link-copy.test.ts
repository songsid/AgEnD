import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("the app's copy of the agent browser's rules is AgEnD's own file, byte for byte", () => {
  // The app is built by itself and cannot import from AgEnD's source, so it keeps a copy. The rules say which agent
  // may have a browser (its kind, its name, its work folder). A copy that drifts would make the panel offer On where
  // AgEnD gives nothing, or the other way round.
  const desktop = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const own = readFileSync(join(desktop, "src", "agent-browser-link.ts"), "utf-8");
  const agend = readFileSync(join(desktop, "..", "..", "src", "agent-browser-link.ts"), "utf-8");
  assert.equal(own, agend);
});
