/** M-5861: the first quote of a picture was slower than the rest: its press fetched the editor and then its stylesheet. A viewer that can quote fetches both as it opens. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const editor = vi.hoisted(() => ({ loads: 0, fail: false }));
vi.mock("../src/ui/shared/image-annotate.js", async (original) => {
  editor.loads++; if (editor.fail) throw new Error("no connection");
  return await original<object>();
});
let p: AppPage, lb: any;
const links = () => [...p.document.querySelectorAll('link[data-annotate-css="1"]')] as any[], button = () => p.root.querySelector(".lb-annotate") as any;
const open = async (annotate: unknown) => {
  const a = p.document.createElement("a"); a.setAttribute("href", "/ui/file/0123456789abcdef0123456789abcdef");
  lb.openLightbox([a], a, annotate); await settle(6);
};
const can = { targets: [{ key: "self", label: "Quote to agent", quote: () => true }], notice: () => {} };
beforeEach(async () => { vi.resetModules(); editor.loads = 0; editor.fail = false; p = page({ url: "http://127.0.0.1:19280/ui/chat/atlas" }); lb = await import("/assets/image-lightbox.js" as string); await p.mount(h(lb.LightboxHost, {})); });
afterEach(async () => { lb.closeLightbox(); await p.unmount(); p.restore(); });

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
  fire(button(), "click"); await vi.waitFor(() => expect(p.root.querySelector(".lb-annotating")).not.toBeNull());
});
it("a stylesheet that couldn't be fetched ahead is asked for again by the press", async () => {
  await open(can); await vi.waitFor(() => expect(links()).toHaveLength(1)); const gone = links()[0];
  fire(gone, "error"); await vi.waitFor(() => expect(links()).toHaveLength(0));
  fire(button(), "click"); await vi.waitFor(() => expect(links()).toHaveLength(1)); expect(links()[0]).not.toBe(gone);
});
it("an editor that couldn't be fetched ahead says nothing until 「標註」 is pressed", async () => {
  editor.fail = true; await open(can); await vi.waitFor(() => expect(editor.loads).toBeGreaterThan(0)); await settle(4);
  expect(p.root.querySelector(".lb-trouble")).toBeNull(); expect(button().disabled).toBeFalsy();
  fire(button(), "click"); await vi.waitFor(() => expect(p.root.querySelector(".lb-trouble")).not.toBeNull());
});
