/**
 * S-294 × #3822 (SKEW, Prism #4815): a tab left open across the update keeps the modules it already loaded, and
 * hub-welcome.js loads hub-join-steps.js (and through it hub-enrolment-code.js) before the 「讓成員加入」 card does. The
 * release copies ignore `admitted` and `groupScope`: their card reads join codes before admission and their code dialog
 * offers the administrator's AD-group scope. Simulated here as the real modules with the S-294 flags removed and those
 * props forced to the release behaviour. With such a copy the card still serves exactly whom the Hub's routes do:
 * - a plain member: nothing of the Hub's is read, and the refusal says who may;
 * - a join.manage holder: its own card (no allowed list, no AD-group scope), and directory-wide join codes when the code
 *   module honours the scope gate; an older code module too gives a reload note, never the group choice;
 * - the Hub administrator: the release steps card, as before.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const mode = vi.hoisted(() => ({ oldCodes: false }));
// The join-steps copy a tab from 2.3.5 keeps: no joinAdmissionV1; it reads and offers the group whatever it is told.
vi.doMock("/ui/js/hub-join-steps.js", async () => {
  const actual: any = await vi.importActual("/ui/js/hub-join-steps.js");
  const { joinAdmissionV1: _gone, ...rest } = actual;
  // undefined, not absent: a browser's module namespace reads a missing name as undefined; vitest's mock proxy would throw.
  return { ...rest, joinAdmissionV1: undefined, HubJoinCard: (props: any) => actual.HubJoinCard({ ...props, admitted: true, groupScope: true }) };
});
// The code module: fresh (honours groupScope) unless the test asks for the release copy (no flag, always offers the group).
vi.doMock("/ui/js/hub-enrolment-code.js", async () => {
  const actual: any = await vi.importActual("/ui/js/hub-enrolment-code.js");
  // Read per access: the factory runs once, the copy a test wants is chosen when the card loads the module.
  return { ...actual, get enrolmentScopeGateV1() { return mode.oldCodes ? undefined : actual.enrolmentScopeGateV1; },
    HubEnrolmentCode: (props: any) => actual.HubEnrolmentCode(mode.oldCodes ? { ...props, groupScope: true } : props) };
});

let company: any, clients: any, words: any, steps: any;
const pages: AppPage[] = [];
const until = async (fn: () => unknown) => { for (let i = 0; i < 100 && !fn(); i++) await settle(5); expect(fn()).toBeTruthy(); };
beforeAll(async () => {
  const p = page();
  company = await import("/ui/js/hub-company-join.js"); clients = await import("/ui/js/hub-client.js");
  words = await import("/assets/app-i18n.js"); steps = await import("/ui/js/hub-join-steps.js");
  p.restore();
});
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } clients.setHubClient(null); vi.restoreAllMocks(); vi.unstubAllGlobals(); mode.oldCodes = false; });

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
    enrolmentCodeV1: true, enrolmentCodes: vi.fn(async () => ({ ok: true, codes: [] })), createEnrolmentCode: vi.fn(async (_input: any) => ({ ok: true, freeFleetRows: 200 })), revokeEnrolmentCode: vi.fn(),
    groupPolicyV1: true, searchGroups: vi.fn(async () => ({ ok: true, groups: [], truncated: false })), resolveGroup: vi.fn(), previewGroupPolicy: vi.fn(), saveGroupPolicy: vi.fn(),
    groupPolicy: vi.fn(async () => who === "admin" ? { ok: true, groupPolicyV1: true, supported: true, binding: "ready", policy: { realm: "example", generation: "g1", revision: 3, state: "never-enabled", groups: [], denies: [] }, paused: [] }
      : { ok: false, status: 403, code: "denied" }) };
  clients.setHubClient(c);
  const allowed = who !== "member";
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: any = {}) => {
    calls.push({ path, method: init.method || "GET" });
    if (!allowed) return { ok: false, status: 403, json: async () => ({ ok: false, code: "denied" }) };
    return { ok: true, status: 200, json: async () => ({ ok: true, enabled: true, revision: 4, companyLink: null }) };
  }));
  await p.mount(h(company.CompanyJoinAdminCard, { entry: true, groups: true })); await settle(30);
  return { p, c, calls };
}
const createButton = (root: any) => [...root.querySelectorAll("button")].find((b: any) => /^(Create join code|建立加入碼)$/.test(b.textContent)) as any;

describe("S-294 with the release join-steps module retained", () => {
  it("the simulation is the release copy: no joinAdmissionV1, and the fresh source does export it", () => {
    expect(steps.joinAdmissionV1).toBeUndefined();
    expect(readFileSync(new URL("../src/ui/hub-join-steps.js", import.meta.url), "utf8")).toContain("export const joinAdmissionV1 = true;");
    expect(readFileSync(new URL("../src/ui/hub-enrolment-code.js", import.meta.url), "utf8")).toContain("export const enrolmentScopeGateV1 = true;");
  });
  it.each(["en", "zh-TW"])("a plain member: no read of the Hub's, the who-may refusal (%s)", async (lang) => {
    const f = await mount("member", lang);
    await until(() => f.p.root.querySelector(".err, [role=alert], .error-state"));
    await settle(40);
    expect(f.c.enrolmentCodes).not.toHaveBeenCalled(); expect(f.c.groupPolicy).not.toHaveBeenCalled();
    expect(f.calls.filter((x) => x.path === "/hub/v1/admin/company-join")).toEqual([]);
    expect(f.p.root.textContent).toContain(lang === "en" ? "needs the Hub administrator or a role with “Manage joining”" : "需要 Hub 管理員，或有「管理加入方式」權限的角色");
    expect(f.p.root.querySelector(".hub-join-card")).toBeNull();
    expect(f.p.root.querySelector("#hubEnrolmentCodeSlot")).toBeNull();
  });
  it("a join.manage holder: the card's own controls, no allowed list, and a directory-wide join code", async () => {
    const f = await mount("join.manage");
    await until(() => createButton(f.p.root) && !createButton(f.p.root).disabled);
    expect(f.p.root.querySelector(".hub-join-card")).toBeNull();                  // the release steps card is never mounted
    expect(f.p.root.querySelector('input[role="switch"]')).not.toBeNull();       // step 1's switch: theirs (PUT is join.manage)
    expect(f.c.groupPolicy).not.toHaveBeenCalled();
    fire(createButton(f.p.root), "click"); await settle(10);
    await until(() => f.p.root.querySelector("#hubEnrolmentCreate"));
    expect(f.p.root.querySelector("#hubCodeScope")).toBeNull();
    fire(f.p.root.querySelector("#hubEnrolmentCreate"), "submit"); await settle(20);
    expect(f.c.createEnrolmentCode).toHaveBeenCalledTimes(1);
    expect(f.c.createEnrolmentCode.mock.calls[0][0].scope).toEqual({ kind: "directory" });
    expect(f.c.searchGroups).not.toHaveBeenCalled(); expect(f.c.resolveGroup).not.toHaveBeenCalled();
  });
  it.each(["en", "zh-TW"])("a join.manage holder with the release code module too: a reload note, never the group choice (%s)", async (lang) => {
    mode.oldCodes = true;
    const f = await mount("join.manage", lang);
    await until(() => f.p.root.querySelector("[data-join-reload]"));
    expect(f.p.root.querySelector("[data-join-reload]").textContent).toBe(lang === "en" ? "Reload this page to create join codes." : "重新整理這個頁面後才能建立加入碼。");
    expect(createButton(f.p.root)).toBeUndefined();
    expect(f.c.enrolmentCodes).not.toHaveBeenCalled();
  });
  it("the Hub administrator: the release steps card, its allowed list and its AD-group scope (all theirs)", async () => {
    const f = await mount("admin");
    await until(() => f.p.root.querySelector(".hub-join-card"));
    await until(() => createButton(f.p.root) && !createButton(f.p.root).disabled);
    expect(f.c.groupPolicy).toHaveBeenCalled();
    fire(createButton(f.p.root), "click"); await settle(10);
    await until(() => f.p.root.querySelector("#hubCodeScope"));
  });
});
