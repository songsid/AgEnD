/**
 * M-4646: agy 1.5.32's allow-once approval, recovered from the binary's string table.
 * The live rows were not captured. AgEnD holds the screen and sends no key.
 * The folder-trust wording is unchanged from the 1.3.1 capture.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AntigravityBackend, agyTrustDialogState, readAgyInputBox } from "../src/backend/antigravity.js";
import type { RuntimeDialog } from "../src/backend/types.js";

const backend = () => new AntigravityBackend("/nonexistent-agy-4646", "/nonexistent-home", "/nonexistent-agend");
const APPROVAL = readFileSync(join(import.meta.dirname, "fixtures/agy-1.5.32-audit/permission-allow-once.pane.txt"), "utf8");
const matches = (d: RuntimeDialog, pane: string) => (d.isActive ? d.isActive(pane) : d.pattern.test(pane));
const acting = (pane: string) => backend().getRuntimeDialogs().filter(d => matches(d, pane));

describe("agy 1.5.32 tool approval", () => {
  it("holds the allow-once screen and sends no key", () => {
    const hits = acting(APPROVAL);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true });
    expect(agyTrustDialogState(APPROVAL)).toBeNull();
    expect(readAgyInputBox(APPROVAL)).toBeNull();
  });

  it("holds when the cursor is on deny, and when the allow row names this conversation", () => {
    const onDeny = APPROVAL.replace("> Yes, allow once", "  Yes, allow once").replace("  No, deny access", "> No, deny access");
    const conversation = "Allow calling this tool?\n> Yes, allow for this conversation\n  No, deny access\n  ↑/↓ Navigate · enter Confirm\n";
    for (const pane of [onDeny, conversation]) {
      expect(acting(pane).map(d => d.keys)).toEqual([[]]);
    }
  });

  it("a copy above a live composer is not the approval", () => {
    const rule = "─".repeat(30);
    const pane = [
      "> Yes, allow once",
      "  No, deny access",
      rule,
      "> hello",
      rule,
      "? for shortcuts",
      "",
    ].join("\n");
    expect(acting(pane)).toEqual([]);
    expect(readAgyInputBox(pane)?.text).toBe("hello");
  });

  it("an open code fence does not count", () => {
    expect(acting("```\nYes, allow once\nNo, deny access\n")).toEqual([]);
  });

  it("reports a third-party quota line and leaves an ordinary mention alone", () => {
    const hit = backend().getErrorPatterns().find(p => p.pattern.source.includes("quota reached"))!;
    expect(hit.pattern.test("third-party quota reached")).toBe(true);
    expect(hit.pattern.test("Individual quota reached. Resets in 1h.")).toBe(true);
    expect(hit.pattern.test("the quota reached noon")).toBe(false);
  });

  it("the folder-trust screen is still answered only while the cursor is on Yes", () => {
    const trust = [
      "Do you trust the contents of this project?",
      "Antigravity CLI requires permission to read, edit, and execute files here.",
      "> Yes, I trust this folder",
      "  No, exit",
      "  ↑/↓ Navigate · enter Confirm",
    ].join("\n");
    expect(agyTrustDialogState(trust)).toBe("yes");
    const startup = backend().getStartupDialogs().find(d => matches(d, trust));
    expect(startup?.keys).toEqual(["Enter"]);
    expect(acting(trust).every(d => d.keys.length === 0)).toBe(true);
  });
});
