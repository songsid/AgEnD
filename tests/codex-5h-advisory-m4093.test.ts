/**
 * M-4093: codex warns "less than N% of your 5h limit left" (its 5-hour window; it never prints "hourly"). That line now
 * raises AgEnD's low-usage advisory like the weekly one. The weekly line keeps its own pattern and notice: the daemon
 * reports a pattern's last match, so a shared pattern would have replaced the weekly notice with the 5h one.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { CodexBackend } from "../src/backend/codex.js";
import type { ErrorPattern } from "../src/backend/types.js";
import { setLocale } from "../src/locale.js";

const home = mkdtempSync(join(tmpdir(), "codex-m4093-"));
afterAll(() => rmSync(home, { recursive: true, force: true }));
afterEach(() => setLocale("en"));
const patterns = () => new CodexBackend(join(home, "instance")).getErrorPatterns();
const fixture = (v: string) => readFileSync(new URL(`./fixtures/codex-audit-0173/${v}/near-suppressed.pane.txt`, import.meta.url), "utf8");
const lineOf = (pane: string, period: string) => pane.split("\n").find(l => l.includes(`of your ${period} limit left`))!;
/** Every pattern that matches, each read from its LAST match on the pane, as Daemon.resolveErrorMessage/resolveErrorNotice do. */
function hits(pane: string) {
  return patterns().filter(p => new RegExp(p.pattern.source, p.pattern.flags.replace("g", "")).test(pane)).map((p: ErrorPattern) => {
    const all = [...pane.matchAll(new RegExp(p.pattern.source, p.pattern.flags.includes("g") ? p.pattern.flags : p.pattern.flags + "g"))];
    const last = all.at(-1) ?? null;
    return { type: p.type, action: p.action, advisory: !!p.quotaAdvisory, message: p.formatMessage && last ? p.formatMessage(last) : p.message, notice: p.notice?.(last) };
  });
}

describe("M-4093: codex's 5h near-limit warning raises the low-usage advisory", () => {
  it.each(["01720", "01730"])("codex %s: the captured 5h line alone is an advisory, in EN and zh-TW", v => {
    const line = lineOf(fixture(v), "5h");
    expect(line).toContain("⚠ Heads up, you have less than 5% of your 5h limit left. Run /status for a breakdown.");
    expect(hits(line)).toEqual([{ type: "quota", action: "notify", advisory: true, message: "Codex 5h limit: less than 5% left", notice: "⚠️ Codex 5-hour limit: under 5% left" }]);
    setLocale("zh-TW");
    expect(hits(line)[0]!.notice).toBe("⚠️ Codex 5 小時用量剩不到 5%");
  });

  it.each(["01720", "01730"])("codex %s: with both warnings on screen the weekly notice stays weekly, and the 5h one is its own", v => {
    const pane = fixture(v);
    expect(hits(pane).map(h => h.notice)).toEqual(["⚠️ Codex weekly limit: under 5% left", "⚠️ Codex 5-hour limit: under 5% left"]);
    expect(hits(lineOf(pane, "weekly"))).toEqual([{ type: "quota", action: "notify", advisory: true, message: "Codex weekly limit: less than 5% left", notice: "⚠️ Codex weekly limit: under 5% left" }]);
  });

  it("a hard-wrapped 5h line still matches (capture-pane runs without -J)", () => {
    expect(hits("⚠ Heads up, you have less than 10% of your 5h\n  limit left. Run /status for a breakdown.")[0]).toMatchObject({ notice: "⚠️ Codex 5-hour limit: under 10% left" });
  });

  it.each([
    "I have less than 5% of my 5h limit left today.",
    "less than 5% of your 5h budget left",
    "less than 5% of your 15h limit left",
    "We used 95% of the 5h window.",
  ])("unrelated text stays quiet: %s", text => {
    expect(hits(text)).toEqual([]);
  });
});
