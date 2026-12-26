/**
 * S-302 (M-4105, leftovers seen in the S-297 captures): one team member and one room read in the singular; the AD-group
 * search placeholder fits a phone; step 3's note and the join-code slot's empty state start at the step's edge; the
 * Administration refusal names Hub administrators (S-298); the Administrator role says connect; This Hub's lead no longer
 * asks for a mouse. Mounted where it is behaviour; the rest pins the words and the two CSS rules.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const BASE = process.cwd(), read = (p: string) => readFileSync(join(BASE, p), "utf8");
let ui: any, words: any; const pages: AppPage[] = [];
beforeAll(async () => { const p = page(); ui = await import("/ui/js/hub-teams.js"); words = await import("/assets/app-i18n.js"); p.restore(); });
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } vi.restoreAllMocks(); });

const team = (id: string, name: string, members: string[], memberCount?: number) => ({ id, name, departmentName: "", revision: 1, lead: "corp/lead",
  leadName: "Riley", members, ...(memberCount === undefined ? {} : { memberCount }), canManage: true });
async function teams(lang: string) {
  const p = page({ url: "http://127.0.0.1/ui/hub/admin?view=teams", storage: { agend_lang: lang } }); pages.push(p); words.setLang(lang, { store: false });
  const c = { teams: vi.fn(async () => ({ ok: true, teams: [team("a", "Solo", ["corp/lead"]), team("b", "Pair", ["corp/lead", "corp/x"]), team("c", "Counted", [], 1)] })),
    onSignedOut: () => () => {} };
  await p.mount(h(ui.HubTeamsPage, { client: c, mode: "admin", person: "corp/lead" })); await settle(10);
  fire(p.document.querySelector('link[data-hub-teams-css="1"]')!, "load"); await settle(10);
  return [...p.document.querySelectorAll(".hub-team-detail")].map((e: any) => (e.textContent || "").replace(/\s+/g, " ").trim());
}

// S-303: the parts after the lead names carry their own "·" + no-break space and do not wrap inside, so a wrapped phone
// line starts with "· 3 members" and never ends in a dangling " ·".
describe("S-303: a team row's separators stay with the part after them", () => {
  it.each(["en", "zh-TW"])("%s", async lang => {
    await teams(lang);
    const p = pages.at(-1)!, rows = [...p.document.querySelectorAll(".hub-team-detail")] as any[];
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      const parts = [...row.querySelectorAll(".hub-team-part")].map((e: any) => e.textContent);
      expect(parts.length, row.textContent).toBe(1);
      expect(parts[0]!.startsWith("·\u00a0"), parts[0]).toBe(true);
      expect(row.textContent).not.toMatch(/ · /);
    }
  });
  // Prism #4824 P2: a department name can be 256 characters, so a part must wrap (only its separator is glued, by the no-break
  // space); a nowrap part pushed the row's button off a phone.
  it("a long department wraps: its part is not nowrap, and the separator is glued to its first word", async () => {
    const css = read("src/ui/shared/hub-teams.css");
    expect(css).not.toMatch(/hub-team-part[^}]*nowrap/);
    expect(css).toContain(".hub-team-detail { overflow-wrap: anywhere; }");
    const dept = "Research and Development " + "Platform Engineering ".repeat(11);
    const p = page({ url: "http://127.0.0.1/ui/hub/admin?view=teams", storage: { agend_lang: "en" } }); pages.push(p); words.setLang("en", { store: false });
    const c = { teams: vi.fn(async () => ({ ok: true, teams: [{ ...team("d", "Long", ["corp/lead", "corp/x"]), departmentName: dept }] })), onSignedOut: () => () => {} };
    await p.mount(h(ui.HubTeamsPage, { client: c, mode: "admin", person: "corp/lead" })); await settle(10);
    fire(p.document.querySelector('link[data-hub-teams-css="1"]')!, "load"); await settle(10);
    const parts = [...p.document.querySelectorAll(".hub-team-detail .hub-team-part")].map((e: any) => e.textContent as string);
    expect(parts).toHaveLength(2);
    expect(parts[0]!.startsWith("·\u00a0")).toBe(true);
    expect(parts[0]).toContain(dept.trim());
    expect(parts[1]).toBe("·\u00a02 members");
    expect(p.document.querySelector(".hub-team-list li button, .hub-team-list li a.btn")).toBeTruthy();   // the row's action is still there
  });
});

describe("S-303: the numbered steps keep their spacing", () => {
  it("ol.hub-steps outranks hub.css's .hub-steps status list, whichever loads last", () => {
    const owner = read("src/ui/shared/hub-owner.css");
    expect(owner).toContain("ol.hub-steps { list-style: none; margin: var(--s-2) 0 0; padding: 0; display: flex; flex-direction: column; gap: var(--s-3); counter-reset: hub-step; }");
    expect(owner).not.toMatch(/^\.hub-steps \{/m);
    expect(read("src/ui/shared/hub.css")).toMatch(/^\.hub-steps \{ [^}]*gap: var\(--s-1\)/m);   // the status list it must outrank
  });
});

describe("S-303: step 2 says \"too\" once", () => {
  it("en and zh-TW", () => {
    const src = read("src/ui/hub-join-steps.js");
    expect(src).not.toContain("step2Code:");   // S-306 (Prism #4827): step2Either replaced it
    for (const s of ["A live join code counts too.", "有效的加入碼也算完成。"]) expect(src).not.toContain(s);
  });
});

describe("one member, one room", () => {
  it.each([["en", ["1 member", "2 members", "1 member"]], ["zh-TW", ["1 位成員", "2 位成員", "1 位成員"]]])("Teams rows (%s)", async (lang, counts) => {
    const rows = await teams(lang);
    expect(rows).toHaveLength(3);
    rows.forEach((row, i) => expect(row.endsWith(counts[i]!), row).toBe(true));
    expect(rows.join(" | ")).not.toContain("1 members");
  });
  it("the singular words live with their consumers (a tab that kept the release dictionaries still has the plural)", () => {
    expect(read("src/ui/hub-teams.js")).toContain('register("hubTeamsList", { en: { sep: ", ", one: "1 member" }, "zh-TW": { sep: "、", one: "1 位成員" } });');
    expect(read("src/ui/hub-teams-strings.js")).not.toMatch(/\bone\s*:/);
    const ov = read("src/ui/hub-admin-overview.js");
    for (const s of ['rmActiveSubOne: "of 1 room · {0} created this week"', 'rmActiveSubOne: "共 1 個房間 · 這週新增 {0} 個"']) expect(ov).toContain(s);
  });
});

describe("the words", () => {
  const has: Array<[string, string[]]> = [
    ["src/ui/hub-strings.js", ['adminOnly: "Only Hub administrators can see this"', 'adminOnly: "只有 Hub 管理員可以查看"']],
    ["src/ui/hub-group-search.js", ['placeholder: "Start of the name, e.g. eng"', 'placeholder: "AD 群組名稱的開頭，例如 eng"']],
    ["src/ui/hub-roles-strings.js", ['"roleDescriptionAdmin": "Manages this Hub: how Fleets connect, roles and the audit log."', '"roleDescriptionAdmin": "管理這個 Hub：Fleet 怎麼連接、角色與稽核紀錄。"']],
    ["src/ui/hub-this-hub.js", ["Its name is shown on the sign-in page and under AgEnD Hub in the sidebar.", "名稱會顯示在登入頁，以及側邊欄的 AgEnD Hub 下方。"]],
    ["src/general-knowledge/skills/hub-admin/SKILL.md", ['**"Only Hub administrators can see this"** on Administration']],
    ["docs/hub-group-permissions.md", ["Hub administrators can open and change it. Either:", "choose **Administration** in the sidebar, then the **Permissions** tab", "choose its **Allowed list** sub-tab (**Administration → Permissions → Allowed list**)", "**Edit the allowed list** on the **Let members connect Fleets** card (**People and Fleets** tab) opens it too", "can open **Administration** too, but only sees the tabs for that role, and can't see or change the allowed list", "Someone with neither sees *\"Only Hub administrators can see this\"*"]],
    // #4918 (M-4223): the page names the Allowed list sub-tab, and Edit the allowed list opens it too (leader copy PASS).
    // M-5663: the site page is generated from the docs page, so both carry that text.
    ["website/src/content/docs/docs/hub-group-permissions.md", ["Hub administrators can open and change it. Either:", "choose **Administration** in the sidebar, then the **Permissions** tab", "choose its **Allowed list** sub-tab (**Administration → Permissions → Allowed list**)", "**Edit the allowed list** on the **Let members connect Fleets** card (**People and Fleets** tab) opens it too", "can open **Administration** too, but only sees the tabs for that role, and can't see or change the allowed list", "Someone with neither sees *\"Only Hub administrators can see this\"*"]],
    ["docs/hub-group-permissions.zh-TW.md", ["Hub 管理員可以開啟和修改。", "在側邊欄選擇**管理**，再選**權限**分頁。", "請在這個分頁選「**允許清單**」（「**管理 → 權限 → 允許清單**」）", "**成員與 Fleet** 分頁「**讓成員連接 Fleet**」卡片上的**編輯允許清單**也能開啟。", "也能進入**管理**，但只看得到這個角色的分頁，看不到也不能改允許清單。", "兩者都不是的人，在管理頁面會看到「只有 Hub 管理員可以查看」。"]],
    ["website/src/content/docs/zh-tw/docs/hub-group-permissions.md", ["Hub 管理員可以開啟和修改。", "在側邊欄選擇**管理**，再選**權限**分頁。", "請在這個分頁選「**允許清單**」（「**管理 → 權限 → 允許清單**」）", "**成員與 Fleet** 分頁「**讓成員連接 Fleet**」卡片上的**編輯允許清單**也能開啟。", "也能進入**管理**，但只看得到這個角色的分頁，看不到也不能改允許清單。", "兩者都不是的人，在管理頁面會看到「只有 Hub 管理員可以查看」。"]],
  ];
  it.each(has)("%s", (file, lines) => { const src = read(file); for (const l of lines) expect(src, l).toContain(l); });
  // Prism #4823 P2: the guides named a Group permissions card that moved to the Permissions tab, and said every non-administrator
  // is refused (people with a management role open Administration, without the allowed list).
  const RETIRED = ["Only the Hub administrator can see this", "**Open group permissions**", "選擇**開啟群組權限**", "Only the Hub's directory administrator", "Hub 的目錄管理員能開啟", "Someone who is not a Hub administrator sees", "不是 Hub 管理員的人", "Start of the AD group's name", "Manages this Hub: joining", "加入方式、Fleet", "when you point at AgEnD Hub", "滑鼠移到側邊欄"];
  it("the old words are gone", () => {
    const files = ["src/ui/hub-strings.js", "src/ui/hub-group-search.js", "src/ui/hub-roles-strings.js", "src/ui/hub-this-hub.js", "src/general-knowledge/skills/hub/SKILL.md", "src/general-knowledge/skills/hub-share-agents/SKILL.md", "src/general-knowledge/skills/hub-admin/SKILL.md",
      "docs/hub-group-permissions.md", "website/src/content/docs/docs/hub-group-permissions.md", "docs/hub-group-permissions.zh-TW.md",
      "website/src/content/docs/zh-tw/docs/hub-group-permissions.md"];
    expect(files.flatMap(f => RETIRED.filter(w => read(f).includes(w)).map(w => `${f}: ${w}`))).toEqual([]);
  });
});

describe("step 3 starts at the step's edge", () => {
  it("a step's note is not pushed to the row's end (the status rows' rule), and a nested empty state is not centred", () => {
    expect(read("src/ui/shared/hub.css")).toContain(".hub-steps .hub-step-body small { margin-left: 0; }");
    expect(read("src/ui/shared/hub-owner.css")).toContain(".hub-admin-col .hub-step-body .empty { align-items: flex-start; text-align: start; padding: var(--s-2) 0; }");
  });
});
