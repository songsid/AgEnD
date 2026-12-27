/**
 * M-5698: the UI gate on the Fleet pages (scripts/manual/smoke/smoke-fleet-ui-gate-m5698.mts runs in CI's ui-gate job, in a
 * real Chrome). Here, without a browser: the gate is found by the runner, it opens every tab the Fleet panel has, and its
 * list of known gaps is well-formed. The shared list rules and measures are tested in ui-gate-core-m5696.test.ts.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { discover } from "../scripts/ci/ui-gate-smokes.mjs";
import { FLEET_PAGES, GATE_KINDS } from "../scripts/manual/smoke-fixture/gate-pages.mjs";
import { sorted, type Known } from "../scripts/manual/smoke-fixture/ui-gate-ratchet.mjs";
// @ts-expect-error product UI module
import { FLEET_TABS, fleetPath } from "../src/ui/shared/app-route.js";

const SMOKE = "scripts/manual/smoke/smoke-fleet-ui-gate-m5698.mts";
const list = JSON.parse(readFileSync("scripts/manual/smoke/ui-gate-fleet-allowlist.json", "utf8")) as Known;
const spec = /const PAGES: Record<FleetPage, GatePage> = \{([\s\S]*?)\n\};/.exec(readFileSync(SMOKE, "utf8"))![1]!;

describe("the Fleet gate", () => {
  it("runs with the other UI gate smokes in CI", () => {
    expect(discover().map((s: { file: string }) => s.file)).toContain(SMOKE);
    for (const page of FLEET_PAGES) expect(spec, page).toMatch(new RegExp(`^  "?${page}"?: \\{ root, .*ready: `, "m"));
  });
  it("opens every tab of the Fleet panel: a new tab needs a page here", () => {
    expect(FLEET_TABS.length).toBeGreaterThan(0);
    for (const tab of FLEET_TABS as string[]) expect(spec, tab).toContain(`path: "${fleetPath(tab)}"`);
  });
  it("lists known gaps by kind, each with a count, for pages that exist, sorted as the gate writes them", () => {
    expect(Object.keys(list)).toEqual([...GATE_KINDS]);
    expect(JSON.stringify(list)).toBe(JSON.stringify(sorted(list, GATE_KINDS)));
    for (const [kind, places] of Object.entries(list)) for (const [place, n] of Object.entries(places)) {
      expect(Number.isInteger(n) && n > 0, `${kind}: ${place}`).toBe(true);
      const [where, page] = place.split(" ");
      expect(FLEET_PAGES, `${kind}: ${place}`).toContain(page);
      expect(kind === "contrast" ? ["light", "dark"] : ["desk", "phone"], place).toContain(where);
    }
  });
});
