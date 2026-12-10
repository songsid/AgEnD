/**
 * M-4312 (the user, 12/10): 📎 opens a small menu — Attach files (the system picker, as before) and Send a secret — in
 * place of a separate 🔑, on a desk and on a phone (M-3115's one row had no 🔑). Keyboard and Esc work; paste still
 * attaches at once; the secret item is offered only where a secret would be taken (a verified administrator, an agent on
 * this computer that isn't a Windows one), and 📎 opens the picker directly otherwise.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fire, settle } from "./helpers/mini-dom.js";
import type { AppPage } from "./helpers/app-harness.js";

function fakeStream() {
  const subs = new Map<string, Array<(d: any) => void>>();
  return { on(n: string, fn: (d: any) => void) { subs.set(n, [...(subs.get(n) ?? []), fn]); return () => {}; }, emit(n: string, d: any) { for (const fn of subs.get(n) ?? []) fn(d); } };
}
const inst = (name: string, over: Record<string, unknown> = {}) => ({ name, status: "running", state: "idle", backend: "claude-code", ...over });

describe("M-4312: 📎's menu in the chat composer (the real page modules)", () => {
  const pages: AppPage[] = [];
  afterEach(async () => { for (const pg of pages.splice(0)) { await pg.unmount(); pg.restore(); } delete (globalThis as any).fetch; });

  async function chatPage(o: { phone?: boolean; verified?: boolean; over?: Record<string, unknown>; lang?: string } = {}) {
    for (const pg of pages.splice(0)) { await pg.unmount(); pg.restore(); }
    vi.resetModules();
    const harness = await import("./helpers/app-harness.js");
    const p = harness.page({ storage: { agend_tour_done: "1", ...(o.lang ? { agend_lang: o.lang } : {}) } });
    pages.push(p);
    (globalThis as any).matchMedia = (q: string) => ({ matches: !!o.phone && (/pointer:\s*coarse/.test(q) || /max-width:\s*899px/.test(q)) && !/min-width/.test(q),
      addEventListener() {}, removeEventListener() {} });
    (globalThis as any).fetch = async (path: string) => ({ ok: true, status: 200,
      json: async () => (String(path).startsWith("/ui/authorization") ? (o.verified === false ? { state: "none", reason: "not_authorized" } : { state: "verified", until: Date.now() + 3_600_000 }) : {}) });
    if (o.lang) (await import("/assets/app-i18n.js" as string)).setLang(o.lang);
    (await import("/assets/web-authorize.js" as string)).resetWebAuthorization();
    const app = await import("/assets/app-store.js" as string);
    const panel = await import("/ui/js/panel-chat.js" as string);
    const fetch = async (path: string) => ({ ok: true, status: 200, json: async () => (path.startsWith("/ui/history") ? { messages: [] } : {}) });
    const stream = fakeStream();
    stream.on("status", app.applyStatus);
    panel.boot({ stream, boot: null, deps: { fetch, toast() {}, setTimeout: () => 0 } });
    stream.emit("status", { uptime: 1, instances: [inst("fleet-lead", o.over)] });
    await p.mount(harness.h("main", { id: "main", tabIndex: -1 }, harness.h(panel.ChatPanel, { route: { panel: "chat", instance: "fleet-lead" }, navKey: "chat|w" })));
    await settle(10);
    const q = (s: string) => p.root.querySelector(s) as any;
    const items = () => (Array.from(p.root.querySelectorAll(".composer-attach [role=menuitem]")) as any[]).map((b) => b.textContent.trim());
    const picker = q("input[type=file]");
    const picked = vi.fn();
    if (picker) picker.click = picked;
    return { p, q, items, picked };
  }

  it("a verified administrator on a desk: one 📎 with a menu (Attach files, Send a secret); no separate 🔑", async () => {
    const c = await chatPage();
    const btn = c.q("#attachBtn");
    expect(btn.getAttribute("aria-haspopup")).toBe("menu");
    expect(c.q(".composer-secret")).toBeNull();
    fire(btn, "click"); await settle(4);
    expect(c.items()).toEqual(["Attach files", "Send a secret"]);
    fire((Array.from(c.p.root.querySelectorAll(".composer-attach [role=menuitem]")) as any[])[0], "click"); await settle(4);
    expect(c.picked).toHaveBeenCalledTimes(1);
    expect(c.items(), "the menu closed").toEqual([]);
    fire(btn, "click"); await settle(4);
    fire((Array.from(c.p.root.querySelectorAll(".composer-attach [role=menuitem]")) as any[])[1], "click"); await settle(6);
    expect(c.q(".secret-dialog")).not.toBeNull();
    expect(c.picked).toHaveBeenCalledTimes(1);
  });
  it("keyboard: ArrowDown opens it, Esc closes it and puts focus back on 📎", async () => {
    const c = await chatPage();
    const btn = c.q("#attachBtn");
    fire(btn, "keydown", { key: "ArrowDown" }); await settle(4);
    expect(c.items()).toEqual(["Attach files", "Send a secret"]);
    fire(c.q(".composer-attach [role=menu]"), "keydown", { key: "Escape" }); await settle(4);
    expect(c.items()).toEqual([]);
    expect(globalThis.document.activeElement).toBe(btn);
  });
  it("a phone (M-3115's one row) gets it too, and zh-TW reuses the shipped words", async () => {
    const c = await chatPage({ phone: true, lang: "zh-TW" });
    fire(c.q("#attachBtn"), "click"); await settle(4);
    expect(c.items()).toEqual(["附加檔案", "傳送機密"]);
  });
  it("a Windows agent (no files, no secrets there): neither a menu nor a 🔑", async () => {
    const c = await chatPage({ over: { runtime: "windows" } });
    expect(c.q("#attachBtn")?.getAttribute("aria-haspopup") ?? null).toBeNull();
    expect(c.q(".composer-attach")).toBeNull();
    expect(c.q(".composer-secret")).toBeNull();
  });
  it.each([
    ["not verified", { verified: false }],
    ["an agent on another computer", { over: { machine_id: "m1", machine_status: "online" } }],
  ] as const)("%s: no secret item — 📎 opens the picker directly, as before", async (_n, o) => {
    const c = await chatPage(o as never);
    const btn = c.q("#attachBtn");
    expect(btn.getAttribute("aria-haspopup")).toBeNull();
    fire(btn, "click"); await settle(4);
    expect(c.items()).toEqual([]);
    expect(c.picked).toHaveBeenCalledTimes(1);
    expect(c.q(".composer-secret")).toBeNull();
  });
  it("paste still attaches at once, without the menu", async () => {
    const c = await chatPage();
    const file = { name: "a.txt", size: 3, type: "text/plain" };
    fire(c.q("#msgIn"), "paste", { clipboardData: { files: [file], items: [{ kind: "file", getAsFile: () => file }], getData: () => "" } }); await settle(6);
    expect(c.items()).toEqual([]);
    expect(c.q(".pending-files")?.textContent ?? "").toContain("a.txt");
  });
});
