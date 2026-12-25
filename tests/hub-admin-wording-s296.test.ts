/**
 * S-296 (M-4105 batch A, from the S-293 design and Lumen's mock): the Hub's administration and chat words, one word for
 * one thing. Connecting a Fleet is "connect" (not "join"); chatting with an agent is 聊天 (not 對話); 開房間 (not
 * 建立房間); an AD group (not 組織群組); 人員 (not 個人) beside groups and teams. Dead ends point at a real place.
 * The mounted pages are tested where they live; this file pins the dictionary and keeps the retired words out of the
 * Hub UI, the Hub skill and the user guides (the release notes keep their history).
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd(), UI = join(ROOT, "src/ui");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const hubUi = readdirSync(UI).filter(f => /^(hub-.*|panel-hub|settings-hub-.*)\.js$/.test(f)).map(f => [f, readFileSync(join(UI, f), "utf8")] as const);
const docs = (dir: string) => readdirSync(join(ROOT, dir)).filter(f => /^hub.*\.md$/.test(f)).map(f => [`${dir}/${f}`, read(`${dir}/${f}`)] as const);
const guides = [...docs("website/src/content/docs/docs"), ...docs("website/src/content/docs/zh-tw/docs"), ...["hub", "hub-share-agents", "hub-admin"].map(name => [`${name} SKILL.md`, read(`src/general-knowledge/skills/${name}/SKILL.md`)] as const)];

describe("the new words, en and zh-TW", () => {
  const has: Array<[string, string[]]> = [
    ["hub-join-steps.js", ['title: "Let members connect Fleets"', 'title: "讓成員連接 Fleet"', 'step2: "Who can connect a Fleet"', 'step2: "誰可以連接 Fleet"',
      'step3: "Tell members how to connect"', 'step3: "告訴成員怎麼連接"', 'groupsPage: "Edit the allowed list"', 'groupsPage: "編輯允許清單"', "under This Hub → Edit AD connection", "「這個 Hub」分頁的「編輯 AD 連線」"]],
    ["hub-admin-overview.js", ['"Nobody has signed in with an organization account yet. Let members connect Fleets to see activity here."', '"還沒有人用組織帳號登入。開放成員連接 Fleet 之後，這裡會顯示使用情形。"',
      'pTodaySubOne: "of 1 person who has signed in"', 'pTodaySub: "登入過的 {0} 人當中"']],
    ["hub-admin-rooms.js", ['everyone: "Everyone who can chat with agents"', 'everyone: "所有可以和 Agent 聊天的人"', 'noneGo: "到聊天頁按「{0}」開房間"']],
    ["hub-admin-rooms-strings.js", ['adminOnly: "Nobody is on this list yet."', 'adminOnly: "名單上還沒有人。"']],
    ["hub-ai-apps-strings.js", ['everyone:"Everyone who can sign in"', 'everyone:"所有可以登入的人"', 'selected:"只有這些群組、團隊或人員"']],
    ["hub-chat-strings.js", ['chats: "聊天", newChat: "新聊天"', 'noChats: "還沒有聊天"', 'back: "聊天"']],
    ["hub-room-strings.js", ['newChat: "＋ 新聊天"', 'noChats: "還沒有聊天"', 'chat: "聊天", room: "房間"', 'addPeopleOrTeams: "新增人員或團隊"',
      'everyoneDirect: "Everyone who can chat with agents can start a one-to-one chat."', 'everyoneDirect: "所有可以和 Agent 聊天的人，都能開始一對一聊天。"', "on the computer that runs the Hub", "執行 Hub 的那台電腦"]],
    ["hub-session-limits.js", ['title: "How long a sign-in lasts"', 'title: "登入多久有效"']],
    ["hub-teams-strings.js", ['adminOnly: "Hub administrators only"', 'adminOnly: "只有 Hub 管理員"', 'usedRooms: "creating rooms"', 'creators: "可以開房間"', 'addPerson: "新增人員"', 'addGroup: "新增 AD 群組"']],
    ["hub-enrolment-code-strings.js", ['group: "One AD group"', 'group: "一個 AD 群組"', 'groupLabel: "AD 群組"', 'used: "已連接']],
    ["hub-company-join-strings.js", ["People allowed by the allowed list or a role, or holding a join code or invitation", "允許清單或角色允許的人，以及拿到加入碼或邀請的人"]],
    ["hub-group-strings.js", ["只要符合清單上任一個 AD 群組、團隊或人員就允許；被排除的人一律不允許。", "Your Hub is ready, but no Fleet has connected yet.", "Hub 已就緒，但還沒有 Fleet 連接。", 'capAsk: "和 Agent 聊天"']],
    ["hub-roles-strings.js", ["最多 8 台 Fleet", "People who can edit Hub settings manage the allowed list.", "允許清單由能編輯 Hub 設定的人管理。", "Can't edit roles.", '"ask_agents": "和 Agent 聊天"']],
    ["hub-people-choices.js", ['addPeopleTeams: "新增人員或團隊：輸入名稱搜尋"']],
    ["hub-company-join-strings.js", ['adminTitle: "Organization sign-in connections"']],
    ["hub-people-index.js", ["a snapshot of eligible people and of people already active on the Hub", "departments and directory IDs", "the search list would hold more than {0} people",
      "收錄符合資格的人員，以及已在 Hub 活動的人員", "部門和目錄 ID", "搜尋名單會超過 {0} 人",
      "Matches are suggestions: the Hub checks eligibility before adding someone.", "搜尋結果僅供選擇，實際新增前 Hub 會確認對方的資格。"]],
  ];
  // Prism #4819 P2 (SKEW): a key this batch adds lives with the module that reads it, never in a shared *-strings.js a tab
  // may keep from the release (only values change there).
  it("no key is added to a shared dictionary", () => {
    const moved: Array<[string, string[]]> = [["hub-admin-rooms-strings.js", ["noneGap", "noneGo"]], ["hub-enrolment-code-strings.js", ["scopeLine", "scopeLineOne"]],
      ["hub-teams-strings.js", ["listSep"]], ["hub-group-strings.js", ["failCertificateNoEditor", "failServiceSignInNoEditor"]]];
    for (const [f, keys] of moved) {
      const src = readFileSync(join(UI, f), "utf8");
      for (const k of keys) expect(src, `${f}: ${k}`).not.toMatch(new RegExp(`\\b${k}\\s*:`));
    }
  });
  it.each(has)("%s", (file, lines) => {
    const src = readFileSync(join(UI, file), "utf8");
    for (const line of lines) expect(src, line).toContain(line);
  });
});

// Retired: each is either wrong now (it named the other population or a place that moved) or a second word for one thing.
const RETIRED = ["Let members join", "Who can join", "Tell members how to join", "All group permissions", "One organization group", "Organization group", "Organization sign-in joining", "加入人員", "加入 AD 群組", "最多 8 個 Fleet", "people who can join", "可以加入的人員名單", "people who can connect a Fleet", "可以連接 Fleet 的人員名單", "可以加入的人超過",
  "Everyone who can chat on this Hub", "Everyone who can use this Hub", "No one else is on this list yet.", "Nobody has joined yet",
  "people who have joined", "pairing code to invite members", "Everyone can start a one-to-one chat.",
  "starting rooms", "Not the allowed list", "People allowed by Group permissions",
  "讓成員加入」", "誰可以加入", "告訴成員怎麼加入", "所有群組權限", "組織群組", "所有能在 Hub 上對話的人", "所有可以使用這個 Hub 的人", "名單上還沒有其他人",
  "還沒有人加入", "產生配對碼邀請成員", "每個人都可以開一對一對話", "加入人或團隊", "建立房間", "新對話", "還沒有對話",
  "和 Agent 對話", "與 Agent 對話", "對話權限", "不包含允許清單", "群組權限允許的人員", "個人列的聯集", "一對一對話", "個人排除優先", "指定目錄群組", "已允許的個人", "只能指派給個人", "chosen directory groups", "A person exclusion wins"];
describe("the retired words are gone", () => {
  it.each([["the Hub UI", hubUi], ["the Hub skill and guides", guides]] as const)("from %s", (_where, files) => {
    const found = files.flatMap(([f, src]) => RETIRED.filter(w => src.replace(/^\s*(\/\/|\*).*$/gm, "").includes(w)).map(w => `${f}: ${w}`));
    expect(found).toEqual([]);
  });
});
