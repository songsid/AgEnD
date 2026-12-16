import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { ClaudePaneDetectors, readClaudeInputBox } from "../src/backend/claude-code.js";
import { Daemon } from "../src/daemon.js";

const marker = "hid:hmsg-00000000-0000-4000-8000-000000000000";
const lower = "─".repeat(120);
const pane = (top: string, draft = "", bottom = lower) => [top, "❯ " + draft, bottom, "  ? for shortcuts"].join("\n");
// #5356, synthetic 120-column frame. The two CJK characters take four columns.
const title = (n: number) => "─".repeat(n) + " 後端" + "x".repeat(113 - n) + " ─";
const cut = readFileSync(new URL("./fixtures/claude-2.1.346-cut-title-box.pane.txt", import.meta.url), "utf8")
  .split("\n").find(row => row.endsWith("… ─"))!;

it.each([0, 1, 2, 3, 4, 9])("reads a full-width title after %i dashes without reading the title as input", n => {
  expect(readClaudeInputBox(pane(title(n)))).toEqual({ text: "", collapsedPastes: 0 });
  expect(readClaudeInputBox(pane(title(n), "typed"))?.text).toBe("typed");
});

it("keeps a strict bottom and rejects partial, indented and quoted upper rules", () => {
  for (const top of [title(0).replace("x", ""), title(0) + "─", " " + title(0).replace("x", ""), "> " + title(0).slice(2)])
    expect(readClaudeInputBox(pane(top))).toBeNull();
  expect(readClaudeInputBox(pane(title(0), "", title(0)))).toBeNull();
  expect(readClaudeInputBox(pane(title(0), "", "─".repeat(9)))).toBeNull();
});

it.each([cut, " [" + marker + "]" + "x".repeat(115 - marker.length) + " ─", "──── [" + marker + "] ─"])(
  "ignores a receipt marker in the title but counts an actual echo above it (%#)", top => {
    const daemon = Object.assign(Object.create(Daemon.prototype), { backend: new ClaudePaneDetectors() });
    const humanPositive = vi.fn();
    const signature = { value: marker, unique: true, humanPositive };
    const before = daemon.paneEvidence(pane(lower), signature);
    expect(readClaudeInputBox(pane(top))?.text).toBe("");
    expect(daemon.judgeSubmission(pane(top), signature, before)).toBe("unproven");
    expect(daemon.judgeSubmission(pane(top, "[" + marker + "]"), signature, before)).toBe("stranded");
    expect(humanPositive).not.toHaveBeenCalled();
    expect(daemon.judgeSubmission("❯ [" + marker + "]\n" + pane(top), signature, before)).toBe("submitted");
    expect(humanPositive).toHaveBeenCalledWith("unique-id-pane");
  });
