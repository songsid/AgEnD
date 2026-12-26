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
    expect(at(".panel-title:has(.chat-cli) h1 {")).toContain("min-width: 0;"); expect(at(".panel-title .panel-sub:has(.chat-cli) {")).toContain("max-width: calc(100% - var(--hd-name-min) - var(--s-3));");
    const set = /--hd-name-min: ([^;]+);/.exec(css)![1]!; expect(set).toContain("var(--fs-lg)"); expect(set).not.toMatch(/\d(ch|em|ex)\b/); // M-5498: a short name keeps its own width free, no more; and an exception without room gets a little of a long name's.
    const all = [...css.matchAll(/--hd-name-min: min\(calc\(([\d.]+) \* var\(--fs-lg\)\), 28%, var\(--hd-name-own, 100%\)\);/g)].map((m) => Number(m[1])); expect(all).toEqual([4.2, 3.2]); expect(css.match(/--hd-name-min:/g)).toHaveLength(2);
  });

  // M-5469, M-5472: a label cut to ")" or "Cla" read like a fault, and a long note cut the button after it.
  it("M-5498: the header has the sub-topics right after the name, and an agent's state only when it is an exception", async () => {
    const kid = { ...base, name: "kid", parent: "web-dev", sub_topic: { title: "T", state: "open", folder: "main" } }, { applyStatus, appStore } = await import("/assets/app-store.js") as any;
    const { pg } = await app(1300), row = () => [...$(pg, ".panel-head .panel-sub").children].map((e: any) => e.className.split(" ").find((c: string) => /^(status|chat-cli|sub-topic-chip|sub-topic-new)$/.test(c))).filter(Boolean);
    const now = async (more: object, exec = "idle", awaiting?: string) => { applyStatus({ instances: [{ ...base, ...more }, kid] }); appStore.set((s: any) => ({ ...s, exec: { ...s.exec, "web-dev": exec }, awaiting: awaiting ? { "web-dev": awaiting } : {} })); await settle(4); return [...row(), $(pg, ".panel-sub .status")?.textContent ?? "-"]; };
    const quiet = ["sub-topic-chip", "chat-cli", "-"]; for (const [exec, awaiting] of [["idle"], ["working"], ["stuck"], ["working", "Allow Bash?"]]) expect(await now({}, exec, awaiting)).toEqual(quiet);
    for (const [more, says, dot] of [[{ status: "crashed" }, "crashed", "bad"], [{ status: "stopped" }, "stopped", "off"], [{ status: "paused" }, "paused", "off"], [{ startup_phase: "starting" }, "starting", "busy"], [{ status: "stopped", startup_phase: "queued" }, "queued", "off"]] as const) {
      expect(await now(more)).toEqual(["sub-topic-chip", "chat-cli", "status", says]); expect($(pg, ".panel-sub .status .dot").className).toBe(`dot ${dot}`);
    }
    // Its tooltip has what gives way to it where the row is too narrow.
    await now({ status: "crashed", cli_adapter: "acp" }); expect($(pg, ".chat-exception").getAttribute("title")).toBe("crashed · ACP");
    expect(await now({})).toEqual(quiet);
  });
  it("the header's row gives up its parts in a fixed order until the rest is whole", () => {
    /** The row as a browser lays it out: only the model (and in it nothing else) shrinks; what `at` hides takes no room. */
    const row = (room: number, w: { cli: number; model?: number; short?: number; note?: number; rest: number; names?: [number, number, number] }, mark = true) => {
      const at: Record<string, string | undefined> = {}, on = (o: object) => Object.assign(o, { setAttribute: (k: string, v: string) => { at[k] = v; }, removeAttribute: (k: string) => { delete at[k]; } });   // not a copy: the widths are getters
      const text = () => (at["data-fit"] === "none" ? 0 : at["data-fit"] === "short" ? w.short! : w.model ?? 0), cli = () => (at["data-cli"] ? 20 : w.cli), others = () => w.rest + (at["data-note"] ? 0 : w.note ?? 0) - (w.names ? { short: w.names[0], off: w.names[1], least: w.names[2] }[at["data-names"]!] ?? 0 : 0), left = () => Math.max(0, room - others() - cli());
      const model = w.model === undefined ? null : { getAttribute: () => (w.short === undefined ? null : "x"), get scrollWidth() { return text(); }, get clientWidth() { return Math.min(text(), left()); } };
      const strip = on({ querySelector: (q: string) => (q === ".cli-product-mark" ? (mark ? {} : null) : model), get scrollWidth() { return cli() + Math.min(text(), left()); }, get clientWidth() { return Math.min(cli() + Math.min(text(), left()), Math.max(0, room - others())); } });
      return { at, strip, el: on({ querySelector: (q: string) => (w.note && q.includes(".sub-topic-kept") ? {} : null), clientWidth: room, get scrollWidth() { return others() + cli(); } }) };
    };
    const says = (room: number, w: Parameters<typeof row>[1], mark = true) => { const r = row(room, w, mark), how = chat.fitHeaderRow(r.el, r.strip); return [how, r.at["data-note"] ?? "", r.at["data-names"] ?? ""].join(" ").trim(); };
    const named = { cli: 90, model: 190, short: 50, rest: 150 }, kept = { ...named, note: 250 }, id = { cli: 90, model: 300, rest: 150 };
    expect([430, 429, 290, 289, 240, 239, 170, 169].map((n) => says(n, named))).toEqual(["full", "short", "short", "none", "none", "logo", "logo", "logo  least"]);
    // The names end in "…" while that is enough; then the button is its icon; last, so is the way to the parent.
    const child = { ...named, names: [40, 100, 150] as [number, number, number] }; expect([170, 169, 130, 129, 70, 69].map((n) => says(n, child))).toEqual(["logo", "logo  short", "logo  short", "logo  off", "logo  off", "logo  least"]);
    // The note goes first, and alone where that is enough: it is a sentence, the model a name.
    expect([680, 679, 430, 429, 240, 239].map((n) => says(n, kept))).toEqual(["full", "full off", "full off", "short off", "none off", "logo off"]);
    // An ID without a short name shows its end, while that is at least 64 px.
    expect([540, 539, 304, 303, 239].map((n) => says(n, id))).toEqual(["full", "tail", "tail", "none", "logo"]);
    // No model known, or no logo for this CLI: its name stays.
    expect([says(240, { cli: 90, rest: 150 }), says(239, { cli: 90, rest: 150 }), says(239, { ...named, names: [40, 100, 150] }, false)]).toEqual(["full", "logo", "none  short"]);
  });
  it("M-5498: an exception without room gets some of a long name's, then what only describes the agent goes, and only then is it its dot", () => {
    const at: Record<string, string> = {}, el = (o: object) => Object.assign(o, { setAttribute: (k: string, v: string) => { at[k] = v; }, removeAttribute: (k: string) => { delete at[k]; } });
    const says = (missing: number, exception = true) => { const row = el({ clientWidth: 500, get scrollWidth() { return 500 + Math.max(0, missing - ({ tight: 18, alone: 106, dot: 162 }[at["data-state"]!] ?? 0)); }, querySelector: (q: string) => (exception && q === ".chat-exception" ? {} : null) });
      chat.fitHeaderRow(row, el({ clientWidth: 20, scrollWidth: 20, querySelector: (q: string) => (q === ".cli-product-mark" ? {} : null) })); return at["data-state"]; };
    expect([says(0), says(8), says(18), says(19), says(106), says(107), says(8, false)]).toEqual([undefined, "tight", "tight", "alone", "alone", "dot", undefined]);
  });
  it("an ID is cut at its start, so its telling end stays, on the button and on the text without one (Prism, #5900)", async () => {
    const css = readFileSync(join(process.cwd(), "src/ui/shared/model-picker.css"), "utf8"), rtl = css.split("\n").filter((l) => l.includes("direction: rtl"));
    expect(rtl).toEqual([".p-chat > .panel-head:not(.ws-pane-head) .panel-title .chat-cli > .chat-cli-model { direction: rtl; }"]);
    const id = "openrouter/example/some-long-model-name-2026-preview", both = [{}, { capabilities: { chat: true, commands: false } }], seen: unknown[] = [];
    for (const more of both) { const { pg } = await app(1000, { model: id, ...more }), m = $(pg, ".chat-cli > .chat-cli-model"); seen.push([m.tagName.toLowerCase(), m.querySelector("bdi").textContent, String(m.getAttribute("title")).includes(id), m.getAttribute("data-short")]); }
    expect(seen).toEqual([["button", id, true, null], ["span", id, true, null]]);
    // The text without buttons is one image to a screen reader, named in full whatever of it is drawn (Prism, #5910).
    const { pg } = await app(1000, { model: "claude-opus-5-5", capabilities: { chat: true, commands: false } }), strip = $(pg, ".chat-cli");
    expect([strip.getAttribute("role"), strip.getAttribute("aria-label"), strip.getAttribute("title")]).toEqual(["img", expect.stringMatching(/^Claude Code · .*claude-opus-5-5/), null]);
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
