/**
 * M-4466 (the user 12-13): with no effort set, the web shows the level the agent's CLI reports in use (Claude Code's
 * statusline effort.level, `effort_observed` in the status frame) marked as the default — 「high（預設）」 — instead of
 * "auto". A set effort is shown as before; "auto" stays where the backend takes an effort and its CLI reports none.
 * Here: the shared words and rule (effort-shown.js), the sidebar's tooltip, and the pane menu's model · effort value.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { page, type AppPage } from "./helpers/app-harness.js";

let shown: any, nav: any, i18n: any, pg: AppPage;
beforeAll(async () => {
  pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_lang: "en" } });
  shown = await import("/assets/effort-shown.js");
  nav = await import("/assets/instance-nav.js");
  i18n = await import("/assets/app-i18n.js");
  i18n.setLang("en", { store: false });
});
afterEach(() => { i18n.setLang("en", { store: false }); });

describe("effortShown", () => {
  it("a set effort as it is; none set, the CLI's level marked as the default; else auto where the backend takes one; else nothing", () => {
    const s = shown.effortShown;
    expect(s({ effort: "low", effort_supported: true, effort_observed: "high" })).toBe("low");
    expect(s({ effort: null, effort_supported: true, effort_observed: "high" })).toBe("high (default)");
    expect(s({ effort: "auto", effort_supported: true, effort_observed: "xhigh" })).toBe("xhigh (default)");   // /api/fleet's shape
    expect(s({ effort: null, effort_supported: true })).toBe("auto");
    expect(s({ effort: "auto", effort_supported: true })).toBe("auto");
    expect(s({ effort: null, effort_supported: false })).toBe("");
    expect(s({ effort: null })).toBe("");                                   // an older daemon: as before
    expect(s(null)).toBe("");
    // A word for the level (the composer's "High"), then the mark.
    const word = (l: string) => ({ xhigh: "XHigh" } as Record<string, string>)[l] || l.charAt(0).toUpperCase() + l.slice(1);
    expect(s({ effort: null, effort_supported: true, effort_observed: "xhigh" }, word)).toBe("XHigh (default)");
    expect(s({ effort: "max", effort_supported: true }, word)).toBe("Max");
    i18n.setLang("zh-TW", { store: false });
    expect(s({ effort: null, effort_supported: true, effort_observed: "high" })).toBe("high（預設）");
    expect(shown.effortDefault("medium")).toBe("medium（預設）");
  });
});

describe("the sidebar's tooltip", () => {
  it("says the effort in use: the set one as before, else the CLI's level (default); nothing when neither", () => {
    const tip = (o: Record<string, unknown>) => nav.instanceTooltip({ name: "a", status: "running", backend: "claude-code", context_pct: 10, ...o }).split("\n").filter((l: string) => /Effort|推理強度/.test(l));
    expect(tip({ effort: null, effort_source: "unset", effort_observed: "high" })).toEqual(["Effort: high (default)"]);
    expect(tip({ effort: "low", effort_source: "instance", effort_observed: "high" })).toEqual(["Effort: low (configured)"]);
    expect(tip({ effort: null, effort_source: "unset" })).toEqual([]);
    i18n.setLang("zh-TW", { store: false });
    expect(tip({ effort: null, effort_source: "unset", effort_observed: "high" })).toEqual(["推理強度：high（預設）"]);
  });
});

describe("wiring", () => {
  it("every surface reads the one rule: the chat chip and composer, the pane menu, Details, Settings; the module is served", () => {
    const src = (f: string) => readFileSync(f, "utf8");
    expect(src("src/ui/panel-chat.js")).toMatch(/export function effortChip\(inst, word\) \{\n\s+return effortShown\(inst, word\);/);
    expect(src("src/ui/panel-chat.js")).toContain("effortChip(inst, effortWord)");
    expect(src("src/ui/chat-workspace.js")).toContain("effortShown(inst)].filter(Boolean).join(\" · \")");
    expect(src("src/ui/panel-settings.js").match(/tn\("effortTag", sum\.observedEffort \? effortDefault\(sum\.observedEffort\) : sum\.effort\)/g)?.length).toBe(2);
    expect(src("src/ui/panel-settings.js")).toContain("effort_observed: i.effort_observed,");
    expect(src("src/auth-api.ts")).toContain('"effort-shown.js",');
    expect(src("src/office-share-page.ts")).toContain('"effort-shown.js",');
  });
});
