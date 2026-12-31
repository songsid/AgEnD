/**
 * M-5473 (the user): the agent's state, Stop, its subagents and "Waking…" come and go above the message box without moving a
 * message, the quick replies or the box. They have one place that is always there (.work-line): on a desk at the end of the
 * quick replies' group, on a phone the line above the box. That nothing moves is measured in a real browser:
 * scripts/manual/smoke/smoke-m5473-stable-dock.mts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { installDom } from "./helpers/mini-dom.js";
import { CONTRAST_PAIRS, contrastRatio } from "../src/web-theme.js";
const read = (p: string) => readFileSync(join(import.meta.dirname, "..", p), "utf-8"), panel = read("src/ui/panel-chat.js"), css = read("src/ui/shared/chat-work-bar.css"), row = read("src/ui/subagent-row.js");
const rule = (sel: string) => { const i = css.indexOf(`${sel} {`); expect(i, sel).toBeGreaterThan(-1); return css.slice(i + sel.length + 2, css.indexOf("}", i)); };

it("one place holds the state and the subagents; the dock has no line of its own for either", () => {
  const dock = panel.slice(panel.indexOf("function Dock("), panel.indexOf("function openBackendSignIn")), line = dock.slice(dock.indexOf("const workLine"), dock.indexOf('return html`<div data-trust="composer" class="dock">', dock.indexOf("const workLine")));
  for (const part of ["${SubagentProgress}", "${ChatMetaLine}", "${WorkBar}"]) expect(line, part).toContain(`<${part}`);
  const drawn = dock.slice(dock.indexOf(line) + line.length); expect(drawn).not.toMatch(/SubagentProgress|\$\{WorkBar\}|\$\{ChatMetaLine\}/); expect(drawn.match(/workLine/g)).toHaveLength(2);
});
it("beside quick replies the state is its own word, not cut behind the agent's name; a phone's chip says how many", () => {
  expect(panel).toContain("${status?.(!!lists?.[scope]?.length)}"); expect(panel).toMatch(/: brief \? t\(kind === "stuck" \? "chat\.metaStuck"/);
  expect(row).toContain('<span class="subagent-count">${runs.length}</span>'); expect(rule(".subagent-count")).toContain("display: none;"); expect(rule("  .work-line .subagent-count")).toContain("display: inline;");
});
it("the working state's words are as wide as they are, so their light runs over nothing else; the time and Stop stay at the row's end (Lumen, #6252)", () => {
  const bar = ".work-line > .work-bar.working >"; expect(rule(`${bar} .lbl`)).toMatch(/flex: 0 1 auto;/); expect(rule(`${bar} .elapsed`)).toMatch(/margin-inline-start: auto;/); expect(rule(`${bar} .elapsed ~ .btn-stop`)).toMatch(/margin-inline-start: 0;/);
});
it("the subagents' list opens over the messages: out of the flow, upward", () => {
  expect(row).toContain('<div class="subagent-panel">'); expect(rule(".work-line .subagent-panel")).toMatch(/position: absolute; bottom: calc\(100% \+/); expect(rule(".work-line > .subagent-progress")).toContain("margin: 0;"); expect(rule(".work-line > .subagent-progress > summary")).toMatch(/height: 28px;.*flex-wrap: wrap;.*overflow: hidden;/);
});
it("the replies' list is as high with a scrollbar as without: its room is there from the start, and most of it is the gap below (Prism, #5902)", () => {
  const list = rule(".composer-shortcuts .qr-list"); for (const part of ["block-size: calc(var(--qr-btn) + 14px);", "margin-block-end: -6px;", "padding: 4px 4px 0;", "box-sizing: border-box;"]) expect(list).toContain(part);
  // M-5489: 10 px under the chips hold 2 px and an 8 px scrollbar; it ends 2 px above the box (the row's 8 px gap, less these 6).
  expect(rule(".composer-shortcuts .qr-list::-webkit-scrollbar")).toContain("height: 8px;"); expect(list).not.toContain("scrollbar-width");   // Chromium would ignore the drawn one
  // The same outer height as the row reserves when folded (.qr-line): button + 14 - 6 = button + 8.
  expect(read("src/ui/shared/app.css")).toContain(".qr-line { min-height: calc(var(--qr-btn) + 8px); }"); expect(read("src/ui/shared/tokens.css")).toMatch(/--s-2: 8px;/);
});
it("the replies' scrollbar has 3 to 1 on what is behind it, in every built-in theme and in an agent's own (Prism, #5923)", () => {
  // Both ways a browser draws it take the same colour, whole.
  expect(rule(".composer-shortcuts .qr-list::-webkit-scrollbar-thumb")).toMatch(/background: var\(--text-3\);/); expect(css.slice(css.indexOf("@supports (-moz-appearance: none) {")).split("}")[0]).toContain("scrollbar-color: var(--text-3) transparent;");
  const tokens = read("src/ui/shared/tokens.css").replace(/\/\*[\s\S]*?\*\//g, ""), mix = (over: string, on: string, share: number) => `#${[1, 3, 5].map((i) => Math.round(parseInt(over.slice(i, i + 2), 16) * share + parseInt(on.slice(i, i + 2), 16) * (1 - share)).toString(16).padStart(2, "0")).join("")}`, seen: Array<[string, number]> = [];
  for (const [, head, body] of tokens.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const at = (name: string) => new RegExp(`${name}:\\s*(#[0-9a-f]{6})\\b`, "i").exec(body!)?.[1], thumb = at("--palette-chat-text-3") ?? at("--text-3"); if (!thumb) continue;
    // Behind it: the page, or a chat palette's own ground, its wallpaper's two ends, and those under the wallpaper's drawing, in its own black and white (Prism, #5923).
    const tile = Number(/opacity%3D%22(\.\d+)/.exec(body!)?.[1] ?? 0), drawn = [...new Set([...body!.matchAll(/(?:stroke|fill)%3D%22%23([0-9a-f]{6})%22/gi)].map((m) => `#${m[1]}`))], grounds = (at("--palette-chat-bg") ? ["--palette-chat-bg", "--meadow-wallpaper-start", "--meadow-wallpaper-end"] : ["--bg"]).map(at).filter((c): c is string => !!c);
    expect(grounds.length, head!.trim().slice(-60)).toBeGreaterThan(0); if (tile) expect(drawn.length, "the wallpaper's colours").toBeGreaterThan(0); for (const g of grounds) for (const behind of [g, ...drawn.map((c) => mix(c, g, tile))]) seen.push([`${head!.trim().slice(-60)}: ${thumb} on ${behind}`, contrastRatio(thumb, behind)]);
  }
  expect(seen.length).toBeGreaterThanOrEqual(26); expect(seen.filter(([, ratio]) => ratio < 3)).toEqual([]);
  // An agent's theme: --text-3 is its text2 (app-themes.js), which the validator holds to 4.5 on its background.
  expect(read("src/ui/shared/app-themes.js")).toContain('setProperty("--text-3", p.text2)'); expect(CONTRAST_PAIRS.find(([fg, bg]) => fg === "text2" && bg === "bg")?.[2]).toBeGreaterThanOrEqual(3);
});
it("the chip's counts that don't fit take no room; asked anew each time", async () => {
  const dom = installDom({});
  // @ts-expect-error -- a browser module without type declarations
  const { fitCounts } = await import("../src/ui/subagent-row.js"); dom.restore();
  const at: Record<string, string> = {}; let below = 0; const chip = { querySelector: (q: string) => ({ offsetTop: q.endsWith(".note") ? below : 0 }), setAttribute: (k: string, v: string) => { at[k] = v; }, removeAttribute: (k: string) => { delete at[k]; } };
  fitCounts(chip); expect(at).toEqual({}); below = 28; fitCounts(chip); expect(at).toEqual({ "data-counts": "off" }); below = 0; fitCounts(chip); expect(at).toEqual({});
  expect(css).toContain('.work-line > .subagent-progress[data-counts="off"] > summary .note { display: none; }');
});
it("a quick reply is as wide whatever the row has room for, so the state's coming moves none of them sideways", () => { expect(rule(".composer-shortcuts:has(> .work-line) .qr-chip")).toMatch(/max-width: \d+rem;/); });
it("the offer to tidy up the quick replies has a row of its own, as their editor does, whatever the row above it shows (S-1693)", () => {
  const own = ":has(> .qr :is(.qr-edit, .qr-menu, .qr-hint))"; expect(rule(`.composer-shortcuts${own} > .qr`)).toMatch(/grid-row: 2; grid-column: 1 \/ -1;/);
  expect(rule(`.composer-shortcuts${own}:not(:has(> .quick-actions)) > .work-line`)).toMatch(/grid-row: 1; grid-column: 1 \/ -1; min-height: var\(--state-row\);/);   // beside the context's controls it stays in its own column
  const bar = [...css.matchAll(/^@media \(max-width: 899px\), \(pointer: coarse\) \{ \.(work-bar|composer-shortcuts) \{ (?:block-size|--state-row): (var\(--tap, 44px\));/gm)].map((m) => [m[1], m[2]]);
  expect(rule(".composer-shortcuts")).toMatch(/--state-row: 30px;/); expect(rule(".work-bar")).toMatch(/min-block-size: 30px;/); expect(bar.sort()).toEqual([["composer-shortcuts", "var(--tap, 44px)"], ["work-bar", "var(--tap, 44px)"]]);   // the room kept is the working bar's height, on a touch screen too (Prism, #6252)
  const shared = css.slice(css.indexOf("@media (min-width: 1200px) {"), css.indexOf("}\n}", css.indexOf("@media (min-width: 1200px) {"))).split("\n").filter((l) => l.includes(".composer-shortcuts")); expect(shared).toHaveLength(4);
  for (const l of shared) expect(l).toContain(":not(:has(.qr-edit, .qr-menu, .qr-hint))");   // never in the one row that a wide desk's three share
});
it("a phone's line about a full context keeps its place while the agent works, and is seen (M-5869)", () => {
  const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, sel]) => /\.qa-line(?![\w-])[^ >+~]*\s*$/.test(sel!.split(",").at(-1)!));
  expect(rules.length).toBeGreaterThan(0); for (const [, sel, body] of rules) expect(body, sel!.trim()).not.toMatch(/display:\s*none|visibility:\s*hidden|opacity:\s*0/);
});
