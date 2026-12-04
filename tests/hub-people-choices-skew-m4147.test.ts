/**
 * M-4147 × #3822 (SKEW, Prism #4796): a tab left open across the update keeps the modules it already loaded. The
 * AD-group-for-admins-only choices must still link and still hold when a companion module is the tab's older copy:
 * - Room settings and New room import only names the shipped (2.4.2-beta.2) companion modules already export; the new
 *   names come from hub-people-choices.js, a module the old tab never loaded (so it is always the new one).
 * - The room words come from that module's own dictionary, not from the shared room dictionaries the tab may keep.
 * - "Allow access" for someone who is not a Hub admin never renders an AD group, even with an older SubjectPicker that
 *   ignores `groups` (simulated: a SubjectPicker that always offers groups); a Hub admin still gets the group choice.
 * - An older hub-client without hubAdmin(): the member choices (fail closed; the Hub refuses a member's group anyway).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

// The SubjectPicker a tab from before M-4147 holds: it knows no `groups` prop and always offers AD groups.
vi.doMock("/ui/js/hub-subject-picker.js", async () => {
  const actual: any = await vi.importActual("/ui/js/hub-subject-picker.js");
  return { ...actual, SubjectPicker: (props: any) => actual.SubjectPicker({ ...props, groups: true }) };
});

// What the shipped 2.4.2-beta.2 modules export (the copies an open tab may keep).
const SHIPPED: Record<string, string[]> = {
  "hub-room-new.js": ["pickLabel", "RoomPicker", "NewRoomDialog"],
  "hub-subject-picker.js": ["PeopleSearch", "TeamPick", "SubjectPicker", "subjectText"],
};
const src = (f: string) => readFileSync(new URL(`../src/ui/${f}`, import.meta.url), "utf8");
const imports = (code: string, from: string) => [...code.matchAll(/import\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g)]
  .filter(m => m[2] === `./${from}`).flatMap(m => m[1].split(",").map(s => s.trim().split(/\s+as\s+/)[0]).filter(Boolean));

describe("M-4147 modules link against a tab's older companions", () => {
  it.each(["hub-room-settings.js", "hub-room-new.js", "hub-grant-picker.js", "hub-people-choices.js"])("%s imports only names the shipped companions export", file => {
    const code = src(file);
    for (const [dep, names] of Object.entries(SHIPPED)) for (const name of imports(code, dep)) expect(names, `${file} → ${dep}: ${name}`).toContain(name);
  });
  it("the shipped subject-picker list is the real one (the guard above checks against facts)", () => {
    for (const name of SHIPPED["hub-subject-picker.js"]) expect(src("hub-subject-picker.js")).toMatch(new RegExp(`export (function|const) ${name}\\b`));
    for (const name of SHIPPED["hub-room-new.js"]) expect(src("hub-room-new.js")).toMatch(new RegExp(`export function ${name}\\b`));
  });
  it("the room words are hub-people-choices' own: no M-4147 key in the shared room dictionaries a tab may keep", () => {
    for (const f of ["hub-room-strings.js", "hub-room-new-strings.js"]) expect(src(f)).not.toMatch(/addPeopleTeams|peopleLimitTeams|adGroupTag/);
    for (const f of ["hub-room-new.js", "hub-room-settings.js"]) expect(src(f)).not.toMatch(/h(n|room)\("(addPeopleTeams|peopleLimitTeams|adGroupTag)"/);
    expect(src("hub-people-choices.js")).toMatch(/register\("hubPeopleChoices"/);
  });
});

describe("M-4147 \"Allow access\" with an older SubjectPicker (ignores `groups`)", () => {
  let clients: any, panels: any, words: any;
  const mounted: AppPage[] = [], id = "aaaaaaaa-1111-4222-8333-444444444444";
  beforeAll(async () => {
    const p = page(); clients = await import("/ui/js/hub-client.js"); panels = await import("/ui/js/panel-hub.js"); words = await import("/assets/app-i18n.js"); p.restore();
  });
  afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } clients.setHubClient(null); panels.resetHubSession(); words.setLang("en", { store: false }); });
  const until = async (f: () => unknown) => { for (let i = 0; i < 100 && !f(); i++) await settle(5); };
  async function mount(admin: boolean, teams: boolean, oldClient = false) {
    const c = clients.createHubWebClient({ fetchImpl: async (path: string) => {
      const data = path === "/hub/v1/session" ? { signedIn: true, admin, csrf: "owned-fixture", displayName: "Owner", login: "owner", hub: { name: "Team Hub" }, features: ["grant-subjects-v1", ...(teams ? ["teams-v1"] : [])] }
        : path === "/hub/v1/teams" ? { teams: [{ id: "t1", name: "Project team" }] }
        : path === "/hub/v1/exposures" ? { mine: [{ id, owner: { realm: "corp", objectId: id }, revision: 3, displayName: "Research", state: "published", grants: [] }], askable: [] }
        : path.endsWith("/activity") ? { activity: [] } : { pairings: [] };
      return { ok: true, status: 200, headers: new Headers(), json: async () => data };
    } });
    c.grantSubjectsV1 = true; if (oldClient) delete c.hubAdmin;
    clients.setHubClient(c); panels.resetHubSession();
    const p = page({ url: `http://127.0.0.1/ui/hub/exposures?agent=${id}&grant=1`, storage: { agend_lang: "en", agend_tour_done: "1" } }); mounted.push(p);
    await p.mount(h(panels.HubPanel, { route: { panel: "hub", tab: "exposures" }, navKey: `skew|${admin}|${teams}|${oldClient}` }));
    await until(() => p.root.querySelector("[data-grant-picker]"));
    return p;
  }
  const kinds = (p: AppPage) => [...((p.root.querySelector("[data-grant-kind]") as any)?.querySelectorAll("option") ?? [])].map((o: any) => o.value);

  it("a member with Teams: team and person only — no AD group, though the SubjectPicker would offer one", async () => {
    const p = await mount(false, true);
    expect(kinds(p)).toEqual(["team", "person"]);
    expect(p.root.textContent).not.toMatch(/AD group/);
  });
  it("a member without Teams: no selector at all, the person search directly", async () => {
    const p = await mount(false, false);
    expect(p.root.querySelector("[data-grant-kind]")).toBeNull();
    expect(p.root.textContent).toContain("Find a person"); expect(p.root.textContent).not.toMatch(/AD group/);
  });
  it("an older hub-client without hubAdmin(): the member choices (fail closed)", async () => {
    const p = await mount(true, false, true);
    expect(p.root.querySelector("[data-grant-kind]")).toBeNull(); expect(p.root.textContent).not.toMatch(/AD group/);
  });
  it("a Hub admin: the AD group choice is still there", async () => {
    const p = await mount(true, false);
    expect(kinds(p)).toContain("group");
  });
});
