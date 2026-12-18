import { afterEach, expect, it, vi } from "vitest";
import { fire, settle } from "./helpers/mini-dom.js";
import type { AppPage } from "./helpers/app-harness.js";

let page: AppPage;
afterEach(async () => { await page.unmount(); page.restore(); vi.unstubAllGlobals(); });

async function mount(options: { legacy?: boolean; guest?: boolean; temporary?: boolean; settings?: boolean } = {}) {
  vi.resetModules();
  const { h, page: create } = await import("./helpers/app-harness.js");
  page = create();
  const lists = { "team:ops": ["👋".repeat(45), "second"] };
  const view = { rev: 1, values: { "chat.quickReplies": lists } };
  page.document.documentElement.setAttribute("data-prefs", JSON.stringify(view));
  if (options.guest) page.document.body.dataset.tier = "guest";
  if (options.temporary) page.document.body.dataset.webTransport = "poll";
  const writes: any[] = [];
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
    const patch = JSON.parse(String(init.body)).set["chat.quickReplies"];
    writes.push(patch);
    Object.assign(lists, patch);
    view.rev++;
    return { ok: true, json: async () => view };
  });
  const ui = await import("/ui/js/quick-replies.js" as string);
  const send = vi.fn(), insert = vi.fn();
  const composer = { draft: "PRIVATE DRAFT", files: ["pending.txt"], quote: 77 };
  const post = vi.fn();
  const store = {
    send() { post(composer); composer.draft = ""; composer.files = []; composer.quote = 0; },
    sendQuickReply: options.legacy ? undefined : send,
  };
  function View() {
    const data = ui.useReplyLists();
    return h(ui.QuickReplies, { lists: data, scope: ui.replyKey(data, "a", ["ops"]), store, target: "a", insert, draft: "third", settings: options.settings });
  }
  await page.mount(h(View, {}));
  const q = (sel: string) => page.root.querySelector(sel);
  const click = async (sel: string) => { fire(q(sel), "click"); await settle(); };
  return { q, click, send, insert, writes, post, composer };
}
it("a previous store cannot send the private composer on a chip click", async () => {
  const { q, click, post, composer } = await mount({ legacy: true });
  expect(q(".qr-chip").disabled).toBe(true);
  await click(".qr-chip");
  expect(post).not.toHaveBeenCalled();
  expect(composer).toEqual({ draft: "PRIVATE DRAFT", files: ["pending.txt"], quote: 77 });
});
it("sends full text, inserts without sending and adds to the inherited list", async () => {
  const { q, click, send, insert, writes } = await mount();
  expect(q(".qr-chip").textContent.trim()).toBe("👋".repeat(40));
  expect(q(".qr-chip").getAttribute("title")).toBe("👋".repeat(45));
  await click(".qr-chip");
  expect(send).toHaveBeenCalledWith("a", "👋".repeat(45));
  fire(q(".qr-chip"), "contextmenu");
  await settle();
  fire(page.root.querySelectorAll(".qr-menu button")[1], "click");
  await settle();
  expect(insert).toHaveBeenCalledWith("👋".repeat(45));
  expect(send).toHaveBeenCalledTimes(1);
  await click(".qr-add");
  expect(writes).toEqual([{ "team:ops": ["👋".repeat(45), "second", "third"] }]);
  expect(q(".qr-add")).toBeNull();
});
it("temporary link can send and insert but cannot edit", async () => {
  const { q, click, send } = await mount({ temporary: true });
  await click(".qr-chip");
  expect(send).toHaveBeenCalledTimes(1);
  expect(q(".qr-add")).toBeNull();
  fire(q(".qr-chip"), "contextmenu");
  await settle();
  expect(page.root.querySelectorAll(".qr-menu button")).toHaveLength(1);
});
it("guests get no row", async () => {
  expect((await mount({ guest: true })).q(".qr")).toBeNull();
});
it("settings can move an entry without dragging", async () => {
  const { writes } = await mount({ settings: true });
  fire(page.root.querySelectorAll(".qr-row button")[1], "click");
  await settle();
  expect(writes).toEqual([{ "team:ops": ["second", "👋".repeat(45)] }]);
});
it("a long hold cancels the release click over the menu, a tap does not", async () => {
  const { q, send, insert, writes } = await mount();
  const chip = q(".qr-chip");
  fire(chip, "pointerdown", { pointerType: "touch" });
  fire(chip, "pointerup");
  expect(fire(chip, "touchend").defaultPrevented).toBe(false);
  fire(chip, "pointerdown", { pointerType: "touch" });
  await new Promise(resolve => setTimeout(resolve, 550));
  await settle();
  expect(page.root.querySelectorAll(".qr-menu button")).toHaveLength(3);
  fire(chip, "pointerup");
  expect(fire(chip, "touchend").defaultPrevented).toBe(true);
  expect(send).not.toHaveBeenCalled();
  expect(insert).not.toHaveBeenCalled();
  expect(writes).toEqual([]);
});
