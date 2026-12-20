/**
 * M-4870 (user, iPhone, 2.5.0-alpha.9): focusing the mobile drawer's agent filter made the filter row float above
 * a safe-area-inset-bottom gap where list rows bled underneath sticky .v-filter (when <= 500 px) and kept .side-foot
 * + safe-area padding under .v-filter (when > 500 px), while flex: none let .v-filter float mid-screen on short
 * filtered lists. With .kb-open, the drawer drops safe-area bottom padding and hides .side-foot (like .tabs /
 * .composer-row on chat), and under max-height: 500px safe-area padding moves off the scroll container onto
 * .side-foot while #instanceList uses flex: 1 0 auto so .v-filter docks flush above the keyboard in every state.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const css = readFileSync(join(process.cwd(), "src", "ui", "shared", "app.css"), "utf8");
const phoneBlock = css.slice(css.indexOf("M-4804"));
const rule = (sel: string, from = phoneBlock) => new RegExp(`(^|\\n)\\s*${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`).exec(from)?.[2] ?? "";

const mounted: AppPage[] = [];
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } });

function fakeViewport(width: number, height: number) {
  const subs = new Map<string, Set<() => void>>();
  const on = (n: string) => { if (!subs.has(n)) subs.set(n, new Set()); return subs.get(n)!; };
  return {
    width, height, offsetTop: 0, scale: 1,
    addEventListener(n: string, fn: () => void) { on(n).add(fn); },
    removeEventListener(n: string, fn: () => void) { on(n).delete(fn); },
    emit(n: string) { for (const fn of [...on(n)]) fn(); },
  };
}

describe("M-4870: iOS mobile drawer filter docks flush above the keyboard", () => {
  it("kb-open drops safe-area padding and hides .side-foot so .v-filter docks flush above the keyboard", () => {
    expect(rule(".kb-open .sidebar.fleet-side")).toContain("bottom: auto;");
    expect(rule(".kb-open .sidebar.fleet-side")).toContain("height: var(--view-h, 100dvh);");
    expect(rule(".kb-open .sidebar.fleet-side")).toContain("padding-bottom: 0;");
    expect(rule(".kb-open .sidebar.fleet-side .side-foot")).toContain("display: none;");
  });

  it("short-view (<= 500 px) drops scroll-container safe-area padding so sticky .v-filter never lets rows bleed below it, and keeps it bottom-docked via flex: 1 0 auto", () => {
    const shortBlocks = [...phoneBlock.matchAll(/@media \(max-height: 500px\) \{([\s\S]*?)\n  \}/g)].map((m) => m[1]!);
    const short = shortBlocks.join("\n");
    expect(short).toContain(".sidebar.fleet-side { padding-bottom: 0; }");
    expect(short).toContain(".sidebar.fleet-side #instanceList { flex: 1 0 auto; overflow: visible; }");
    expect(short).toContain(".sidebar.fleet-side .v-filter { position: sticky; bottom: 0; z-index: 2; background: var(--bg-sidebar); }");
    expect(short).toContain(".sidebar.fleet-side .side-foot { padding-bottom: max(var(--s-2), env(safe-area-inset-bottom)); }");
    expect(short).toContain(".sidebar.fleet-side:not(.drawer-narrow) .side-foot { padding-bottom: max(var(--s-3), env(safe-area-inset-bottom)); }");
  });

  it("focusing the drawer filter input on an iPhone viewport sets kb-open and --view-h from visualViewport and undoes pan", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/chat/agent-1", storage: { agend_tour_done: "1" }, matchNarrow: true });
    mounted.push(pg);
    (globalThis as any).matchMedia = (q: string) => ({
      matches: /max-width:\s*899px/.test(q) || /pointer:\s*coarse/.test(q) || /display-mode:\s*standalone/.test(q),
      addEventListener() {}, removeEventListener() {},
    });
    (globalThis as any).navigator.userAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";
    const vv = fakeViewport(440, 894);
    pg.window.visualViewport = vv;
    pg.window.innerHeight = 894;
    const scrolls: number[][] = [];
    pg.window.scrollTo = (x: number, y: number) => { scrolls.push([x, y]); if (vv.offsetTop) { vv.offsetTop = 0; vv.emit("scroll"); } };
    (globalThis as any).fetch = async () => ({ ok: false, status: 404, json: async () => ({}) });

    const { startRouter } = await import("/assets/app-nav.js");
    const { applyStatus } = await import("/assets/app-store.js");
    const { Shell, shellStore } = await import("/assets/app-shell.js");
    shellStore.set({ keyboard: false, drawer: true });
    startRouter(pg.window);
    applyStatus({
      instances: Array.from({ length: 12 }, (_, i) => ({
        name: `agent-${i + 1}`,
        status: "running",
        backend: i % 2 === 0 ? "claude-code" : "codex",
      })),
    });
    const Stub = { Component: () => h("div", { class: "stub-chat" }) };
    await pg.mount(h(Shell, { panels: new Map([["chat", Stub], ["view", Stub], ["fleet", Stub], ["settings", Stub], ["needs", Stub]]), onNewInstance() {} }));
    await settle(5);

    const shellEl = pg.root.querySelector(".shell") as any;
    const filterInput = pg.root.querySelector(".sidebar.fleet-side .v-filter-box input") as any;
    expect(filterInput).toBeTruthy();
    expect(shellEl.classList.contains("kb-open")).toBe(false);

    // Focus filter input and shrink visualViewport to 478 px (iPhone keyboard + accessory bar) with Safari pan.
    filterInput.focus();
    fire(filterInput, "focusin");
    vv.height = 478;
    vv.offsetTop = 220;
    vv.emit("resize");
    await settle(3);

    expect(shellEl.classList.contains("kb-open")).toBe(true);
    expect(shellEl.style["--view-h"]).toBe("478px");
    expect(shellEl.style.height).toBe("478px");
    expect(scrolls.length).toBeGreaterThanOrEqual(1);
    expect(vv.offsetTop).toBe(0);

    // Blur filter input -> keyboard closes cleanly.
    filterInput.blur();
    fire(filterInput, "focusout");
    vv.height = 894;
    vv.emit("resize");
    await settle(3);
    expect(shellEl.classList.contains("kb-open")).toBe(false);
  });
});
