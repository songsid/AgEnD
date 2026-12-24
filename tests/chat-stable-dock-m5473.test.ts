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
it("the subagents' list opens over the messages: out of the flow, upward", () => {
  expect(row).toContain('<div class="subagent-panel">'); expect(rule(".work-line .subagent-panel")).toMatch(/position: absolute; bottom: calc\(100% \+/); expect(rule(".work-line > .subagent-progress")).toContain("margin: 0;"); expect(rule(".work-line > .subagent-progress > summary")).toMatch(/height: 28px;.*flex-wrap: wrap;.*overflow: hidden;/);
});
it("the replies' list is as high with a scrollbar as without: its room is there from the start, and most of it is the gap below (Prism, #5902)", () => {
  const list = rule(".composer-shortcuts .qr-list"); for (const part of ["block-size: calc(var(--qr-btn) + 14px);", "margin-block-end: -6px;", "padding: 4px 4px 0;", "box-sizing: border-box;"]) expect(list).toContain(part);
  // M-5489: 10 px under the chips hold 2 px and an 8 px scrollbar; it ends 2 px above the box (the row's 8 px gap, less these 6).
  expect(rule(".composer-shortcuts .qr-list::-webkit-scrollbar")).toContain("height: 8px;"); expect(list).not.toContain("scrollbar-width");   // Chromium would ignore the drawn one
  expect(rule(".composer-shortcuts .qr-list::-webkit-scrollbar-thumb")).toContain("var(--text-3) 70%");   // 3.3 to 1 in light, 4.9 in dark; the sidebar's 35% is 1.7 and 2.2
  // The same outer height as the row reserves when folded (.qr-line): button + 14 - 6 = button + 8.
  expect(read("src/ui/shared/app.css")).toContain(".qr-line { min-height: calc(var(--qr-btn) + 8px); }"); expect(read("src/ui/shared/tokens.css")).toMatch(/--s-2: 8px;/);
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
it("a phone's line about a full context keeps its place while the agent works", () => { expect(css).toContain(".p-chat .dock:has(.chat-meta.busy) .qa-line { visibility: hidden; }"); });
