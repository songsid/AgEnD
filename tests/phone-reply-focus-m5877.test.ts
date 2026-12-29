/**
 * M-5877: Reply puts the cursor in the message box. Where the app lifts the box over a phone's keyboard itself, the phone is
 * not to scroll the page to it as well; in the other choices that scroll is what shows the box, so it stays asked for.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { settle } from "./helpers/mini-dom.js";
import type { AppPage } from "./helpers/app-harness.js";

const pages: AppPage[] = [];
afterEach(async () => { for (const pg of pages.splice(0)) { await pg.unmount(); pg.restore(); } });

/** The Fleet chat with one reply and this keyboard choice; `focused`: what each focus of the message box was asked with. */
async function chat(mode: string) {
  vi.resetModules();
  const harness = await import("./helpers/app-harness.js");
  const p = harness.page({ storage: { agend_tour_done: "1" } }); pages.push(p);
  const app = await import("/assets/app-store.js" as string), move = await import("/assets/keyboard-move.js" as string);
  const panel = await import("/ui/js/panel-chat.js" as string);
  const subs = new Map<string, Array<(d: any) => void>>();
  const stream = { on(n: string, fn: (d: any) => void) { subs.set(n, [...(subs.get(n) ?? []), fn]); return () => {}; }, emit(n: string, d: any) { for (const fn of subs.get(n) ?? []) fn(d); } };
  const messages = [{ boot: "b", id: 1, instance: "w", sender: "w", role: "agent", text: "The page is ready.", ts: new Date().toISOString() }];
  const fetch = async (path: string) => ({ ok: true, status: 200, json: async () => (path.startsWith("/ui/history") ? { messages } : {}) });
  stream.on("status", app.applyStatus);
  panel.boot({ stream, boot: null, deps: { fetch, setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) } });
  stream.emit("status", { uptime: 1, instances: [{ name: "w", status: "running", backend: "claude-code" }] });
  move.setKbMove(mode);
  await p.mount(harness.h("main", { id: "main" }, harness.h(panel.ChatPanel, { route: { panel: "chat", instance: "w" }, navKey: "chat|w" })));
  await settle(10);
  const focused: unknown[] = [], box = p.root.querySelector("#msgIn") as any, plain = box.focus.bind(box);
  box.focus = (o?: unknown) => { focused.push(o); plain(o); };
  return { p, focused };
}

describe("Reply and the phone keyboard's four choices", () => {
  it.each([["box", { preventScroll: true }], ["chat", { preventScroll: true }], ["push", undefined], ["native", undefined]])("%s", async (mode, asked) => {
    const c = await chat(mode as string);
    const row = c.p.root.querySelector(".msg.agent") as any;
    row.focus?.();
    const e: any = new (globalThis as any).KeyboardEvent("keydown", { key: "r", bubbles: true, cancelable: true });
    row.dispatchEvent(e); await settle(6);
    expect(c.p.root.querySelector(".reply-bar")).toBeTruthy();
    expect(c.focused[0]).toEqual(asked);
    expect(c.focused.length).toBeGreaterThan(0);
  });
});
