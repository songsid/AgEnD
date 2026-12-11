/**
 * M-4385: a text attachment's card (the chat's and the Hub room's thread) has Copy, which copies the whole file's raw
 * text: not only the 200 lines Show draws, and not a JSON file as re-indented for reading. The file is read once for Show
 * and Copy. Before a read, the clipboard is handed the read itself (a ClipboardItem of a promise) so the write belongs to
 * the click; without ClipboardItem it reads, then copies the usual way. Over 1 MiB it says so and copies nothing.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { installDom, settle } from "./helpers/mini-dom.js";
import { h, page, type AppPage } from "./helpers/app-harness.js";

let panel: any;
let current: AppPage | null = null;
const realFetch = globalThis.fetch;
beforeAll(async () => {
  // @ts-expect-error — a JS module of the app, with no types
  await import("../src/ui/chat-render.js");
  // @ts-expect-error — a JS module of the app, with no types
  await import("../src/ui/preview.js");
  const base = installDom({ storage: { agend_tour_done: "1" } });
  // @ts-expect-error — a JS module of the app, with no types
  panel = await import("../src/ui/panel-chat.js");
  const { appStore } = await import("/assets/app-store.js");
  panel.boot({ stream: { on() {} }, boot: { dashboardOrigin: "http://127.0.0.1:19280", previewOrigin: "", previewBoot: "", previewReason: "" }, deps: { fetch: () => new Promise(() => {}) } });
  appStore.set({ ready: true, instances: [{ name: "w", status: "running" }] });
  base.restore();
});

/** A clipboard to watch: write() (with or without ClipboardItem) and writeText(). */
function clipboard(opts: { item: boolean }) {
  const got: string[] & { via?: string[] } = [];
  got.via = [];
  const clip = {
    async writeText(t: string) { got.via!.push("writeText"); got.push(t); },
    async write(items: any[]) { got.via!.push("write"); for (const it of items) { const blob = await it.data["text/plain"]; got.push(await blob.text()); } },
  };
  Object.defineProperty(globalThis.navigator, "clipboard", { value: clip, configurable: true });
  (globalThis as any).isSecureContext = true;
  if ((globalThis as any).window) (globalThis as any).window.isSecureContext = true;
  if (opts.item) (globalThis as any).ClipboardItem = class { data: any; constructor(d: any) { this.data = d; } };
  else delete (globalThis as any).ClipboardItem;
  return got;
}
afterEach(async () => {
  globalThis.fetch = realFetch;
  await current?.unmount();
  panel.store.state.msgs.w = [];
  current?.restore();
  current = null;
  delete (globalThis as any).ClipboardItem;
});
const ID = (n: number) => String(n).repeat(32).slice(0, 32);
const att = (n: number, name: string, size = 100) => ({ id: ID(n), kind: "document", name, size, mime: "application/octet-stream" });
const agent = (attachments: unknown[]) => ({ boot: "b", id: 1, instance: "w", sender: "w", role: "agent", text: "Here.", ts: "2026-01-01T00:00:01Z", attachments });
function serve(files: Record<string, string>) {
  const f = vi.fn(async (url: string) => {
    const id = /^\/ui\/file\/([0-9a-f]{32})$/.exec(url)?.[1];
    const body = id !== undefined ? files[id] : undefined;
    return body === undefined ? { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) } : { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(body).buffer };
  });
  globalThis.fetch = f as any;
  return f;
}
async function chat(attachments: unknown[], publicLink = false) {
  current = page({ storage: { agend_tour_done: "1" } });
  if (publicLink) current.document.body.dataset.publicLink = "1";
  panel.store.state.msgs.w = [agent(attachments)];
  await current.mount(h(panel.ChatPanel, { route: { instance: "w" }, navKey: "one" }));
  return current.document as any;
}
const click = async (el: any) => { el.onclick(); await settle(); await settle(); await settle(); };
const LONG = Array.from({ length: 450 }, (_, i) => `- line ${i}`).join("\n");

describe("M-4385: Copy on a text card copies the whole raw file", () => {
  it.each([[true], [false]])("before Show, ClipboardItem %s: all 450 lines are copied, the button says Copied, one read", async (item) => {
    const files = serve({ [ID(1)]: `# Notes\n${LONG}` });
    const doc = await chat([att(1, "notes.md")]);
    const got = clipboard({ item });
    const card = doc.querySelector(".text-card");
    expect(card.querySelector(".tc-copy").textContent).toBe("Copy");
    await click(card.querySelector(".tc-copy"));
    expect([...got]).toEqual([`# Notes\n${LONG}`]);
    expect(got.via).toEqual([item ? "write" : "writeText"]);   // with ClipboardItem, the click's own write carries the read
    expect(card.querySelector(".tc-copy").textContent).toBe("Copied");
    // Show draws from the same read: no second fetch, and still the first 200 lines.
    await click(card.querySelector(".tc-show"));
    expect(files.mock.calls.filter((c: any) => String(c[0]).startsWith("/ui/file/"))).toHaveLength(1);
    expect(card.querySelector(".tc-more").textContent).toBe("Show all 451 lines");
  });

  it("after Show, a JSON file is copied as written, not as re-indented for reading", async () => {
    serve({ [ID(2)]: '{"a":1,"b":[2,3]}' });
    const doc = await chat([att(2, "x.json")]);
    const got = clipboard({ item: true });
    const card = doc.querySelector(".text-card");
    await click(card.querySelector(".tc-show"));
    expect(card.querySelector("code").textContent).toBe('{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}');
    await click(card.querySelector(".tc-copy"));
    expect([...got]).toEqual(['{"a":1,"b":[2,3]}']);
  });

  it("over the public link it works the same", async () => {
    serve({ [ID(3)]: "# Title\nbody" });
    const doc = await chat([att(3, "notes.md")], true);
    const got = clipboard({ item: false });
    await click(doc.querySelector(".text-card .tc-copy"));
    expect([...got]).toEqual(["# Title\nbody"]);
  });

  it.each([[true], [false]])("over 1 MiB, or gone, ClipboardItem %s: nothing is copied, the card says why, the button says Copy failed", async (item) => {
    serve({});
    const doc = await chat([att(4, "huge.txt", 2 * 1024 * 1024), att(5, "missing.txt")]);
    const got = clipboard({ item });
    const [huge, missing] = [...doc.querySelectorAll(".text-card")] as any[];
    await click(huge.querySelector(".tc-copy"));
    expect([[...got], huge.querySelector(".pv-note").textContent, huge.querySelector(".tc-copy").textContent]).toEqual([[], "This file is over 1 MiB; download it to read it.", "Copy failed"]);
    await click(missing.querySelector(".tc-copy"));
    expect([got.length, missing.querySelector(".pv-note").textContent, missing.querySelector(".tc-copy").textContent]).toEqual([0, expect.stringMatching(/no longer available/), "Copy failed"]);
  });

  it("Prism #5140: Show pressed while Copy's read is on its way joins it, and opens when it lands", async () => {
    let release!: (body: string) => void;
    const f = vi.fn((url: string) => /^\/ui\/file\//.test(url)
      ? new Promise(r => { release = (body) => r({ ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(body).buffer }); })
      : Promise.resolve({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) }));
    globalThis.fetch = f as any;
    const doc = await chat([att(6, "notes.md")]);
    const got = clipboard({ item: false });
    const card = doc.querySelector(".text-card");
    card.querySelector(".tc-copy").onclick(); await settle();
    card.querySelector(".tc-show").onclick(); await settle();
    release("# Joined\nbody"); await settle(); await settle(); await settle();
    expect([[...got], card.querySelector(".tc-body").hidden, card.querySelector(".tc-show").textContent]).toEqual([["# Joined\nbody"], false, "Hide"]);
    expect(f.mock.calls.filter((c: any) => String(c[0]).startsWith("/ui/file/"))).toHaveLength(1);
  });

  it("Prism #5140: a write refused at once, then a read that fails later, leaves no unhandled rejection; Copy failed", async () => {
    let fail!: () => void;
    globalThis.fetch = vi.fn((url: string) => /^\/ui\/file\//.test(url)
      ? new Promise(r => { fail = () => r({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) }); })
      : Promise.resolve({ ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) })) as any;
    const doc = await chat([att(7, "notes.md")]);
    clipboard({ item: true });
    (globalThis.navigator as any).clipboard.write = async () => { throw new Error("NotAllowedError"); };   // refuses before reading the blob
    const unhandled: unknown[] = [], on = (e: unknown) => unhandled.push(e);
    process.on("unhandledRejection", on);
    try {
      const card = doc.querySelector(".text-card");
      card.querySelector(".tc-copy").onclick(); await settle();
      fail(); await settle(); await settle(); await settle();
      await new Promise(r => setTimeout(r, 20));
      expect([unhandled, card.querySelector(".tc-copy").textContent]).toEqual([[], "Copy failed"]);
    } finally { process.off("unhandledRejection", on); }
  });
});
