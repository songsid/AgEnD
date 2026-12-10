/**
 * M-4297: the Accounts row's note for a Team or Enterprise Claude login near its stored end date, in the CLI's words:
 * "may end between X and Y" until X, then "can end at any time until Y". Never on a row that needs reconnecting, a
 * setup-token row, or a paired computer's row; nothing once Y has passed.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";

const DAY = 86_400_000;
const used = { agents: [], classic: [], fleetDefault: false };
const iso = (ms: number) => new Date(ms).toISOString();
const NOW = Date.now();
const VIEW = () => ({ clis: [
  { backend: "claude-code", profiles: true, installed: true, fleetDefault: null, agents: [],
    rows: [
      { scope: { kind: "host" }, backend: "claude-code", profile: null, state: "usable", signIn: true, usedBy: used, loginEnds: { from: iso(NOW + 6 * DAY), to: iso(NOW + 9 * DAY) } },
      { scope: { kind: "host" }, backend: "claude-code", profile: "near", state: "usable", signIn: true, usedBy: used, loginEnds: { from: iso(NOW - DAY), to: iso(NOW + 2 * DAY) } },
      { scope: { kind: "host" }, backend: "claude-code", profile: "past", state: "usable", signIn: true, usedBy: used, loginEnds: { from: iso(NOW - 4 * DAY), to: iso(NOW - DAY) } },
      { scope: { kind: "host" }, backend: "claude-code", profile: "over", state: "not_signed_in", reconnect: true, signIn: true, usedBy: used, loginEnds: { from: iso(NOW - DAY), to: iso(NOW + 2 * DAY) } },
      { scope: { kind: "host" }, backend: "claude-code", profile: "plain", state: "usable", signIn: true, usedBy: used },
      { scope: { kind: "machine", id: "m1", name: "Desk PC", online: true }, backend: "claude-code", profile: "home", state: "usable", signIn: false, usedBy: used, loginEnds: { from: iso(NOW - DAY), to: iso(NOW + 2 * DAY) } },
    ] },
] });
let view: any;
const fetchFake = async (url: string) => ({ ok: true, status: 200, json: async () => (String(url).startsWith("/ui/accounts") ? view : { login: null, targets: [] }) });
let p: AppPage, A: any, S: any, i18n: any, shell: any, clock: any;
beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19283/settings/agents", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fetchFake;
  shell = await import("/assets/app-shell.js"); i18n = await import("/assets/app-i18n.js");
  S = await import("/ui/js/backend-signin.js");
  const store = await import("/assets/app-store.js");
  store.appStore.set({ streamOn: () => () => {} });
  clock = await import("/assets/clock-text.js");
  A = await import("/ui/js/accounts-view.js");
});
afterAll(() => { p.restore(); delete (globalThis as any).fetch; });
beforeEach(async () => {
  await p.unmount(); view = VIEW();
  A.accountsStore.set({ loaded: false, failed: false, view: null });
  S.signInStore.set({ loaded: false, login: null, targets: [], structured: null }); shell.shellStore.set({ dialog: null });
});
async function mount() { await p.mount(h(A.AccountsView, { instances: {}, stageAgent: () => {}, stageDefault: () => {} })); await settle(8); }
const rowOf = (acct: string) => p.root.querySelector(`.s-account-card[data-backend="claude-code"]`).querySelectorAll(".s-account-row").find((r: any) => r.getAttribute("data-account") === acct);
const note = (acct: string) => { const el = rowOf(acct)?.querySelector("[data-login-ends]"); return el ? el.textContent.replace(/\s+/g, " ").trim() : null; };
const at = (ms: number) => clock.dateTimeText(new Date(ms)).replace(/\s+/g, " ");

describe("the Accounts row's \"may end\" note (M-4297)", () => {
  it("before the window: between the two dates; inside it: at any time until the date", async () => {
    i18n.setLang("en", { store: false });
    await mount();
    expect(note("default")).toBe(`This sign-in may end between ${at(Date.parse(view.clis[0].rows[0].loginEnds.from))} and ${at(Date.parse(view.clis[0].rows[0].loginEnds.to))}. Renewing it does not move those dates. Connect the account again before then.`);
    expect(note("near")).toBe(`This sign-in can end at any time until ${at(Date.parse(view.clis[0].rows[1].loginEnds.to))}. Renewing it does not move that date. Connect the account again before then.`);
  });
  it("never once the date passed, on a row needing reconnecting, a row without it, or a paired computer's row; never says ended", async () => {
    i18n.setLang("en", { store: false });
    await mount();
    expect([note("past"), note("over"), note("plain"), note("home")]).toEqual([null, null, null, null]);
    expect(p.root.textContent).not.toMatch(/sign-in (has )?ended/i);
  });
  it("zh-TW", async () => {
    i18n.setLang("zh-TW", { store: false });
    await mount();
    expect(note("near")).toBe(`這個登入隨時可能結束，最晚在 ${at(Date.parse(view.clis[0].rows[1].loginEnds.to))}。續期不會改變這個日期。請在那之前重新連接帳號。`);
    i18n.setLang("en", { store: false });
  });
});
