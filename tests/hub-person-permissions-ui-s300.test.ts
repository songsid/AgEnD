/**
 * S-300: the directory-check card shows, for the picked person, what they can do and from where — read only, loaded on pick
 * (no directory check needed), each source a link to where it is edited; "Can't tell" says why without pointing at the check.
 */
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
let ui: any, perms: any, words: any;
const pages: AppPage[] = [];
beforeAll(async () => { const p = page(); ui = await import("/ui/js/hub-directory-check.js"); perms = await import("/ui/js/hub-person-permissions.js"); words = await import("/assets/app-i18n.js"); p.restore(); });
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } vi.restoreAllMocks(); words.setLang("en", { store: false }); });
const DANA = { person: { realm: "corp", objectId: "0d7a7c1e-1111-4111-8111-111111111111" }, login: "dana", displayName: "Dana Example" };
const G = "aaaaaaaa-aaaa-4aaa-8aaa-000000000001", T = "11111111-1111-4111-8111-111111111111";
const VIEW = { ok: true, facts: "complete",
  chat: { outcome: "allow", maxFleets: 0, sources: [{ kind: "role", roleId: "builtin:member", roleName: "Member", via: "group", group: { objectId: G, dn: "CN=All Staff,OU=Groups,DC=corp" }, expiresAt: Date.UTC(2027, 0, 15, 12) }, { kind: "list-group", objectId: G, dn: "CN=All Staff,OU=Groups,DC=corp" }] },
  share: { outcome: "deny", maxFleets: 0, sources: [{ kind: "excluded" }] },
  connect: { outcome: "allow", maxFleets: 1, sources: [{ kind: "list-team", teamId: T, name: "Design" }] },
  rooms: { sources: [{ kind: "team", teamId: T }], everyone: false, roles: null },
  apps: { outcome: "unknown", sources: [], enabled: true },
  personal: { enabled: false, outcome: "deny", sources: [] } };
async function mount(o: { language?: string; view?: any; personPerms?: boolean } = {}) {
  const language = o.language ?? "en", p = page({ url: "http://127.0.0.1/ui/hub/admin", storage: { agend_lang: language } }); pages.push(p); words.setLang(language, { store: false });
  const c = { searchKnownPeople: vi.fn(async () => ({ ok: true, people: [DANA] })), checkPersonWithDirectory: vi.fn(async () => ({ eligible: true, sessionsEnded: 0 })),
    personPermissions: vi.fn(async () => o.view ?? VIEW), teams: vi.fn(async () => ({ ok: true, teams: [{ id: T, name: "Design" }] })) };
  await p.mount(h(ui.HubDirectoryCheckCard, { client: c, personPerms: o.personPerms ?? true })); await settle(10);
  const input = p.root.querySelector("#hubDirectoryCheckPerson") as any; input.value = "dana"; fire(input, "input");
  await new Promise((r) => setTimeout(r, 350)); await settle(10);
  fire(p.root.querySelector(".hub-group-hits button"), "click"); await settle(20);
  return { p, c };
}
const cells = (p: AppPage, key: string) => [...p.root.querySelectorAll(`tr[data-ability="${key}"] .hub-perm-sources li`)].map((li: any) => [li.textContent, li.querySelector("a")?.getAttribute("href") ?? null]);

it("on pick: each ability, its outcome and every source as a link — without running the directory check", async () => {
  const { p, c } = await mount();
  expect(c.personPermissions).toHaveBeenCalledWith(`corp/${DANA.person.objectId}`);
  expect(c.checkPersonWithDirectory).not.toHaveBeenCalled();
  const section = p.root.querySelector("[data-person-perms]");
  expect(section.querySelector("h4").textContent).toBe("What this person can do");
  expect(section.querySelector("p.note").textContent).toBe("Read only. Each ability shows why it is or isn’t allowed.");
  expect([...section.querySelectorAll("tr")].map((tr: any) => [tr.getAttribute("data-ability"), tr.getAttribute("data-outcome"), tr.querySelector("th").textContent, tr.querySelector(".tag").textContent]))
    .toEqual([["chat", "allow", "Chat with agents", "Allowed"], ["share", "deny", "Share agents", "Not allowed"], ["connect", "allow", "Connect a Fleet", "Allowed"],
      ["rooms", "allow", "Create rooms", "Allowed"], ["apps", "unknown", "Use their own AI app", "Can’t tell"], ["personal", "deny", "Personal agents", "Not allowed"]]);
  const until = new Date(Date.UTC(2027, 0, 15, 12)).toLocaleDateString();
  expect(cells(p, "chat")).toEqual([[`Role: Member (AD group All Staff), until ${until}`, "/ui/hub/admin?view=permissions"], ["Allowed list: AD group All Staff", "/ui/hub/admin?view=allowed-list"]]);
  expect(cells(p, "share")).toEqual([["Excluded on the allowed list", "/ui/hub/admin?view=allowed-list"]]);
  expect(cells(p, "rooms")).toEqual([["Named list: team Design", "/ui/hub/admin?view=features"]]);
  expect(cells(p, "personal")).toEqual([["Off for everyone", "/ui/hub/admin?view=features"]]);
  expect(p.root.querySelector('tr[data-ability="apps"] [data-why]').textContent).toBe("No recent directory answer for this person, so this can’t be shown yet. It appears after they next sign in.");
  // Can't tell with no source shows only the reason, never "Nothing grants it" (which reads as a definite no).
  expect(cells(p, "apps")).toEqual([]);
  // Read only: no button, input or form inside the section (exclusions are shown, never edited).
  expect(section.querySelectorAll("button, input, select, form").length).toBe(0);
});
it("zh-TW: the words, and Can't tell's reason", async () => {
  const { p } = await mount({ language: "zh-TW" });
  expect(p.root.querySelector("[data-person-perms] h4").textContent).toBe("這個人可以做什麼");
  expect(p.root.querySelector("[data-person-perms] > p.note").textContent).toBe("只能查看。每一種能力都列出可以或不可以的原因。");
  const until = new Date(Date.UTC(2027, 0, 15, 12)).toLocaleDateString();
  expect(cells(p, "chat").map((x) => x[0])).toEqual([`角色：Member（AD 群組 All Staff），到 ${until} 為止`, "允許清單：AD 群組 All Staff"]);
  expect(cells(p, "personal").map((x) => x[0])).toEqual(["全部關閉"]);
  expect(p.root.querySelector('tr[data-ability="apps"] [data-why]').textContent).toBe("這個人最近沒有組織目錄的回覆，所以還不能顯示。他下次登入後就會出現。");
});
it("not allowed and nothing grants it: says so (only Can't tell drops that line)", async () => {
  const { p } = await mount({ view: { ...VIEW, personal: { enabled: true, outcome: "deny", sources: [] } } });
  expect(cells(p, "personal")).toEqual([["Nothing grants it", null]]);
  expect(p.root.querySelector('tr[data-ability="personal"] [data-why]')).toBeNull();
});
it("an older Hub (no person-permissions-v1): no section and no request", async () => {
  const { p, c } = await mount({ personPerms: false });
  expect(p.root.querySelector("[data-person-perms]")).toBeNull(); expect(c.personPermissions).not.toHaveBeenCalled();
});
it.each([[403, "Only a Hub administrator can see this."], [503, "Couldn’t read this person’s permissions. Try again."]])("refused or failed (%i): says so", async (status, said) => {
  expect((await mount({ view: { ok: false, status } })).p.root.querySelector("[data-person-perms] .err").textContent).toBe(said);
});
it("rows (pure): never-on, paused (connect by code or approval), rooms by everyone-who-can-chat and by role, AI apps off", () => {
  words.setLang("en", { store: false });
  const legacy = perms.personRows({ chat: { outcome: "legacy", sources: [{ kind: "legacy" }] }, share: { outcome: "legacy", sources: [{ kind: "legacy" }] }, connect: { outcome: "legacy", sources: [{ kind: "legacy" }] } });
  expect(legacy.map((r: any) => r.sources[0].text)).toEqual(["No limits yet: everyone who can sign in (the agent’s owner must still allow them)", "No limits yet: everyone who can sign in, from their own Fleet", "No limits yet; connecting still needs a join code, an invitation or a Hub administrator’s approval"]);
  // Leader: connect, never on or paused, gets a neutral third tag (chat and share keep their own outcome).
  expect(legacy.map((r: any) => r.outcome)).toEqual(["legacy", "legacy", "code"]);
  const paused = perms.personRows({ chat: { outcome: "deny", sources: [{ kind: "paused" }] }, connect: { outcome: "deny", sources: [{ kind: "paused" }, { kind: "explicit-connect" }] } });
  expect(paused.map((r: any) => r.sources.map((s: any) => s.text))).toEqual([["The allowed list is paused, so it gives this to no one"], ["Only with a join code, an invitation or a Hub administrator’s approval: the allowed list is paused"]]);
  expect(paused.map((r: any) => r.outcome)).toEqual(["deny", "code"]);
  words.setLang("zh-TW", { store: false });
  expect(perms.personRows({ chat: { outcome: "deny", sources: [{ kind: "paused" }] }, connect: { outcome: "legacy", sources: [{ kind: "legacy" }] } }).map((r: any) => r.sources[0].text))
    .toEqual(["允許清單已暫停，清單目前不給任何人這項權限", "目前沒有限制；連接仍需要加入碼、邀請或 Hub 管理員核准"]);
  expect([words.t("hubPersonPerms.code"), words.t("hubPersonPerms.off")]).toEqual(["需加入碼或核准", "全部關閉"]);
  words.setLang("en", { store: false });
  expect(words.t("hubPersonPerms.code")).toBe("With a code or approval");
  const rooms = (chat: string, everyone: boolean, roles: any = null) => perms.personRows({ chat: { outcome: chat, sources: [] }, rooms: { sources: [], everyone, roles } }).find((r: any) => r.key === "rooms");
  expect(rooms("allow", true)).toMatchObject({ outcome: "allow", sources: [{ text: "Everyone who can chat with agents may create rooms" }] });
  expect(rooms("deny", true).outcome).toBe("deny"); expect(rooms("unknown", true).outcome).toBe("unknown");
  expect(rooms("deny", false, { outcome: "allow", sources: [{ kind: "role", roleName: "Room starters", via: "person", expiresAt: null }] })).toMatchObject({ outcome: "allow", sources: [{ text: "Role: Room starters" }] });
  expect(rooms("deny", false, { outcome: "unknown", sources: [] }).outcome).toBe("unknown");
  expect(perms.personRows({ apps: { outcome: "deny", sources: [], enabled: false } })[0].sources).toEqual([{ text: "Off for everyone", to: "features" }]);
  // Fable R1: a second Hub administrator (by role, not on the creator list) can add a personal agent — the server says so.
  expect(perms.personRows({ personal: { enabled: true, outcome: "allow", sources: [{ kind: "role", roleId: "builtin:admin", roleName: "Administrator", via: "person", expiresAt: null }] } })[0])
    .toMatchObject({ outcome: "allow", sources: [{ text: "Role: Administrator", to: "permissions" }] });
  expect(perms.personRows({ personal: { enabled: true, outcome: "unknown", sources: [] } })[0]).toMatchObject({ outcome: "unknown", why: "No recent directory answer for this person, so this can’t be shown yet. It appears after they next sign in." });
});

it("CSS: Allowed is the ok colour in both themes, other outcomes keep theirs; the heading reads above the ability names", async () => {
  const { readFileSync } = await import("node:fs");
  const css = readFileSync(new URL("../src/ui/shared/hub-owner.css", import.meta.url), "utf8"), tokens = readFileSync(new URL("../src/ui/shared/tokens.css", import.meta.url), "utf8");
  expect(css).toContain(".hub-person-perm-table .tag.ok { background: var(--ok-bg); color: var(--ok); }");
  expect(css).not.toMatch(/\.hub-person-perm-table \.tag(?!\.ok)[^{]*\{/);
  expect(tokens.match(/--ok-bg:/g)?.length).toBeGreaterThanOrEqual(2);
  expect(css).toMatch(/\.card \.hub-person-perms h4 \{[^}]*font-weight: var\(--fw-bold\);[^}]*color: var\(--text\);/);
  // The tag classes: allow → ok, unknown → warn, deny and code → plain.
  const { p } = await mount({ view: { ...VIEW, connect: { outcome: "allow", maxFleets: 0, sources: [{ kind: "paused" }] } } });
  const tag = (k: string) => p.root.querySelector(`tr[data-ability="${k}"] .tag`).getAttribute("class");
  expect([tag("chat"), tag("share"), tag("connect"), tag("apps")]).toEqual(["tag ok", "tag ", "tag ", "tag warn"]);
});

it("built-in roles read in the page's language, as on the Roles page (Lumen); a custom role keeps its own name", () => {
  const role = (o: any) => ({ chat: { outcome: "allow", sources: [{ kind: "role", roleId: "builtin:member", roleName: "Member", via: "group", group: { objectId: G, dn: "CN=Design-Team,DC=corp" }, expiresAt: null, ...o }] } });
  words.setLang("zh-TW", { store: false });
  expect(perms.personRows(role({ roleKind: "member" }))[0].sources[0].text).toBe("角色：成員（AD 群組 Design-Team）");
  expect(perms.personRows(role({ roleKind: "custom" }))[0].sources[0].text).toBe("角色：Member（AD 群組 Design-Team）");
  expect(perms.personRows(role({ roleId: "builtin:admin", roleName: "Administrator", roleKind: "admin", via: "person" }))[0].sources[0].text).toBe("角色：管理員");
  words.setLang("en", { store: false });
  expect(perms.personRows(role({ roleKind: "member" }))[0].sources[0].text).toBe("Role: Member (AD group Design-Team)");
});
