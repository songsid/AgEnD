/**
 * M-4563 (the user 12-15): the focus-mode strip ("Show only messages for you · N hidden") shows and fades with 最新, on
 * the same trigger (最新 drawn and not idle, jump-idle.js), floating over the top of the thread so it never moves a row.
 * Faded, Show all is still in the page and the tab order (keyboard focus shows the strip again), and the switch under the
 * box turns focus off too. Reduced motion: no fade, as 最新. No new words.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MiniEvent, settle } from "./helpers/mini-dom.js";
import { h, page, type AppPage } from "./helpers/app-harness.js";

let chat: any, pg: AppPage;
beforeAll(async () => {
  pg = page({ url: "http://127.0.0.1:19280/ui/chat/w", storage: { agend_lang: "en", agend_tour_done: "1" } });
  // @ts-expect-error — a JS module of the app, with no types
  chat = await import("../src/ui/panel-chat.js");
});
afterAll(async () => { await pg.unmount(); chat.setFocus(false); pg.restore(); });

describe("M-4563 the focus strip shows and fades with 最新", () => {
  it("shown with 最新: no fade; 最新 gone or idle: faded, Show all still there and still turns focus off", async () => {
    chat.setFocus(true);
    await pg.mount(h(chat.FocusStrip, { name: "w", hidden: 3, shown: true }));
    const strip = () => pg.root.querySelector(".focus-strip");
    expect([strip().classList.contains("is-idle"), strip().textContent]).toEqual([false, "Show only messages for you · 3 hiddenShow all"]);
    await pg.mount(h(chat.FocusStrip, { name: "w", hidden: 3, shown: false }));
    expect(strip().classList.contains("is-idle")).toBe(true);
    const showAll = strip().querySelector("button");
    expect(showAll.textContent).toBe("Show all");
    showAll.dispatchEvent(new MiniEvent("click", { bubbles: true, cancelable: true }));
    await settle();
    expect([chat.focusOf(), strip()]).toEqual([false, null]);
  });

  it("the chat passes 最新's own trigger, and the strip sits in a 0 px sticky dock inside the scroller", () => {
    const src = readFileSync(join(process.cwd(), "src", "ui", "panel-chat.js"), "utf8");
    expect(src).toMatch(/<div class="scroller" ref=\$\{scroller\}>\s*<div class="focus-dock"><\$\{FocusStrip\} name=\$\{name\} hidden=\$\{hidden\} shown=\$\{!!jump\.show && !jumpIdle\.idle\} \/><\/div>/);
    // 最新 itself still takes the same hook and state (jump-idle-m3493 pins its timing).
    expect(src).toMatch(/const jumpIdle = useJumpIdle\(scroller, jump\.show, name\);/);
    expect(src).toMatch(/class=\$\{`jump-latest\$\{!jump\.show \? " is-hidden is-idle" : jumpIdle\.idle \? " is-idle" : ""\}`\}/);   // #5500: always mounted, hidden while not needed
  });

  it("the fade is 最新's: 200 ms opacity, taps pass through, keyboard focus shows it, none under reduced motion; floating, so no row moves", () => {
    const css = readFileSync(join(process.cwd(), "src", "ui", "shared", "app.css"), "utf8");
    const rule = (sel: string) => new RegExp(`(^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`).exec(css)?.[2] ?? "";
    expect(rule(".focus-dock")).toMatch(/position: sticky; top: 0; height: 0;/);
    expect(rule(".focus-strip")).toMatch(/position: absolute;/);
    expect(rule(".focus-strip")).toMatch(/transition: opacity 200ms ease;/);
    expect(rule(".jump-latest")).toMatch(/transition: opacity 200ms ease;/);
    expect(rule(".focus-strip.is-idle:not(:has(:focus-visible))")).toBe(" opacity: 0; pointer-events: none; ");
    expect(rule(".jump-latest.is-idle:not(:focus-visible)")).toBe(" opacity: 0; pointer-events: none; ");
    expect(css).toContain("@media (prefers-reduced-motion: reduce) { .focus-strip { transition: none; } }");
  });
});
