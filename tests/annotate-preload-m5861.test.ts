/** M-5861: the first quote of a picture was slower than the rest: its press fetched the editor and then its stylesheet. A viewer that can quote fetches both as it opens. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const editor = vi.hoisted(() => ({ loads: 0 }));
vi.mock("../src/ui/shared/image-annotate.js", async (original) => {
  const { h } = await import("./helpers/app-harness.js");                                // the editor draws on a canvas, which this page has none of
  const real = await original<{ linkAnnotateCss: () => void }>(), mounted = (el: unknown) => { if (el) real.linkAnnotateCss(); };   // as the real one does
  editor.loads++; return { ...real, AnnotateEditor: () => h("div", { class: "fake-editor", ref: mounted }) };
});
let p: AppPage, lb: any;
const links = () => [...p.document.querySelectorAll('link[data-annotate-css="1"]')] as any[], button = () => p.root.querySelector(".lb-annotate") as any;
const open = async (annotate: unknown) => {
  const a = p.document.createElement("a"); a.setAttribute("href", "/ui/file/0123456789abcdef0123456789abcdef");
  lb.openLightbox([a], a, annotate); await settle(6);
};
const can = { targets: [{ key: "self", label: "Quote to agent", quote: () => true }], notice: () => {} };
beforeEach(async () => { p = page({ url: "http://127.0.0.1:19280/ui/chat/atlas" }); lb = await import("/assets/image-lightbox.js" as string); await p.mount(h(lb.LightboxHost, {})); });
afterEach(async () => { lb.closeLightbox(); await p.unmount(); p.restore(); });

/* First: the module, once asked for, stays loaded for the rest of the file. */
it("a page with no picture open, and a viewer that can't quote, fetch none of it", async () => {
  await settle(4); expect([editor.loads, links().length]).toEqual([0, 0]);
  await open(null); expect(p.root.querySelector("dialog.lb")).not.toBeNull(); expect(button()).toBeNull(); expect([editor.loads, links().length]).toEqual([0, 0]);
});
it("a viewer that can quote has the editor and its stylesheet on the way before 「標註」 is pressed, once, and looks no different", async () => {
  await open(can); await vi.waitFor(() => expect(links()).toHaveLength(1));
  expect(links()[0].getAttribute("href")).toContain("/assets/image-annotate.css"); expect(button().disabled).toBeFalsy(); expect(button().getAttribute("aria-busy")).toBeNull();
  lb.closeLightbox(); await settle(4); await open(can); expect(links()).toHaveLength(1);
});
it("the stylesheet there already: the press opens the editor", async () => {
  await open(can); await vi.waitFor(() => expect(links()).toHaveLength(1)); links()[0].sheet = {}; fire(links()[0], "load");
  fire(button(), "click"); await vi.waitFor(() => expect(p.root.querySelector(".lb-annotating .fake-editor")).not.toBeNull());
});
it("a stylesheet that couldn't be fetched ahead is asked for again by the press", async () => {
  await open(can); await vi.waitFor(() => expect(links()).toHaveLength(1)); const gone = links()[0];
  fire(gone, "error"); await vi.waitFor(() => expect(links()).toHaveLength(0));
  fire(button(), "click"); await vi.waitFor(() => expect(links()).toHaveLength(1)); expect(links()[0]).not.toBe(gone);
});
it("a stylesheet that fails late, long after any wait, is asked for again too, and the press opens the editor with it (Prism on #6137)", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms), a = p.document.createElement("a"); a.setAttribute("href", "/ui/file/0123456789abcdef0123456789abcdef");
    lb.openLightbox([a], a, can); await wait(20); expect(links()).toHaveLength(1); const gone = links()[0];
    await wait(30_000); expect(links()[0]).toBe(gone); fire(gone, "error"); expect(links()).toHaveLength(0);
    fire(button(), "click"); await wait(20); expect(links()).toHaveLength(1); const fresh = links()[0]; expect(fresh).not.toBe(gone); expect(p.root.querySelector(".fake-editor")).toBeNull();
    fresh.sheet = {}; fire(fresh, "load"); await wait(20); expect(p.root.querySelector(".lb-annotating .fake-editor")).not.toBeNull();
  } finally { vi.useRealTimers(); }
});
it("pressed while the stylesheet is on its way, and it fails: the editor opens all the same, and no dead link stays", async () => {
  await open(can); await vi.waitFor(() => expect(links()).toHaveLength(1)); const gone = links()[0]; fire(button(), "click"); await settle(4); fire(gone, "error");
  await vi.waitFor(() => expect(p.root.querySelector(".lb-annotating .fake-editor")).not.toBeNull()); expect(links()).not.toContain(gone);
});
it("the editor's own request fails as well: the next picture asks again, and its editor opens with the stylesheet (Lumen on #6137)", async () => {
  await open(can); await vi.waitFor(() => expect(links()).toHaveLength(1)); const early = links()[0]; fire(button(), "click"); await settle(4); fire(early, "error");
  await vi.waitFor(() => expect(p.root.querySelector(".lb-annotating .fake-editor")).not.toBeNull()); expect(links()).toHaveLength(1); const own = links()[0]; expect(own).not.toBe(early);
  fire(own, "error"); expect(links()).toHaveLength(0);
  lb.closeLightbox(); await settle(4); await open(can); await vi.waitFor(() => expect(links()).toHaveLength(1)); const fresh = links()[0]; expect([early, own]).not.toContain(fresh);
  fresh.sheet = {}; fire(fresh, "load"); fire(button(), "click"); await vi.waitFor(() => expect(p.root.querySelector(".lb-annotating .fake-editor")).not.toBeNull());
});
