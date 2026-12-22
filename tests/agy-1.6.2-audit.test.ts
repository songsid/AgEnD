/**
 * M-5154: agy 1.6.2. "Yes, allow until Exit" is a session-long allow.
 * The screen is held and that row is never a key. The extra "Quota limit reached"
 * hit is a release-note quote, not a second menu. The signed-out screen was captured
 * on a private tmux socket with a scratch home.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AntigravityBackend, agyLoginScreenActive, agyQuotaLimitDialogActive } from "../src/backend/antigravity.js";
import type { RuntimeDialog } from "../src/backend/types.js";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures/agy-1.6.2-audit", name), "utf8");
const backend = () => new AntigravityBackend("/nonexistent-agy-5154", "/nonexistent-home", "/nonexistent-agend");
const matches = (d: RuntimeDialog, pane: string) => (d.isActive ? d.isActive(pane) : d.pattern.test(pane));
const acting = (pane: string) => backend().getRuntimeDialogs().filter(d => matches(d, pane));

describe("agy 1.6.2 allow-until", () => {
  it("holds Yes, allow until Exit and sends no key", () => {
    const pane = fixture("allow-until-exit.pane.txt");
    const hits = acting(pane);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true });
    expect(hits[0]!.pattern.test(pane)).toBe(true);
  });

  it("still holds when the once-allow row sits beside the session allow", () => {
    const pane = [
      "Allow this action?",
      "> Yes, allow until Exit",
      "  Yes, allow once",
      "  No, deny",
      "  ↑/↓ Navigate · enter Confirm",
    ].join("\n");
    expect(acting(pane).map(d => d.keys)).toEqual([[]]);
  });

  it("does not treat a release-note quote as the quota menu", () => {
    expect(agyQuotaLimitDialogActive(fixture("quota-release-note.pane.txt"))).toBe(false);
  });

  it("recognizes the captured signed-out screen and does not press a key on it", () => {
    const pane = fixture("logged-out.pane.txt");
    expect(agyLoginScreenActive(pane)).toBe(true);
    expect(acting(pane).filter(d => d.keys.length > 0)).toEqual([]);
  });
});
