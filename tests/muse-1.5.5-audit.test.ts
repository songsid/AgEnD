/**
 * M-5521: Muse Code 1.5.5-R11585.1 against 1.5.4. The upstream check called it MAJOR for a "new" remote host question; its words are 1.5.4's, only the key
 * hint is stored in one piece again ("Esc to reject"). No detector change. Every screen is real but the host question (tests/fixtures/muse-1.5.5/SOURCES.md).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MuseBackend, museApprovalPromptActive, museHostTrustActive, museHostTrustIdentity, museLocalWorkQuitActive, museQuestionActive } from "../src/backend/muse.js";

const backend = new MuseBackend("/tmp/agend-muse-155-audit");
const pane = (name: string) => readFileSync(join("tests/fixtures/muse-1.5.5", `${name}.pane.txt`), "utf8");
const running = (s: string) => backend.getRuntimeDialogs().filter(d => d.pattern.test(s) && (!d.isActive || d.isActive(s)));
const starting = (s: string) => backend.getStartupDialogs().filter(d => (d.isActive ? d.isActive(s) : d.pattern.test(s)));
const keys = (s: string) => [...running(s), ...starting(s)].flatMap(d => d.keys);
const held = { keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true };

describe("Muse 1.5.5: what a person answers", () => {
  it("the remote host question (rebuilt from the program's words) is held, never answered, and no message is typed into it", () => {
    const s = pane("host-trust-synthetic");
    expect(museHostTrustActive(s)).toBe(true); expect(museHostTrustIdentity(s)).toContain(" | 2. Reject | Enter to confirm · Esc to reject");
    expect(running(s)[0]).toMatchObject({ ...held, interactionKind: "permission" }); expect(keys(s)).toEqual([]); expect(backend.isPeriodicRedrawIdlePane(s)).toBe(false);
  });
  it.each(["question", "question-narrow", "question-multi", "question-review"])("%s is held", name => {
    const s = pane(name); expect(museQuestionActive(s)).toBe(true); expect(running(s)[0]).toMatchObject(held); expect(keys(s)).toEqual([]); expect(backend.isPeriodicRedrawIdlePane(s)).toBe(false);
  });
  it.each(["approval-stage", "approval-outside-sandbox"])("%s: whether a command may run is held for a person", name => {
    const s = pane(name); expect(s).toContain("Would you like to run the following command?"); expect(museApprovalPromptActive(s)).toBe(true);
    expect(running(s)[0]).toMatchObject({ ...held, interactionKind: "permission" }); expect(keys(s)).toEqual([]); expect(backend.isPeriodicRedrawIdlePane(s)).toBe(false);
  });
  it("sign-in is held, and so is the question about local work at the end", () => {
    expect(running(pane("logged-out"))[0]).toMatchObject({ holdOnly: true, keys: [] }); expect(keys(pane("logged-out"))).toEqual([]);
    expect(museLocalWorkQuitActive(pane("quit-local-work"))).toBe(true); expect(keys(pane("quit-local-work"))).toEqual([]);
  });
});

describe("Muse 1.5.5: what AgEnD does itself", () => {
  it("trusts the workspace, whose question now names MCP servers too, and skips the first run's colours", () => {
    expect(pane("workspace")).toContain("MCP servers, and plugin config to load and run"); for (const w of ["workspace", "workspace-narrow"]) expect(starting(pane(w)).map(d => d.keys), w).toEqual([["1", "Enter"]]);
    expect(starting(pane("colors")).map(d => d.keys)).toEqual([["Escape"]]); expect(backend.isPeriodicRedrawIdlePane(pane("colors"))).toBe(false);
  });
  it("tells a turn from a free box, and reads the two limits", () => {
    for (const free of ["echo-idle", "reply"]) expect([backend.getBusyPattern().test(pane(free)), backend.isPeriodicRedrawIdlePane(pane(free)), keys(pane(free))], free).toEqual([false, true, []]);
    expect([backend.getBusyPattern().test(pane("echo-busy")), backend.isPeriodicRedrawIdlePane(pane("echo-busy"))]).toEqual([true, false]);
    const errors = (name: string) => backend.getErrorPatterns().filter(e => e.pattern.test(pane(name))).map(e => e.type);
    expect([errors("rate-limited"), errors("usage-limit"), errors("reply")]).toEqual([["rate_limit"], ["quota"], []]);
  });
});
