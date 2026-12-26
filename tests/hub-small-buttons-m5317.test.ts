import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { discover } from "../scripts/ci/ui-gate-smokes.mjs";

const HUB_CSS = readFileSync(join(process.cwd(), "src/ui/shared/hub.css"), "utf8");
const PHONE_QUERY = "@media (max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)";

describe("M-5317: Hub shared small buttons meet 44 px phone touch target without changing desktop", () => {
  it("sizes .p-hub .btn.btn-sm to var(--tap) in both directions inside the canonical phone media query only", () => {
    const blocks = [...HUB_CSS.matchAll(/@media\s*[^{]+\{((?:[^{}]|\{[^{}]*\})*)\}/g)];
    const phoneMatch = blocks.find(
      (m) => m[0].startsWith(PHONE_QUERY) && /\.p-hub\s+\.btn\.btn-sm\b/.test(m[1]!),
    );
    expect(phoneMatch, "expected .p-hub .btn.btn-sm inside canonical phone @media query").toBeTruthy();
    const rule = phoneMatch![1]!.match(/\.p-hub\s+\.btn\.btn-sm\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/min-height:\s*var\(--tap\)/);
    expect(rule).toMatch(/min-width:\s*var\(--tap\)/);
    expect(rule).not.toMatch(/\b44px\b/);

    // Strip all @media blocks and verify desktop scope does not override .btn-sm height.
    const topLevel = HUB_CSS.replace(/@media\s*[^{]+\{(?:[^{}]|\{[^{}]*\})*\}/g, "");
    expect(topLevel).not.toMatch(/\.btn-sm\b/);
  });

  it("registers the M-5317 Hub small-button UI gate smoke cleanly with no port clash", () => {
    const smokes = discover(process.cwd());
    const entry = smokes.find((s: { file: string }) => s.file === "scripts/manual/smoke/smoke-hub-small-buttons-m5317.mts");
    expect(entry).toEqual({
      file: "scripts/manual/smoke/smoke-hub-small-buttons-m5317.mts",
      name: "Hub small buttons phone tap height (M-5317)",
      hp: 48517,
    });
  });
});
