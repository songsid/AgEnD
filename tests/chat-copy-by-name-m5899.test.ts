/** M-5899: a reply's Copy sits at the right end of its name row in the Fleet chat too, as in a Hub room (M-5893): one rule for both. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const app = readFileSync(join(process.cwd(), "src/ui/shared/app.css"), "utf8"), tokens = readFileSync(join(process.cwd(), "src/ui/shared/tokens.css"), "utf8");
const at = (part: string) => { const i = app.indexOf(part); expect(i, part).toBeGreaterThan(0); return i; };
const COPY = ".thread .msg.agent > .msg-tools {";

describe("Copy beside the name", () => {
  it("takes no row under the reply, and stands after the general rules it overrides", () => {
    const rule = app.slice(at(COPY), app.indexOf("}", at(COPY)));
    expect(rule).toContain("position: absolute;"); expect(rule).toContain("margin: 0;");
    expect(at(COPY)).toBeGreaterThan(at(".shell .thread .msg-tools { contain: paint;"));
    expect(app).toContain(".msg[data-key] { position: relative; }");                 // what it is placed in
  });
  it("only where the message itself has it: the name and the hover strip leave its room, a note's own Copy stays where it is", () => {
    expect(app).toMatch(/\.thread \.msg\.agent:has\(> \.msg-tools\) > \.meta \{ margin-inline-end: var\(--s-7\); \}/);
    expect(app).toMatch(/\.thread \.msg\.agent:has\(> \.msg-tools\) > \.msg-actions \{ right: var\(--s-7\); \}/);
    expect(app).toContain(".request-provenance .msg-tools { opacity: 1; }");
  });
  it("the clipped toolbar never cuts the focus ring: room around it, or the ring drawn inside a full tap", () => {
    expect(app.slice(at(COPY), app.indexOf("}", at(COPY)))).toContain("padding: var(--s-1);");
    const phone = app.slice(app.indexOf("@media (max-width: 899px), (pointer: coarse) {", at(COPY)));
    const button = phone.slice(phone.indexOf(".thread .msg.agent > .msg-tools > .chip-btn {")).split("}")[0];
    for (const part of ["min-block-size: var(--tap);", "min-inline-size: var(--tap);", "outline-offset: -2px;"]) expect(button).toContain(part);
  });
  it("on a phone the tap area stays inside the thread's side space, so nothing scrolls sideways", () => {
    const phone = app.slice(app.indexOf("@media (max-width: 899px), (pointer: coarse) {", at(COPY))), rule = phone.slice(phone.indexOf(COPY)).split("}")[0];
    expect(rule).toContain("inset-inline-end: calc(-1 * var(--s-3));");
    expect(app).toMatch(/\n  \.thread \{ padding: var\(--s-3\) var\(--s-3\) var\(--s-2\); gap: var\(--s-5\); \}/);
    expect(tokens).toMatch(/--tap: 44px;/);
  });
});
