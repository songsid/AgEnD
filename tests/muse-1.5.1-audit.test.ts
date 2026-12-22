/**
 * M-4822: Muse Code 1.5.1's remote-host trust prompt ("Trust this host?", the `muse remote` relay). "Allow once" is
 * preselected, so a delivery's Enter would trust another machine. AgEnD holds it for a person and never answers it.
 * The fixtures are SYNTHETIC: real 1.4.28 panes with the prompt block replaced by the 1.5.1 binary's own strings; the
 * prompt needs a relay and a signed-in account to render live (tests/fixtures/muse-1.5.1/SOURCES.md).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MuseBackend, museHostTrustActive, museHostTrustIdentity } from "../src/backend/muse.js";

const root = join(process.cwd(), "tests/fixtures/muse-1.5.1");
const backend = new MuseBackend("/tmp/agend-muse-151-audit");
// A launch that skips prompts: the older "Allow this tool" net answers only there (M-5231).
backend.buildCommand({ instanceName: "w", instanceDir: "/tmp/agend-muse-151-audit", workingDirectory: "/tmp", mcpServers: {} } as never);
const pane = (name: string) => readFileSync(join(root, `${name}.pane.txt`), "utf8");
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
  // Fable (#5537): the daemon walks the dialogs in order and stops at the first hold (daemon.ts, runtime dialog loop), and
  // the auto-allow net's pattern reads the whole pane. A history line saying "Allow this tool" above a live prompt must
  // not let the net answer it.
  const first = (text: string) => backend.getRuntimeDialogs().find(p => p.pattern.test(text) && (!p.isActive || p.isActive(text)));
  const withHistory = (text: string, line: string) => text.replace(/^(\s*Muse Code 1\.\d+\.\d+.*)$/m, `$1\n  ${line}`);
  it.each(["host-trust-synthetic", "host-trust-two-space-synthetic", "host-trust-under-composer-synthetic", "host-trust-above-composer-synthetic"])("%s with \"Allow this tool\" in the history: the hold comes first", name => {
    for (const line of ["Earlier: Allow this tool?", "Approve this command", "1 Approve"]) {
      const text = withHistory(pane(name), line);
      expect(text).toContain(line);
      expect(first(text)).toMatchObject({ description: TRUST, keys: [] });
    }
  });
  it("the live tool-approval prompt with the same history line: its hold comes first too; the net alone still answers", () => {
    const approval = withHistory(readFileSync(join(process.cwd(), "tests/fixtures/muse-1.4.28/approval-escalated.pane.txt"), "utf8"), "Earlier: Allow this tool?");
    expect(first(approval)).toMatchObject({ description: "Muse approval prompt — waiting for a human choice, never auto-approving", keys: [] });
    const net = backend.getRuntimeDialogs().findIndex(d => d.description === "Muse tool approval — allow");
    expect(net).toBe(backend.getRuntimeDialogs().length - 2);   // then only the same prompt's hold (M-5231)
    expect(first("Allow this tool?\n  1  Allow\n  2  Deny")).toMatchObject({ description: "Muse tool approval — allow", keys: ["1", "Enter"] });
  });

  it("the same prompt sentence quoted in the transcript above a free composer is history: no hold, still idle", () => {
    const text = pane("host-trust-quoted-idle-synthetic");
    expect(museHostTrustActive(text)).toBe(false);
    expect(dialogs(text)).toEqual([]);
    expect(backend.isPeriodicRedrawIdlePane(text)).toBe(true);
  });

  it("M-4836: with only one separator visible, a quoted host-trust prompt in old scrollback does not hold deliveries (a live one within 16 rows still holds)", () => {
    const rule = "─".repeat(120);
    const status = "  echo · Launch overrides   system SSH configuration projection omitted: source ownership, mode or type does not qualify";
    const prompt = [
      "  Trust this host? Its messages will reach every app on this machine.",
      "  Compare the host id with the \"this host\" line of `muse remote hosts trusted` on that machine.",
      "  ⟩ 1. Allow once",
      "    2. Reject",
      "  Enter to confirm · Esc to reject",
    ];
    const filler = Array.from({ length: 20 }, (_, i) => `  later output line ${i + 1}`);
    const oldScrollback = ["  Muse Code 1.5.1", "", ...prompt, ...filler, rule, status].join("\n");
    expect(museHostTrustActive(oldScrollback)).toBe(false);
    expect(dialogs(oldScrollback)).toEqual([]);

    const liveSingleSep = ["  Muse Code 1.5.1", "", ...filler, ...prompt, rule, status].join("\n");
    expect(museHostTrustActive(liveSingleSep)).toBe(true);
    expect(dialogs(liveSingleSep).map(d => d.description)).toEqual([TRUST]);
  });
});

// The isolated rig run on 1.5.1 (r2; tests/fixtures/muse-1.4.28/rig, phase full, a fresh tmux server per case;
// SOURCES.md): every pane it shares with the committed 1.4.28 audit gives the same verdicts.
describe("Muse 1.5.1 live panes (rig r2) against the 1.4.28 audit", () => {
  const old = join(process.cwd(), "tests/fixtures/muse-1.4.28");
  const verdict = (t: string) => ({
    ready: backend.getReadyPattern().test(t), idle: backend.isPeriodicRedrawIdlePane(t), busy: backend.getBusyPattern().test(t),
    draft: backend.inputDraft(t)?.rows ?? null, dialogs: dialogs(t).map(d => d.description),
    errors: backend.getErrorPatterns().filter(p => p.pattern.test(t)).map(p => `${p.type}:${p.action}`),
  });
  const shared = readdirSync(join(root, "live")).filter(f => f.endsWith(".pane.txt") && existsSync(join(old, f))).sort();
  it("covers the audit's screens", () => { expect(shared.length).toBeGreaterThanOrEqual(30); });
  it.each(shared)("%s", f => {
    const now = verdict(readFileSync(join(root, "live", f), "utf8")), then = verdict(readFileSync(join(old, f), "utf8"));
    // echo-after-escape: 1.5.1's frame was caught mid "Interrupting (0s · esc to interrupt)": busy, the same draft.
    if (f === "echo-after-escape.pane.txt") { expect(now).toEqual({ ...then, busy: true }); return; }
    expect(now).toEqual(then);
  });
});
