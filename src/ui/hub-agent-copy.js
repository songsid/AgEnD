// Lazy, fixed local-owner copy for the representative-agent share (docs/design/hub-representative-agent.md).
// A member switcher may retain the old hub-strings module before Settings loads. Own these new words here.
import { register } from "/assets/app-i18n.js";
register("hub", {
  en: {
    agentLead: "Every agent is private unless you share it. A shared agent answers Hub questions in its own conversation, with its own folder and the tools its Settings allow. Actions that need approval still come to you.",
    classicRoomLead: "You can also share the agent of a ClassicBot room. Hub questions and answers stay on the Hub, and the room's chat stays in its Discord or Telegram room. It is one agent with one memory, though: it may use what it learned in the room when it answers on the Hub, and the other way round.",
    agentShared: "Shared: Hub questions go to this agent's own conversation.",
    republishRequired: "Shared under the older restricted mode. Hub questions are refused until you share this agent again.",
    shareLapsed: "Its backend or folder changed since you shared it, and a share does not carry over. Hub questions are refused until you share it again.",
    shareAgain: "Share again",
    classicRoomTag: "ClassicBot room",
    cannotShareAcp: "This agent can't be shared. It runs over ACP, and Hub questions can't reach it there. To share it, change its execution mode to Terminal (tmux).",
    cannotShareWindows: "This agent can't be shared. It runs in the Windows Runtime, and Hub questions can't reach it there.",
    sharedCannotAcp: "It runs over ACP, so Hub questions can't reach it and end without an answer. Change its execution mode to Terminal (tmux), or stop sharing it.",
    sharedCannotWindows: "It runs in the Windows Runtime, so Hub questions can't reach it and end without an answer. Stop sharing it.",
    agentNotShareable: "This agent can't be shared right now. Reload the page and try again.",
    agentDeliveryUnavailable: "Sharing isn't available on this fleet yet: Hub questions can't reach an agent here.",
  },
  "zh-TW": {
    agentLead: "每個 Agent 預設都不分享。分享後，Agent 會在自己的對話中回答 Hub 的提問，使用它自己的資料夾和設定允許的工具。需要核准的動作仍會交給你。",
    classicRoomLead: "也可以分享 ClassicBot 房間的 Agent。Hub 的提問與回答留在 Hub，房間的聊天留在它的 Discord 或 Telegram 房間。但它是同一個 Agent、同一份記憶：回答 Hub 的提問時，可能用到它在房間裡得知的內容，反過來也一樣。",
    agentShared: "已分享：Hub 的提問會送到這個 Agent 自己的對話。",
    republishRequired: "這是舊的受限模式分享。重新分享這個 Agent 之前，Hub 的提問都會被拒絕。",
    shareLapsed: "分享之後它的後端或資料夾換了，原本的分享不會延續。重新分享之前，Hub 的提問都會被拒絕。",
    shareAgain: "重新分享",
    classicRoomTag: "ClassicBot 房間",
    cannotShareAcp: "這個 Agent 無法分享。它以 ACP 執行，收不到 Hub 的問題。要分享的話，請把執行模式改成「終端機（tmux）」。",
    cannotShareWindows: "這個 Agent 無法分享。它在 Windows Runtime 執行，收不到 Hub 的問題。",
    sharedCannotAcp: "它以 ACP 執行，收不到 Hub 的問題，所以問題都會直接結束，沒有回答。請把執行模式改成「終端機（tmux）」，或停止分享。",
    sharedCannotWindows: "它在 Windows Runtime 執行，收不到 Hub 的問題，所以問題都會直接結束，沒有回答。請停止分享。",
    agentNotShareable: "目前無法分享這個 Agent。請重新整理頁面後再試一次。",
    agentDeliveryUnavailable: "這個 Fleet 還不能分享：Hub 的提問目前無法送到這裡的 Agent。",
  },
});
/** What a Share sends: the agent itself, no Hub tools (agent-mode.ts on the member). */
export const AGENT_CHOICE = Object.freeze({ dataViewId: "agent", tools: Object.freeze([]) });
