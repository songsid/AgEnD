import { afterEach, expect, it, vi } from "vitest";
import { fire, settle } from "./helpers/mini-dom.js";
import type { AppPage } from "./helpers/app-harness.js";

let page: AppPage;
afterEach(async () => { await page.unmount(); page.restore(); vi.unstubAllGlobals(); });

async function mount(options: { guest?: boolean; temporary?: boolean; settings?: boolean } = {}) {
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
  function View() {
    const data = ui.useReplyLists();
    return h(ui.QuickReplies, { lists: data, scope: ui.replyKey(data, "a", ["ops"]), send, insert, draft: "third", settings: options.settings });
  }
  await page.mount(h(View, {}));
  const q = (sel: string) => page.root.querySelector(sel);
  const click = async (sel: string) => { fire(q(sel), "click"); await settle(); };
  return { q, click, send, insert, writes };
}
it("sends full text, inserts without sending and adds to the inherited list", async () => {
  const { q, click, send, insert, writes } = await mount();
  expect(q(".qr-chip").textContent.trim()).toBe("👋".repeat(40));
  await click(".qr-chip");
  expect(send).toHaveBeenCalledWith("👋".repeat(45));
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
