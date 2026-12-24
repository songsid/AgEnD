/**
 * M-3943: General's knowledge pack is read with a cap per file (128 KiB) and one in all (1 MiB)
 * (src/runtime-general-workspace.ts). A skill that grows past it makes a General on Windows refuse to launch
 * ("General program or workspace file is unsafe"), which surfaced only as unrelated-looking failures.
 * This names the file and its size instead, and already at 90% (M-5478): split or trim the skill, or raise the cap, while
 * there is still room for everyone else's text.
 */
import { statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GENERAL_KNOWLEDGE_FILES } from "../src/general-role.js";
import { GENERAL_FILE_LIMIT, GENERAL_PACK_LIMIT, loadGeneralKnowledge } from "../src/runtime-general-workspace.js";

const ROOT = join(import.meta.dirname, "..", "src");

describe("General's knowledge pack fits the launch caps", () => {
  it("every file and the pack as a whole stay under 90% of their cap", () => {
    const check = (name: string, size: number, cap: number) =>
      expect(size, `${name} is ${size} of ${cap} bytes: ${cap - size} left. Split or trim it, or raise the cap`).toBeLessThanOrEqual(0.9 * cap);
    const sizes = GENERAL_KNOWLEDGE_FILES.map(name => [name, statSync(join(ROOT, "general-knowledge", name)).size] as const);
    for (const [name, size] of sizes) check(name, size, GENERAL_FILE_LIMIT);
    check("the whole pack", sizes.reduce((sum, [, size]) => sum + size, 0), GENERAL_PACK_LIMIT);
  });

  it("loads for both CLIs", () => {
    for (const cli of ["claude-code", "codex"] as const) expect(Object.keys(loadGeneralKnowledge(cli, ROOT).files).length).toBe(GENERAL_KNOWLEDGE_FILES.length);
  });
});
