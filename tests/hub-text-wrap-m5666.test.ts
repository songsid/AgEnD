/**
 * M-5666: apply the #5996 wrapping rule across all Hub page texts (no lone short word on a last line, no split Chinese
 * words) and keep disabled buttons readable (plain --text-3, >= 4.5:1 in light and dark) everywhere.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SHARED = join(process.cwd(), "src", "ui", "shared");
const APP = readFileSync(join(SHARED, "app.css"), "utf8");
const BOARD = readFileSync(join(SHARED, "task-board.css"), "utf8");

describe("M-5666: Hub page wrapping and disabled button contrast", () => {
  it("applies the #5996 wrapping rule across every Hub page container and resets monospace code blocks", () => {
    const containers = [".hub-page-body", ".hub-body", ".hub-signin-card", ".hub-launch", ".hub-exposures", ".hub-state"];
    const group = `:is(${containers.join(", ")})`;
    expect(APP).toContain(group);
    expect(APP).toMatch(new RegExp(
      `${group.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:is\\([^)]*\\):not\\(code, pre, kbd\\)\\s*\\{[^}]*overflow-wrap:\\s*anywhere;[^}]*text-wrap:\\s*pretty;`,
    ));
    expect(APP).toMatch(new RegExp(
      `:lang\\(zh\\)\\s*${group.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:is\\([^)]*\\):not\\(code, pre, kbd\\)\\s*\\{[^}]*word-break:\\s*keep-all;`,
    ));
    expect(APP).toMatch(new RegExp(
      `${group.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:is\\(code, pre, kbd\\)\\s*\\{[^}]*word-break:\\s*normal;[^}]*text-wrap:\\s*wrap;`,
    ));
  });

  it("removes the washed-out 75% --text-3 mix from .btn:disabled and its mirror disabled controls", () => {
    expect(APP).not.toContain("color-mix(in srgb, var(--text-3) 75%, var(--bg))");
    expect(BOARD).not.toContain("color-mix(in srgb, var(--text-3) 75%, var(--bg))");
    expect(APP).toMatch(/\n\.btn:disabled \{[^}]*color: var\(--text-3\);/);
  });
});
