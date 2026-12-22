/**
 * #5694: iPhone subscription usage sheet scrolls the page behind it; top heading clipped.
 * - Phone-scoped CSS keeps .dlg.u-dlg below safe-area-inset-top + header, tracks visible viewport (dvh / visualViewport),
 *   and makes .dlg-body the sole scroll container with overscroll containment.
 * - bindUsageSheetPhone locks document scroll on phone viewports, tracks visualViewport resize (iOS toolbar collapse),
 *   prevents touch/wheel scroll chaining from header, backdrop, or .dlg-body scroll boundaries, and leaves desktop untouched.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, settle, type AppPage } from "./helpers/app-harness.js";

const LOADING_CSS = readFileSync(new URL("../src/ui/shared/loading.css", import.meta.url), "utf8");
const PHONE_MEDIA = "@media (max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)";

let usage: any, htm: any, pg: AppPage | null = null;
beforeAll(async () => {
  const p0 = page({ storage: { agend_tour_done: "1" } });
  p0.document.documentElement.setAttribute("data-prefs", JSON.stringify({ rev: 1, values: {} }));
  usage = await import("/assets/usage-dialog.js");
  htm = await import("/assets/app-html.js");
  p0.restore();
});
afterEach(async () => {
  if (pg) { await pg.unmount(); pg.restore(); pg = null; }
});

function makeEventTarget() {
  const listeners = new Map<string, Set<(...args: any[]) => void>>();
  return {
    addEventListener(type: string, fn: (...args: any[]) => void) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(fn);
    },
    removeEventListener(type: string, fn: (...args: any[]) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type: string, ev: any = {}) {
      for (const fn of [...(listeners.get(type) ?? [])]) fn(ev);
    },
  };
}

function makeFakeSheet({ phone = true, vvHeight = 760, headBottom = 52, scrollHeight = 1200, clientHeight = 600, scrollTop = 0 } = {}) {
  const rootClasses = new Set<string>();
  const dlgProps = new Map<string, string>();
  const dlgBus = makeEventTarget();
  const mqBus = makeEventTarget();
  const winBus = makeEventTarget();
  const vvBus = makeEventTarget();

  const headEl = { id: "dlg-head", closest: () => null };
  const cardEl = { id: "card", closest: () => null };
  const bodyEl: any = {
    id: "dlg-body",
    scrollHeight,
    clientHeight,
    scrollTop,
    contains: (node: any) => node === bodyEl || node === cardEl,
    closest: () => null,
  };
  const panelHead = { getBoundingClientRect: () => ({ top: 0, bottom: headBottom, height: headBottom }) };
  const doc: any = {
    documentElement: {
      classList: {
        add: (c: string) => rootClasses.add(c),
        remove: (c: string) => rootClasses.delete(c),
        contains: (c: string) => rootClasses.has(c),
      },
    },
    querySelector: (sel: string) => (sel === ".panel-head" ? panelHead : null),
  };
  const dlg: any = {
    ownerDocument: doc,
    style: {
      setProperty: (k: string, v: string) => dlgProps.set(k, v),
      removeProperty: (k: string) => dlgProps.delete(k),
    },
    querySelector: (sel: string) => (sel === ".dlg-body" ? bodyEl : null),
    addEventListener: dlgBus.addEventListener,
    removeEventListener: dlgBus.removeEventListener,
  };
  const mq: any = { matches: phone, addEventListener: mqBus.addEventListener, removeEventListener: mqBus.removeEventListener };
  const vv: any = { height: vvHeight, scale: 1, addEventListener: vvBus.addEventListener, removeEventListener: vvBus.removeEventListener };
  const win: any = {
    matchMedia: () => mq,
    visualViewport: vv,
    addEventListener: winBus.addEventListener,
    removeEventListener: winBus.removeEventListener,
  };
  return { dlg, dlgBus, bodyEl, headEl, cardEl, rootClasses, dlgProps, mq, mqBus, vv, vvBus, win };
}

describe("#5694: iPhone subscription usage sheet scroll isolation and header clearance", () => {
  it("scopes sheet containment and viewport sizing under the shared phone media query in loading.css", () => {
    const idx = LOADING_CSS.indexOf("/* #5694:");
    expect(idx).toBeGreaterThan(-1);
    const block = LOADING_CSS.slice(idx);
    expect(block).toContain(PHONE_MEDIA);
    expect(block).toContain("html.u-sheet-open");
    expect(block).toMatch(/\.dlg\.u-dlg,\s*\.p-settings \.dlg\.u-dlg\s*\{[\s\S]*env\(safe-area-inset-top,\s*0px\)[\s\S]*var\(--header-h,\s*52px\)[\s\S]*100dvh[\s\S]*margin:\s*auto 0 0;[\s\S]*height:\s*auto;[\s\S]*border-radius:\s*var\(--r-lg\) var\(--r-lg\) 0 0;[\s\S]*overflow:\s*hidden;[\s\S]*overscroll-behavior:\s*contain;/);
    expect(block).toMatch(/\.dlg\.u-dlg::backdrop\s*\{[\s\S]*overscroll-behavior:\s*contain;[\s\S]*touch-action:\s*pinch-zoom;/);
    expect(block).toMatch(/\.dlg\.u-dlg \.dlg-box,\s*\.p-settings \.dlg\.u-dlg \.dlg-box\s*\{[\s\S]*height:\s*auto;[\s\S]*min-height:\s*0;[\s\S]*overflow:\s*hidden;/);
    expect(block).toMatch(/\.dlg\.u-dlg \.dlg-head\s*\{[\s\S]*flex:\s*0 0 auto;[\s\S]*touch-action:\s*pinch-zoom;/);
    expect(block).toMatch(/\.dlg\.u-dlg \.dlg-body\s*\{[\s\S]*flex:\s*1 1 auto;[\s\S]*min-height:\s*0;[\s\S]*overflow-y:\s*auto;[\s\S]*overscroll-behavior:\s*contain;[\s\S]*-webkit-overflow-scrolling:\s*touch;[\s\S]*touch-action:\s*pan-y pinch-zoom;/);
  });

  it("locks document scroll, tracks visualViewport changes, and cleans up on phone viewports", () => {
    const f = makeFakeSheet({ phone: true, vvHeight: 740, headBottom: 103 });
    const stop = usage.bindUsageSheetPhone(f.dlg, f.win);

    expect(f.rootClasses.has("u-sheet-open")).toBe(true);
    expect(f.dlgProps.get("--u-sheet-vh")).toBe("740px");
    expect(f.dlgProps.get("--u-sheet-top")).toBe("111px");

    // iOS toolbar collapses -> visualViewport grows to 844 px.
    f.vv.height = 844;
    f.vvBus.dispatch("resize");
    expect(f.dlgProps.get("--u-sheet-vh")).toBe("844px");

    stop();
    expect(f.rootClasses.has("u-sheet-open")).toBe(false);
    expect(f.dlgProps.has("--u-sheet-vh")).toBe(false);
    expect(f.dlgProps.has("--u-sheet-top")).toBe(false);
  });

  it("blocks touch and wheel scroll chaining on header, backdrop, and .dlg-body boundaries while allowing inner scrolling", () => {
    const f = makeFakeSheet({ phone: true, scrollHeight: 1200, clientHeight: 600, scrollTop: 0 });
    const stop = usage.bindUsageSheetPhone(f.dlg, f.win);

    const touch = (target: any, yStart: number, yMove: number) => {
      let prevented = false;
      f.dlgBus.dispatch("touchstart", { target, touches: [{ clientX: 100, clientY: yStart }] });
      f.dlgBus.dispatch("touchmove", {
        target,
        cancelable: true,
        touches: [{ clientX: 100, clientY: yMove }],
        preventDefault: () => { prevented = true; },
      });
      f.dlgBus.dispatch("touchend", {});
      return prevented;
    };

    const wheel = (target: any, deltaY: number, ctrlKey = false) => {
      let prevented = false;
      f.dlgBus.dispatch("wheel", {
        target,
        cancelable: true,
        deltaY,
        ctrlKey,
        preventDefault: () => { prevented = true; },
      });
      return prevented;
    };

    // Dragging on header or backdrop is always prevented so the page behind cannot move.
    expect(touch(f.headEl, 200, 260)).toBe(true);
    expect(touch(f.dlg, 50, 120)).toBe(true);
    expect(wheel(f.headEl, 40)).toBe(true);
    expect(wheel(f.dlg, 40)).toBe(true);

    // At scrollTop = 0: pulling down (dy > 0) is blocked; pulling up (dy < 0) scrolls .dlg-body.
    expect(touch(f.cardEl, 300, 340)).toBe(true);
    expect(wheel(f.cardEl, -40)).toBe(true);
    expect(touch(f.cardEl, 300, 240)).toBe(false);
    expect(wheel(f.cardEl, 40)).toBe(false);

    // Mid-list: both directions scroll .dlg-body freely.
    f.bodyEl.scrollTop = 250;
    expect(touch(f.cardEl, 300, 340)).toBe(false);
    expect(touch(f.cardEl, 300, 240)).toBe(false);
    expect(wheel(f.cardEl, -40)).toBe(false);
    expect(wheel(f.cardEl, 40)).toBe(false);

    // At bottom (scrollTop = 600): pulling up (dy < 0) is blocked; pulling down (dy > 0) scrolls back up.
    f.bodyEl.scrollTop = 600;
    expect(touch(f.cardEl, 300, 240)).toBe(true);
    expect(wheel(f.cardEl, 40)).toBe(true);
    expect(touch(f.cardEl, 300, 340)).toBe(false);
    expect(wheel(f.cardEl, -40)).toBe(false);

    // Ctrl+wheel zoom is never blocked (header, backdrop, or .dlg-body boundaries).
    expect(wheel(f.headEl, 40, true)).toBe(false);
    expect(wheel(f.dlg, -40, true)).toBe(false);
    expect(wheel(f.cardEl, 40, true)).toBe(false);

    stop();
  });

  it("leaves desktop viewports untouched", () => {
    const f = makeFakeSheet({ phone: false, scrollHeight: 1200, clientHeight: 600, scrollTop: 0 });
    const stop = usage.bindUsageSheetPhone(f.dlg, f.win);

    expect(f.rootClasses.has("u-sheet-open")).toBe(false);
    expect(f.dlgProps.has("--u-sheet-vh")).toBe(false);
    expect(f.dlgProps.has("--u-sheet-top")).toBe(false);

    let prevented = false;
    f.dlgBus.dispatch("wheel", { target: f.headEl, cancelable: true, deltaY: 40, preventDefault: () => { prevented = true; } });
    expect(prevented).toBe(false);

    stop();
  });

  it("UsageDialog mounts cleanly without throwing when matchMedia is absent", async () => {
    pg = page({ storage: { agend_tour_done: "1" } });
    (globalThis as any).fetch = async () => ({
      ok: true, status: 200, headers: { get: () => null },
      json: async () => ({ fetchedAt: new Date().toISOString(), providers: [] }),
    });
    await pg.mount(htm.html`<${usage.UsageDialog} owner="test-5694" onClose=${() => {}} />`);
    await settle(10);
    const dlg = pg.root.querySelector("dialog.u-dlg");
    expect(dlg).toBeTruthy();
  });
});
