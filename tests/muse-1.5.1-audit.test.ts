/**
 * M-4822: Muse Code 1.5.1's remote-host trust prompt ("Trust this host?", the `muse remote` relay). "Allow once" is
 * preselected, so a delivery's Enter would trust another machine. AgEnD holds it for a person and never answers it.
 * The fixtures are SYNTHETIC: real 1.4.28 panes with the prompt block replaced by the 1.5.1 binary's own strings; the
 * prompt needs a relay and a signed-in account to render live (tests/fixtures/muse-1.5.1/SOURCES.md).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MuseBackend, museHostTrustActive, museHostTrustIdentity } from "../src/backend/muse.js";

const root = join(process.cwd(), "tests/fixtures/muse-1.5.1");
const backend = new MuseBackend("/tmp/agend-muse-151-audit");
const pane = (name: string) => readFileSync(join(root, `${name}.pane.txt`), "utf8");
const live = (name: string) => readFileSync(join(root, "live", `${name}.pane.txt`), "utf8");
const dialogs = (text: string) => backend.getRuntimeDialogs().filter(p => p.pattern.test(text) && (!p.isActive || p.isActive(text)));
const TRUST = "Muse \"Trust this host?\" (remote host) — waiting for a human choice, never answered here";

describe("Muse 1.5.1: Trust this host?", () => {
  it.each(["host-trust-synthetic", "host-trust-two-space-synthetic", "host-trust-under-composer-synthetic", "host-trust-above-composer-synthetic"])("%s: held for a person, never answered, nothing auto-allows", name => {
    const text = pane(name);
    expect(museHostTrustActive(text)).toBe(true);
    const held = dialogs(text);
    expect(held.map(d => d.description)).toEqual([TRUST]);   // the "1 Allow" auto-allow net stands down
    expect(held[0]).toMatchObject({ keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true, interactionKind: "permission" });
    expect(museHostTrustIdentity(text)).toMatch(/^host-trust:Trust this host\? .* \| Enter to confirm · Esc to reject$/);
    expect(backend.isPeriodicRedrawIdlePane(text)).toBe(false);
  });

  it("the auto-allow net would have answered the two-space rendering without excluding \"Allow once\"", () => {
    const text = pane("host-trust-two-space-synthetic");
    expect(/Allow this (tool|command)|Approve this (tool|command)|1\s+(Allow|Approve)/i.test(text)).toBe(true);
    const net = backend.getRuntimeDialogs().find(d => d.description === "Muse tool approval — allow")!;
    expect(net.pattern.test(text)).toBe(false);
    expect(net.pattern.test("  1  Allow")).toBe(true);   // the net itself still answers a plain "1 Allow"
  });

  // (The prompt's words within 10 rows above the box hold, as any dialog chrome there already reads as not idle:
  // conservative, and it never answers anything. Further up the transcript they are history.)
  it("the same prompt sentence quoted in the transcript above a free composer is history: no hold, still idle", () => {
    const text = pane("host-trust-quoted-idle-synthetic");
    expect(museHostTrustActive(text)).toBe(false);
    expect(dialogs(text)).toEqual([]);
    expect(backend.isPeriodicRedrawIdlePane(text)).toBe(true);
  });
});

// The isolated rig run on 1.5.1 (tests/fixtures/muse-1.4.28/rig, phase full; SOURCES.md): the panes it captured before
// tmux exited at the multi-question case read as they did on 1.4.28.
describe("Muse 1.5.1 live panes (rig r1)", () => {
  it.each(["echo-idle", "echo-resumed", "question-single-after-esc"])("%s: ready and idle, no held dialog", name => {
    const text = live(name);
    expect(text).toContain("Muse Code 1.5.1");
    expect(backend.getReadyPattern().test(text)).toBe(true);
    expect(backend.isPeriodicRedrawIdlePane(text)).toBe(true);
    expect(backend.inputDraft(text)?.rows).toEqual([]);
    expect(dialogs(text)).toEqual([]);
  });
  it.each(["question-single", "question-single-down1", "question-single-down2", "question-single-down3", "question-single-down4"])("%s: the structured question is held, not idle", name => {
    const text = live(name);
    expect(dialogs(text).map(d => d.description)).toEqual(["Muse is asking a question — answer it in the instance pane"]);
    expect(backend.isPeriodicRedrawIdlePane(text)).toBe(false);
  });
  it("a timed working row is busy; a cancelled draft and the quit screen are not idle", () => {
    expect(backend.getBusyPattern().test(live("echo-done"))).toBe(true);
    expect(backend.isPeriodicRedrawIdlePane(live("echo-done"))).toBe(false);
    expect(backend.inputDraft(live("echo-after-escape"))?.rows).toEqual(["cancel me"]);
    expect(backend.isPeriodicRedrawIdlePane(live("echo-after-escape"))).toBe(false);
    expect(backend.isPeriodicRedrawIdlePane(live("echo-quit"))).toBe(false);
  });
  // echo-busy: the first frame of a turn is a bare "◇ Thinking" with no timer, which reads as idle. 1.5.0 draws it
  // the same way (rig r1 control), so it is not new in 1.5.1; it is tracked on its own card, not changed here.
  it("echo-busy's bare Thinking row (no timer) is kept as evidence", () => {
    expect(live("echo-busy")).toMatch(/^◇ Thinking\s*$/m);
  });
});
