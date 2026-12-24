// #3226 B: the Hub chat's own words (the conversation list, the room, the right-hand panel, the menu), en and zh-TW, and
// its stylesheet. A module of its own (a tab opened before an upgrade holds an older hub-strings.js without these words,
// and an older hub.css without these rules). The thread's own words are the fleet chat's (/assets/chat-strings.js).
import { register, t } from "/assets/app-i18n.js";
import { assetUrl } from "/assets/asset-url.js";

register("hubChat", {
  en: {
    incoming: "New message from {0}",
    navSearch: "Search", notices: "Notices", noticesTitle: "Notices", noNotices: "No security notices", noticesLead: "When a new fleet connects to this Hub, you're told here. If you don't recognize it, revoke it.", settings: "Settings", signedIn: "Signed in", signOut: "Sign out",
    // M-3190: the chat launcher (新對話, or 對話 with nothing to open)
    launchTitle: "Who do you want to talk to today?", launchOwner: "Owner: {0}", launchInRoom: "In #{0}", launchGo: "Chat →", launchFilter: "Filter agents",
    launchNone: "No agent has been shared with you directly yet", launchNoneHint: "Ask the agent's owner to allow you to ask it. They do this in their Fleet's Settings\u00a0→\u00a0Hub.", launchNoneHintRooms: "Ask the agent's owner to allow you to ask it. They do this in their Fleet's Settings\u00a0→\u00a0Hub. You can also work with the agents in your rooms.", launchMyRooms: "View my rooms", launchRoomsWho: "Hub administrators choose who can create rooms. If you need one, ask yours.",
    launchNewRoom: "New room", launchNoMatch: "No agent matches.",
    chats: "Chats", newChat: "New chat", search: "Search chats", noChats: "No chats yet", noChatsHint: "Start one with New chat: it lists the agents someone allowed you to ask.",
    noMatch: "No chat matches.", waiting: "Waiting for an answer", represents: "Answers for {0}",
    pickTitle: "New chat", pickSearch: "Search agents or owners", pickHint: "Only the agents someone allowed you to ask are listed.",
    pickUntil: "Answers for {0} · you can ask until {1}", pickAsk: "Ask", pickOpen: "Open", pickNone: "No agent matches.", pickEmpty: "No agents you can ask yet",
    choose: "Pick a chat", chooseHint: "Or start one with New chat.",
    emptyRoom: "Ask {0} your first question", emptyRoomHint: "It answers for {0}. An answer can take a few minutes.",
    composer: "Ask {0}", composerHint: "You ask as yourself; {0} sees that it was you.", send: "Send", stop: "Stop",
    working: "{0} is working on it", elapsed: "Time since it started",
    tick_queued: "Sent", tick_processing: "At the owner's fleet", tick_delivered: "Answered",
    tick_failed: "Not answered", tick_cancelled: "Outcome unknown",
    deliveredNextTurn:"{0} will see this when it finishes its current work", finishedNoReply:"{0} finished without replying to this. You can ask again.",
    notAnswered: "Not answered: {0}", uncertain: "Outcome unknown: it may or may not have been answered.",
    reason_expired: "the question expired before an answer", reason_revoked: "your permission ended", reason_frozen: "the owner paused questions",
    reason_withdrawn: "the agent is no longer shared", reason_unknown: "no reason given",
    reason_reshare: "this agent is unavailable until its owner shares it again",
    closed: "This chat has closed: your permission ended, or the agent is no longer shared.",
    frozen: "The owner has paused questions to {0}. What is here stays readable.",
    tagCanAsk: "Can ask", tagFrozen: "Paused", tagClosed: "Closed",
    info: "Info", infoLabel: "About this chat", showInfo: "Show info", hideInfo: "Hide",
    answersFor: "Answers for {0}", yourAccess: "Your access", canDo: "May", canDoValue: "Ask, and read your own chat",
    until: "Until", daysLeft: "{0} days left", dayLeft: "1 day left", endsToday: "Ends today",
    whoSees: "Who sees this chat", you: "You", youSee: "Only you see this chat's history, while your permission lasts.",
    ownerSees: "Your questions show in {0}'s own fleet chat, marked with your Hub identity.",
    agentShares: "It shares one conversation with everyone allowed to ask it, so it may remember what others asked. Keep out what others mustn't know.",
    adminTitle: "Hub administrator", adminSees: "Can't see the content.",
    notHere: "Not here", notHereText: "{0}'s files and changes, its terminal (View) and its tool progress: only {1} sees them, in their own fleet.",
    oneToOne: "A chat has only you and this agent.",
    menu: "Menu", mine: "My agents", mineHint: "Who may ask them, until when", admin: "Administration", adminHint: "Connect fleets",
    back: "Chats",
  },
  "zh-TW": {
    incoming: "{0} 傳來新訊息",
    navSearch: "搜尋", notices: "通知", noticesTitle: "通知", noNotices: "沒有安全通知", noticesLead: "有新的 Fleet 連接到這個 Hub 時，會在這裡通知你。如果你不認得它，請撤銷。", settings: "設定", signedIn: "已登入", signOut: "登出",
    launchTitle: "今天想找哪位 Agent？", launchOwner: "擁有者：{0}", launchInRoom: "位於 #{0}", launchGo: "聊天 →", launchFilter: "篩選 Agent",
    launchNone: "還沒有人直接分享 Agent 給你", launchNoneHint: "請 Agent 的擁有者允許你提問，對方可以在自己 Fleet 的「設定 → Hub」中設定。", launchNoneHintRooms: "請 Agent 的擁有者允許你提問，對方可以在自己 Fleet 的「設定 → Hub」中設定。你也可以到你的房間與房間裡的 Agent 協作。", launchMyRooms: "查看我的房間", launchRoomsWho: "誰可以建立房間由 Hub 管理員決定。需要房間時，請洽你的 Hub 管理員。",
    launchNewRoom: "開新房間", launchNoMatch: "沒有符合的 Agent。",
    chats: "聊天", newChat: "新聊天", search: "搜尋聊天", noChats: "還沒有聊天", noChatsHint: "用「新聊天」開始：會列出有人允許你提問的 Agent。",
    noMatch: "沒有符合的聊天。", waiting: "等待回答", represents: "代表 {0} 回答",
    pickTitle: "新聊天", pickSearch: "搜尋 Agent 或擁有者", pickHint: "只列出有人允許你提問的 Agent。",
    pickUntil: "代表 {0} · 你可以問到 {1}", pickAsk: "提問", pickOpen: "開啟", pickNone: "沒有符合的 Agent。", pickEmpty: "還沒有可以提問的 Agent",
    choose: "選一個聊天", chooseHint: "或用「新聊天」開始一個。",
    emptyRoom: "問 {0} 第一個問題", emptyRoomHint: "它代表 {0} 回答；回答可能要幾分鐘。",
    composer: "問 {0}", composerHint: "你以自己的 Hub 身分提問，{0} 會看到是你問的。", send: "送出", stop: "停止",
    working: "{0} 正在處理", elapsed: "開始處理後經過的時間",
    tick_queued: "已送出", tick_processing: "已送達擁有者的 Fleet", tick_delivered: "已回答",
    tick_failed: "未回答", tick_cancelled: "結果未知",
    deliveredNextTurn:"{0} 忙完目前的工作就會看到這則", finishedNoReply:"{0} 處理完了，但沒有回覆這則。可以再問一次。",
    notAnswered: "未回答：{0}", uncertain: "結果未知：可能已回答，也可能沒有。",
    reason_expired: "問題在回答前就過期了", reason_revoked: "你的權限已結束", reason_frozen: "擁有者暫停了提問",
    reason_withdrawn: "這個 Agent 不再分享", reason_unknown: "沒有說明原因",
    reason_reshare: "這個 Agent 暫時無法回答，擁有者需要重新分享",
    closed: "這個聊天已關閉：你的權限已結束，或這個 Agent 不再分享。",
    frozen: "擁有者暫停了 {0} 的提問。這裡的內容仍然看得到。",
    tagCanAsk: "可提問", tagFrozen: "已暫停", tagClosed: "已關閉",
    info: "資訊", infoLabel: "這段聊天的資訊", showInfo: "顯示資訊", hideInfo: "關閉",
    answersFor: "代表 {0} 回答", yourAccess: "你的權限", canDo: "可以", canDoValue: "提問、看自己的紀錄",
    until: "期限", daysLeft: "還有 {0} 天", dayLeft: "還有 1 天", endsToday: "今天到期",
    whoSees: "誰看得到這段聊天", you: "你", youSee: "這個聊天室的紀錄只有你看得到，而且只在權限有效期間。",
    ownerSees: "你的問題會出現在 {0} 的 Fleet 聊天裡，標示你的 Hub 身分。",
    agentShares: "它和其他有權限的人共用同一段聊天，可能記得別人問過的事。別放不想讓別人知道的內容。",
    adminTitle: "Hub 管理員", adminSees: "看不到內容。",
    notHere: "這裡沒有", notHereText: "{0} 的檔案與變更、終端機畫面（檢視）、工具進度：只有 {1} 在自己的 Fleet 看得到。",
    oneToOne: "一個聊天室只有你和這個 Agent。",
    menu: "選單", mine: "我的 Agent", mineHint: "誰可以提問、到什麼時候", admin: "管理", adminHint: "連接 Fleet",
    back: "聊天",
  },
});
/** hubChat.* words. */
export const hc = (key, ...values) => t(`hubChat.${key}`, ...values);

/** The Hub chat's stylesheet, linked once (an older hub.css or app.css lacks these rules). */
export function linkHubChatCss(doc = typeof document !== "undefined" ? document : null) {
  try {
    if (!doc || !doc.head || doc.querySelector('link[data-hub-chat-css="1"]')) return;
    const link = doc.createElement("link");
    link.setAttribute("rel", "stylesheet"); link.setAttribute("href", assetUrl("/assets/hub-chat.css")); link.setAttribute("data-hub-chat-css", "1");
    doc.head.appendChild(link);
  } catch { /* the chat still works without it */ }
}
