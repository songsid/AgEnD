import { afterEach, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const pending = { id: "a".repeat(32), state: "pending", remaining_ms: 60000, summary: ["fleet.instances.kid3: deleted"] };
const agents = ["kid3", "keep"].map(name => ({ name, backend: "codex", status: "stopped", state: "idle" }));
let browser: AppPage | undefined, confirm: typeof import("/ui/js/settings-confirm.js") | undefined;

afterEach(async () => {
  confirm?.resetConfirmations();
  if (browser) { await browser.unmount(); browser.restore(); }
  vi.unstubAllGlobals();
});

async function submit({ held = true, language = "zh-TW", topic }: { held?: boolean; language?: string; topic: object }) {
  const p = browser = page({ url: "http://localhost/ui/chat/kid3", storage: { agend_last_instance: "kid3", agend_tour_done: "1" } });
  const app = await import("/assets/app-store.js");
  const nav = await import("/assets/app-nav.js");
  const { setLang } = await import("/assets/app-i18n.js");
  const { PendingChanges } = await import("/assets/app-shell.js");
  const { Toasts } = await import("/assets/ui-toast.js");
  const chat = await import("/ui/js/panel-chat.js");
  const confirmations = confirm = await import("/ui/js/settings-confirm.js");
  const result = { deleted: "kid3", ...topic };
  const fetch = vi.fn(async (url: string) => {
    const deleting = url === "/ui/instances/kid3/delete";
    return { ok: true, status: deleting && held ? 202 : 200, json: async () =>
      deleting ? (held ? { result: "pending_confirmation", pending_change: pending } : result) : { messages: [] } };
  });
  vi.stubGlobal("fetch", fetch);
  setLang(language, { store: false });
  chat.boot({ stream: { on: () => () => {} }, boot: null, deps: { fetch } });
  app.applyStatus({ instances: agents });
  nav.startRouter(p.window);
  function Screen() {
    const state = app.useStore(nav.navStore);
    return h("main", {}, h(chat.ChatPanel, { route: state.route, navKey: state.seq }), h(PendingChanges, {}), h(Toasts, {}));
  }
  await p.mount(h(Screen, {}));
  p.root.querySelector(".panel-head .menu > button").click(); await settle();
  p.root.querySelectorAll('[role="menuitem"]').find((node: HTMLElement) => /Delete|刪除/.test(node.textContent || "")).click();
  await settle();
  const input = p.root.querySelector("dialog input");
  input.value = "delete kid3"; fire(input, "input"); await settle();
  p.root.querySelector("dialog .btn-danger").click(); await settle(5);
  expect(fetch.mock.calls.some(([url]) => url === "/ui/instances/kid3/delete")).toBe(true);
  const apply = async () => {
    app.applyStatus({ instances: agents.slice(1) });
    await settle(3);
    expect(p.root.textContent).not.toMatch(/No instance called|沒有叫「kid3」的 Agent/);
    await confirmations.track({ ...pending, state: "applied", outcome: { result } });
    await settle(5);
  };
  return { p, nav, apply };
}

it("shows held deletion in the confirmation card and leaves the deleted chat after the dialog unmounts", async () => {
  const { p, nav, apply } = await submit({ topic: { topic_deleted: false, topic_note: "kid3 的主題已保留：the agent has no topic", topic_reason: "the agent has no topic" } });
  expect(p.root.querySelector("dialog")).toBeNull();
  expect(nav.navStore.get().route.instance).toBe("kid3");
  expect(p.root.querySelector(".toast")).toBeNull();
  await apply();
  const card = p.root.querySelector(".pending-card.applied");
  expect(card.textContent).toContain("已確認並套用");
  expect(card.textContent).toContain("kid3 已刪除");
  expect(card.textContent).not.toMatch(/主題已保留|the agent has no topic/);
  expect(p.root.querySelector(".toast")).toBeNull();
  expect(nav.navStore.get().route).toEqual({ panel: "chat", instance: null });
  expect(localStorage.getItem("agend_last_instance")).not.toBe("kid3");
});

it("localizes a kept topic without redirecting a chat opened while the delete was pending", async () => {
  const { p, nav, apply } = await submit({ topic: { topic_deleted: false, topic_reason: "the Discord bot lacks the Manage Channels permission" } });
  nav.navigate("/ui/chat/keep"); await settle();
  await apply();
  expect(nav.navStore.get().route.instance).toBe("keep");
  expect(p.root.querySelector(".pending-card.applied").textContent).toContain("這個主題的機器人沒有刪除權限，因此已保留。");
  expect(p.root.querySelector(".toast")).toBeNull();
});

it("uses a single toast with the localized topic outcome for an immediate delete", async () => {
  const { p, nav } = await submit({ held: false, language: "en", topic: { topic_deleted: true, topic_note: "server copy" } });
  const toasts = p.root.querySelectorAll(".toast");
  expect(toasts).toHaveLength(1);
  expect(toasts[0].textContent).toBe("kid3 was deleted · kid3's topic was deleted too.");
  expect(nav.navStore.get().route).toEqual({ panel: "chat", instance: null });
});
