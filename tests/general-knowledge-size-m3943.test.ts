/**
 * M-3943: General's knowledge pack is read with a 128 KiB cap per file and 512 KiB in all
 * (src/runtime-general-workspace.ts). A skill that grows past it makes every General launch refuse
 * ("General program or workspace file is unsafe"), which surfaced only as unrelated-looking failures.
 * This names the file and its size instead.
 */
import { statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GENERAL_KNOWLEDGE_FILES } from "../src/general-role.js";
import { loadGeneralKnowledge } from "../src/runtime-general-workspace.js";

const ROOT = join(import.meta.dirname, "..", "src");

describe("General's knowledge pack fits the launch caps", () => {
  it("every file is at most 128 KiB and the pack at most 512 KiB", () => {
    const sizes = GENERAL_KNOWLEDGE_FILES.map(name => [name, statSync(join(ROOT, "general-knowledge", name)).size] as const);
    for (const [name, size] of sizes) expect(size, `${name} is ${size} bytes`).toBeLessThanOrEqual(128 * 1024);
    expect(sizes.reduce((sum, [, size]) => sum + size, 0)).toBeLessThanOrEqual(512 * 1024);
  });

  it("loads for both CLIs", () => {
    for (const cli of ["claude-code", "codex"] as const) expect(Object.keys(loadGeneralKnowledge(cli, ROOT).files).length).toBe(GENERAL_KNOWLEDGE_FILES.length);
  });
});
