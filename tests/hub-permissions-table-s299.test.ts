/**
 * S-299 (S-293 §3, batch C): Administration → Permissions opens with "Who can do what" for Hub administrators — every source
 * of each ability, read live, each a link to where it is edited — then the Roles and Allowed list sub-tabs. The allowed list
 * has one editor (new entries: chat + connect, one Fleet; the first entry turns a never-on list on at Save); step 2 of Let
 * members connect Fleets counts its entries and opens it. The words follow the server's decisions:
 *  - chat / share / connect (src/hub/roles/evaluate.ts): never-enabled → legacy; suspended → denied to everyone; enabled →
 *    people and team rules, allowed-list groups (assignments "legacy:group:*"), current role assignments; connect needs a Fleet.
 *  - create rooms (rooms/admin.ts after S-298): Hub administrators always; the everyone switch; named people and teams; roles
 *    with rooms.create only while roles are on.  - AI apps (mcp/policy.ts): off, everyone, or named; no administrator allowance.
 *  - personal agents (personal/owner-host.ts): off for everyone, else named people and teams plus Hub administrators.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let sum: any, panel: any, clients: any, words: any, editor: any, note: any;
const pages: AppPage[] = [];
const until = async (fn: () => unknown, n = 150) => { for (let i = 0; i < n && !fn(); i++) await settle(5); expect(fn()).toBeTruthy(); };
beforeAll(async () => {
  const p = page();
  words = await import("/assets/app-i18n.js"); clients = await import("/ui/js/hub-client.js");
  sum = await import("/ui/js/hub-permissions-summary.js"); panel = await import("/ui/js/panel-hub.js");
  editor = await import("/ui/js/hub-group-policy.js"); note = await import("/ui/js/hub-ad-groups-note.js");
  await import("/ui/js/hub-join-steps.js");
  p.restore();
});
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } panel.resetHubSession(); clients.setHubClient(null); vi.restoreAllMocks(); vi.unstubAllGlobals(); words.setLang("en"); });
const src = (f: string) => readFileSync(new URL(`../src/ui/${f}`, import.meta.url), "utf8");

const NOW = Date.now(), DAY = 86_400_000;   // the mounted table reads the clock itself
const P = (n: number) => ({ realm: "example", objectId: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}` });
const SELF = ["ask_agents", "publish_agents", "pair_fleet"];
const ROLES = [
  { id: "builtin:admin", name: "Administrator", kind: "admin", permissions: [...SELF, "fleets.manage", "join.manage", "roles.assign", "audit.view", "hub.admin"], defaultMaxFleets: 8 },
  { id: "builtin:manager", name: "Manager", kind: "manager", permissions: [...SELF, "team.view", "team.usage"], defaultMaxFleets: 2 },
  { id: "builtin:member", name: "Member", kind: "member", permissions: [...SELF], defaultMaxFleets: 1 },
  { id: "custom:rooms", name: "Room starters", kind: "custom", permissions: ["rooms.create"], defaultMaxFleets: 0 },
  { id: "custom:chat", name: "Chat only", kind: "custom", permissions: ["ask_agents", "pair_fleet"], defaultMaxFleets: 0 },
];
const as = (id: string, roleId: string, o: any = {}) => ({ id, roleId, subject: { kind: "person", person: P(9) }, scope: { kind: "hub" }, maxFleets: null, startsAt: NOW - DAY, expiresAt: null, assignedBy: P(1), assignedAt: NOW - DAY, ...o });
const ASSIGNMENTS = [
  as("a1", "builtin:admin"),
  as("a2", "builtin:manager", { expiresAt: NOW - 1 }),                                     // ended: counts for nothing
  as("a3", "builtin:member", { startsAt: NOW + DAY }),                                       // not started yet
  as(`legacy:group:${P(50).objectId}`, "builtin:member", { subject: { kind: "group", group: P(50), dn: "CN=All,DC=example" } }),   // the allowed list's
  as("a5", "custom:rooms"),
  as("a6", "custom:chat"),                                                                     // connect with no Fleet: not a connect source
];
const rolesView = (o: any = {}) => ({ ok: true, view: { root: P(1), rootSelfUsed: o.rootSelfUsed ?? true, personLabels: [], actor: "actor" in o ? o.actor : P(1), management: [], permissions: [],
  policy: { realm: "example", generation: "g", revision: 3, rolesActive: o.rolesActive ?? true, state: o.state ?? "enabled", everEnabled: true, roles: ROLES, assignments: o.assignments ?? ASSIGNMENTS, denies: [] } } });
const LIST = { realm: "example", generation: "g", revision: 3, state: "enabled",
  groups: [{ group: P(50), dn: "CN=All,DC=example", allow: [...SELF], maxFleets: 1 }, { group: P(51), dn: "CN=Chat,DC=example", allow: ["ask_agents"], maxFleets: 0 }],
  teams: [{ teamId: "11111111-1111-4111-8111-111111111111", allow: ["pair_fleet"], maxFleets: 0 }],
  people: [{ person: P(3), allow: ["ask_agents", "pair_fleet"], maxFleets: 2 }],
  denies: [{ person: P(4), deny: ["ask_agents"] }] };
const list = (o: any = {}) => ({ ok: true, supported: true, binding: "ready", policy: { ...LIST, ...o }, paused: [] });
const CODES = { ok: true, codes: [{ state: "live" }, { state: "expired" }, { state: "live" }] };
const texts = (rows: any[], key: string) => rows.find((r: any) => r.key === key)?.sources.map((s: any) => s.text);
const rowsFor = (lang: string, data: any) => { words.setLang(lang); return sum.permissionRows(data, NOW); };

describe("S-299 who can do what: each ability's sources, as the server decides", () => {
  it.each([
    ["en", ["No limits yet: everyone who can sign in (the agent’s owner must still allow them)"], ["No limits yet: everyone who can sign in, from their own Fleet"],
      ["A join code, an invitation or a Hub administrator’s approval", "Join codes: 2 live"]],
    ["zh-TW", ["目前沒有限制：所有可以登入的人，但仍要 Agent 擁有者允許"], ["目前沒有限制：所有可以登入的人，分享自己 Fleet 的 Agent"], ["加入碼、邀請或 Hub 管理員核准", "加入碼：2 組有效"]],
  ])("never turned on (legacy, %s): the short forms of the leader's sentence, and live join codes", (lang, chat, share, connect) => {
    const rows = rowsFor(lang, { roles: rolesView({ state: "never-enabled" }), list: list({ state: "never-enabled", groups: [], teams: [], people: [], denies: [] }), codes: CODES });
    expect(rows.map((r: any) => r.key)).toEqual(["chat", "share", "connect"]);
    expect(texts(rows, "chat")).toEqual(chat); expect(texts(rows, "share")).toEqual(share); expect(texts(rows, "connect")).toEqual(connect);
    expect(rows.flatMap((r: any) => r.sources.map((s: any) => s.to))).toEqual(["allowed-list", "allowed-list", "allowed-list", "people"]);
  });
  it.each([
    ["en", "Nobody: the allowed list is paused", "Only with a join code, an invitation or a Hub administrator’s approval: the allowed list is paused", "Excluded: 1 person", "Join codes: 2 live"],
    ["zh-TW", "沒有人：允許清單已暫停", "只能靠加入碼、邀請或 Hub 管理員核准：允許清單已暫停", "已排除：1 人", "加入碼：2 組有效"],
  ])("paused (%s): chat and share denied to everyone; connect only by a code or an approval (Prism), retained connecting entries and roles offer nothing", (lang, nobody, connect, excluded, codes) => {
    // The list keeps entries that connect (P(50), P(3)) and a role with connect; paused, none of them is a source.
    const denies = [{ person: P(4), deny: ["ask_agents"] }, { person: P(6), deny: ["pair_fleet"] }];
    const rows = rowsFor(lang, { roles: rolesView({ state: "suspended" }), list: list({ state: "suspended", denies }), codes: CODES });
    expect(texts(rows, "chat")).toEqual([nobody]); expect(texts(rows, "share")).toEqual([nobody]);
    expect(texts(rows, "connect")).toEqual([connect, excluded, codes]);
    expect(rows.find((r: any) => r.key === "connect").sources.map((x: any) => x.to)).toEqual(["allowed-list", "allowed-list", "people"]);
    // No excluded line when nobody is excluded from connecting.
    expect(texts(rowsFor(lang, { roles: rolesView({ state: "suspended" }), list: list({ state: "suspended" }), codes: CODES }), "connect")).toEqual([connect, codes]);
  });
  it("on: current role assignments (not ended, not future, not the allowed list's groups), entries per ability, excluded people, live codes", () => {
    const rows = rowsFor("en", { roles: rolesView(), list: list(), codes: CODES });
    expect(texts(rows, "chat")).toEqual(["Roles: Administrator, Chat only", "Allowed list: 3 entries", "Excluded: 1 person"]);
    expect(texts(rows, "share")).toEqual(["Roles: Administrator", "Allowed list: 1 entry"]);
    // Connect needs at least one Fleet: "Chat only" (0) and the team row (0) don't count.
    expect(texts(rows, "connect")).toEqual(["Roles: Administrator", "Allowed list: 2 entries", "Join codes: 2 live"]);
    expect(rows.find((r: any) => r.key === "chat").sources.map((s: any) => s.to)).toEqual(["permissions", "allowed-list", "allowed-list"]);
  });
  it("on, with no role assigned and nothing listed for an ability: says so (zh-TW too)", () => {
    const empty = { roles: rolesView({ assignments: [] }), list: list({ groups: [], teams: [], people: [{ person: P(3), allow: ["ask_agents"], maxFleets: 0 }], denies: [{ person: P(4), deny: ["ask_agents", "pair_fleet"] }, { person: P(5), deny: ["ask_agents"] }] }) };
    expect(texts(rowsFor("en", empty), "chat")).toEqual(["Roles: none", "Allowed list: 1 entry", "Excluded: 2 people"]);
    expect(texts(rowsFor("en", empty), "share")).toEqual(["Roles: none", "Allowed list: 0 entries"]);
    expect(texts(rowsFor("zh-TW", empty), "chat")).toEqual(["角色：沒有", "允許清單：1 個", "已排除：2 人"]);
    expect(texts(rowsFor("zh-TW", empty), "connect")).toEqual(["角色：沒有", "允許清單：0 個", "已排除：1 人"]);
  });
  it("create rooms: Hub administrators always, the everyone switch, the named list, and rooms.create roles only while roles are on", () => {
    const rooms = { ok: true, everyone: true, people: [{ id: "a" }, { id: "b" }], teams: [{ id: "t" }] };
    expect(texts(rowsFor("en", { roles: rolesView(), list: list(), rooms }), "rooms")).toEqual(["Hub administrators: always", "Everyone who can chat with agents: on", "Named list: 2 people, 1 team", "Roles: Room starters"]);
    expect(texts(rowsFor("en", { roles: rolesView({ rolesActive: false }), list: list(), rooms: { ...rooms, everyone: false, people: [{ id: "a" }], teams: [] } }), "rooms"))
      .toEqual(["Hub administrators: always", "Everyone who can chat with agents: off", "Named list: 1 person, 0 teams"]);
    expect(texts(rowsFor("zh-TW", { roles: rolesView(), list: list(), rooms: { ...rooms, teams: [{ id: "t" }, { id: "u" }] } }), "rooms")).toEqual(["Hub 管理員：一定可以", "所有可以和 Agent 聊天的人：開", "名單：2 人、2 個團隊", "角色：Room starters"]);
    expect(sum.permissionRows({ roles: rolesView(), list: list(), rooms }, NOW).find((r: any) => r.key === "rooms").sources.map((s: any) => s.to)).toEqual(["features", "features", "features", "permissions"]);
  });
  it("summarizes active room grants without inferring access from missing reads", () => {
    const rooms = { ok: true, everyone: false, people: [], teams: [] };
    const summary = (data: unknown, lang = "en") => rowsFor(lang, data).find((r: any) => r.key === "rooms").summary;
    expect(summary({ rooms, roles: rolesView({ rolesActive: false }) })).toBe("Hub administrators only");
    expect(summary({ rooms, roles: rolesView({ assignments: [] }) })).toBe("Hub administrators only");
    expect(summary({ rooms, roles: null })).toBeNull();
    expect(summary({ rooms: { ok: false }, roles: rolesView() })).toBeNull();
    expect(summary({ rooms: { ...rooms, everyone: true, people: [{}], teams: [{}] }, roles: rolesView() }, "zh-TW"))
      .toBe("Hub 管理員、可以和 Agent 聊天的人、名單上的人、名單上團隊的成員、角色允許開房間的人");
  });
  it("AI apps: off for everyone, everyone who can sign in, or the named list — no administrator allowance", () => {
    const apps = (o: any) => texts(rowsFor("en", { roles: rolesView(), list: list(), apps: { ok: true, revision: 1, ...o } }), "apps");
    expect(apps({ enabled: false, everyone: true, subjects: [] })).toEqual(["Off for everyone"]);
    expect(apps({ enabled: true, everyone: true, subjects: [] })).toEqual(["Everyone who can sign in"]);
    expect(apps({ enabled: true, everyone: false, subjects: [{}, {}, {}, {}] })).toEqual(["Named list: 4 entries"]);
    expect(apps({ enabled: true, everyone: false, subjects: [{}] })).toEqual(["Named list: 1 entry"]);
    expect(texts(rowsFor("zh-TW", { apps: { ok: true, enabled: true, everyone: false, subjects: [{}, {}] } }), "apps")).toEqual(["名單：2 個"]);
  });
  it("personal agents: off for everyone (administrators too), else Hub administrators and the named list", () => {
    expect(texts(rowsFor("en", { personal: { ok: true, enabled: false, people: ["x"], teams: [] } }), "personal")).toEqual(["Off for everyone"]);
    expect(texts(rowsFor("en", { personal: { ok: true, enabled: true, people: [], teams: ["t"] } }), "personal")).toEqual(["Hub administrators: always", "Named list: 0 people, 1 team"]);
    expect(texts(rowsFor("zh-TW", { personal: { ok: true, enabled: false, people: [], teams: [] } }), "personal")).toEqual(["全部關閉"]);
  });
  it("a feature this Hub doesn't offer has no row; a source that could not be read says so instead of guessing", () => {
    expect(sum.permissionRows({ roles: rolesView(), list: list() }, NOW).map((r: any) => r.key)).toEqual(["chat", "share", "connect"]);
    words.setLang("en");
    const failed = sum.permissionRows({ roles: { ok: false }, list: { ok: false }, codes: { ok: false }, rooms: { ok: false }, apps: null, personal: { ok: false } }, NOW);
    const unread = "Couldn’t read this. Reload the page to try again.";
    expect(texts(failed, "chat")).toEqual([unread]); expect(texts(failed, "connect")).toEqual([unread, unread]);
    expect(texts(failed, "rooms")).toEqual(["Hub administrators: always", unread]); expect(texts(failed, "apps")).toEqual([unread]); expect(texts(failed, "personal")).toEqual([unread]);
    expect(failed.find((r: any) => r.key === "chat").sources[0]).toEqual({ text: unread, failed: true });
    // The roles answer failed but the list was read: the list still shows; the roles line says it couldn't be read.
    expect(texts(rowsFor("en", { roles: { ok: false }, list: list() }), "share")).toEqual([unread, "Allowed list: 1 entry"]);
  });
  it("the notes: the leader's full sentence when never on, the paused sentence, and the first administrator's own access", () => {
    expect(sum.permissionNotes({ roles: rolesView({ state: "never-enabled", rootSelfUsed: false }), list: list({ state: "never-enabled" }) })).toEqual(["legacyNote"]);
    // Prism: paused, the root defaults would give the first administrator nothing — no promise then.
    expect(sum.permissionNotes({ roles: rolesView({ state: "suspended", rootSelfUsed: false }), list: list({ state: "suspended" }) })).toEqual(["pausedNote"]);
    expect(sum.permissionNotes({ roles: rolesView({ rootSelfUsed: false }), list: list() })).toEqual(["rootNote"]);
    // Prism: a delegated Hub administrator can't press the first administrator's own button — no note for them.
    expect(sum.permissionNotes({ roles: rolesView({ rootSelfUsed: false, actor: P(2) }), list: list() })).toEqual([]);
    expect(sum.permissionNotes({ roles: rolesView({ rootSelfUsed: false, actor: { realm: "other", objectId: P(1).objectId } }), list: list() })).toEqual([]);
    expect(sum.permissionNotes({ roles: rolesView({ rootSelfUsed: false, actor: null }), list: list() })).toEqual([]);
    expect(sum.permissionNotes({ roles: rolesView({ rootSelfUsed: true }), list: list() })).toEqual([]);
    expect(sum.permissionNotes({ roles: { ok: false }, list: list() })).toEqual([]);
  });
});

describe("S-299 the words (pinned)", () => {
  const T = (lang: string, key: string, ...a: any[]) => { words.setLang(lang); return words.t(key, ...a); };
  it.each([
    ["en", {
      title: "Who can do what", lead: "Each ability lists every place that grants it. Any one of them is enough.", ability: "Ability", sources: "Granted by",
      chat: "Chat with agents", share: "Share agents", connect: "Connect a Fleet", rooms: "Create rooms", apps: "Use their own AI app", personal: "Personal agents",
      legacyNote: "No limits yet: everyone who can sign in can chat with agents whose owners allowed them, and share agents from their own Fleet. Connecting a Fleet still needs a join code, an invitation or a Hub administrator’s approval. The limits start when you add the first entry.",
      pausedNote: "The allowed list is paused: until it is turned back on, nobody can chat with agents or share agents, and a Fleet connects only with a join code, an invitation or a Hub administrator’s approval (except for excluded people).",
      sub: "Permission settings", subRoles: "Roles and assignments", subAllowed: "Allowed list",
    }],
    ["zh-TW", {
      title: "誰可以做什麼", lead: "每一種能力列出所有給它的地方。任何一個來源允許，就算允許。", ability: "能力", sources: "從哪裡來",
      chat: "和 Agent 聊天", share: "分享 Agent", connect: "連接 Fleet", rooms: "開房間", apps: "用自己的 AI App", personal: "個人 Agent",
      legacyNote: "目前沒有限制：所有可以登入的人，都能和擁有者允許他使用的 Agent 聊天，也能分享自己 Fleet 的 Agent。連接 Fleet 仍需要加入碼、邀請或 Hub 管理員核准。新增第一個項目後就會開始限制。",
      pausedNote: "允許清單已暫停：重新開啟之前，沒有人能和 Agent 聊天或分享 Agent；連接 Fleet 只能靠加入碼、邀請或 Hub 管理員核准（已排除的人除外）。",
      sub: "權限設定", subRoles: "角色與指派", subAllowed: "允許清單",
    }],
  ])("the table's words (%s)", (lang, pins) => { for (const [k, v] of Object.entries(pins)) expect(T(lang, `hubPermSummary.${k}`), k).toBe(v); });
  it("the first administrator's note quotes the Roles page's own button and the sub-tab's name (Lumen: one sentence)", () => {
    expect(T("en", "hubPermSummary.rootNote", T("en", "hubRole.rootDefaults"), T("en", "hubPermSummary.subRoles"))).toBe("The first administrator isn’t counted in the Administrator role; “Apply new defaults for myself” under Roles and assignments gives them chat, share and connect a Fleet.");
    expect(T("zh-TW", "hubPermSummary.rootNote", T("zh-TW", "hubRole.rootDefaults"), T("zh-TW", "hubPermSummary.subRoles"))).toBe("第一位管理員不算在「管理員」角色裡；到「角色與指派」按「為自己套用新的預設」才有前三項。");
    expect(src("hub-permissions-summary.js")).toContain('hps(k, hr("rootDefaults"), hps("subRoles"))');
  });
  it("the allowed list's off state says the leader's sentence; the AD-group line; step 2's count and hint", () => {
    expect(T("en", "hubGroups.stateNeverHint")).toBe(T("en", "hubPermSummary.legacyNote")); expect(T("zh-TW", "hubGroups.stateNeverHint")).toBe(T("zh-TW", "hubPermSummary.legacyNote"));
    expect(T("en", "hubAdGroupsNote.text")).toBe("Members of an AD group are managed in your organization’s directory, not here.");
    expect(T("zh-TW", "hubAdGroupsNote.text")).toBe("AD 群組的成員由組織目錄維護，這裡不能改。");
    // Lumen: the count is about connecting (k of n), and the hint doesn't say the list alone decides (roles can allow it too).
    expect([T("en", "hubJoinSteps.step2CountPaused"), T("zh-TW", "hubJoinSteps.step2CountPaused")]).toEqual(["The allowed list is paused: its entries let no one connect a Fleet until it is turned back on.", "允許清單已暫停：重新開啟之前，清單裡的項目都不能讓人連接 Fleet。"]);
    const counts = (lang: string) => [T(lang, "hubJoinSteps.step2CountNone"), T(lang, "hubJoinSteps.step2CountAllOne"), T(lang, "hubJoinSteps.step2CountAll", 3), T(lang, "hubJoinSteps.step2CountOne", 3), T(lang, "hubJoinSteps.step2Count", 2, 4)];
    expect(counts("en")).toEqual(["No entries in the allowed list yet", "1 allowed-list entry lets people connect a Fleet.", "3 allowed-list entries let people connect a Fleet.", "1 of 3 allowed-list entries lets people connect a Fleet.", "2 of 4 allowed-list entries let people connect a Fleet."]);
    expect(counts("zh-TW")).toEqual(["允許清單還沒有項目", "允許清單有 1 個項目可以連接 Fleet。", "允許清單有 3 個項目可以連接 Fleet。", "允許清單有 3 個項目，其中 1 個可以連接 Fleet。", "允許清單有 4 個項目，其中 2 個可以連接 Fleet。"]);
    expect([T("en", "hubJoinSteps.step2Hint"), T("zh-TW", "hubJoinSteps.step2Hint")]).toEqual(["This step counts the allowed-list entries that allow connecting a Fleet; roles can allow it too.", "這一步看允許清單裡可以連接 Fleet 的項目；角色也可以允許連接。"]);
    // Lumen: the first-entry preview says entry / 項目, not row / 列.
    expect([T("en", "hubGroups.adminLosesChat"), T("zh-TW", "hubGroups.adminLosesChat")]).toEqual(["After saving, you won't be able to chat with agents: no entry applies to you.", "儲存後，你將無法和 Agent 聊天：沒有適用於你的項目。"]);
  });
  it("the turn-on line (zh), registered with the editor", () => {
    expect(T("zh-TW", "hubGroupTurnOn.everyone")).toBe("儲存後，不符合任何項目、也沒有角色允許的人，將不能再和 Agent 聊天、分享 Agent 或連接 Fleet。");
    expect(src("hub-group-policy.js")).toContain('register("hubGroupTurnOn"');
  });
  it("a one-member team row says 1 member (en), and the sub-tab page clears the sub-tab underline", () => {
    expect(T("en", "hubSubjectPicker.teamRowOne", "Design", 1, "Ada")).toBe("Design · Team · 1 member · Lead: Ada");
    expect(T("zh-TW", "hubSubjectPicker.teamRowOne", "Design", 1, "Ada")).toBe("Design · 團隊 · 1 位成員 · 負責人：Ada");
    expect(src("hub-policy-subjects.js")).toContain('subjectText(count === 1 ? "teamRowOne" : "teamRow"');
    expect(src("shared/hub-owner.css")).toContain(".hub-perm-top + .hub-groups { padding-top: var(--s-4); }");
  });
  it("new words live with the modules that show them (a tab keeping an older shared dictionary still has them)", () => {
    expect(src("hub-permissions-summary.js")).toContain('register("hubPermSummary"'); expect(src("hub-ad-groups-note.js")).toContain('register("hubAdGroupsNote"');
    for (const f of ["hub-group-strings.js", "hub-roles-strings.js", "hub-admin-rooms-strings.js"]) expect(src(f)).not.toMatch(/hubPermSummary|hubAdGroupsNote|step2Count/);
  });
});

describe("S-299 one allowed-list editor", () => {
  const ID = "1f1e2d3c-4b5a-4968-8776-655443322111", DN = "CN=Hub-Owners,OU=Groups,DC=example,DC=test";
  function fake(state = "never-enabled") {
    const policy = { realm: "example", generation: "g", revision: 4, state, groups: [], denies: [] };
    return { web: true, groupPolicyV1: true, onSignedOut: () => () => {}, teams: async () => ({ ok: true, teams: [] }),
      groupPolicy: vi.fn(async () => ({ ok: true, supported: true, binding: "ready", policy, paused: [] })),
      resolveGroup: vi.fn(async () => ({ ok: true, realm: "example", objectId: ID, dn: DN })),
      searchGroups: async () => ({ ok: true, groups: [], truncated: false }),
      previewGroupPolicy: vi.fn(async () => ({ ok: true, previewDigest: "d".repeat(64), impact: { losingActions: [], losingPublication: [], grandfathered: [], suspendedOnSave: [], adminLosesChat: false } })),
      saveGroupPolicy: vi.fn(async () => ({ ok: true })) };
  }
  async function editorPage(c: any) {
    clients.setHubClient(c); const p = page({ storage: { agend_lang: "en", agend_tour_done: "1" } }); pages.push(p); words.setLang("en");
    await p.mount(h(editor.HubGroupPolicyPage, { ownTitle: false })); await until(() => p.root.querySelector(".hub-step-form input")); return p;
  }
  const addDn = async (p: AppPage) => { const i = p.root.querySelector(".hub-step-form input"); i.value = DN; fire(i, "input"); await settle(4); fire(p.root.querySelector(".hub-step-form"), "submit"); await until(() => p.root.querySelector(`[data-group="${ID}"]`)); };
  it("a new entry starts with chat and connect, one Fleet; the first one turns a never-on list on at Save, shown before Save", async () => {
    expect([...editor.NEW_ROW]).toEqual(["ask_agents", "pair_fleet"]);
    const c = fake(), p = await editorPage(c);
    expect(p.root.querySelector("[data-pending]")).toBeNull();
    await addDn(p);
    const row = p.root.querySelector(`[data-group="${ID}"]`);
    expect([...row.querySelectorAll("input[type=checkbox]")].slice(0, 3).map((b: any) => b.checked)).toEqual([true, false, true]);
    expect(row.querySelector("input[type=number]").value).toBe("1");
    expect(p.root.querySelector("[data-pending]").getAttribute("data-pending")).toBe("on");
    await until(() => c.previewGroupPolicy.mock.calls.length);
    expect((c.previewGroupPolicy.mock.calls.at(-1) as any[])[0]).toMatchObject({ state: "enabled", groups: [{ group: { objectId: ID }, allow: ["ask_agents", "pair_fleet"], maxFleets: 1 }] });
    // Turning it on limits everyone, not only who the preview names (leader): said once, only for never-on → on.
    await until(() => p.root.querySelector('.hub-groups-preview [data-reason="turns-on"]'));
    expect(p.root.querySelector('.hub-groups-preview [data-reason="turns-on"]').textContent).toBe("After you save, people who match no entry, and have no role that allows it, can no longer chat with agents, share agents or connect a Fleet.");
    // Removing it again before Save leaves the list off (nothing pending).
    fire([...row.querySelectorAll("button")].find((b: any) => b.textContent === "Remove"), "click"); await settle(10);
    expect(p.root.querySelector("[data-pending]")).toBeNull();
  });
  it.each(["enabled", "suspended"])("a list that is already %s keeps its state when an entry is added", async (state) => {
    const c = fake(state), p = await editorPage(c); await addDn(p);
    expect(p.root.querySelector("[data-pending]")).toBeNull();
    await until(() => c.previewGroupPolicy.mock.calls.length);
    expect((c.previewGroupPolicy.mock.calls.at(-1) as any[])[0].state).toBe(state);
    await until(() => p.root.querySelector(".hub-groups-preview .btn-primary"));
    expect(p.root.querySelector('[data-reason="turns-on"]')).toBeNull();
  });
  it("the AD-group line is on the allowed list, a role assignment for a group, a join code's group and AI apps' named list", async () => {
    const p = await editorPage(fake());
    expect(p.root.querySelector(".hub-groups-list [data-ad-groups-note]").textContent).toBe("Members of an AD group are managed in your organization’s directory, not here.");
    // M-4187 R4: the drawer shows it once a ticked AD group is in the selection.
    expect(src("hub-role-forms.js")).toContain('selected.some(s=>s.kind==="group")?html`<p class="note">${hr("groupCost")}</p><${AdGroupsNote}/>`');
    expect(src("hub-enrolment-code.js")).toContain('${scope === "group" ? html`<${AdGroupsNote} />` : null}');
    expect(src("hub-ai-apps.js")).toMatch(/<\$\{SubjectPicker\}[^]*?\/><\$\{AdGroupsNote\}\/>`:null\}/);
    expect(typeof note.AdGroupsNote).toBe("function");
  });
});

describe("S-299 the Permissions tab", () => {
  const ALL = ["admin-dashboard-v1", "teams-v1", "group-policy-v1", "role-settings-v1", "mcp-apps-v1", "directory-editor-v1", "company-join-v1"];
  const no = async () => ({ ok: false, status: 503, code: "unavailable" });
  async function admin(o: { view?: string; lang?: string; admin?: boolean; management?: string[]; roles?: boolean; state?: string; features?: string[] } = {}) {
    const lang = o.lang ?? "en", p = page({ url: `https://hub.example.test/ui/hub/admin${o.view ? `?view=${o.view}` : ""}`, storage: { agend_lang: lang } }); pages.push(p); words.setLang(lang);
    const session = { ok: true, signedIn: true, displayName: "Ada", login: "ada", admin: o.admin !== false, csrf: "c", features: o.features ?? ALL, ...(o.management ? { management: o.management } : {}) };
    const c: any = { stub: false, web: true, onSignedOut: () => () => {}, session: vi.fn(async () => session), rooms: async () => ({ ok: true, rooms: [] }), catalog: async () => ({ ok: true, askable: [] }),
      adminOverview: vi.fn(async () => ({ ok: true, fleets: [], pairings: [], permissions: [] })), adminDashboard: vi.fn(no), teamsLive: () => true, teams: vi.fn(async () => ({ ok: true, teams: [] })),
      permissionPage: vi.fn(no), roomsLive: () => true, roomCreators: vi.fn(async () => ({ ok: true, everyone: false, people: [], teams: [] })), adminRooms: vi.fn(no),
      aiAppsScope: () => "c", aiAppsSettings: vi.fn(async () => ({ ok: true, revision: 1, enabled: true, everyone: true, subjects: [] })),
      enrolmentCodes: vi.fn(async () => ({ ok: true, codes: [] })), thisHubV1: true, thisHub: vi.fn(no), directoryEditorV1: true,
      groupPolicyV1: true, groupPolicy: vi.fn(async () => list({ state: o.state ?? "enabled" })), roleSettingsV1: o.roles !== false, roles: vi.fn(async () => rolesView({ state: o.state ?? "enabled" })) };
    clients.setHubClient(c);
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503, json: async () => ({ ok: false, code: "unavailable" }) })));
    await p.mount(h(panel.HubPanel, { route: { panel: "hub", tab: "admin" } })); await settle(40);
    return { p, c };
  }
  const current = (p: AppPage) => p.root.querySelector("[data-perm-subtabs] [aria-current=page]")?.textContent;
  it("a Hub administrator: the table first (each source a link to where it is edited), then Roles / Allowed list", async () => {
    const { p } = await admin({ view: "permissions" });
    await until(() => p.root.querySelector("[data-perm-summary]") && p.root.querySelector("[data-perm-subtabs]"));
    const table = p.root.querySelector("[data-perm-summary]");
    expect(table.querySelector("h3").textContent).toBe("Who can do what");
    expect([...table.querySelectorAll("tbody th")].map((x: any) => x.textContent)).toEqual(["Chat with agents", "Share agents", "Connect a Fleet", "Create rooms", "Use their own AI app"]);
    const room = table.querySelector('tr[data-ability="rooms"]');
    expect(room.querySelector("strong").textContent).toContain("Hub administrators");
    expect(room.querySelectorAll("details").length).toBe(1);
    expect(room.querySelector("details summary").textContent).toBe("Who has access?");
    expect(room.querySelectorAll(".hub-perm-sources a").length).toBeGreaterThanOrEqual(3);
    expect([...table.querySelectorAll('tr[data-ability="chat"] a')].map((a: any) => [a.textContent, a.getAttribute("href")]))
      .toEqual([["Roles: Administrator, Chat only", "/ui/hub/admin?view=permissions"], ["Allowed list: 3 entries", "/ui/hub/admin?view=allowed-list"], ["Excluded: 1 person", "/ui/hub/admin?view=allowed-list"]]);
    expect(table.querySelector('tr[data-ability="apps"] a').getAttribute("href")).toBe("/ui/hub/admin?view=features");
    expect([...p.root.querySelectorAll("[data-perm-subtabs] a")].map((a: any) => [a.textContent, a.getAttribute("href")])).toEqual([["Roles and assignments", "/ui/hub/admin?view=permissions"], ["Allowed list", "/ui/hub/admin?view=allowed-list"]]);
    expect(current(p)).toBe("Roles and assignments");
    // The table comes before the sub-tabs, and both before the page under them.
    const order = [...p.root.querySelectorAll("[data-perm-summary], [data-perm-subtabs]")].map((n: any) => n.hasAttribute("data-perm-summary") ? "table" : "tabs");
    expect(order).toEqual(["table", "tabs"]);
  });
  // M-5074: a Hub that serves no roles (no role-settings-v1: its binding awaits repair) answers /hub/v1/roles 404. The table
  // must not ask, and must not say "Couldn't read this" for the roles it does not have.
  it("a Hub without roles: the table shows the allowed list's sources, never asks for roles, and reads nothing as failed (M-5074)", async () => {
    const { p, c } = await admin({ view: "permissions", features: ALL.filter(f => f !== "role-settings-v1") });
    await until(() => p.root.querySelector('[data-perm-summary] tr[data-ability="chat"] a'));
    const table = p.root.querySelector("[data-perm-summary]");
    expect(c.roles).not.toHaveBeenCalled();
    expect(table.querySelector(".err")).toBeNull();
    expect(table.textContent).not.toContain("Couldn’t read this");
    expect([...table.querySelectorAll('tr[data-ability="chat"] a')].map((a: any) => a.textContent)).toEqual(["Allowed list: 3 entries", "Excluded: 1 person"]);
  });
  it("a Hub with roles still reads them (M-5074)", async () => {
    const { c } = await admin({ view: "permissions" });
    await until(() => c.roles.mock.calls.length);
    expect(c.roles).toHaveBeenCalled();
  });
  it.each([["allowed-list"], ["groups"]])("?view=%s opens the Allowed list sub-tab (the one editor), headed Allowed list, no crumb", async (view) => {
    const { p } = await admin({ view });
    await until(() => p.root.querySelector(".hub-groups :is(h1, h2)") && current(p));
    expect(current(p)).toBe("Allowed list");
    expect(p.root.querySelector(".hub-groups :is(h1, h2)").textContent).toBe("Allowed list");
    expect(p.root.querySelector(".hub-groups .hub-crumb")).toBeNull();
    expect(p.root.querySelectorAll(".hub-admin-tab.active[href='/ui/hub/admin?view=permissions'], .hub-admin-tab.active").length).toBeGreaterThan(0);
  });
  it("zh-TW: the table, the sub-tabs and the never-on note", async () => {
    const { p } = await admin({ view: "permissions", lang: "zh-TW", state: "never-enabled" });
    await until(() => p.root.querySelector("[data-perm-note]") && p.root.querySelector("[data-perm-subtabs]"));
    expect(p.root.querySelector("[data-perm-summary] h3").textContent).toBe("誰可以做什麼");
    expect(p.root.querySelector('tr[data-ability="chat"] a').textContent).toBe("目前沒有限制：所有可以登入的人，但仍要 Agent 擁有者允許");
    expect(p.root.querySelector("[data-perm-note]").textContent).toBe("目前沒有限制：所有可以登入的人，都能和擁有者允許他使用的 Agent 聊天，也能分享自己 Fleet 的 Agent。連接 Fleet 仍需要加入碼、邀請或 Hub 管理員核准。新增第一個項目後就會開始限制。");
    expect([...p.root.querySelectorAll("[data-perm-subtabs] a")].map((a: any) => a.textContent)).toEqual(["角色與指派", "允許清單"]);
  });
  it("a roles.assign holder who isn't a Hub administrator: the Roles page without the table or the sub-tabs (leader Q3)", async () => {
    const { p, c } = await admin({ view: "permissions", admin: false, management: ["roles.assign"] });
    await until(() => c.roles.mock.calls.length);
    await settle(40);
    expect(p.root.querySelector("[data-perm-summary]")).toBeNull();
    expect(p.root.querySelector("[data-perm-subtabs]")).toBeNull();
    expect(c.groupPolicy).not.toHaveBeenCalled();
  });
  it("Prism: a mounted allowed-list Save redraws the table in place — no reload, no tab change", async () => {
    const { p, c } = await admin({ view: "allowed-list" });
    const chatList = () => [...p.root.querySelectorAll('tr[data-ability="chat"] a')].map((a: any) => a.textContent).find((x: string) => x.startsWith("Allowed list"));
    await until(() => chatList() === "Allowed list: 3 entries" && p.root.querySelector(".hub-groups-list button"));
    c.previewGroupPolicy = vi.fn(async () => ({ ok: true, previewDigest: "d".repeat(64), impact: { losingActions: [], losingPublication: [], grandfathered: [], suspendedOnSave: [], adminLosesChat: false, held: [] } }));
    c.saveGroupPolicy = vi.fn(async (draft: any) => { c.groupPolicy.mockImplementation(async () => list({ groups: draft.groups, teams: draft.teams, people: draft.people })); return { ok: true }; });
    const reads = c.groupPolicy.mock.calls.length, roleReads = c.roles.mock.calls.length, url = (globalThis as any).location?.href;
    fire([...p.root.querySelectorAll(".hub-groups-list button")].find((b: any) => b.textContent === "Remove"), "click");
    await until(() => p.root.querySelector(".hub-groups-preview .btn-primary"));
    fire(p.root.querySelector(".hub-groups-preview .btn-primary"), "click");
    await until(() => c.saveGroupPolicy.mock.calls.length);
    await until(() => chatList() === "Allowed list: 2 entries");
    expect(c.groupPolicy.mock.calls.length).toBeGreaterThan(reads + 1);   // the editor's own reload, and the table's
    expect(c.roles.mock.calls.length).toBeGreaterThan(roleReads);
    expect((globalThis as any).location?.href).toBe(url);
    expect(current(p)).toBe("Allowed list");
  });
  it("Prism: a Roles apply's announcement (root defaults too) redraws the table", async () => {
    const { p, c } = await admin({ view: "permissions" });
    const chatRoles = () => p.root.querySelector('tr[data-ability="chat"] a')?.textContent;
    await until(() => chatRoles() === "Roles: Administrator, Chat only");
    c.roles.mockImplementation(async () => rolesView({ assignments: ASSIGNMENTS.filter((x: any) => x.id !== "a6") }));
    (globalThis as any).window.dispatchEvent(new Event(sum.PERMISSIONS_CHANGED));
    await until(() => chatRoles() === "Roles: Administrator");
  });
  it("Prism: the allowed list's Save and Resume and every Roles apply (root defaults too) announce the change", () => {
    expect(sum.PERMISSIONS_CHANGED).toBe("agend:hub-permissions-changed");
    const gp = src("hub-group-policy.js"), roles = src("hub-roles.js");
    expect(gp).toContain('new Event("agend:hub-permissions-changed")'); expect(roles).toContain('new Event("agend:hub-permissions-changed")');
    expect(gp).toContain('if (r.ok) { setMsg({ ok: true, text: hg("saved") }); permissionsChanged(); await load(); return; }');
    expect(gp).toMatch(/hg\("resumed"\)[^\n]*\n\s*if \(r\.ok\) permissionsChanged\(\);/);
    expect(roles).toContain("if(out.ok){permissionsChanged();");
  });
  it("roles not offered: the allowed list alone, no sub-tab row, the table above it", async () => {
    const { p } = await admin({ view: "permissions", roles: false });
    await until(() => p.root.querySelector(".hub-groups") && p.root.querySelector("[data-perm-summary]"));
    expect(p.root.querySelector("[data-perm-subtabs]")).toBeNull();
  });
});

it("keeps conditional connections and unknowns separate and lists only applicable room sources", () => {
  words.setLang("en");
  const view = { connect: { outcome: "legacy", sources: [{ kind: "legacy" }] }, chat: { outcome: "deny" },
    rooms: { everyone: true, sources: [{ kind: "team", teamId: "team" }] } };
  const people = [{ login: "Member", view }, { login: "Unknown", view: null }];
  const connect = sum.accessGroups(people, "connect");
  expect(connect.granted).toEqual([]);
  expect(connect.conditional[0].login).toBe("Member");
  expect(connect.unknown[0].login).toBe("Unknown");
  const rooms = sum.accessGroups(people, "rooms", new Map([["team", "Design"]]));
  expect(rooms.granted[0].reasons).toEqual(["Named list: team Design"]);
});

it("does not offer paging for settled rows and never infers admins only from missing role data", async () => {
  const p = page(); pages.push(p);
  const client = { permissionPage: vi.fn(), groupPolicy: async () => list({ state: "suspended" }),
    roles: async () => rolesView({ rolesActive: false }), roomCreators: async () => ({ ok: true, everyone: false, people: [], teams: [] }),
    aiAppsSettings: async () => ({ ok: true, enabled: false }) };
  await p.mount(h(sum.PermissionsSummary, { client, features: { rooms: true, apps: true } }));
  await until(() => p.root.querySelector('[data-ability="rooms"]'));
  for (const key of ["chat", "share", "rooms", "apps"])
    expect(p.root.querySelector(`[data-ability="${key}"] .hub-access`)).toBeNull();
  expect(p.root.querySelector('[data-ability="connect"] .hub-access')).toBeTruthy();
  expect(client.permissionPage).not.toHaveBeenCalled();
  expect(sum.permissionRows({ roles: null, rooms: await client.roomCreators() }).find((r: any) => r.key === "rooms").settled).toBe(false);
});

it("keeps matches across an empty batch, orders by name and finishes with no more button", async () => {
  const p = page(); pages.push(p);
  words.setLang("en");
  const entry = (login: string, outcome: string) => ({ login, person: login, view: { chat: { outcome } } });
  const permissionPage = vi.fn(async (after: string | null) => ({ ok: true, total: 42,
    next: !after ? "first" : after === "first" ? "second" : null,
    people: !after ? Array.from({ length: 20 }, (_, i) => entry("Skip" + i, "deny"))
      : after === "first" ? Array.from({ length: 20 }, (_, i) => entry("Zed" + i, "allow"))
      : [entry("Amy", "allow"), entry("Pending", "unknown")] }));
  await p.mount(h(sum.EffectiveAccess, { client: { permissionPage }, ability: "chat" }));
  const details = p.root.querySelector("details")!;
  details.open = true; fire(details, "toggle"); await settle(20);
  expect(details.textContent).toContain("Checked 20 of 42 people");
  expect(details.textContent).toContain("No one has confirmed access yet. Some people haven't been checked.");
  expect(details.querySelector("button").textContent).toBe("Check more");
  fire(details.querySelector("button"), "click"); await settle(20);
  expect(details.textContent).toContain("Checked 40 of 42 people");
  expect(details.querySelectorAll("li").length).toBe(20);
  fire(details.querySelector("button"), "click"); await settle(20);
  expect(details.textContent).toContain("Checked 42 of 42 people");
  const granted = details.querySelector('[data-access="granted"]');
  expect(granted.querySelectorAll("li").length).toBe(21);
  expect(granted.querySelector("li").textContent).toContain("Amy");
  expect(granted.textContent).not.toContain("Pending");
  expect(details.querySelector("button")).toBeNull();
  expect(permissionPage.mock.calls).toEqual([[null], ["first"], ["second"]]);
});

it("does not present partial results as final when the known population changes", async () => {
  const p = page(); pages.push(p);
  const permissionPage = async (after: string | null) => after
    ? { ok: true, total: 1, people: [], next: null }
    : { ok: true, total: 2, people: [{ person: "one", login: "Example", view: null }], next: "one" };
  await p.mount(h(sum.EffectiveAccess, { client: { permissionPage }, ability: "chat" }));
  const details = p.root.querySelector("details");
  details.open = true; fire(details, "toggle"); await settle(20);
  fire(details.querySelector("button"), "click"); await settle(20);
  expect(details.querySelector('[role="alert"]')).toBeTruthy();
  expect(details.querySelector('[data-access="granted"]')).toBeNull();
});
