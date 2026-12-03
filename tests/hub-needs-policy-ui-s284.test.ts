/**
 * M-4097 P3 (S-284), Prism #4752 4: Needs you shows the full text of each choice before the press (exactly the text the
 * press saves, as in P2's chat card), with the titles as the buttons; a press posts only the choice id and level.
 */
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { hubPolicyFallback } from "../src/hub/member/policy-offer.js";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";

type Req = { method: string; url: string; body: any };
let reqs: Req[] = [];
let answer = { ok: true, status: 200, body: { ok: true, code: "saved" } as Record<string, unknown> };
const fetchFake = async (url: string, init: any = {}) => {
  reqs.push({ method: init.method || "GET", url, body: init.body ? JSON.parse(init.body) : null });
  const a = answer; return { ok: a.ok, status: a.status, json: async () => a.body };
};
let p: AppPage, N: any, app: any, i18n: any;
beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19280/ui/needs", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fetchFake;
  app = await import("/assets/app-store.js"); app.appStore.set({ proposals: [] });
  i18n = await import("/assets/app-i18n.js");
  N = await import("/ui/js/panel-needs.js");
});
afterAll(() => { p.restore(); delete (globalThis as any).fetch; });
beforeEach(async () => { await p.unmount(); reqs = []; answer = { ok: true, status: 200, body: { ok: true, code: "saved" } }; });

it.each(["en", "zh-TW"] as const)("%s: each choice's full text is shown before the press; the press sends id and level only", async (lang) => {
  i18n.setLang(lang, { store: false });
  const choices = hubPolicyFallback(lang).map(c => ({ level: c.level, title: c.title, text: c.text }));
  app.appStore.set({ ready: true, needsLoaded: true, instances: [], needs: [{ id: "hub-policy:desk:h1", type: "hub", instance: "desk", owner: "dc",
    reason: "hub_policy_setup", detail: "", since: Date.now() - 60_000, hubPolicy: { holdId: "h1", count: 1, expiresAt: Date.now() + 3_600_000, choiceId: "fb1", choices } }] });
  await p.mount(h(N.NeedsPanel, { route: { panel: "needs" }, navKey: `needs:|1|${lang}` })); await settle(4);
  const shown = [...p.root.querySelectorAll("pre.n-policy-text")].map((el: any) => el.textContent);
  expect(shown).toEqual(choices.map(c => c.text));
  const buttons = [...p.root.querySelectorAll("button")].filter((b: any) => choices.some(c => b.textContent === c.title));
  expect(buttons.map((b: any) => b.textContent)).toEqual(choices.map(c => c.title));
  buttons[1].click(); await settle(4);
  expect(reqs.filter(r => r.url === "/ui/needs/hub-policy").map(r => r.body)).toEqual([{ agent: "desk", id: "fb1", level: choices[1]!.level }]);
  expect(p.root.textContent).toContain(lang === "en" ? "1 Hub question is waiting" : "Hub 上有 1 個問題在等");
  i18n.setLang("en", { store: false });
});

// The isolated acceptance walk (#4752, 390 px phone): the one-line toast cut the refusal to "…in Sign-in st…", and a tap
// dismisses it. Each outcome is a detail toast, read whole: the refusal tells an administrator what to do next.
it.each([
  [403, "verification-required", "Verify your administrator identity in Sign-in status, then choose again.", "toast err toast-detail"],
  [403, "forbidden", "Only a Fleet administrator can save this.", "toast err toast-detail"],
  [200, "saved", "Saved. The waiting questions go to the agent now.", "toast ok toast-detail"],
] as const)("a %s %s press says so in a toast that wraps", async (status, code, text, cls) => {
  i18n.setLang("en", { store: false });
  answer = { ok: status === 200, status, body: status === 200 ? { ok: true, code } : { error: code, code } };
  const { Toasts } = await import("/assets/ui-toast.js") as any;
  const choices = hubPolicyFallback("en").map(c => ({ level: c.level, title: c.title, text: c.text }));
  app.appStore.set({ ready: true, needsLoaded: true, instances: [], needs: [{ id: `hub-policy:desk:${code}`, type: "hub", instance: "desk", owner: "dc",
    reason: "hub_policy_setup", detail: "", since: Date.now() - 60_000, hubPolicy: { holdId: code, count: 1, expiresAt: Date.now() + 3_600_000, choiceId: `fb-${code}`, choices } }] });
  await p.mount(h("div", null, h(N.NeedsPanel, { route: { panel: "needs" }, navKey: `needs:|${code}` }), h(Toasts, null))); await settle(4);
  const button = [...p.root.querySelectorAll("button")].find((b: any) => b.textContent === choices[1]!.title) as any;
  button.click(); await settle(6);
  const toast = [...p.root.querySelectorAll(".toast")].at(-1) as any;
  expect([toast?.textContent, toast?.className]).toEqual([text, cls]);
});
