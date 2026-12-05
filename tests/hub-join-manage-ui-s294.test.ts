// S-294 (M-4105; S-292 inventory part 5, items 20-21): the 「讓成員加入」 card and the join-code text let a `join.manage`
// holder do what the Hub's routes already let them do (codeAdmin, the company-join GET), and refuse a plain member in words
// that name who may. No server permission changes here: the server still answers every read and write.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let company: any, clients: any, words: any, enrol: any;
const pages: AppPage[] = [];
const until = async (fn: () => unknown) => { for (let i = 0; i < 100 && !fn(); i++) await settle(5); expect(fn()).toBeTruthy(); };
beforeAll(async () => {
  const p = page();
  company = await import("/ui/js/hub-company-join.js"); clients = await import("/ui/js/hub-client.js");
  words = await import("/assets/app-i18n.js"); enrol = await import("/ui/js/hub-enrolment-code-strings.js");
  p.restore();
});
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } clients.setHubClient(null); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

type Who = "admin" | "join.manage" | "member";
const sessionOf = (who: Who) => ({
  ok: true, signedIn: true, displayName: "Kim", login: "kim", csrf: "exact-csrf", features: ["company-join-v1", "enrolment-code-v1"],
  admin: who === "admin",
  management: who === "admin" ? ["fleets.manage", "join.manage", "roles.assign", "audit.view", "hub.admin"] : who === "join.manage" ? ["join.manage"] : [],
});
async function mount(who: Who, lang = "en") {
  const p = page({ url: "https://hub.example.test/ui/hub/admin", storage: { agend_lang: lang } }); pages.push(p); words.setLang(lang);
  const calls: any[] = [];
  const c = { stub: false, web: true, onSignedOut: () => () => {}, session: vi.fn(async () => sessionOf(who)),
    enrolmentCodeV1: true, enrolmentCodes: vi.fn(async () => ({ ok: true, codes: [] })), createEnrolmentCode: vi.fn(), revokeEnrolmentCode: vi.fn(),
    // The allowed list: the Hub administrator's only (roles/allowed-list-control.ts) — anyone else is refused.
    groupPolicyV1: true, searchGroups: vi.fn(async () => ({ ok: true, groups: [], truncated: false })), resolveGroup: vi.fn(), previewGroupPolicy: vi.fn(), saveGroupPolicy: vi.fn(),
    groupPolicy: vi.fn(async () => who === "admin" ? { ok: true, groupPolicyV1: true, supported: true, binding: "ready", policy: { realm: "example", generation: "g1", revision: 3, state: "never-enabled", groups: [], denies: [] }, paused: [] }
      : { ok: false, status: 403, code: "denied" }) };
  clients.setHubClient(c);
  // The server as it is: join.manage (and so an administrator) is let in; anyone else gets 403 denied.
  const allowed = who !== "member";
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: any = {}) => {
    calls.push({ path, method: init.method || "GET" });
    if (!allowed) return { ok: false, status: 403, json: async () => ({ ok: false, code: "denied" }) };
    return { ok: true, status: 200, json: async () => ({ ok: true, enabled: true, revision: 4, companyLink: null }) };
  }));
  await p.mount(h(company.CompanyJoinAdminCard, { entry: true, groups: true })); await settle(30);
  return { p, c, calls };
}

describe("who the 「讓成員加入」 card serves (the server's own rule)", () => {
  it("canManageJoining: an administrator, or a join.manage holder; never a plain member or a failed session", () => {
    expect(["admin", "join.manage", "member"].map((w) => company.canManageJoining(sessionOf(w as Who)))).toEqual([true, true, false]);
    expect([company.canManageJoining(null), company.canManageJoining({ ok: false, admin: true }), company.canManageJoining({ ok: true, management: "join.manage" }),
      company.canManageJoining({ ok: true, management: ["fleets.manage"] }), company.canManageJoining({ ok: true, admin: "yes" })]).toEqual([false, false, false, false, false]);
  });
  it.each(["admin", "join.manage"] as const)("%s: the card reads the server's settings and shows its controls, with no refusal", async (who) => {
    const f = await mount(who);
    await until(() => f.p.root.querySelector('li[data-step="1"] input[role="switch"]'));
    expect(f.calls.map((x) => `${x.method} ${x.path}`)).toContain("GET /hub/v1/admin/company-join");
    expect(f.p.root.textContent).not.toContain("Ask your Hub administrator");
    expect(f.p.root.textContent).not.toContain("Manage joining");
    expect(f.p.root.querySelector(".hub-join-card .err")).toBeNull();
    expect(f.p.root.textContent).not.toContain("Could not refresh the Hub settings");
    // Join codes are theirs: step 2's code list (S-306) is read and its Create button is live (step 1 is on). The code module loads
    // lazily, so wait for it (under a loaded machine it can land after the switch).
    const create = () => [...f.p.root.querySelectorAll('li[data-step="2"] button')].find((b: any) => b.textContent === "Create join code") as any;
    await until(() => create());
    expect(f.c.enrolmentCodes).toHaveBeenCalled();
    expect(create().disabled).toBe(false);
  });
  it("admin: step 2 is the allowed-list editor (its read is the administrator's)", async () => {
    const f = await mount("admin");
    await until(() => f.p.root.querySelector(".hub-join-groups-link"));
    expect(f.c.groupPolicy).toHaveBeenCalled();
  });
  it.each(["en", "zh-TW"])("a join.manage holder only: step 2 says the list is the administrator's, and the page never asks for it (%s)", async (lang) => {
    const f = await mount("join.manage", lang);
    await until(() => f.p.root.querySelector('li[data-step="1"] input[role="switch"]'));
    expect(f.c.groupPolicy).not.toHaveBeenCalled();
    expect(f.p.root.querySelector(".hub-join-groups-link")).toBeNull();
    // In place of the editor's instructions (add, save): who sets it, and what counts instead. No editor, no other note.
    const step2 = f.p.root.querySelector('li[data-step="2"]');
    expect(step2.querySelector("small.note").textContent).toBe(lang === "en"
      ? "Hub administrators set who can connect a Fleet. A live join code you make below counts for this step."
      : "誰可以連接 Fleet 由 Hub 管理員設定。你在下方建立的有效加入碼也算完成這一步。");
    expect(step2.textContent).not.toContain(lang === "en" ? "then save" : "然後儲存");
    expect(step2.querySelector('.note[role="status"]')).toBeNull();
  });
  it.each(["en", "zh-TW"])("a plain member: refused before any admin read, in words that say who may (%s)", async (lang) => {
    const f = await mount("member", lang);
    await until(() => f.p.root.querySelector(".hub-join-card .err"));
    expect(f.calls.filter((x) => x.path === "/hub/v1/admin/company-join")).toEqual([]);
    expect(f.p.root.querySelector(".hub-join-card .err").textContent).toContain(lang === "en"
      ? "Changing how members connect Fleets needs a Hub administrator or a role with “Manage joining”."
      : "變更成員連接 Fleet 的方式需要 Hub 管理員，或有「管理加入方式」權限的角色。");
    expect(f.p.root.querySelector('li[data-step="1"] input[role="switch"]')).toBeNull();
    expect(f.c.groupPolicy).not.toHaveBeenCalled();
    expect(f.c.enrolmentCodes).not.toHaveBeenCalled();                         // nothing of the Hub's is read before admission
    expect(f.p.root.querySelector("#hubEnrolmentCodeSlot [data-enrolment-codes]")).toBeNull();
  });
  it.each(["admin", "join.manage"] as const)("the join-code dialog as %s: an AD-group scope only for the administrator; a directory-wide code is made", async (who) => {
    const f = await mount(who);
    f.c.createEnrolmentCode.mockImplementation(async () => ({ ok: true, freeFleetRows: 200 }));
    const createButton = () => [...f.p.root.querySelectorAll('li[data-step="2"] button')].find((b: any) => b.textContent === "Create join code") as any;
    await until(() => createButton() && !createButton().disabled);
    fire(createButton(), "click"); await settle(10);
    await until(() => f.p.root.querySelector("#hubEnrolmentCreate"));
    const scope = f.p.root.querySelector("#hubCodeScope");
    if (who === "admin") expect([...scope.querySelectorAll("option")].map((o: any) => o.value)).toEqual(["directory", "group"]);
    else expect(scope).toBeNull();                                            // its group search and resolve are the administrator's
    fire(f.p.root.querySelector("#hubEnrolmentCreate"), "submit"); await settle(20);
    expect(f.c.createEnrolmentCode).toHaveBeenCalledTimes(1);
    expect(f.c.createEnrolmentCode.mock.calls[0][0].scope).toEqual({ kind: "directory" });
    expect(f.c.searchGroups).not.toHaveBeenCalled(); expect(f.c.resolveGroup).not.toHaveBeenCalled();
  });
  it("a server refusal (denied) on the card reads as the same who-may words, not the Fleet-connection refusal", async () => {
    const p = page({ url: "https://hub.example.test/ui/hub/admin", storage: { agend_lang: "en" } }); pages.push(p); words.setLang("en");
    clients.setHubClient({ stub: false, web: true, onSignedOut: () => () => {}, session: vi.fn(async () => sessionOf("join.manage")) });
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 403, json: async () => ({ ok: false, code: "denied" }) })));
    await p.mount(h(company.CompanyJoinAdminCard, { entry: true, groups: false })); await settle(30);
    await until(() => p.root.querySelector(".hub-join-card .err"));
    expect(p.root.querySelector(".hub-join-card .err").textContent).toContain("needs a Hub administrator or a role with “Manage joining”");
    expect(p.root.textContent).not.toContain("permission to connect this Fleet");
  });
});

describe("the join-code slot beside an older hub-enrolment-code copy (no enrolmentScopeGateV1)", () => {
  // The release HubEnrolmentCode ignores groupScope and always offers the AD-group scope: only the administrator gets it.
  const older = { enrolmentCodeV1: true, HubEnrolmentCode: () => h("p", { "data-older-codes": "" }, "older") };
  const fresh = { ...older, enrolmentScopeGateV1: true };
  it.each([[false, false, false], [true, false, true], [false, true, true], [true, true, true]] as const)("groupScope=%s, scope-gated module=%s: mounted=%s", async (groupScope, gated, mounted) => {
    const m = gated ? fresh : older, p = page(); pages.push(p); const steps: any = await import("/ui/js/hub-join-steps.js");
    await p.mount(h(steps.EnrolmentCodeSlot, { features: ["enrolment-code-v1"], groupScope, load: async () => m })); await settle(20);
    expect(!!p.root.querySelector("[data-older-codes]")).toBe(mounted);
    // S-295: the one case left empty says why (step 2 points to step 3); every mounted case has no such line.
    expect(!!p.root.querySelector("#hubEnrolmentCodeSlot [data-join-reload]")).toBe(!mounted);
  });
  it.each([["en", "Reload this page to create join codes."], ["zh-TW", "重新整理這個頁面後才能建立加入碼。"]])("S-295: the empty slot's reload line, as the card's (%s)", async (lang, text) => {
    const p = page({ storage: { agend_lang: lang } }); pages.push(p); words.setLang(lang); const steps: any = await import("/ui/js/hub-join-steps.js");
    await p.mount(h(steps.EnrolmentCodeSlot, { features: ["enrolment-code-v1"], groupScope: false, load: async () => older })); await settle(20);
    expect(p.root.querySelector("#hubEnrolmentCodeSlot [data-join-reload]").textContent).toBe(text);
    words.setLang("en");
  });
  it.each([["missing", ["enrolment-code-v1"], async () => ({})], ["failed", ["enrolment-code-v1"], async () => { throw new Error("gone"); }],
    ["not offered", [], async () => older]] as const)("no reload line when the module is %s (the slot contract: empty)", async (_case, features, load) => {
    const p = page(); pages.push(p); const steps: any = await import("/ui/js/hub-join-steps.js");
    await p.mount(h(steps.EnrolmentCodeSlot, { features, load, groupScope: false })); await settle(20);
    expect(p.root.querySelector("[data-join-reload]")).toBeNull();
    expect(p.root.querySelector("[data-older-codes]")).toBeNull();
  });
});

describe("the join-code refusal names who may", () => {
  it.each([["en", "Managing join codes needs a Hub administrator or a role with “Manage joining”."], ["zh-TW", "管理加入碼需要 Hub 管理員，或有「管理加入方式」權限的角色。"]])("%s", (lang, text) => {
    words.setLang(lang);
    expect(enrol.he("denied")).toBe(text);
    words.setLang("en");
  });
  it.each([["en", "Approved with a join code."], ["zh-TW", "已用加入碼核准。"]])("a join code's approval names no one — a Manage joining holder may have made the code (%s)", (lang, text) => {
    words.setLang(lang);
    expect(enrol.he("byCode")).toBe(text);
    words.setLang("en");
  });
  it("the card's refusal is registered with the card (a tab may keep an older company-join dictionary without it)", () => {
    const card = readFileSync(new URL("../src/ui/hub-company-join.js", import.meta.url), "utf8");
    expect(card).toMatch(/register\("hubJoinManage", \{[\s\S]{0,400}denied:[\s\S]{0,300}"zh-TW": \{ denied:/);
    expect(card).not.toContain('hj("manageDenied")');
    expect(readFileSync(new URL("../src/ui/hub-company-join-strings.js", import.meta.url), "utf8")).not.toContain("manageDenied");
  });
  it("the words match the server: join codes and the card are join.manage's (codeAdmin), the role's label is the one Roles shows", () => {
    const service = readFileSync(new URL("../src/hub/join/service.ts", import.meta.url), "utf8");
    expect(service).toMatch(/private async codeAdmin[\s\S]{0,200}management\.require\(ctx, "join\.manage"\)/);
    for (const route of ["listCodes", "createCode", "configure", "createInvitation"]) expect(service).toMatch(new RegExp(`async ${route}\\([^)]*\\)[^{]*\\{[\\s\\S]{0,160}this\\.codeAdmin\\(`));
    const compose = readFileSync(new URL("../src/hub/http/compose.ts", import.meta.url), "utf8");
    expect(compose).toContain('core.management(ctx, "join.manage"), view = deps.companyJoin.adminView()');
    const roles = readFileSync(new URL("../src/ui/hub-roles-strings.js", import.meta.url), "utf8");
    expect(roles).toContain('"join.manage": "Manage joining"');
    expect(roles).toContain('"join.manage": "管理加入方式"');
  });
});
