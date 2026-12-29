/** M-5830 (review of #6103): an editor that arrives late opens nothing: not after the wait is over, nor on a picture the person has since moved to. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { h, page, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const css = vi.hoisted(() => ({ ready: [] as Array<() => void> })), draw = vi.hoisted(() => ({ h: null as any }));   // css.ready: the last step before the editor shows, answered by the test
vi.mock("../src/ui/shared/image-annotate.js", () => ({                                      // there at once: a second import() of a mock still on its way gets the real module
  annotateV1: true, AnnotateEditor: ({ name }: { name: string }) => draw.h("div", { class: "fake-editor" }, name), prepareAnnotate: () => {}, annotateCssReady: () => new Promise<void>((done) => css.ready.push(done)),
}));
let p: AppPage, lb: any;
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms), at = (sel: string) => p.root.querySelector(sel) as any;
beforeEach(async () => {
  css.ready.length = 0; draw.h = h; p = page({ url: "http://127.0.0.1:19280/ui/chat/atlas" }); lb = await import("/assets/image-lightbox.js" as string);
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
it("the message and its Reload stay readable over a white picture, hovered, focused and pressed too: the colours as they are drawn, one over the other", () => {
  const read = (f: string) => readFileSync(join(import.meta.dirname, "..", "src/ui/shared", f), "utf8"), css = read("app.css"), tokens = read("tokens.css");
  type Rgba = [number, number, number, number];
  const colour = (v: string): Rgba => {
    const name = /^var\((--[\w-]+)\)$/.exec(v.trim())?.[1], raw = name ? new RegExp(`${name}:\\s*([^;]+);`).exec(tokens)![1]!.trim() : v.trim();
    if (/^#[0-9a-f]{6}$/i.test(raw)) return [1, 3, 5].map((i) => parseInt(raw.slice(i, i + 2), 16) / 255).concat(1) as Rgba;
    const n = /^rgba\(([^)]+)\)$/.exec(raw)![1]!.split(",").map(Number); return [n[0]! / 255, n[1]! / 255, n[2]! / 255, n[3]!];
  };
  const over = (top: Rgba, under: Rgba): Rgba => [0, 1, 2].map((i) => top[i]! * top[3] + under[i]! * (1 - top[3])).concat(1) as Rgba;
  const light = (c: Rgba) => { const [r, g, b] = c.slice(0, 3).map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
  const contrast = (a: Rgba, b: Rgba) => { const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x); return (hi! + 0.05) / (lo! + 0.05); };
  const rule = (start: string, prop: string) => { const at = css.indexOf(start); expect(at, start).toBeGreaterThan(-1); return new RegExp(`(?:^|[;{\\s])${prop}: ([^;}]+)`).exec(css.slice(css.indexOf("{", at) + 1, css.indexOf("}", at)))![1]!; };
  const box = over(colour(rule(".lb-trouble {", "background")), [1, 1, 1, 1]);
  expect(contrast(colour(rule(".lb-trouble {", "color")), box)).toBeGreaterThanOrEqual(4.5);
  for (const state of [".lb .lb-trouble .btn {", ".lb .lb-trouble .btn:hover, .lb .lb-trouble .btn:focus-visible, .lb .lb-trouble .btn:active {"]) {
    const button = over(colour(rule(state, "background")), box);
    expect(contrast(colour(rule(state, "color")), button), state).toBeGreaterThanOrEqual(4.5);          // the words on the button
    expect(contrast(colour(rule(state, "border-color")), box), state).toBeGreaterThanOrEqual(3);         // its outline on the box
  }
});
