/**
 * M-4097 P3 (S-284), Prism #4752 4: Needs you shows the full text of each choice before the press (exactly the text the
 * press saves, as in P2's chat card), with the titles as the buttons; a press posts only the choice id and level.
 */
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { hubPolicyFallback } from "../src/hub/member/policy-offer.js";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";

type Req = { method: string; url: string; body: any };
let reqs: Req[] = [];
const fetchFake = async (url: string, init: any = {}) => {
  reqs.push({ method: init.method || "GET", url, body: init.body ? JSON.parse(init.body) : null });
  return { ok: true, status: 200, json: async () => ({ ok: true, code: "saved" }) };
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
beforeEach(async () => { await p.unmount(); reqs = []; });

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
