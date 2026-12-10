/**
 * M-4312 (the user, 12/10): 📎 opens a small menu — Attach files (the system picker, as before) and Send a secret — in
 * place of a separate 🔑, on a desk and on a phone (M-3115's one row had no 🔑). Keyboard and Esc work; paste still
 * attaches at once; the secret item is offered only where a secret would be taken (a verified administrator, an agent on
 * this computer that isn't a Windows one), and 📎 opens the picker directly otherwise.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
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

  // What /ui/authorization answers: verified, none (not verified, with Authorize), or pending (a card was sent).
  let authState: "verified" | "none" | "pending" = "verified";
  async function chatPage(o: { phone?: boolean; verified?: boolean; over?: Record<string, unknown>; lang?: string; oldMenu?: boolean } = {}) {
    authState = o.verified === false ? "none" : "verified";
    for (const pg of pages.splice(0)) { await pg.unmount(); pg.restore(); }
    vi.resetModules();
    const harness = await import("./helpers/app-harness.js");
    const p = harness.page({ storage: { agend_tour_done: "1", ...(o.lang ? { agend_lang: o.lang } : {}) } });
    pages.push(p);
    (globalThis as any).matchMedia = (q: string) => ({ matches: !!o.phone && (/pointer:\s*coarse/.test(q) || /max-width:\s*899px/.test(q)) && !/min-width/.test(q),
      addEventListener() {}, removeEventListener() {} });
    (globalThis as any).fetch = async (path: string, init: { method?: string } = {}) => ({ ok: true, status: 200,
      json: async () => !String(path).startsWith("/ui/authorization") ? {}
        : init.method === "POST" ? { ok: true, expiresInMs: 120_000 }
        : authState === "verified" ? { state: "verified", until: Date.now() + 3_600_000 }
        : authState === "pending" ? { state: "pending", expiresInMs: 120_000 } : { state: "none", reason: "not_authorized" } });
    if (o.lang) (await import("/assets/app-i18n.js" as string)).setLang(o.lang);
    (await import("/assets/web-authorize.js" as string)).resetWebAuthorization();
    if (o.oldMenu) delete (await import("/assets/ui-menu.js" as string)).Menu.triggerIdVersion;   // a retained older ui-menu.js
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
  it("verified from the open chat (Authorize → pending → verified): Send a secret joins 📎's menu without a reload (Prism #5043)", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const c = await chatPage({ verified: false });
      expect(c.q("#attachBtn").getAttribute("aria-haspopup")).toBeNull();
      authState = "pending";
      fire(c.q(".webauth-ask"), "click"); await settle(8);
      expect(c.q(".webauth-row")?.getAttribute("data-state")).toBe("pending");
      authState = "verified";
      await vi.advanceTimersByTimeAsync(3_000); await settle(8);
      expect(c.q(".webauth-row")?.getAttribute("data-state")).toBe("verified");
      expect(c.q("#attachBtn").getAttribute("aria-haspopup")).toBe("menu");
      fire(c.q("#attachBtn"), "click"); await settle(4);
      expect(c.items()).toEqual(["Attach files", "Send a secret"]);
    } finally { vi.useRealTimers(); }
  });
  it("a retained older Menu (no triggerId): the plain picker and its own 🔑, so #attachBtn stays findable (Prism #5043)", async () => {
    const c = await chatPage({ oldMenu: true });
    const btn = c.q("#attachBtn");
    expect(btn.getAttribute("aria-haspopup")).toBeNull();
    fire(btn, "click"); await settle(4);
    expect(c.picked).toHaveBeenCalledTimes(1);
    fire(c.q(".composer-secret"), "click"); await settle(6);
    expect(c.q(".secret-dialog")).not.toBeNull();
  });
  it("paste still attaches at once, without the menu", async () => {
    const c = await chatPage();
    const file = { name: "a.txt", size: 3, type: "text/plain" };
    fire(c.q("#msgIn"), "paste", { clipboardData: { files: [file], items: [{ kind: "file", getAsFile: () => file }], getData: () => "" } }); await settle(6);
    expect(c.items()).toEqual([]);
    expect(c.q(".pending-files")?.textContent ?? "").toContain("a.txt");
  });
  it("its styles ride in chat-work-bar.css, which the chat links itself — a tab keeping an older app.css still opens it upward (Prism #5043)", () => {
    const css = (f: string) => readFileSync(join(process.cwd(), "src/ui/shared", f), "utf8");
    const bar = css("chat-work-bar.css");
    expect(bar).toMatch(/\.composer > \.composer-attach > \.menu-list \{[^}]*left: 0;[^}]*top: auto;[^}]*bottom: calc\(100% \+ var\(--s-1, 4px\)\)/);
    expect(bar).toMatch(/\.composer > \.composer-attach > \.icon-btn \{[^}]*width: var\(--composer-ctl, 36px\)/);
    expect(css("app.css")).not.toContain("composer-attach");
  });
  it("a read that ends after a live reader renders but before it listens still reaches it (Prism #5043)", async () => {
    vi.resetModules();
    const { page, h } = await import("./helpers/app-harness.js");
    const p = page({ storage: { agend_tour_done: "1" } }); pages.push(p);
    let state: unknown = { state: "pending", expiresInMs: 120_000 };
    (globalThis as any).fetch = async () => ({ ok: true, status: 200, json: async () => state });
    const wa = await import("/assets/web-authorize.js" as string);
    const { render } = await import("/assets/preact.module.js" as string);
    wa.resetWebAuthorization();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const Line = ({ live, cls }: { live: boolean; cls: string }) => { const a = wa.useWebAuthorization({ live }); return h("i", { class: cls }, a.st ? a.st.state : "-"); };
      await p.mount(h(Line, { live: false, cls: "other" }));                 // the line under the composer: pending, polling
      await settle(6);
      expect(p.root.querySelector(".other")!.textContent).toBe("pending");
      const box = p.document.createElement("div"); p.document.body.appendChild(box);
      render(h(Line, { live: true, cls: "late" }), box);                     // the composer renders with "pending"…
      expect(box.querySelector(".late")!.textContent).toBe("pending");
      state = { state: "verified", until: Date.now() + 3_600_000 };
      vi.advanceTimersByTime(3_000);                                         // …the other line's poll verifies before its effects run
      for (let i = 0; i < 20; i++) await Promise.resolve();
      await settle(6);
      expect(p.root.querySelector(".other")!.textContent).toBe("verified");
      expect(box.querySelector(".late")!.textContent).toBe("verified");
      render(null, box);
    } finally { vi.useRealTimers(); }
  });
});
