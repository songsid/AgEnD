/**
 * M-3167 (the user's desk at ~920 px): between a phone and a wide desk the header's chips drew under the agent's tabs,
 * and the composer showed the phone's ring and model picker unstyled. Now:
 *   - the composer's ring and model chip are drawn up to 1439 px (COMPOSER_TOOLS_Q), the chip with the model's short name
 *     on a desk (its full name stays its title); the header's chips give way at the same width (chat-work-bar.css);
 *   - which of these the page draws follows the window live (a window resized across a width redraws);
 *   - the ring and the picker are styled outside any media query.
 * The real Shell, router, store and chat panel; matchMedia answers per query.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { installDom } from "./helpers/mini-dom.js";

const mounted: AppPage[] = [];
const fakeFetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "{}" });
const base = { name: "web-dev", status: "running", backend: "claude-code", model: "claude-opus-5-5", effort: "high", context_pct: 56 };
let chat: any;
beforeAll(async () => {
  // @ts-expect-error — a JS module of the app, with no types
  await import("../src/ui/chat-render.js");
  const dom = installDom({ storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fakeFetch;
  // @ts-expect-error — a JS module of the app, with no types
  chat = await import("../src/ui/panel-chat.js");
  chat.boot({ stream: { on() {} }, boot: null, deps: { fetch: () => new Promise(() => {}) } });
  dom.restore();
});
// The last one first: each page puts back what was there before it, which for a second page is the first (as web-usage-rail-1673).
afterEach(async () => { for (const p of mounted.splice(0).reverse()) { await p.unmount(); p.restore(); } });
const PANELS = () => new Map<string, any>([["chat", { load: async () => chat.ChatPanel }],
  ...["view", "fleet", "settings", "needs", "details", "log"].map((k) => [k, { Component: () => h("div", { class: `stub-${k}` }, k) }] as [string, any])]);

/** A window `width` px wide: each max-width query matches as a browser's would, and tells its listeners when it changes. */
function windowOf(width: number) {
  const queries = new Map<string, { matches: boolean; listeners: Set<() => void> }>();
  const matches = (q: string, w: number) => { const m = /max-width:\s*(\d+)px/.exec(q); return m ? w <= Number(m[1]) : false; };
  const mm = (q: string) => {
    let e = queries.get(q);
    if (!e) { e = { matches: matches(q, width), listeners: new Set() }; queries.set(q, e); }
    const entry = e;
    return { get matches() { return entry.matches; }, addEventListener: (_: string, f: () => void) => entry.listeners.add(f), removeEventListener: (_: string, f: () => void) => entry.listeners.delete(f) };
  };
  return { mm, resize(w: number) { width = w; for (const [q, e] of queries) { const now = matches(q, w); if (now !== e.matches) { e.matches = now; for (const f of e.listeners) f(); } } } };
}
async function app(width: number, inst: Record<string, unknown> = {}) {
  const win = windowOf(width);
  const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1" } });
  mounted.push(pg);
  (globalThis as any).matchMedia = win.mm; (pg.window as any).matchMedia = win.mm;
  (globalThis as any).fetch = fakeFetch;
  const { startRouter } = await import("/assets/app-nav.js");
  const { applyStatus } = await import("/assets/app-store.js");
  const { Shell } = await import("/assets/app-shell.js");
  startRouter(pg.window);
  applyStatus({ instances: [{ ...base, ...inst }] });
  await pg.mount(h(Shell, { panels: PANELS(), onNewInstance() {} }));
  await settle(8);
  return { pg, win };
}
const $ = (pg: AppPage, sel: string) => pg.root.querySelector(`.p-chat ${sel}`) as any;

describe("M-3167: one composer between a phone and a wide desk", () => {
  it("keeps the grouped CLI controls out of split and pop-out headers", () => {
    const css = readFileSync(join(process.cwd(), "src/ui/shared/model-picker.css"), "utf8");
    expect(css).toContain(".ws-pane-head .panel-sub .chat-cli { display: none; }");
    const selectors = css.split("\n").filter(line => line.includes(".chat-cli") && !line.startsWith(".ws-pane-head"));
    expect(selectors.length).toBeGreaterThan(0);
    for (const selector of selectors) expect(selector).toContain(".panel-head:not(.ws-pane-head)");
  });

  // M-5467: in `ch` they were two numbers, as the name's letters are larger than the row's — a few pixels too much, under the tabs.
  it("the least the name keeps is what the rest of the row leaves free for it, in a unit no element's own font changes", () => {
    const css = readFileSync(join(process.cwd(), "src/ui/shared/model-picker.css"), "utf8"), at = (sel: string) => css.slice(css.indexOf(sel)).split("}")[0]!;
    expect(at(".panel-title:has(.chat-cli) h1 {")).toContain("min-width: var(--hd-name-min);"); expect(at(".panel-title .panel-sub:has(.chat-cli) {")).toContain("max-width: calc(100% - var(--hd-name-min) - var(--s-3));");
    const set = /--hd-name-min: ([^;]+);/.exec(css)![1]!; expect(set).toContain("var(--fs-lg)"); expect(set).not.toMatch(/\d(ch|em|ex)\b/); expect(css.match(/--hd-name-min:/g)).toHaveLength(1);
  });

  // M-5469: a label cut to ")" read like a fault.
  it("the header's model: all of it, else its short name, else an ID's end while that says something, else nothing", () => {
    const strip = (room: number, full: number, short?: number) => {
      const at: Record<string, string> = {}, size = () => (at["data-fit"] === "short" ? short! : full);
      const model = { getAttribute: () => (short === undefined ? null : "x"), get scrollWidth() { return Math.max(size(), Math.min(size(), room)); }, get clientWidth() { return Math.min(size(), room); } };
      return { at, el: { querySelector: () => model, setAttribute: (k: string, v: string) => { at[k] = v; } } };
    };
    for (const [room, full, short, want] of [[300, 200, 40, "full"], [200, 200, 40, "full"], [199, 200, 40, "short"], [40, 200, 40, "short"], [39, 200, 40, "none"], [0, 200, 40, "none"], [199, 200, undefined, "tail"], [64, 200, undefined, "tail"], [63, 200, undefined, "none"]] as const) {
      const s = strip(room, full, short); expect([chat.fitHeaderModel(s.el), s.at["data-fit"]], `${room} for ${full}/${short}`).toEqual([want, want]);
    }
    expect(chat.fitHeaderModel({ querySelector: () => null })).toBe("full");
  });
  it("an ID is cut at its start, so its telling end stays, on the button and on the text without one (Prism, #5900)", async () => {
    const css = readFileSync(join(process.cwd(), "src/ui/shared/model-picker.css"), "utf8"), rtl = css.split("\n").filter((l) => l.includes("direction: rtl"));
    expect(rtl).toEqual([".p-chat > .panel-head:not(.ws-pane-head) .panel-title .chat-cli > .chat-cli-model { direction: rtl; }"]);
    const id = "openrouter/example/some-long-model-name-2026-preview", both = [{}, { capabilities: { chat: true, commands: false } }], seen: unknown[] = [];
    for (const more of both) { const { pg } = await app(1000, { model: id, ...more }), m = $(pg, ".chat-cli > .chat-cli-model"); seen.push([m.tagName.toLowerCase(), m.querySelector("bdi").textContent, String(m.getAttribute("title")).includes(id), m.getAttribute("data-short")]); }
    expect(seen).toEqual([["button", id, true, null], ["span", id, true, null]]);
  });
  it("…its whole name stays in the page and on its button; without room for the button, on the CLI's", async () => {
    let room = 500; const rows = new Set<{ fn: () => void }>(); const before = (globalThis as any).ResizeObserver;
    (globalThis as any).ResizeObserver = class { constructor(public fn: () => void) {} observe(el: any) { if (el.classList?.contains("panel-title")) rows.add(this); } disconnect() { rows.delete(this); } };
    const resized = async () => { expect(rows.size).toBe(1); for (const w of [...rows]) w.fn(); await settle(6); };
    try {
      const { pg } = await app(1000, { model: "Opus 5.5 (claude-opus-5-5)" }), model = () => $(pg, ".chat-cli .chat-cli-model"), cli = () => $(pg, ".chat-cli button");
      expect([model().getAttribute("data-short"), model().textContent, model().getAttribute("aria-label")]).toEqual(["Opus 5.5", "Opus 5.5 (claude-opus-5-5)", expect.stringContaining("claude-opus-5-5")]);
      const el = model(); Object.defineProperty(el, "scrollWidth", { configurable: true, get: () => 160 }); Object.defineProperty(el, "clientWidth", { configurable: true, get: () => Math.min(160, room) });
      expect(cli().getAttribute("aria-label")).not.toContain("claude-opus-5-5"); room = 10; await resized();
      expect([$(pg, ".chat-cli").getAttribute("data-fit"), cli().getAttribute("title"), cli().getAttribute("aria-label")]).toEqual(["none", expect.stringContaining("Opus 5.5 (claude-opus-5-5)"), expect.stringContaining("Opus 5.5 (claude-opus-5-5)")]);
      room = 500; await resized(); expect([$(pg, ".chat-cli").getAttribute("data-fit"), cli().getAttribute("title")]).toEqual(["full", expect.not.stringContaining("claude-opus-5-5")]);
    } finally { (globalThis as any).ResizeObserver = before; }
  });

  it("at 920 px: the ring and the short model chip (the full name its title); ", async () => {
    const { pg } = await app(920);
    expect([$(pg, ".composer-tools .ctx-ring") !== null, $(pg, ".composer-pick b")?.textContent, $(pg, ".composer-pick")?.getAttribute("title")])
      .toEqual([true, "Opus 5.5", expect.stringContaining("claude-opus-5-5")]);
  });
  it("M-4428 PR2: the ring's tooltip adds the window and the tokens in use, then where it last compacted on its own (its name stays the share)", async () => {
    const { pg } = await app(920, { context_window: 1_000_000, context_used: 560_000, autocompact_seen: 967_000 });
    const ring = $(pg, ".composer-tools .ctx-ring");
    expect(ring.getAttribute("title")).toBe("Context 56% used\nContext window 1M · about 560k used\nLast compacted automatically at about 967k");
    expect(ring.getAttribute("aria-label")).toBe("Context 56% used");
  });
  it("at 1600 px: no ring or chip in the composer (the header has the model)", async () => {
    const { pg } = await app(1600);
    expect([$(pg, "#msgIn") !== null, $(pg, ".composer-tools")]).toEqual([true, null]);
  });

  it("a phone: no tools in the box — the model is the meta line's (M-3166); the window resized across a width redraws the composer", async () => {
    const { pg, win } = await app(390);
    expect([$(pg, ".composer-tools"), $(pg, ".chat-meta-model")?.textContent.startsWith("Opus 5.5")]).toEqual([null, true]);
    win.resize(1600); await settle(6);
    expect($(pg, ".composer-tools")).toBeNull();
    win.resize(1000); await settle(6);
    expect($(pg, ".composer-pick b")?.textContent).toBe("Opus 5.5");
  });

  it("the short name", () => {
    expect(["Opus 5.5 (claude-opus-5-5)", "claude-opus-5-5", "claude-sonnet-5-5[1m]", "claude-haiku-5", "Opus", "gpt-6.1-sol", ""].map(chat.shortModelName))
      .toEqual(["Opus 5.5", "Opus 5.5", "Sonnet 5.5", "Haiku 5", "Opus", "gpt-6.1-sol", ""]);
    // M-3304: a dated id's date is not a minor version; an unknown family is shown as it is (no AgEnD change needed for it).
    expect(["claude-sonnet-6-20270101", "claude-sonnet-4-20250514 — Claude Sonnet 4", "claude-opus-5-5-20261201", "claude-haiku-4-5-20251001", "claude-fable-5-2", "claude-nova-6 — Claude Nova 6"].map(chat.shortModelName))
      .toEqual(["Sonnet 6", "Sonnet 4", "Opus 5.5", "Haiku 4.5", "Fable 5.2", "claude-nova-6 — Claude Nova 6"]);
  });

  it("the CSS: the ring and the picker are styled outside any media query; the header's chips give way at the composer's width", () => {
    const css = readFileSync(join(process.cwd(), "src/ui/shared/chat-work-bar.css"), "utf8"), js = readFileSync(join(process.cwd(), "src/ui/panel-chat.js"), "utf8");
    // The rules at the top level (brace depth 0), not inside a media query.
    let depth = 0; const topLevel: string[] = [];
    for (const line of css.split("\n")) { if (depth === 0) topLevel.push(line); depth += (line.match(/\{/g) || []).length - (line.match(/\}/g) || []).length; }
    expect([".ctx-ring {", ".ctx-dial {", ".composer-pick {"].map((r) => topLevel.some((l) => l.startsWith(r)))).toEqual([true, true, true]);
    const jsWidth = /COMPOSER_TOOLS_Q = "\(max-width: (\d+)px\)"/.exec(js)![1], cssWidth = /@media \(min-width: 900px\) and \(pointer: fine\) and \(max-width: (\d+)px\), [^{]*\{ \.p-chat \.panel-head \.panel-sub \.hd-chip \{ display: none; \} \}/.exec(css)![1];
    expect(cssWidth).toBe(jsWidth);
  });
});
