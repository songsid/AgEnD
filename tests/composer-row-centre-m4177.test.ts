/**
 * M-4177 (the user, Fleet desk ≤1439 px): the composer's controls sat 3–4 px under the box's middle. The row aligns its items to
 * the bottom (so more lines keep the controls on the last one), but on a desk the one-line box was 38 px, Attach and Send 36 px
 * and the context ring and model picker 44 px (the tap target): everything shorter than the tallest sat low. On a phone M-3222
 * had evened them out for the Fleet chat only (chat-work-bar.css, `.p-chat`), so the Hub's phone box sat 3–4 px low too.
 *
 * Now one line of the box is one row, `--composer-line` tall, and every control is centred on it: the text by its padding,
 * Attach and Send as `--composer-ctl` squares with the rest as margin under them, the ring and the picker as tall as the row.
 * A mouse: 38 px (one line of text) and 36 px buttons. A phone or any touch screen (`pointer: coarse`, a tablet at desk width
 * too): the 44 px tap target for both. The browser's layout is the rig's (before/after offsets on the PR); this pins the rules.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (f: string) => readFileSync(join(process.cwd(), "src/ui/shared", f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const app = read("app.css"), bar = read("chat-work-bar.css");
/** Every top-level rule whose whole selector is `sel` (a line of its own), its declarations joined. */
const rule = (css: string, sel: string) => {
  const all = [...css.matchAll(new RegExp(`(?:^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`, "g"))].map((m) => m[1].trim());
  return all.length ? all.join(" ") : null;
};
const px = (v: string) => Number(/^(\d+(?:\.\d+)?)px$/.exec(v.trim())?.[1]);

describe("M-4177: every composer control is centred on the box's one-line row", () => {
  it("the row's height and the buttons' size: a mouse 38/36 px, a phone or a touch screen the tap target", () => {
    expect(rule(app, ".composer")).toContain("align-items: flex-end;");   // more lines: the controls stay on the last one
    expect(rule(app, ".composer")).toContain("--composer-line: calc(var(--lh-md) + 14px); --composer-ctl: 36px;");
    const touch = /@media \(max-width: 899px\), \(pointer: coarse\) \{ \.composer \{ --composer-line: var\(--tap\); --composer-ctl: var\(--tap\); \} \}/;
    expect(app).toMatch(touch);
  });

  it("the text, Attach, Send, the drawn placeholder, the ring and the picker all centre on that row", () => {
    const half = "calc((var(--composer-line) - var(--lh-md)) / 2)", under = "margin-bottom: calc((var(--composer-line) - var(--composer-ctl)) / 2);";
    expect(rule(app, ".composer textarea")).toContain(`padding: ${half} var(--s-1);`);
    expect(rule(app, ".composer-ph")).toContain(`top: ${half};`);
    expect(rule(app, ".composer > .icon-btn")).toBe(`width: var(--composer-ctl); height: var(--composer-ctl); ${under}`);
    expect(rule(app, ".composer > .btn-send")).toBe(`width: var(--composer-ctl); min-width: var(--composer-ctl); min-height: var(--composer-ctl); ${under}`);
    expect(rule(bar, ".ctx-ring")).toContain("min-height: var(--composer-line, var(--tap));");
    expect(rule(bar, ".composer-pick")).toContain("min-height: var(--composer-line, var(--tap));");
  });

  it("the arithmetic on a desk: one line is 24 + 2 × 7 = 38 px, so a 36 px button keeps 1 px under it and its centre is the text's", () => {
    const lh = px(/--lh-md: ([^;]+);/.exec(read("tokens.css"))![1]);
    const line = lh + 14, ctl = 36;
    expect([line, (line - lh) / 2, (line - ctl) / 2]).toEqual([38, 7, 1]);
    // Every item's centre, measured from the row's bottom: the text, a button, the ring and the picker (as tall as the row).
    expect(new Set([(line - lh) / 2 + lh / 2, (line - ctl) / 2 + ctl / 2, line / 2]).size).toBe(1);
  });
});
