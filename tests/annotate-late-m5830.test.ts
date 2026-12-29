/** M-5830 (review of #6103): an editor that arrives late opens nothing: not after the wait is over, nor on a picture the person has since moved to. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { h, page, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const css = vi.hoisted(() => ({ ready: [] as Array<() => void> }));                         // the last step before the editor shows, answered by the test
vi.mock("../src/ui/shared/image-annotate.js", async () => {
  const { h } = await import("./helpers/app-harness.js");
  return { annotateV1: true, AnnotateEditor: ({ name }: { name: string }) => h("div", { class: "fake-editor" }, name), annotateCssReady: () => new Promise<void>((done) => css.ready.push(done)) };
});
let p: AppPage, lb: any;
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms), at = (sel: string) => p.root.querySelector(sel) as any;
beforeEach(async () => {
  css.ready.length = 0; p = page({ url: "http://127.0.0.1:19280/ui/chat/atlas" }); lb = await import("/assets/image-lightbox.js" as string);
  const links = ["0", "1"].map((n) => { const a = p.document.createElement("a"); a.setAttribute("href", `/ui/file/${n.repeat(32)}`); return a; });
  lb.openLightbox(links, links[0], { targets: [{ key: "self", label: "Quote", quote: () => true }], notice: () => {} });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const drawn = p.mount(h(lb.LightboxHost, {})); await wait(20); await drawn;
});
afterEach(async () => { lb.closeLightbox(); vi.useRealTimers(); await p.unmount(); p.restore(); });

it("in time: the editor opens", async () => {
  fire(at(".lb-annotate"), "click"); await vi.waitFor(() => expect(css.ready).toHaveLength(1)); css.ready[0]!(); await wait(20);
  expect(at(".fake-editor")).not.toBeNull(); expect(at(".lb-trouble")).toBeNull();
});
it("after the wait is over: the message stays and nothing opens, on this picture or the next", async () => {
  fire(at(".lb-annotate"), "click"); await vi.waitFor(() => expect(css.ready).toHaveLength(1)); await wait(10_000);
  expect(at(".lb-trouble")).not.toBeNull();
  fire(at(".lb-next"), "click"); await wait(20); css.ready[0]!(); await wait(20);
  expect(at(".fake-editor")).toBeNull();
});
it("the person has moved to another picture: nothing opens there, no message comes, and the button is ready again", async () => {
  fire(at(".lb-annotate"), "click"); await vi.waitFor(() => expect(css.ready).toHaveLength(1));
  fire(at(".lb-next"), "click"); await wait(20); expect(at(".lb-annotate").disabled).toBeFalsy();
  css.ready[0]!(); await wait(20); expect(at(".fake-editor")).toBeNull(); await wait(10_000); expect(at(".lb-trouble")).toBeNull();
  fire(at(".lb-annotate"), "click"); await vi.waitFor(() => expect(css.ready).toHaveLength(2)); css.ready[1]!(); await wait(20);
  expect(at(".fake-editor")).not.toBeNull();                                                 // pressed there, it opens there
});
it("the message's Reload is outlined in the viewer's own light colour, hovered and focused too: its box is dark in every theme", () => {
  const css = readFileSync(join(import.meta.dirname, "..", "src/ui/shared/app.css"), "utf8");
  expect(css).toMatch(/\.lb \.lb-trouble \.btn \{ color: var\(--media-ink\); background: var\(--media-btn\); border-color: var\(--media-ink\); \}/);
  expect(css).toMatch(/\.lb \.lb-trouble \.btn:hover, [^{]*focus-visible[^{]*\{ color: var\(--media-ink\);[^}]*border-color: var\(--media-ink\); \}/);
  expect(readFileSync(join(import.meta.dirname, "..", "src/ui/shared/image-lightbox.js"), "utf8")).not.toMatch(/lb-trouble[\s\S]{0,300}btn-primary/);
});
