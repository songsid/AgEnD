import { afterEach, expect, it, vi } from "vitest";
import { fire, settle } from "./helpers/mini-dom.js";
import type { AppPage } from "./helpers/app-harness.js";

let page: AppPage;
afterEach(async () => { await page.unmount(); page.restore(); vi.unstubAllGlobals(); });

async function mount(options: { legacy?: boolean; guest?: boolean; temporary?: boolean; settings?: boolean; limit?: number; replies?: string[] } = {}) {
  vi.resetModules();
  const { h, page: create } = await import("./helpers/app-harness.js");
  page = create();
  const lists = { [options.guest ? "agent:a" : "team:ops"]: options.replies ?? ["👋".repeat(45), "second"] };
  const view: { rev: number; values: Record<string, unknown> } = { rev: 1, values: { "chat.quickReplies": lists } };
  if (options.limit !== undefined) view.values["chat.quickRepliesLimit"] = options.limit;   // M-4755
  const sets: any[] = [];
  page.document.documentElement.setAttribute("data-prefs", JSON.stringify(view));
  if (options.guest) page.document.body.dataset.tier = "guest";
  if (options.temporary) page.document.body.dataset.webTransport = "poll";
  const writes: any[] = [];
  vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
    const set = JSON.parse(String(init.body)).set;
    sets.push(set);
    if (Object.hasOwn(set, "chat.quickRepliesLimit")) {   // M-4755: the admin's limit (null: back to the default)
      if (set["chat.quickRepliesLimit"] === null) delete view.values["chat.quickRepliesLimit"]; else view.values["chat.quickRepliesLimit"] = set["chat.quickRepliesLimit"];
      view.rev++;
      return { ok: true, json: async () => view };
    }
    const patch = set["chat.quickReplies"];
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
  return { q, click, send, insert, writes, post, composer, sets };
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
it("#6064 guests can insert without sending or changing a list", async () => {
  const { q, click, insert, send, sets } = await mount({ guest: true, replies: ["Hello"] });
  expect(q(".qr-add")).toBeNull();
  expect(q(".qr-chip").draggable).toBeFalsy();
  fire(q(".qr-chip"), "contextmenu");
  await settle();
  expect(page.root.querySelectorAll(".qr-menu button")).toHaveLength(1);
  await click(".qr-menu button");
  expect(insert).toHaveBeenCalledWith("Hello");
  expect(send).not.toHaveBeenCalled();
  expect(sets).toEqual([]);
});
it("#6064 guests get no settings or limit controls", async () => {
  expect((await mount({ guest: true, settings: true })).q(".qr")).toBeNull();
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

// ── M-4755: the admin's limit per list (1–10, default 3) ──
it("M-4755: the chip row's + follows the limit; a list at the limit has none", async () => {
  const at2 = await mount({ limit: 2 });
  expect(at2.q(".qr-add"), "2 of 2: no +").toBeNull();
  await page.unmount(); page.restore();
  const of5 = await mount({ limit: 5, replies: ["a", "b", "c", "d"] });
  expect(of5.q(".qr-add"), "4 of 5: +").not.toBeNull();
  await of5.click(".qr-add");
  expect(of5.writes).toEqual([{ "team:ops": ["a", "b", "c", "d", "third"] }]);
  expect(of5.q(".qr-add"), "5 of 5: none").toBeNull();
});

it("M-4755: lowered under a list's length, Settings keeps every reply, hides none, offers no + and says why", async () => {
  const { q, click, writes } = await mount({ settings: true, limit: 2, replies: ["a", "b", "c", "d"] });
  expect(page.root.querySelectorAll(".qr-row").length, "all four kept").toBe(4);
  expect(q(".qr-add")).toBeNull();
  expect(q(".qr-over").textContent).toBe("This list has more than 2 replies. Remove some to add new ones.");
  expect(q(".qr-settings small:not(.qr-over)").textContent).toContain("Save up to 2 messages");
  // Editing, moving and removing still work: a removal saves the shorter list.
  fire(page.root.querySelectorAll(".qr-row")[3].querySelectorAll("button")[3], "click");
  await settle();
  expect(writes).toEqual([{ "team:ops": ["a", "b", "c"] }]);
  void click;
});

it("M-4755: an admin sets the limit for every list from Settings (1–10; 3 is stored as no choice)", async () => {
  const { q, sets } = await mount({ settings: true });
  const select = q(".qr-limit select");
  expect([select.value, select.querySelectorAll("option").length, q(".qr-limit small").textContent]).toEqual(["3", 10, "Applies to every agent and team."]);
  select.value = "6"; fire(select, "change"); await settle();
  select.value = "3"; fire(select, "change"); await settle();
  expect(sets).toEqual([{ "chat.quickRepliesLimit": 6 }, { "chat.quickRepliesLimit": null }]);
});

it("M-4755: a new limit redraws the list at once (its copy, its +), though the lists themselves didn't change", async () => {
  const { q, sets } = await mount({ settings: true, limit: 2 });
  const copy = () => q(".qr-settings small:not(.qr-over)").textContent;
  expect([copy(), q(".qr-add")]).toEqual(["Save up to 2 messages, each up to 2,000 characters. Slash commands aren’t supported.", null]);
  const select = q(".qr-limit select");
  select.value = "6"; fire(select, "change"); await settle();
  expect(sets).toEqual([{ "chat.quickRepliesLimit": 6 }]);
  expect([copy(), !!q(".qr-add"), q(".qr-limit select").value]).toEqual(["Save up to 6 messages, each up to 2,000 characters. Slash commands aren’t supported.", true, "6"]);
  // Again, now that the page holds the host's very lists object: only the limit moves, and the copy still follows.
  q(".qr-limit select").value = "4"; fire(q(".qr-limit select"), "change"); await settle();
  expect([copy(), q(".qr-limit select").value]).toEqual(["Save up to 4 messages, each up to 2,000 characters. Slash commands aren’t supported.", "4"]);
});

it("M-4755: no picker without write access (a temporary link) and none outside Settings", async () => {
  expect((await mount({ settings: true, temporary: true })).q(".qr-limit")).toBeNull();
  await page.unmount(); page.restore();
  expect((await mount()).q(".qr-limit")).toBeNull();
});
