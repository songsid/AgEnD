/**
 * M-4143: Administration → Manage → "Check a person with the directory" (hub-directory-check.js): find a person with the
 * admin people search, ask the directory now, and say the answer inline. en and zh-TW, as the user worded them.
 */
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
let ui: any, words: any;
const pages: AppPage[] = [];
beforeAll(async () => { const p = page(); ui = await import("/ui/js/hub-directory-check.js"); words = await import("/assets/app-i18n.js"); p.restore(); });
let rig: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } vi.restoreAllMocks(); await rig?.close(); rig = undefined; });
const DANA = { person: { realm: "corp", objectId: "0d7a7c1e-1111-4111-8111-111111111111" }, login: "dana", displayName: "Dana Example" };
async function mount(language = "en", answer: any = { ok: true, eligible: true, sessionsEnded: 0 }) {
  const p = page({ url: "http://127.0.0.1/ui/hub/admin", storage: { agend_lang: language } }); pages.push(p); words.setLang(language, { store: false });
  const c = { searchKnownPeople: vi.fn(async () => ({ ok: true, people: [DANA] })), checkPersonWithDirectory: vi.fn(async () => answer) };
  await p.mount(h(ui.HubDirectoryCheckCard, { client: c })); await settle(10);
  return { p, c };
}
async function pickDana(p: AppPage, q = "dana") {
  const input = p.root.querySelector("#hubDirectoryCheckPerson") as any;
  input.value = q; fire(input, "input");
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
  expect(c.searchKnownPeople).toHaveBeenCalledWith("dana");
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

// Prism (#4797): the card must find someone the directory has already disabled or removed. The directory's people search
// leaves both out, so the card searches the people the Hub knows. A real Hub (HTTP + SQLite), the real routes, the card mounted.
it.each([
  ["disabled in the directory", (r: any) => r.setEligible("dana.lee", false)],
  ["removed from the directory", (r: any) => r.people.delete("dana.lee")],
] as const)("real Hub: a person %s is still found, picked and checked; the search reads no directory", async (_what, change) => {
  rig = await s3bRig();
  rig.addPerson("dana.lee", "Dana Lee"); rig.addPerson("alex.chen", "Alex Chen");
  const dana = await rig.signIn("dana.lee"); await rig.signIn("alex.chen"); const admin = await rig.signIn("admin");
  change(rig);
  const r = rig;
  const client = {
    searchKnownPeople: vi.fn(async (q: string) => (await r.call(admin, "POST", "/hub/v1/admin/people/known", { q })).json),
    checkPersonWithDirectory: vi.fn(async (person: string) => { const a = await r.call(admin, "POST", "/hub/v1/admin/people/check", { person }); return a.status === 200 ? a.json : { ok: false, status: a.status, ...a.json }; }),
  };
  const p = page({ url: "http://127.0.0.1/ui/hub/admin", storage: { agend_lang: "en" } }); pages.push(p); words.setLang("en", { store: false });
  await p.mount(h(ui.HubDirectoryCheckCard, { client })); await settle(10);
  const before = r.directoryCalls;
  await pickDana(p, "dana");
  await new Promise((y) => setTimeout(y, 100)); await settle(10);
  expect(r.directoryCalls).toBe(before);                                      // found from the Hub's own rows
  expect(p.root.querySelector(".hub-directory-check-person strong")?.textContent).toBe("Dana Lee");
  fire(go(p), "click");
  for (let k = 0; k < 50 && !p.root.querySelector("[data-result]"); k++) { await new Promise((y) => setTimeout(y, 20)); await settle(5); }
  const out = p.root.querySelector("[data-result]") as any;
  expect([out?.getAttribute("data-result"), out?.textContent]).toEqual(["not-eligible", "Dana Lee can no longer use the Hub and has been signed out."]);
  expect((await r.call(dana, "GET", "/hub/v1/rooms?v=2")).status).toBe(401);  // their session ended
  // Already marked disabled (the check above, or the 12-hour refresh): still found, so it can be checked again.
  expect((await client.searchKnownPeople("dana")).people.map((x: any) => [x.login, x.status])).toEqual([["dana.lee", "disabled"]]);
});

it("real Hub: the known-people search is for administrators, needs a query, and never names someone who never signed in", async () => {
  rig = await s3bRig();
  rig.addPerson("dana.lee", "Dana Lee"); rig.addPerson("never.here", "Never Here");
  const dana = await rig.signIn("dana.lee"); const admin = await rig.signIn("admin");
  expect((await rig.call(dana, "POST", "/hub/v1/admin/people/known", { q: "dana" })).status).toBe(403);
  expect((await rig.call(admin, "POST", "/hub/v1/admin/people/known", { q: "" })).status).toBe(400);
  expect((await rig.call(admin, "POST", "/hub/v1/admin/people/known", { q: "x".repeat(65) })).status).toBe(400);
  expect((await rig.call(admin, "POST", "/hub/v1/admin/people/known", { q: "dana", more: 1 })).status).toBe(400);
  const found = (await rig.call(admin, "POST", "/hub/v1/admin/people/known", { q: "LEE" })).json;
  expect(found.people.map((x: any) => [x.login, x.displayName, x.status])).toEqual([["dana.lee", "Dana Lee", "active"]]);
  expect((await rig.call(admin, "POST", "/hub/v1/admin/people/known", { q: "never" })).json.people).toEqual([]);
});

// The user-visible point of Prism's P2 (#4797): the Hub has already marked the person disabled (the 12-hour re-check
// found them gone, so they are signed out), and the administrator opens the card afterwards. The card still finds them.
it("real Hub: the card finds a person the Hub has already marked disabled, and checks them", async () => {
  rig = await s3bRig();
  const danaKey = rig.addPerson("dana.lee", "Dana Lee");
  await rig.signIn("dana.lee"); const admin = await rig.signIn("admin");
  rig.setEligible("dana.lee", false);
  await rig.refreshPerson("dana.lee");                                        // the background re-check: disabled, signed out
  expect((rig.db.prepare("SELECT status FROM hub_people WHERE person=?").get(`${danaKey.realm}/${danaKey.objectId}`) as { status: string }).status).toBe("disabled");
  const r = rig;
  const client = {
    searchKnownPeople: async (q: string) => (await r.call(admin, "POST", "/hub/v1/admin/people/known", { q })).json,
    checkPersonWithDirectory: async (person: string) => { const a = await r.call(admin, "POST", "/hub/v1/admin/people/check", { person }); return a.status === 200 ? a.json : { ok: false, status: a.status }; },
  };
  const p = page({ url: "http://127.0.0.1/ui/hub/admin", storage: { agend_lang: "en" } }); pages.push(p); words.setLang("en", { store: false });
  await p.mount(h(ui.HubDirectoryCheckCard, { client })); await settle(10);
  await pickDana(p, "dana");
  expect(p.root.querySelector(".hub-directory-check-person strong")?.textContent).toBe("Dana Lee");
  fire(go(p), "click");
  for (let k = 0; k < 50 && !p.root.querySelector("[data-result]"); k++) { await new Promise((y) => setTimeout(y, 20)); await settle(5); }
  const out = p.root.querySelector("[data-result]") as any;
  expect([out?.getAttribute("data-result"), out?.textContent]).toEqual(["not-eligible", "Dana Lee can no longer use the Hub; they weren’t signed in."]);
});

// #4802 (the directory rig): an administrator who checks themselves and is found disabled ends their own session in that
// very check. That is the check's own result: it is audited and answered, and their next request is refused.
it("real Hub: an administrator's check on themselves that finds them disabled is answered and audited, then they are signed out", async () => {
  rig = await s3bRig();
  const admin = await rig.signIn("admin");
  rig.setEligible("admin", false);
  expect((await rig.call(admin, "GET", "/hub/v1/admin/overview")).status).toBe(200);                 // kept until the Hub checks
  const checked = await rig.call(admin, "POST", "/hub/v1/admin/people/check", { person: `${rig.admin.realm}/${rig.admin.objectId}` });
  expect([checked.status, checked.json]).toEqual([200, { eligible: false, sessionsEnded: 1 }]);
  expect(rig.audits.filter((a) => a.action === "person.directory-checked").map((a) => a.reasonCode)).toEqual([`not-eligible:${rig.admin.realm}/${rig.admin.objectId}`]);
  expect((await rig.call(admin, "GET", "/hub/v1/admin/overview")).status).toBe(401);
});

// Prism (#4802): the administrator's authority is checked after the directory answers and before anything is written.
// Signed out while the directory read is pending: nothing is recorded, nobody else is signed out, nothing is audited.
it("real Hub: an administrator signed out while the directory answers writes nothing", async () => {
  rig = await s3bRig();
  const danaKey = rig.addPerson("dana.lee", "Dana Lee"), dana = await rig.signIn("dana.lee"), admin = await rig.signIn("admin");
  const danaId = `${danaKey.realm}/${danaKey.objectId}`, adminId = `${rig.admin.realm}/${rig.admin.objectId}`;
  rig.setEligible("dana.lee", false);
  let release!: () => void; const held = new Promise<void>((y) => { release = y; }); let entered!: () => void; const started = new Promise<void>((y) => { entered = y; });
  const real = rig.directory.checkEligibility.bind(rig.directory);
  vi.spyOn(rig.directory, "checkEligibility").mockImplementation(async (key) => { if (key.objectId === danaKey.objectId) { entered(); await held; } return real(key); });
  const checking = rig.call(admin, "POST", "/hub/v1/admin/people/check", { person: danaId });
  await started;
  rig.db.prepare("UPDATE hub_sessions SET state='ended' WHERE person=?").run(adminId);           // the administrator is signed out meanwhile
  release();
  expect((await checking).status).not.toBe(200);
  expect(rig.db.prepare("SELECT status FROM hub_people WHERE person=?").get(danaId)).toEqual({ status: "active" });
  expect((await rig.call(dana, "GET", "/hub/v1/rooms?v=2")).status).toBe(200);
  expect(rig.audits.filter((a) => a.action === "person.directory-checked")).toEqual([]);
});
