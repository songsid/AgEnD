/**
 * M-4813: an Antigravity agent's working indicator ended before the agent finished. agy writes its working row's elapsed
 * time in its own format (the agy binary's %ds, %.1fs, "%dm %ds", "%dh %dm"), alone or inside the cancel hint as
 * "%s… (%s · esc to cancel)" (the /compact row). The busy reader took only "Ns" and a bare "(esc to cancel)", so a step
 * running past a minute, and every /compact, read as not working: once the pane went quiet for the 2 s debounce, AgEnD
 * saw idle, and the progress message and Cancel button went away mid-turn.
 *
 * The screens are the real agy 1.6.0 captures from the M-4782 rig with only the working row changed, to row texts seen
 * on host agy 1.6.x panes ("… 1m 27s", "Compacting conversation… (3s · esc to cancel)").
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AntigravityBackend } from "../src/backend/antigravity.js";

const dir = join(import.meta.dirname, "fixtures/agy-1.6.0-m4782");
const fixture = (name: string) => readFileSync(join(dir, name), "utf8");
const backend = () => new AntigravityBackend("/nonexistent-agy-4813", "/nonexistent-home", "/nonexistent-agend");
const busy = (pane: string) => backend().getBusyPattern().test(pane);

/** A real captured working screen with its working row (the braille row) replaced. */
function withRow(name: string, row: string): string {
  const pane = fixture(name);
  const rows = pane.split("\n");
  const i = rows.findIndex(r => /^[\u2800-\u28FF] /.test(r));
  expect(i).toBeGreaterThan(-1);
  rows[i] = row;
  return rows.join("\n");
}

const WORKING_ROWS = [
  "⣾  Running command... 1m 27s",
  "⣾  Running command... 1m",
  "⡿  Working... 12m 5s",
  "⣷  Running command... 1h 3m",
  "⣷  Running command... 2h",
  "⣽  Running command... 4.5s",
  "⣾  Compacting conversation… (3s · esc to cancel)",
  "⣾  Compacting conversation… (1m 5s · esc to cancel)",
  "⣾  Compacting conversation… (esc to cancel)",
];

describe("agy working row with agy's elapsed formats (M-4813)", () => {
  it("the real captured rows still read busy (control)", () => {
    expect(busy(fixture("captured-busy-plain.txt"))).toBe(true);
    expect(busy(fixture("captured-1.5.32-busy-tip.txt"))).toBe(true);
  });

  for (const row of WORKING_ROWS) {
    it(`reads busy: ${row}`, () => {
      expect(busy(withRow("captured-busy-plain.txt", row))).toBe(true);
      // The same row with a tip and queued messages between it and the box (M-4782's layout).
      expect(busy(withRow("captured-busy-tip-queued.txt", row))).toBe(true);
    });
  }

  it("a working row with other text after the time is not taken (the row shape stays exact)", () => {
    expect(busy(withRow("captured-busy-plain.txt", "⣾  Running command... 1m 27s and more"))).toBe(false);
    expect(busy(withRow("captured-busy-plain.txt", "⣾  Compacting conversation… (3s · press any key)"))).toBe(false);
  });

  it("idle screens stay idle", () => {
    for (const name of ["captured-ready.txt", "captured-reply-idle.txt"]) expect(busy(fixture(name))).toBe(false);
  });

  it("a reply that quotes the row, not above the box, is not busy", () => {
    const idle = fixture("captured-reply-idle.txt").split("\n");
    const sep = idle.findIndex(r => /^─{20,}/.test(r));
    idle.splice(sep - 1, 0, "  ⣾  Running command... 1m 27s", "  more reply text");
    expect(busy(idle.join("\n"))).toBe(false);
  });
});
