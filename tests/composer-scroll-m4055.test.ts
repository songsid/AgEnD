/**
 * M-4055 (the user, iPhone): after typing a long message, a swipe in the composer moved the whole page instead of the text
 * in the box, so the draft's earlier lines could not be reached. With the keyboard up iOS can pan the page; a drag the box
 * could not take went to that pan. guardComposerDrag (chat-composer.js) cancels such a drag while the box has the focus and
 * leaves every drag the box can scroll to the browser; the box's overscroll is contained, and with the keyboard up it keeps
 * to the visible view (app.css, --view-h from the shell).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { page } from "./helpers/app-harness.js";

page({ url: "http://127.0.0.1:19280/ui/chat/web-dev" });

function box(o: { scrollHeight: number; clientHeight: number; scrollTop: number; focused?: boolean }) {
  const subs = new Map<string, (e: any) => void>(), opts = new Map<string, any>();
  const doc: any = { activeElement: null };
  const el: any = { ...o, ownerDocument: doc,
    addEventListener(n: string, fn: (e: any) => void, op: any) { subs.set(n, fn); opts.set(n, op); },
    removeEventListener(n: string) { subs.delete(n); } };
  if (o.focused !== false) doc.activeElement = el;
  /** One finger from (x, from) to (x2, to), in a few moves; whether any move was cancelled. */
  const drag = (from: number, to: number, x = 100, x2 = x) => {
    let prevented = false;
    const ev = (cx: number, y: number) => ({ cancelable: true, touches: [{ clientX: cx, clientY: y }], preventDefault() { prevented = true; } });
    subs.get("touchstart")?.(ev(x, from));
    for (let k = 1; k <= 4; k++) subs.get("touchmove")?.(ev(x + ((x2 - x) * k) / 4, from + ((to - from) * k) / 4));
    subs.get("touchend")?.({});
    return prevented;
  };
  return { el, drag, subs, opts };
}

describe("M-4055: a drag in the composer's box", () => {
  it("a long draft the box can scroll: both ways are left to the browser (the box scrolls)", async () => {
    const { guardComposerDrag } = await import("/assets/chat-composer.js");
    const { el, drag, opts } = box({ scrollHeight: 600, clientHeight: 240, scrollTop: 180 });
    guardComposerDrag(el);
    expect([drag(300, 360), drag(360, 300), opts.get("touchmove")]).toEqual([false, false, { passive: false }]);
  });
  it("at the draft's start a drag toward it, at its end a drag toward it, and a box that does not overflow: cancelled (the page never pans)", async () => {
    const { guardComposerDrag } = await import("/assets/chat-composer.js");
    const top = box({ scrollHeight: 600, clientHeight: 240, scrollTop: 0 }); guardComposerDrag(top.el);
    const end = box({ scrollHeight: 600, clientHeight: 240, scrollTop: 360 }); guardComposerDrag(end.el);
    const short = box({ scrollHeight: 60, clientHeight: 60, scrollTop: 0 }); guardComposerDrag(short.el);
    expect([top.drag(300, 360), top.drag(360, 300), end.drag(300, 240), end.drag(240, 300), short.drag(300, 360), short.drag(360, 300)])
      .toEqual([true, false, true, false, true, true]);
  });
  // Prism #4689: a horizontal gesture (a caret or selection drag) and the first jitter are the browser's, even on a short draft.
  it("a horizontal drag and a few px of jitter: never cancelled, even on a box that does not overflow", async () => {
    const { guardComposerDrag } = await import("/assets/chat-composer.js");
    const short = box({ scrollHeight: 60, clientHeight: 60, scrollTop: 0 }); guardComposerDrag(short.el);
    expect([short.drag(300, 300, 100, 220), short.drag(300, 304, 100, 160), short.drag(300, 304), short.drag(300, 360)]).toEqual([false, false, false, true]);
  });
  it("without the focus (no keyboard): nothing is cancelled", async () => {
    const { guardComposerDrag } = await import("/assets/chat-composer.js");
    const b = box({ scrollHeight: 60, clientHeight: 60, scrollTop: 0, focused: false }); guardComposerDrag(b.el);
    expect(b.drag(300, 360)).toBe(false);
  });
  it("the composer's box (Fleet chat and Hub alike: ComposerInput) installs the guard on its textarea", () => {
    const src = readFileSync(join(__dirname, "..", "src", "ui", "shared", "chat-composer.js"), "utf8");
    expect(src.includes("useEffect(() => guardComposerDrag(input.current), []);")).toBe(true);
  });
  it("the stylesheet: the box contains its overscroll, and with the keyboard up keeps to what the view has left (≥ 2 lines, ≤ 240px)", () => {
    const css = readFileSync(join(__dirname, "..", "src", "ui", "shared", "app.css"), "utf8");
    const rule = css.slice(css.indexOf(".composer textarea {"), css.indexOf("}", css.indexOf(".composer textarea {")));
    expect([/overscroll-behavior:\s*contain/.test(rule),
      css.includes(".shell.kb-open .composer textarea { max-height: min(240px, max(48px, calc(var(--view-h, 100dvh) - 300px))); }")]).toEqual([true, true]);
  });
});
