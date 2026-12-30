/**
 * M-3115 PR 3 (phone v2): on a phone, past 70% the context hint is one thin line in the status line's place — the words,
 * 壓縮 / 清空… as text, and ✕ that puts it away for this tab's session — and 最新 is a small round button floating at the
 * thread's bottom right (no count on it: the user, before 2.4.0-beta.3), not a row across the screen. A desk is unchanged.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire, installDom } from "./helpers/mini-dom.js";

const mounted: AppPage[] = [];
const calls: Array<{ path: string; body: any }> = [];
const fakeFetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "{}" });
let chat: any;
beforeAll(async () => {
  // @ts-expect-error — a JS module of the app, with no types
  await import("../src/ui/chat-render.js");
  const dom = installDom({ storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fakeFetch;
  // @ts-expect-error — a JS module of the app, with no types
  chat = await import("../src/ui/panel-chat.js");
  chat.boot({ stream: { on() {} }, boot: null, deps: { fetch: (path: string, init: any = {}) => { calls.push({ path, body: init.body ? JSON.parse(init.body) : null });
    return path === "/ui/command" ? Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }), text: async () => "{}" }) : new Promise(() => {}); } } });
  dom.restore();
});
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } calls.length = 0; });
const PANELS = () => new Map<string, any>([["chat", { load: async () => chat.ChatPanel }],
  ...["view", "fleet", "settings", "needs", "details", "log"].map((k) => [k, { Component: () => h("div", { class: `stub-${k}` }, k) }] as [string, any])]);
async function app({ narrow = true, pct = 74, storage = {} as Record<string, string> } = {}) {
  const pg = page({ url: "http://127.0.0.1:19280/ui/chat/web-dev", storage: { agend_tour_done: "1", ...storage }, matchNarrow: narrow });
  mounted.push(pg);
  (globalThis as any).fetch = fakeFetch;
  const { startRouter } = await import("/assets/app-nav.js");
  const { applyStatus } = await import("/assets/app-store.js");
  const { Shell } = await import("/assets/app-shell.js");
  startRouter(pg.window);
  applyStatus({ instances: [{ name: "web-dev", status: "running", backend: "claude-code", model: "opus", context_pct: pct }] });
  await pg.mount(h(Shell, { panels: PANELS(), onNewInstance() {} }));
  await settle(8);
  return pg;
}
const $ = (pg: AppPage, sel: string) => pg.root.querySelector(`.p-chat ${sel}`) as any;

describe("M-3115 PR 3: the context hint as one line with ✕ (phone)", () => {
  it("≥70% on a phone: the line, its words, 壓縮 / 清空… and ✕; 壓縮 runs /compact", async () => {
    const pg = await app();
    const line = $(pg, ".quick-actions");
    expect([line.className, line.querySelector(".qa-ctx").textContent, [...line.querySelectorAll(".btn")].map((b: any) => b.getAttribute("aria-label") || b.textContent)])
      .toEqual(["quick-actions qa-line", "Context 74% used", ["Compact", "Clear…", "Hide this for now"]]);
    fire([...line.querySelectorAll(".btn")][0], "click"); await settle(4);
    expect(calls.some((c) => c.path === "/ui/command" && c.body?.command === "compact")).toBe(true);
  });

  it("M-5869: the line stays while the agent works, beside the line that says so", async () => {
    const pg = await app(), { applyStatus } = await import("/assets/app-store.js"), words = () => [...$(pg, ".quick-actions").querySelectorAll(".btn")].map((b: any) => [b.getAttribute("aria-label") || b.textContent, !!b.disabled]);
    const idle = words();
    applyStatus({ instances: [{ name: "web-dev", status: "running", backend: "claude-code", model: "opus", context_pct: 74, execution_state: "working" }] }); await settle(5);
    expect($(pg, ".chat-meta")?.className).toContain("busy"); expect($(pg, ".chat-meta-left")?.textContent).toContain("74%");
    expect(words()).toEqual(idle); expect(idle.map(([w]) => w)).toEqual(["Compact", "Clear…", "Hide this for now"]);
  });

  it("✕ puts it away for this tab's session: gone now, and still gone on the next page of this tab", async () => {
    const pg = await app();
    fire($(pg, ".qa-dismiss"), "click"); await settle(4);
    expect([$(pg, ".quick-actions"), (globalThis as any).sessionStorage.getItem("agend_ctx_hint_hidden:web-dev")]).toEqual([null, "1"]);
    expect($(pg, ".chat-meta-model")?.textContent, "the meta line still says it (M-3166: the ring's place)").toContain("74%");
    for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
    const again = await app({ storage: {} });
    (globalThis as any).sessionStorage.setItem("agend_ctx_hint_hidden:web-dev", "1");   // this tab's session (a fresh page's store)
    const { applyStatus } = await import("/assets/app-store.js");
    applyStatus({ instances: [{ name: "web-dev", status: "running", backend: "claude-code", model: "opus", context_pct: 76 }] }); await settle(5);
    expect($(again, ".quick-actions")).toBeNull();
  });

  it("under 70%: no line; a desk: today's row with no ✕ (and ✕ is never a desk's)", async () => {
    expect($(await app({ pct: 69 }), ".quick-actions")).toBeNull();
    for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
    const desk = await app({ narrow: false });
    expect([$(desk, ".quick-actions")?.className, $(desk, ".qa-dismiss")]).toEqual(["quick-actions", null]);
  });

  it("the CSS: the line takes the idle strip's place; 最新 a round button at the right, no badge", () => {
    const css = readFileSync(join(process.cwd(), "src/ui/shared/app.css"), "utf8");
    const bar = readFileSync(join(process.cwd(), "src/ui/shared/chat-work-bar.css"), "utf8");   // fresh-linked: an older app.css still gets it
    expect(bar).toContain(".p-chat .dock:has(.qa-line) .work-bar.idle { display: none; }");
    expect(css).toContain(".jump-count { display: none; }");   // a tab on an older panel-chat.js: its count stays hidden
    expect(bar).toMatch(/\.p-chat \.qa-line \.btn \{ min-height: var\(--tap\); min-width: var\(--tap\); height: var\(--tap\); margin-block: calc\(\(22px - var\(--tap\)\) \/ 2\)/);
    const picker = readFileSync(join(process.cwd(), "src/ui/shared/model-picker.css"), "utf8");
    expect(picker).toMatch(/\.p-chat \.jump-latest \{ left: auto; right: var\(--s-3\); transform: none; width: var\(--tap\); height: var\(--tap\)/);
    expect(picker, "no count badge on a phone (the user, before beta.3)").not.toMatch(/jump-count/);
    expect(picker).not.toMatch(/\.p-chat \.jump-dock \{ position: static/);   // no row of its own across the screen
  });

  it("the CSS: the line's tap areas touch neither the meta line's Stop above nor the quick replies below (M-5885)", () => {
    const read = (f: string) => readFileSync(join(process.cwd(), "src/ui/shared", f), "utf8"), bar = read("chat-work-bar.css"), app = read("app.css"), tokens = read("tokens.css");
    const n = (css: string, re: RegExp) => { const m = re.exec(css); expect(m, String(re)).toBeTruthy(); return Number(m![1]); };
    const tap = n(tokens, /--tap: (\d+)px/), gap = n(tokens, /--s-2: (\d+)px/);
    const pxOrTap = (css: string, re: RegExp) => { const m = re.exec(css); expect(m, String(re)).toBeTruthy(); return m![1] === "var(--tap)" ? tap : Number(m![1]); };
    const meta = pxOrTap(bar, /\n {2}\.chat-meta \{[^}]*height: (var\(--tap\)|\d+)(?:px)?/), stop = pxOrTap(bar, /\.chat-meta-stop \{ min-height: (var\(--tap\)|\d+)(?:px)?/);
    expect(bar).toMatch(/\.p-chat \.quick-actions\.qa-line \{ height: \d+px; margin: var\(--s-1\) 0;/); const height = n(bar, /\.p-chat \.quick-actions\.qa-line \{ height: (\d+)px/), room = n(tokens, /--s-1: (\d+)px/);
    expect(app).toMatch(/\.dock-col \{[^}]*gap: var\(--s-2\)/); expect(app).toMatch(/\.composer-hit \{[^}]*gap: var\(--s-2\)/);
    expect(meta / 2 + gap + room + height / 2, "Stop's half and the line's half").toBeGreaterThanOrEqual(stop / 2 + tap / 2);
    expect(height / 2 + room + n(app, /\.qr-list \{ overflow-x: auto; padding: (\d+)px/), "the line's half, down to the first reply").toBeGreaterThanOrEqual(tap / 2);
  });
});
