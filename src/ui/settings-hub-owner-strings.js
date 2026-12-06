// M-4183 S-323 (design docs/design/hub-owner-management-in-fleet.md §6 "Strings"): the Fleet's own words for managing its
// shared agents in Settings → Hub. A Fleet-only register (`sharedAgents`; the Hub shell already owns `hubOwner`), so the Hub shell's `hub.*` strings and their slice-4
// removal never overlap it. Copy follows rule 7093bf80 and the Hub terms: 房間, 分享, 聊天, 提問.
import { register, t } from "/assets/app-i18n.js";

register("sharedAgents", {
  en: {
    madeAs: "Changes here are made as {0}, this Fleet's Hub owner.",
    hubTooOld: "To manage who may ask here, ask your Hub administrator to update the Hub.",
    unreachable: "Can't reach the Hub right now. Sharing stays as it is, and you can make changes when the Hub is back.",
    ownerIneligible: "The Hub no longer lets this Fleet's Hub owner manage sharing. Ask your Hub administrator.",
    loading: "Loading from the Hub…",
    details: "Details", hideDetails: "Hide details",
    detailsFor: "Details for {0}", hideDetailsFor: "Hide details for {0}",
    summary: "Shared · Who may ask: {0}",
    nobodyYet: "Shared · nobody may ask yet", paused: "Sharing paused", stoppedOnHub: "Sharing stopped on the Hub",
    whoMayAsk: "Who may ask", nobodyList: "Nobody may ask yet.",
    kindPerson: "Person", kindTeam: "Team", kindGroup: "AD group",
    until: "Valid until {0}", expired: "Expired",
    recent: "Recent questions", recentNone: "No questions yet.",
    stageAnswered: "Answered", stageWaiting: "Waiting", stageNot: "Not answered",
    intro: "Intro", introDefault: "Using the default intro.",
    rooms: "Rooms", roomsNone: "Not in any room.",
    more: "Show more",
  },
  "zh-TW": {
    madeAs: "在這裡的變更會以這個 Fleet 的 Hub 擁有者 {0} 的名義進行。",
    hubTooOld: "要在這裡管理誰可以提問，請 Hub 管理員先更新 Hub。",
    unreachable: "目前無法連接 Hub。分享維持原樣，Hub 恢復後就能變更。",
    ownerIneligible: "Hub 已不再允許這個 Fleet 的 Hub 擁有者管理分享，請洽 Hub 管理員。",
    loading: "正在從 Hub 載入…",
    details: "詳細資料", hideDetails: "隱藏詳細資料",
    detailsFor: "{0} 的詳細資料", hideDetailsFor: "隱藏 {0} 的詳細資料",
    summary: "已分享 · 可以提問的對象：{0}",
    nobodyYet: "已分享 · 還沒有人可以提問", paused: "已暫停分享", stoppedOnHub: "已在 Hub 停止分享",
    whoMayAsk: "誰可以提問", nobodyList: "還沒有人可以提問。",
    kindPerson: "人員", kindTeam: "團隊", kindGroup: "AD 群組",
    until: "有效到 {0}", expired: "已過期",
    recent: "最近的提問", recentNone: "還沒有人提問。",
    stageAnswered: "已回答", stageWaiting: "等待中", stageNot: "未回答",
    intro: "簡介", introDefault: "使用預設簡介。",
    rooms: "房間", roomsNone: "還沒有加入任何房間。",
    more: "顯示更多",
  },
});

export const ow = (key, ...values) => t(`sharedAgents.${key}`, ...values);
