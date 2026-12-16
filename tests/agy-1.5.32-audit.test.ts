/**
 * M-4646: agy 1.5.32's approval families, recovered from the binary's string table.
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
/** The runtime prefilter is pattern AND isActive, so a family the pattern misses never holds. */
const held = (pane: string) => {
  const hits = acting(pane);
  expect(hits).toHaveLength(1);
  expect(hits[0]).toMatchObject({ keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true });
  expect(hits[0]!.pattern.test(pane)).toBe(true);
  expect(readAgyInputBox(pane)).toBeNull();
};

describe("agy 1.5.32 tool approval", () => {
  it("holds the allow-once screen and sends no key", () => {
    const hits = acting(APPROVAL);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true });
    expect(hits[0]!.pattern.test(APPROVAL)).toBe(true);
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

  it("holds a tool-call prompt", () => {
    held([
      "Allow calling this tool?",
      "> Yes, allow tool call",
      "  No, deny tool call",
      "  ↑/↓ Navigate · enter Confirm",
    ].join("\n"));
  });

  it("holds a command prompt that explains why and offers the edit hint", () => {
    held([
      "Run this command?",
      "git status",
      "Reason: outside workspace",
      "edit/expand command",
      "> Yes, allow once",
      "  No, deny",
      "  ↑/↓ Navigate · enter Confirm",
    ].join("\n"));
  });

  it("holds a URL prompt", () => {
    held([
      "Allow access to this URL?",
      "Reason: outside workspace",
      "> Yes, allow access",
      "  No, deny access",
      "  ↑/↓ Navigate · enter Confirm",
    ].join("\n"));
  });

  it("holds the always-allow, grant and approve rows", () => {
    const always = [
      "Allow calling this tool?",
      "> Yes, and always allow tool 'x' (Persist to settings)",
      "  No, and always deny tool 'x'",
      "  ↑/↓ Navigate · enter Confirm",
    ].join("\n");
    const grant = [
      "Allow calling this tool?",
      "> Yes, grant permission",
      "  No, decline",
      "  ↑/↓ Navigate · enter Confirm",
    ].join("\n");
    const approve = [
      "Allow calling this tool?",
      "> Yes, approve",
      "  No, deny permission",
      "  ↑/↓ Navigate · enter Confirm",
    ].join("\n");
    for (const pane of [always, grant, approve]) held(pane);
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
