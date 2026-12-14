/**
 * The Test Room's three views (src/ui/fleet-test-room.js, test-room.css): normal, focus (the scene fills the panel;
 * the scene list, settings, intro and the Fleet bars are hidden) and full (the browser's full screen, the scene alone).
 * - viewClass / fullScreenAvailable: the root's class for a view; full screen offered only where it can be asked for.
 * - on the page: switching views changes classes only, so the stage's frame is the same element in the same place
 *   (a moved frame would load again); full screen is asked for on the page's root, and Esc (the browser ending it)
 *   brings back the view the person left.
 * - full screen follows the browser: a refused exit keeps the full view, a request overtaken by a later choice is
 *   undone when it completes, and Esc still brings back the view the person left.
 * - fitStage measures onto the stage, the element whose Focus height reads it.
 * - the stylesheet hides what each view hides and sizes the running stage; the stage's bar wraps rather than pushing
 *   its controls off a narrow screen; the strings exist in both languages.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
// @ts-expect-error — a JS module of the app, with no types
import * as R from "../src/ui/fleet-test-room.js";

const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("viewClass and fullScreenAvailable", () => {
  it("names the view on the page's root; an unknown view is normal; a scene drawing its own dialogue drops the panel only outside normal", () => {
    expect(R.VIEWS).toEqual(["normal", "focus", "full"]);
    expect(R.viewClass("normal", false)).toBe("tr-page tr-view-normal");
    expect(R.viewClass("focus", false)).toBe("tr-page tr-view-focus");
    expect(R.viewClass("full", true)).toBe("tr-page tr-view-full tr-talk-docked");
    expect(R.viewClass("normal", true)).toBe("tr-page tr-view-normal");
    expect(R.viewClass("huge", false)).toBe("tr-page tr-view-normal");
  });
  it("offers full screen only when the document allows it and an element can ask", () => {
    expect(R.fullScreenAvailable({ fullscreenEnabled: true, documentElement: { requestFullscreen() {} } })).toBe(true);
    expect(R.fullScreenAvailable({ fullscreenEnabled: false, documentElement: { requestFullscreen() {} } })).toBe(false);
    expect(R.fullScreenAvailable({ fullscreenEnabled: true, documentElement: {} })).toBe(false);
    expect(R.fullScreenAvailable(undefined)).toBe(false);
  });
});

describe("fitStage measures onto the stage", () => {
  it("sets --tr-fit on the .tr-stage around the holder, where the Focus height and the frame inside both read it", () => {
    const stageProps = new Map<string, string>(), holderProps = new Map<string, string>();
    const scroller: any = { clientHeight: 612, parentElement: null };
    const stage: any = { parentElement: scroller, style: { setProperty: (k: string, v: string) => stageProps.set(k, v), removeProperty: (k: string) => stageProps.delete(k) } };
    const holder: any = { parentElement: stage, closest: (sel: string) => (sel === ".tr-stage" ? stage : null),
      style: { setProperty: (k: string, v: string) => holderProps.set(k, v), removeProperty: (k: string) => holderProps.delete(k) } };
    const win: any = { getComputedStyle: (el: unknown) => ({ overflowY: el === scroller ? "auto" : "visible" }), matchMedia: () => ({ matches: false }) };
    const undo = R.fitStage(holder, win);
    expect(stageProps.get("--tr-fit")).toBe("612px");
    expect(holderProps.size).toBe(0);
    undo();
    expect(stageProps.has("--tr-fit")).toBe(false);
  });
});

describe("on the page: switching views keeps the stage's frame", () => {
  let p: AppPage;
  const realFetch = globalThis.fetch;
  beforeAll(() => { p = page({ url: "http://127.0.0.1:19280/ui/fleet/org" }); });
  afterAll(async () => { await p.unmount(); p.restore(); (globalThis as any).fetch = realFetch; });

  it("normal → focus → full → Esc → normal: only the root's class changes; the frame stays the same element", async () => {
    const answers: Record<string, unknown> = {
      "/ui/scenes": { scenes: [{ id: "a1b2c3d4e5f6", name: "Demo room", bytes: 10, sha256: "f".repeat(64), updatedAt: 1, actions: false, packSet: null,
        manifest: { actions: [], state: [], interactions: [] }, persists: true }],
        limits: {}, packSets: [], agents: [{ name: "atlas", display_name: "Atlas" }], preview: { origin: "https://p.example", bootId: "b".repeat(32) } },
      "/ui/office-skins": { packs: [] }, "/ui/office-pack-sets": { sets: [] },
    };
    (globalThis as any).fetch = async (url: string) => ({ ok: true, status: 200, json: async () => answers[url] ?? {} });
    // Full screen as a browser offers it: the root asks, the document reports it and says when it ends.
    const doc: any = p.document;
    doc.fullscreenEnabled = true;
    doc.fullscreenElement = null;
    const asked: unknown[] = [];
    const proto = Object.getPrototypeOf(doc.documentElement);
    proto.requestFullscreen = async function (this: unknown) { asked.push(this); doc.fullscreenElement = this; fire(doc, "fullscreenchange"); };
    doc.exitFullscreen = async () => { doc.fullscreenElement = null; fire(doc, "fullscreenchange"); };
    try {
      const app = { ready: true, instances: [{ name: "atlas", state: "idle" }], needs: [], awaiting: {} };
      await p.mount(h(R.TestRoomView, { org: { instances: { atlas: {} } }, app }));
      await settle(30);
      fire(p.root.querySelector(".tr-scene"), "click");
      await settle(30);
      const root = p.root.querySelector(".tr-page") as any;
      const holder = p.root.querySelector(".tr-stage .tr-frame") as any;
      const frame = doc.createElement("iframe");
      holder.appendChild(frame);   // where a run mounts the scene's frame
      const views = () => [...p.root.querySelectorAll(".tr-views button")].map((b: any) => [b.textContent, b.getAttribute("aria-pressed")]);
      expect(views()).toEqual([["Normal", "true"], ["Focus", "false"], ["Full screen", "false"]]);
      expect(root.className).toBe("tr-page tr-view-normal");

      const click = async (label: string) => {
        fire([...p.root.querySelectorAll(".tr-views button")].find((b: any) => b.textContent === label) as any, "click");
        await settle(20);
      };
      await click("Focus");
      expect(p.root.querySelector(".tr-page")).toBe(root);
      expect(root.className).toBe("tr-page tr-view-focus");
      expect(p.root.querySelector(".tr-stage .tr-frame")).toBe(holder);
      expect(frame.parentNode).toBe(holder);
      // Settings stay on the page (hidden by the stylesheet), so nothing is lost when the person comes back.
      expect(p.root.querySelector(".tr-scenes")).not.toBeNull();

      await click("Full screen");
      expect(asked).toEqual([root]);
      expect(root.className).toBe("tr-page tr-view-full");
      expect(frame.parentNode).toBe(holder);

      // Esc: the browser ends full screen; the page goes back to the view the person left (focus).
      doc.fullscreenElement = null;
      fire(doc, "fullscreenchange");
      await settle(20);
      expect(root.className).toBe("tr-page tr-view-focus");

      await click("Full screen");
      await click("Normal");          // the button leaves full screen too
      expect(doc.fullscreenElement).toBeNull();
      expect(root.className).toBe("tr-page tr-view-normal");
      expect(p.root.querySelector(".tr-stage .tr-frame")).toBe(holder);
      expect(frame.parentNode).toBe(holder);
      expect(p.root.textContent).not.toContain("undefined");
    } finally {
      delete proto.requestFullscreen;
    }
  });

  it("follows the browser's full screen: a refused exit stays full, an overtaken request is undone, Esc goes back", async () => {
    const doc: any = p.document;
    doc.fullscreenEnabled = true;
    doc.fullscreenElement = null;
    const proto = Object.getPrototypeOf(doc.documentElement);
    let pending: (() => void) | null = null, refuseExit = false, exits = 0;
    proto.requestFullscreen = function (this: unknown) {
      return new Promise<void>((resolve) => { pending = () => { doc.fullscreenElement = this; fire(doc, "fullscreenchange"); resolve(); }; });
    };
    doc.exitFullscreen = async () => {
      exits++;
      if (refuseExit) throw new TypeError("not allowed");
      doc.fullscreenElement = null; fire(doc, "fullscreenchange");
    };
    try {
      await p.unmount();
      const app = { ready: true, instances: [{ name: "atlas", state: "idle" }], needs: [], awaiting: {} };
      await p.mount(h(R.TestRoomView, { org: { instances: { atlas: {} } }, app }));
      await settle(30);
      fire(p.root.querySelector(".tr-scene"), "click");
      await settle(30);
      const root = p.root.querySelector(".tr-page") as any;
      const click = async (label: string) => {
        fire([...p.root.querySelectorAll(".tr-views button")].find((b: any) => b.textContent === label) as any, "click");
        await settle(20);
      };
      const pressed = () => [...p.root.querySelectorAll(".tr-views button")].filter((b: any) => b.getAttribute("aria-pressed") === "true").map((b: any) => b.textContent);

      // A request still waiting when Focus is chosen: Focus stands; when the request completes, full screen is left again.
      await click("Full screen");
      expect(root.className).toBe("tr-page tr-view-normal");
      await click("Focus");
      expect(root.className).toBe("tr-page tr-view-focus");
      pending!(); pending = null;
      await settle(30);
      expect(doc.fullscreenElement).toBeNull();
      expect(exits).toBe(1);
      expect(root.className).toBe("tr-page tr-view-focus");
      expect(pressed()).toEqual(["Focus"]);

      // Full screen, then Normal with the browser refusing to leave: the page is still full screen, so the view stays full.
      await click("Full screen");
      pending!(); pending = null;
      await settle(30);
      expect(root.className).toBe("tr-page tr-view-full");
      refuseExit = true;
      await click("Normal");
      expect(doc.fullscreenElement).toBe(root);
      expect(root.className).toBe("tr-page tr-view-full");
      expect(pressed()).toEqual(["Full screen"]);

      // Esc (the browser ends it): back to the view the person asked for last (Normal).
      refuseExit = false;
      doc.fullscreenElement = null;
      fire(doc, "fullscreenchange");
      await settle(20);
      expect(root.className).toBe("tr-page tr-view-normal");
      expect(pressed()).toEqual(["Normal"]);
    } finally {
      delete proto.requestFullscreen;
    }
  });

  it("the latest choice wins while full screen is still being entered or left", async () => {
    const doc: any = p.document;
    doc.fullscreenEnabled = true;
    doc.fullscreenElement = null;
    const proto = Object.getPrototypeOf(doc.documentElement);
    // Both directions held until the test lets them settle, as a browser's animation does.
    let entering: (() => void) | null = null, leaving: (() => void) | null = null, refuseEntry = false;
    const asked: unknown[] = [];
    let exits = 0;
    proto.requestFullscreen = function (this: unknown) {
      asked.push(this);
      if (refuseEntry) return Promise.reject(new TypeError("not allowed"));
      return new Promise<void>((resolve) => { entering = () => { doc.fullscreenElement = this; fire(doc, "fullscreenchange"); resolve(); }; });
    };
    doc.exitFullscreen = () => {
      exits++;
      return new Promise<void>((resolve) => { leaving = () => { doc.fullscreenElement = null; fire(doc, "fullscreenchange"); resolve(); }; });
    };
    const done = async (step: () => void) => { step(); await settle(30); };
    try {
      await p.unmount();
      const app = { ready: true, instances: [{ name: "atlas", state: "idle" }], needs: [], awaiting: {} };
      await p.mount(h(R.TestRoomView, { org: { instances: { atlas: {} } }, app }));
      await settle(30);
      fire(p.root.querySelector(".tr-scene"), "click");
      await settle(30);
      const root = p.root.querySelector(".tr-page") as any;
      const click = async (label: string) => {
        fire([...p.root.querySelectorAll(".tr-views button")].find((b: any) => b.textContent === label) as any, "click");
        await settle(20);
      };

      // Repeated Full screen during a pending entry: one request, never undone, and the view ends full.
      await click("Full screen");
      await click("Full screen");
      expect(asked.length).toBe(1);
      await done(() => entering!());
      expect(exits).toBe(0);
      expect(doc.fullscreenElement).toBe(root);
      expect(root.className).toBe("tr-page tr-view-full");

      // Full screen → Normal → Full screen before the exit settles: when it settles, full screen is asked for again.
      await click("Normal");
      expect(exits).toBe(1);
      expect(root.className).toBe("tr-page tr-view-full");   // still full until the browser has left it
      await click("Full screen");
      expect(asked.length).toBe(1);                          // nothing asked while the page is still full screen
      await done(() => leaving!());
      expect(asked.length).toBe(2);
      await done(() => entering!());
      expect(doc.fullscreenElement).toBe(root);
      expect(root.className).toBe("tr-page tr-view-full");

      // Pending entry, then Focus, then Full screen again: the request stands (no exit) and the view ends full.
      await click("Normal");
      await done(() => leaving!());
      expect(root.className).toBe("tr-page tr-view-normal");
      const exitsBefore = exits;
      await click("Full screen");
      await click("Focus");
      expect(root.className).toBe("tr-page tr-view-focus");
      await click("Full screen");
      await done(() => entering!());
      expect(exits).toBe(exitsBefore);
      expect(root.className).toBe("tr-page tr-view-full");

      // Full screen → Focus → Full screen during the exit, and the browser refuses the new request (no activation
      // left): the view stays where the exit left it, Focus.
      await click("Focus");
      await click("Full screen");
      refuseEntry = true;
      await done(() => leaving!());
      expect(doc.fullscreenElement).toBeNull();
      expect(root.className).toBe("tr-page tr-view-focus");
      refuseEntry = false;
      // A later choice still works.
      await click("Normal");
      expect(root.className).toBe("tr-page tr-view-normal");
    } finally {
      delete proto.requestFullscreen;
    }
  });

  it("without full screen in the browser (a phone that cannot), only Normal and Focus are offered", async () => {
    const doc: any = p.document;
    doc.fullscreenEnabled = false;
    await p.unmount();
    const app = { ready: true, instances: [{ name: "atlas", state: "idle" }], needs: [], awaiting: {} };
    await p.mount(h(R.TestRoomView, { org: { instances: { atlas: {} } }, app }));
    await settle(30);
    fire(p.root.querySelector(".tr-scene"), "click");
    await settle(30);
    expect([...p.root.querySelectorAll(".tr-views button")].map((b: any) => b.textContent)).toEqual(["Normal", "Focus"]);
  });
});

describe("the stylesheet and the strings", () => {
  const css = src("src/ui/shared/test-room.css");
  const js = src("src/ui/fleet-test-room.js");
  it("focus hides the Fleet panel's header and tabs, the canvas's bar, the intro, the scene list and the pack sets; the running stage takes the panel's height", () => {
    expect(css).toContain(".p-fleet:has(.tr-view-focus) > .panel-head");
    expect(css).toContain(".p-fleet:has(.tr-view-focus) > .fleet-tabs-row");
    expect(css).toContain(".oc:has(> .tr-view-focus) > .oc-bar");
    for (const sel of [".tr-view-focus > .tr-hint", ".tr-view-focus .tr-scenes", ".tr-view-focus .tr-sets"]) expect(css).toContain(sel);
    expect(css).toMatch(/\.tr-view-focus \.tr-stage\.is-busy \{[^}]*height: calc\(var\(--tr-fit/);
  });
  it("full sizes the running stage to the screen and keeps a scene's own dialogue panel only when the scene does not draw it", () => {
    expect(css).toMatch(/\.tr-view-full \.tr-stage\.is-busy \{[^}]*height: 100dvh;/);
    // A screen narrower than 16:10 has height to spare: the page's dialogue goes under the stage, which keeps the width.
    const narrow = css.slice(css.indexOf("@media (max-aspect-ratio: 8/5)"));
    expect(narrow).toMatch(/^@media \(max-aspect-ratio: 8\/5\) \{\s*\.tr-view-full \.tr-main \{ grid-template-columns: minmax\(0, 1fr\); \}/);
    // Focus and full: a slim bar, no card padding around the scene.
    expect(css).toContain(".tr-view-focus .tr-stage.is-busy, .tr-view-full .tr-stage.is-busy { gap: 4px; padding: 4px; margin-bottom: 0; }");
    expect(css).toContain(".tr-talk-docked .tr-dialogue");
    expect(css).toContain(".tr-view-full .tr-reset");
  });
  it("keeps face controls usable at the minimum dock width without widening the text", () => {
    expect(css).toContain("--tr-controls: min(100cqw, max(100%, 12rem))");
    expect(css).toContain("--tr-shift: min(0px, var(--tr-face-space) - var(--tr-controls))");
    for (const selector of [".tr-face-tools", ".tr-dock-face .tr-compose"]) {
      const block = css.split(selector + " {")[1]!.split("}")[0];
      expect(block).toContain("left: var(--tr-shift)");
      expect(block).toContain("width: var(--tr-controls)");
    }
  });
  it("the stage's bar, its actions and the view switch may wrap, so Stop and Normal stay on a narrow screen", () => {
    const viewRules = css.slice(css.indexOf("/* The three views"));
    expect(viewRules).not.toMatch(/flex-wrap: nowrap/);
    expect(css).toContain(".tr-views { flex-wrap: wrap; }");
    expect(css).toMatch(/^\.tr-stage-head \{[^}]*flex-wrap: wrap;/m);
    expect(css).toMatch(/^\.tr-actions \{[^}]*flex-wrap: wrap;/m);
  });
  it("the views' names and hints, in English and Traditional Chinese", () => {
    for (const s of ['viewNormal: "Normal"', 'viewFocus: "Focus"', 'viewFull: "Full screen"', 'viewNormal: "一般"', 'viewFocus: "放大"', 'viewFull: "全螢幕"']) expect(js).toContain(s);
    expect(js.match(/viewFocusHint:/g)?.length).toBe(2);
    expect(js.match(/viewFullHint:/g)?.length).toBe(2);
  });
});
