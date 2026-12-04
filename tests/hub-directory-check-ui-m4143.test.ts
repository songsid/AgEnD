/**
 * M-4143: Administration → Manage → "Check a person with the directory" (hub-directory-check.js): find a person with the
 * admin people search, ask the directory now, and say the answer inline. en and zh-TW, as the user worded them.
 */
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
let ui: any, words: any;
const pages: AppPage[] = [];
beforeAll(async () => { const p = page(); ui = await import("/ui/js/hub-directory-check.js"); words = await import("/assets/app-i18n.js"); p.restore(); });
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } vi.restoreAllMocks(); });
const DANA = { person: { realm: "corp", objectId: "0d7a7c1e-1111-4111-8111-111111111111" }, login: "dana", displayName: "Dana Example" };
async function mount(language = "en", answer: any = { ok: true, eligible: true, sessionsEnded: 0 }) {
  const p = page({ url: "http://127.0.0.1/ui/hub/admin", storage: { agend_lang: language } }); pages.push(p); words.setLang(language, { store: false });
  const c = { searchAllowedPeople: vi.fn(async () => ({ ok: true, people: [DANA] })), checkPersonWithDirectory: vi.fn(async () => answer) };
  await p.mount(h(ui.HubDirectoryCheckCard, { client: c })); await settle(10);
  return { p, c };
}
async function pickDana(p: AppPage) {
  const input = p.root.querySelector("#hubDirectoryCheckPerson") as any;
  input.value = "dana"; fire(input, "input");
  await new Promise((r) => setTimeout(r, 350)); await settle(10);
  fire(p.root.querySelector(".hub-group-hits button"), "click"); await settle(5);
}
const go = (p: AppPage) => p.root.querySelector("button.hub-directory-check-go") as any;

it.each([
  ["en", "Check a person with the directory", "Use when someone left or was disabled in the directory; otherwise the Hub re-checks everyone every 12\u00a0hours.", "Check with directory now"],
  ["zh-TW", "向組織目錄確認人員", "有人離職或在組織目錄被停用時使用；平常 Hub 每\u00a012\u00a0小時會自動重新確認所有人。", "立即向組織目錄確認"],
])("%s: the title, the lead line, and the button once a person is picked", async (language, title, lead, button) => {
  const { p, c } = await mount(language);
  expect(p.root.querySelector("h3")?.textContent).toBe(title);
  expect(p.root.querySelector(".hub-directory-check > p.note")?.textContent).toBe(lead);
  expect(go(p)).toBeNull();                                         // nobody picked yet
  await pickDana(p);
  expect(c.searchAllowedPeople).toHaveBeenCalledWith("dana");
  expect(go(p)?.textContent).toBe(button);
  expect(p.root.querySelector(".hub-directory-check-person strong")?.textContent).toBe("Dana Example");
  // Shown once: the pick clears the search (its field and its hits).
  expect(p.root.querySelectorAll(".hub-group-hits li")).toHaveLength(0);
  expect((p.root.querySelector("#hubDirectoryCheckPerson") as any).value).toBe("");
});

it.each([
  ["en", { ok: true, eligible: true, sessionsEnded: 0 }, "eligible", "Dana Example can still use the Hub."],
  ["en", { ok: true, eligible: false, sessionsEnded: 2 }, "not-eligible", "Dana Example can no longer use the Hub and has been signed out."],
  ["en", { ok: true, eligible: false, sessionsEnded: 0 }, "not-eligible", "Dana Example can no longer use the Hub; they weren’t signed in."],
  ["zh-TW", { ok: true, eligible: true, sessionsEnded: 0 }, "eligible", "Dana Example 仍可使用 Hub。"],
  ["zh-TW", { ok: true, eligible: false, sessionsEnded: 1 }, "not-eligible", "Dana Example 已不能使用 Hub，已將其登出。"],
  ["zh-TW", { ok: true, eligible: false, sessionsEnded: 0 }, "not-eligible", "Dana Example 已不能使用 Hub；目前沒有登入。"],
  ["en", { ok: false, status: 503, code: "unavailable" }, "error", "The directory didn’t answer. Nothing changed; try again later."],
  ["en", { ok: false, status: 403, code: "forbidden" }, "error", "Only an administrator can do this."],
  ["zh-TW", { ok: false, status: 429, code: "backpressure" }, "error", "組織目錄忙碌中，請稍後再試。"],
] as const)("%s: %j is said inline", async (language, answer, kind, text) => {
  const { p, c } = await mount(language, answer);
  await pickDana(p);
  fire(go(p), "click"); await settle(10);
  expect(c.checkPersonWithDirectory).toHaveBeenCalledWith(`${DANA.person.realm}/${DANA.person.objectId}`);
  const out = p.root.querySelector("[data-result]") as any;
  expect([out?.getAttribute("data-result"), out?.textContent]).toEqual([kind, text]);
});

it("one check at a time: the button waits while the directory is asked", async () => {
  let release!: (v: unknown) => void;
  const { p, c } = await mount();
  c.checkPersonWithDirectory.mockImplementation(() => new Promise((r) => { release = r; }));
  await pickDana(p);
  fire(go(p), "click"); await settle(5);
  expect([go(p).disabled, go(p).textContent]).toEqual([true, "Checking…"]);
  fire(go(p), "click"); await settle(5);
  expect(c.checkPersonWithDirectory).toHaveBeenCalledTimes(1);
  release({ ok: true, eligible: true, sessionsEnded: 0 }); await settle(10);
  expect([go(p).disabled, go(p).textContent]).toEqual([false, "Check with directory now"]);
});
