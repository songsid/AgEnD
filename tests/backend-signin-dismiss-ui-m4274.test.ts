/** M-4274: Needs you's "Not using it" on an installer-selected CLI: asks first, then posts `dismiss` once; never on a kept sign-in's item. */
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
let p: AppPage, app: any, panel: any, i18n: any, confirmation: any;
beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19280/ui/needs", storage: { agend_tour_done: "1" } });
  (globalThis as any).confirm = undefined;
  app = await import("/assets/app-store.js");
  i18n = await import("/assets/app-i18n.js");
  panel = await import("/ui/js/panel-needs.js");
  confirmation = await import("/assets/ui-confirm.js");
  const nav = await import("/assets/app-nav.js"); nav.startRouter(p.window);
});
afterAll(async () => { await p.unmount(); p.restore(); delete (globalThis as any).fetch; i18n.setLang("en"); });
const buttons = () => [...p.root.querySelectorAll("button")] as any[];
const item = (extra: object) => ({ id: "backend-signin:kiro-cli:1", type: "backend", instance: "", reason: "backend_signin", detail: "kiro-cli", since: Date.now(), ...extra });

it.each([["en", "Not using it", "Stop asking about kiro-cli?", "Stop asking"], ["zh-TW", "不使用", "不再提醒 kiro-cli？", "不再提醒"]])("%s: asks first, Cancel posts nothing, confirm posts dismiss once", async (lang, label, title, confirmLabel) => {
  const fetch = vi.fn(async () => ({ ok: true, json: async () => ({}) })); (globalThis as any).fetch = fetch;
  await p.unmount(); i18n.setLang(lang); panel.claims.set({ acks: {}, prompts: {} });
  app.appStore.set({ ready: true, needsLoaded: true, proposals: [], instances: [], needs: [item({ signInChecklist: { backend: "kiro-cli" } })] });
  await p.mount(h(panel.NeedsPanel, { route: { panel: "needs" }, navKey: `needs:m4274:${lang}` })); await settle(4);
  const button = () => buttons().find(b => b.textContent.trim() === label);
  expect(button()).toBeTruthy();
  fire(button(), "click"); await settle();
  const asked = confirmation.confirmStore.get().queue;
  expect(asked).toHaveLength(1); expect(asked[0]).toMatchObject({ title, confirmLabel }); expect(asked[0].message).toContain("kiro-cli");
  confirmation.answerConfirm(asked[0].id, false); await settle();
  expect(fetch).not.toHaveBeenCalled();
  fire(button(), "click"); await settle();
  confirmation.answerConfirm(confirmation.confirmStore.get().queue[0].id, true); await settle(4);
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = (fetch.mock.calls as any)[0];
  expect(url).toBe("/ui/browser-backend-signins"); expect(init.method).toBe("POST"); expect(JSON.parse(init.body)).toEqual({ operation: "dismiss", backend: "kiro-cli" });
  expect(button().disabled).toBe(true);   // claimed until the server's next list drops it
});

it("a kept sign-in's item (no checklist CLI) offers no dismiss", async () => {
  (globalThis as any).fetch = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
  await p.unmount(); i18n.setLang("en"); panel.claims.set({ acks: {}, prompts: {} });
  app.appStore.set({ ready: true, needsLoaded: true, proposals: [], instances: [], needs: [item({ id: "keepalive:expired:codex::1", detail: "Codex sign-in ended", keepAlive: true, signIn: { backend: "codex" } })] });
  await p.mount(h(panel.NeedsPanel, { route: { panel: "needs" }, navKey: "needs:m4274:keepalive" })); await settle(4);
  expect(buttons().some(b => b.textContent.trim() === "Not using it")).toBe(false);
  expect(buttons().some(b => b.textContent.trim() === "Connect account")).toBe(true);
});

it("two clicks, both confirmed: one dismiss is posted", async () => {
  let release!: () => void;
  const fetch = vi.fn(() => new Promise(r => { release = () => r({ ok: true, json: async () => ({}) }); })); (globalThis as any).fetch = fetch;
  await p.unmount(); i18n.setLang("en"); panel.claims.set({ acks: {}, prompts: {} });
  app.appStore.set({ ready: true, needsLoaded: true, proposals: [], instances: [], needs: [item({ signInChecklist: { backend: "kiro-cli" } })] });
  await p.mount(h(panel.NeedsPanel, { route: { panel: "needs" }, navKey: "needs:m4274:twice" })); await settle(4);
  const button = () => buttons().find(b => b.textContent.trim() === "Not using it");
  fire(button(), "click"); fire(button(), "click"); await settle();
  for (const q of [...confirmation.confirmStore.get().queue]) { confirmation.answerConfirm(q.id, true); await settle(); }
  expect(fetch).toHaveBeenCalledTimes(1); release(); await settle(4);
});

it("review: the button stays claimed through unrelated store updates until Needs you drops the item", async () => {
  (globalThis as any).fetch = vi.fn(async () => ({ ok: true, json: async () => ({}) }));
  await p.unmount(); i18n.setLang("en"); panel.claims.set({ acks: {}, prompts: {} });
  const listed = item({ signInChecklist: { backend: "kiro-cli" } });
  app.appStore.set({ ready: true, needsLoaded: true, proposals: [], instances: [], needs: [listed] });
  await p.mount(h(panel.NeedsPanel, { route: { panel: "needs" }, navKey: "needs:m4274:claim" })); await settle(4);
  const button = () => buttons().find(b => b.textContent.trim() === "Not using it");
  fire(button(), "click"); await settle();
  confirmation.answerConfirm(confirmation.confirmStore.get().queue[0].id, true); await settle(4);
  expect(button().disabled).toBe(true);
  app.appStore.set({ ...app.appStore.get(), needs: [listed, item({ id: "other", detail: "codex" })] }); await settle(4);   // an unrelated update
  expect(button().disabled).toBe(true);
  app.appStore.set({ ...app.appStore.get(), needs: [] }); await settle(4);
  expect(Object.keys(panel.claims.get().acks)).toEqual([]);
});
