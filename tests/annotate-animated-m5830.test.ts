/**
 * M-5830: an animated picture (GIF, WebP) in the annotation editor. Without a mark, quoting hands on the original file, animation and all; with marks the
 * result is a still PNG of the frame shown, and the editor says so before it is quoted. Any other picture is quoted as before.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const g = globalThis as any, bytes = (...parts: Array<string | number[]>) => new Uint8Array(parts.flatMap((x) => (typeof x === "string" ? [...x].map((c) => c.charCodeAt(0)) : x)));
const FRAME = [0x21, 0xf9, 4, 0, 10, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0], HEAD = [1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255];
const GIF = bytes("GIF89a", HEAD, FRAME, FRAME, [0x3b]), ONE = bytes("GIF89a", HEAD, FRAME, [0x3b]);
const webp = (flags: number) => bytes("RIFF", [30, 0, 0, 0], "WEBP", "VP8X", [10, 0, 0, 0, flags, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
const PNG = bytes([0x89], "PNG\r\n", [0x1a, 0x0a]);

let p: AppPage, m: any, body: Uint8Array | null, asked: string[], quoted: File[], errors: string[], closed = 0, take = true;
const saved: Record<string, unknown> = {};
beforeEach(async () => {
  p = page({ url: "http://127.0.0.1:19280/ui/chat/atlas" }); asked = []; quoted = []; errors = []; closed = 0; take = true; body = GIF;
  m = await import("/assets/image-annotate.js" as string);
  for (const k of ["Image", "fetch"]) saved[k] = g[k];
  g.Image = class { onload: (() => void) | null = null; onerror: (() => void) | null = null; naturalWidth = 100; naturalHeight = 50; set src(_v: string) { setTimeout(() => this.onload?.(), 1); } };
  g.fetch = async (url: string) => { asked.push(String(url)); return body ? { ok: true, status: 200, arrayBuffer: async () => body!.slice().buffer } : { ok: false, status: 503, arrayBuffer: async () => new ArrayBuffer(0) }; };
  const proto = Object.getPrototypeOf(p.document.createElement("canvas"));
  proto.getContext = () => new Proxy({}, { get: () => () => {}, set: () => true }); proto.toBlob = (done: (b: Blob) => void) => setTimeout(() => done(new Blob([PNG as BlobPart], { type: "image/png" })), 1);
});
afterEach(async () => { await p.unmount(); for (const k of Object.keys(saved)) g[k] = saved[k]; p.restore(); });
async function edit(name: string) {
  await p.mount(h(m.AnnotateEditor, { src: "/ui/file/0123456789abcdef0123456789abcdef", name, onClose: () => { closed++; }, onError: (x: string) => errors.push(x),
    targets: [{ key: "self", label: "Quote", quote: (f: File) => { quoted.push(f); return take; } }] }));
  await settle(20);
}
const note = () => p.root.querySelector(".an-still")?.textContent ?? null;
const mark = async () => { const s = p.root.querySelector(".an-stage")!; for (const type of ["pointerdown", "pointermove", "pointerup"]) fire(s, type, { pointerId: 1, pointerType: "mouse", button: 0, clientX: 12.5, clientY: 12.5 }); await settle(5); };
const quote = async () => { fire(p.root.querySelector(".an-quote")!, "click"); await settle(20); };
const same = async (f: File, want: Uint8Array) => expect([...new Uint8Array(await f.arrayBuffer())]).toEqual([...want]);

describe("which pictures move", () => {
  it("a GIF of two or more frames and a WebP that says so; never a still one, another format or half a header", () => {
    expect([GIF, webp(0x02), webp(0x12)].map(m.movingKind)).toEqual(["image/gif", "image/webp", "image/webp"]);
    // Review of #6103: only a frame with a delay needs a control block, so the pictures themselves are counted, past palettes and data that looks like one.
    const PIC = [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0], OWN_COLOURS = [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0x80, 0x2c, 0x2c, 0x2c, 0x21, 0xf9, 4, 2, 2, 0x44, 1, 0];
    const DATA = [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 9, ...FRAME.slice(0, 9), 0], NOTE = [0x21, 0xfe, 10, ...PIC.slice(0, 10), 0], NO_PALETTE = [1, 0, 1, 0, 0, 0, 0];
    expect([[HEAD, PIC, FRAME], [HEAD, OWN_COLOURS, PIC], [NO_PALETTE, NOTE, PIC, PIC]].map((x) => m.movingKind(bytes("GIF89a", ...x, [0x3b])))).toEqual(Array(3).fill("image/gif"));
    expect([[HEAD, PIC], [HEAD, OWN_COLOURS], [HEAD, DATA], [HEAD, NOTE, NOTE, PIC], [NO_PALETTE, PIC], [HEAD, PIC, [0x3b], PIC]].map((x) => m.movingKind(bytes("GIF89a", ...x, [0x3b])))).toEqual(Array(6).fill(null));
    expect([ONE, webp(0), webp(0x10), PNG, bytes("GIF8"), bytes(""), bytes("RIFF")].map(m.movingKind)).toEqual(Array(7).fill(null));
  });
});
it("on a phone the note has a line of its own, so the button keeps room for its words", () => {
  const css = readFileSync(join(import.meta.dirname, "..", "src/ui/shared/image-annotate.css"), "utf8"), phone = css.slice(css.indexOf("@media (max-width: 480px) {"), css.indexOf("/* M-3267: a phone pinches"));
  expect(phone).toMatch(/\.lb \.an-actions \.btn \{ flex: 1; \}/); expect(phone).toMatch(/\.lb \.an-still \{ flex-basis: 100%; \}/);
});
describe("the editor", () => {
  it("an animated GIF without marks: the original file, by its own name and type", async () => {
    await edit("dance.gif"); expect(note()).toBe("This picture is animated. If you don't draw on it, the original animation is attached.");
    await quote(); expect(quoted.map((f) => [f.name, f.type])).toEqual([["dance.gif", "image/gif"]]); await same(quoted[0]!, GIF); expect(closed).toBe(1);
  });
  it("with a mark: a still PNG, and it says so first; the mark undone, the original again", async () => {
    await edit("dance.gif"); await mark(); expect(note()).toBe("If you draw on it, a still picture of this frame is attached instead of the animation.");
    fire(p.root.querySelector(".an-undo")!, "click"); await settle(5); expect(note()).toContain("the original animation is attached"); await mark();
    await quote(); expect(quoted.map((f) => [f.name, f.type])).toEqual([["dance-annotated.png", "image/png"]]);
  });
  it("an animated WebP, and one whose name says nothing, the same", async () => {
    body = webp(0x02); await edit("party.webp"); await quote(); expect([quoted[0]!.name, quoted[0]!.type]).toEqual(["party.webp", "image/webp"]);
    await p.unmount(); body = GIF; await edit(""); await quote(); expect([quoted[1]!.name, quoted[1]!.type]).toEqual(["image.gif", "image/gif"]);
  });
  it("a still GIF, a PNG and a JPEG: a PNG as before, and nothing said; a PNG or JPEG isn't even read again", async () => {
    body = ONE; await edit("one.gif"); expect(note()).toBeNull(); await quote(); await p.unmount();
    asked = []; for (const name of ["plan.png", "photo.JPG"]) { await edit(name); expect(note()).toBeNull(); await quote(); await p.unmount(); }
    expect(quoted.map((f) => f.name)).toEqual(["one-annotated.png", "plan-annotated.png", "photo-annotated.png"]); expect(asked).toEqual([]); await edit("x.png");
  });
  it("a GIF that can't be read again: it says that a still picture is attached, also without marks", async () => {
    body = null; await edit("dance.gif"); expect(note()).toBe("This picture may be animated. A still picture of this frame will be attached."); await quote(); expect(quoted.map((f) => f.type)).toEqual(["image/png"]);
  });
  it("a WebP, and a picture without a name, that can't be read again: the same words", async () => {
    body = null; for (const name of ["party.webp", ""]) { await edit(name); expect(note(), name).toContain("may be animated"); await p.unmount(); }
    await edit("chart.bmp"); expect(note()).toBeNull();                                      // a format that never moves
  });
  it("until it is known whether the picture moves, nothing can be quoted: a quick mark and quote waits for the note", async () => {
    let answer!: () => void; const real = g.fetch; g.fetch = (url: string) => new Promise((done) => { answer = () => done(real(url)); });
    await edit("dance.gif"); await mark(); const button = () => p.root.querySelector(".an-quote") as any;
    expect([button().disabled, button().getAttribute("aria-busy")]).toEqual([true, "true"]); await quote(); expect(quoted).toEqual([]);
    answer(); await settle(20); expect(note()).toContain("a still picture of this frame is attached"); expect(button().disabled).toBeFalsy();
    await quote(); expect(quoted.map((f) => f.type)).toEqual(["image/png"]);
  });
  it("a read that never ends is given up after 10 seconds, and said", async () => {
    let signal: AbortSignal | undefined; g.fetch = (_u: string, init: { signal?: AbortSignal }) => { signal = init?.signal; return new Promise(() => {}); };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const drawn = edit("dance.gif"); await vi.advanceTimersByTimeAsync(100); await drawn; const button = () => p.root.querySelector(".an-quote") as any;
      await vi.advanceTimersByTimeAsync(9_000); expect([button().disabled, note()]).toEqual([true, null]);
      await vi.advanceTimersByTimeAsync(1_100); expect(button().disabled).toBeFalsy(); expect(note()).toContain("may be animated"); expect(signal!.aborted).toBe(true);
    } finally { vi.useRealTimers(); }
  });
  it("closed while it reads: the read is stopped, and nothing is quoted or said", async () => {
    let signal: AbortSignal | undefined; g.fetch = (_u: string, init: { signal?: AbortSignal }) => { signal = init?.signal; return new Promise(() => {}); };
    await edit("dance.gif"); await quote(); await p.unmount(); await settle(20);
    expect([signal!.aborted, quoted, errors, closed]).toEqual([true, [], [], 0]); await edit("x.png");
  });
  it("a quote the chat doesn't take is said, and the editor stays with the marks", async () => {
    take = false; await edit("dance.gif"); await quote(); await mark(); await quote();
    expect(errors).toEqual(Array(2).fill("The picture couldn't be added to the message. Try again.")); expect(closed).toBe(0);
  });
});
