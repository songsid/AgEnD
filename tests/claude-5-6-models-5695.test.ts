/**
 * #5695: Claude Opus 5.6 and Sonnet 5.6 pricing and model catalog defaults.
 */
import { describe, expect, it } from "vitest";
import { isLongPrompt, priceKey, ratesFor } from "../src/cache-prices.js";
import { claudeDocumentedModels } from "../src/model-catalog-defaults.js";

describe("Claude 5.6 pricing (#5695)", () => {
  it("prices claude-opus-5-6 with exact key, [1m], date, dot spelling, and effort suffixes", () => {
    const expected = { input: 4, read: 0.2, write5m: 5, write1h: 8, write: 5, output: 20 };
    expect(priceKey("claude-opus-5-6")).toBe("claude-opus-5-6");
    expect(ratesFor("claude-opus-5-6")).toEqual(expected);

    expect(priceKey("claude-opus-5-6[1m]")).toBe("claude-opus-5-6");
    expect(ratesFor("claude-opus-5-6[1m]")).toEqual(expected);

    expect(priceKey("claude-opus-5-6-20261221")).toBe("claude-opus-5-6");
    expect(priceKey("claude-opus-5.6")).toBe("claude-opus-5-6");
    expect(priceKey("claude-opus-5.6-high")).toBe("claude-opus-5-6");

    for (const effort of ["low", "medium", "high", "xhigh"]) {
      expect(priceKey(`claude-opus-5-6-${effort}`)).toBe("claude-opus-5-6");
      expect(ratesFor(`claude-opus-5-6-${effort}`)).toEqual(expected);
    }

    expect(isLongPrompt("claude-opus-5-6", 900_000)).toBe(false);
    expect(ratesFor("claude-opus-5-6", 900_000)).toEqual(expected);
  });

  it("prices claude-sonnet-5-6 with exact key, [1m], date, dot spelling, and effort suffixes", () => {
    const expected = { input: 2, read: 0.1, write5m: 2.5, write1h: 4, write: 2.5, output: 10 };
    expect(priceKey("claude-sonnet-5-6")).toBe("claude-sonnet-5-6");
    expect(ratesFor("claude-sonnet-5-6")).toEqual(expected);

    expect(priceKey("claude-sonnet-5-6[1m]")).toBe("claude-sonnet-5-6");
    expect(ratesFor("claude-sonnet-5-6[1m]")).toEqual(expected);

    expect(priceKey("claude-sonnet-5-6-20261221")).toBe("claude-sonnet-5-6");
    expect(priceKey("claude-sonnet-5.6")).toBe("claude-sonnet-5-6");
    expect(priceKey("claude-sonnet-5.6-high")).toBe("claude-sonnet-5-6");

    for (const effort of ["low", "medium", "high", "xhigh"]) {
      expect(priceKey(`claude-sonnet-5-6-${effort}`)).toBe("claude-sonnet-5-6");
      expect(ratesFor(`claude-sonnet-5-6-${effort}`)).toEqual(expected);
    }

    expect(isLongPrompt("claude-sonnet-5-6", 900_000)).toBe(false);
    expect(ratesFor("claude-sonnet-5-6", 900_000)).toEqual(expected);
  });
});

describe("Claude 5.6 model catalog defaults (#5695)", () => {
  it("gates Opus 5.6 and Sonnet 5.6 on Claude Code 2.1.354+", () => {
    const before = claudeDocumentedModels("2.1.353 (Claude Code)").map(m => m.id);
    expect(before).not.toContain("claude-opus-5-6");
    expect(before).not.toContain("claude-sonnet-5-6");

    const after = claudeDocumentedModels("2.1.354 (Claude Code)");
    expect(after.slice(0, 2)).toEqual([
      { id: "claude-opus-5-6", label: "Claude Opus 5.6" },
      { id: "claude-sonnet-5-6", label: "Claude Sonnet 5.6" },
    ]);
  });
});
