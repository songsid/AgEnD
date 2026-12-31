import { countNeeds, isRead, personalNotice, proposalNeed, updateNeedOf } from "/assets/needs-read.js";
import {HostAlertActions,hostAlertText,hostAlertName,hostAlertDescription} from './host-alerts.js';
import { dateTimeText, timeText } from "/assets/clock-text.js";
import { modelName, modelSwitchText } from "/assets/model-observation.js";
// #1408 step 4 = #1386 part (b): the "Needs you" panel (/ui/needs) — everything waiting on the person, from every
// world, in one list. Behind the session gate (/ui/js/), loaded the first time it is opened.
//
// The shared list is a renderer only (#1386 §4.2, the user's Discord-first rule): the list is the server's one derivation, the app
// store's `needs`, which arrives over the passive channels (SSE `needs`, the /ui/poll field). This panel reads
// nothing (#1374: no new GET, no timer that asks the server); its writes are a person's actions:
// - a prompt's own buttons, through the page's chat store (appStore.chatOwner — whichever chat import booted, a Retry's
//   included): one claim per prompt with Chat (POST /ui/prompt, first answer wins);
// - Acknowledge on a delivery (POST /ui/needs/ack), which clears it everywhere;
// - Open: that instance's chat.
// Something resolved anywhere (Discord, Telegram, the web) leaves the list by itself.
// alpha.2 (M-2300): an agent's Windows request waiting for a web-only fleet's owner is the app store's `proposals`, read
// by agent-proposals.js (owner only, on the stream's `agent_proposals` ping) — Approve / Reject POST its decision. Only
// on a tab opened before an upgrade (app.js never installed it) does this panel install it, once.
import { html, useEffect, useState } from "/assets/app-html.js";
import { t, register } from "/assets/app-i18n.js";
import { appStore, createStore, useStore } from "/assets/app-store.js";
import { useLease } from "/assets/app-ctx.js";
import { PanelHeader, setTitle } from "/assets/app-shell.js";
import { fleetPath, chatPath, settingsPath, sectionPath, SETTINGS_SECTIONS } from "/assets/app-route.js";
import { namesOf, namesStore } from "/assets/instance-nav.js";
import { Empty, Skeleton } from "/assets/ui-states.js";
import { Icon } from "/assets/ui-icons.js";
import { InstallAppSection } from "/assets/app-install.js";
import { toast } from "/assets/ui-toast.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { notifyStore, notifySupport, configDetail, reasonText, refreshNotify, setNotify } from "/assets/app-needs.js";
import { openSignIn, signInOffered } from "./backend-signin.js";
import { usageCreditsActions } from "./usage-credits-card.js";
import { PromptCard } from "./prompt-card.js";
import { promptRefusalText, showPromptResult } from "/assets/prompt-words.js";
import { decideProposal, installProposals } from "./agent-proposals.js";
import { GeneralLocation } from "./general-location.js";
import { runtimeUpdateText } from "./runtime-update-status.js";
import { ContactNeedsItem, ContactSuggestionsGroup, isRestrictedSuggestion } from "./contact-needs.js";
import { ContactVerifyNeed, isContactVerify } from "./contact-verify-need.js";
import { RequestContextNeed } from "./request-context-control.js";
import { HostDirectoryNotices, hostDirectoryNoticesOffered } from "./hub-host-security-notices.js";
// M-3770 1.4: AgEnD's own update in Needs you — only a failure or "can't update here" (design §3.1).
import { UpdateNeedsItem, updateAttention } from "/assets/update-card-ui.js";
import { cardDeps, updateStore } from "/assets/app-update.js";
import { everyShown } from "/assets/idle-work.js";

// A pre-upgrade tab retains app-i18n.js. Register these reasons when the updated panel is loaded, too.
register("hubRoomHistoryNeed", { en: { text: "Agents on this Fleet can now read earlier text messages in the Hub rooms they belong to. When they answer a question in a room, they read only that room. This is now on by default. To turn it off, go to Settings → Hub → Let agents read Hub room history." }, "zh-TW": { text: "這個 Fleet 的 Agent 現在可以讀取自己所在 Hub 房間較早的文字訊息。回答房間裡的提問時，只會讀那個房間。這項功能現在預設開啟。如果要關閉，請到「設定 → Hub → 允許 Agent 讀取 Hub 房間歷史」。" } });
// S-1552: with their caller, for a tab that cached an older app-needs.js.
register("subTopicNeeds", {
  en: { discardAsk: "Discard the changes in sub-topic {0}?", discardNote: "The folder {0} and its uncommitted changes will be deleted. This can't be undone.", discardYes: "Discard changes",
    recheckAsk: "Delete the folder of sub-topic {0} if no changes are left?", recheckNote: "AgEnD couldn't check what {0} holds, so it checks again first. If changes are left, the folder stays. If not, it's deleted, and this can't be undone.", recheckYes: "Delete if clean" },
  "zh-TW": { discardAsk: "要捨棄子主題 {0} 的變更嗎？", discardNote: "資料夾 {0} 和裡面尚未提交的變更都會刪除，無法復原。", discardYes: "捨棄變更",
    recheckAsk: "子主題 {0} 的資料夾沒有變更時，要刪除嗎？", recheckNote: "AgEnD 先前無法檢查 {0} 的內容，所以會先再檢查一次。如果還有變更，資料夾會保留。如果沒有，資料夾就會刪除，無法復原。", recheckYes: "沒有變更才刪除" },
});
register("app", {
  en: { needs_reason_hub_room_history: "Hub room history", needs_hub_address_settings: "Open Settings", needs_hub_address_keep_off: "Keep it off", needs_hub_address_got_it: "Got it", needs_reason_hub_address: "Hub address", needs_reason_hub_external_spike: "Hub external address", needs_hub_address_verify: "The external address {0} can be opened from outside without email verification. Turn it on so a new browser needs a code first.", needs_hub_address_public: "The Hub was opened from a public network address at {0}, where email verification doesn't apply. If you didn't expect this, check your router's port forwarding and your proxy.", needs_reason_hub_share_blocked: "Shared on the Hub, but can't take questions", needs_hub_share_blocked_acp: "It runs over ACP, so Hub questions can't reach it and end without an answer. Change its execution mode to Terminal (tmux), or stop sharing it.", needs_hub_share_blocked_windows: "It runs in the Windows Runtime, so Hub questions can't reach it and end without an answer. Stop sharing it.", needs_reason_unsent_text: "Unsent text is blocking this agent's messages", needs_unsent_text_step: "Its input box holds unsent text. AgEnD won't type over it, so messages have waited over 10 minutes. On the AgEnD computer, open the agent with agend attach, then send or clear the text. A restart would lose it.", needs_reason_hub_unanswered: "Hasn't answered the last {0} questions from Hub rooms, since {1}", needs_hub_unanswered_step: "Send it a message to see if it responds. This goes away the next time it answers or reacts in a Hub room.", needs_reason_deliveries_held: "Messages are not reaching this agent", needs_deliveries_held_step: "It looks idle, but AgEnD can't confirm it is ready, so its messages have waited over 10 minutes. If this doesn't clear, restart the agent.", needs_reason_hub_access: "Access requests", openHubAccess: "Open in Hub", needs_reason_connector_signin: "Waiting for an MCP sign-in", needs_reason_mcp_missing: "MCP servers missing after an AI account switch", needs_reason_host_health: "Host health", needs_reason_claude_session_refused: "Claude couldn’t send your message on this AI account. Start a fresh session or switch back to the account that started this one, then resend your message. If you switched accounts in Claude’s terminal, restart the agent before resending.", needs_reason_model_unavailable: "Choose an available Codex model", needs_reason_stale_auth: "Codex needs a restart", needs_stale_auth_detail: "Codex cannot refresh this agent’s current sign-in. Restart the agent; sign in again only if Codex asks.", needs_reason_hub_proposal: "Hub action proposed: review locally", needs_reason_hub_execution_hold: "Hub work held: review locally", needs_reason_hub_unavailable: "Hub not running", needs_reason_hub_member_unavailable: "Hub connection not ready", needs_reason_tmux_hold: "Held: an old tmux server or window", needs_reason_claude_safeguard_undo: "Flagged turn removed" },
  "zh-TW": { needs_reason_hub_room_history: "Hub 房間歷史", needs_hub_address_settings: "開啟設定", needs_hub_address_keep_off: "保持關閉", needs_hub_address_got_it: "知道了", needs_reason_hub_address: "Hub 位址", needs_reason_hub_external_spike: "Hub 外部位址", needs_hub_address_verify: "外部位址 {0} 目前從外部開啟時不需要電子郵件驗證。開啟後，新的瀏覽器必須先輸入驗證碼。", needs_hub_address_public: "有人從公開網路位址開啟了 Hub 的 {0}，這個位址不會要求電子郵件驗證。如果不是你預期的，請檢查路由器的連接埠轉發和反向代理設定。", needs_reason_hub_share_blocked: "已分享到 Hub，但收不到問題", needs_hub_share_blocked_acp: "它以 ACP 執行，收不到 Hub 的問題，所以問題都會直接結束，沒有回答。請把執行模式改成「終端機（tmux）」，或停止分享。", needs_hub_share_blocked_windows: "它在 Windows Runtime 執行，收不到 Hub 的問題，所以問題都會直接結束，沒有回答。請停止分享。", needs_reason_unsent_text: "輸入框裡沒送出的文字擋住了這個 Agent 的訊息", needs_unsent_text_step: "它的輸入框裡有還沒送出的文字，AgEnD 不會蓋掉它，所以訊息已經等了超過 10 分鐘。請在 AgEnD 電腦執行 agend attach 打開這個 Agent，再送出或清掉這段文字。重新啟動會讓這段文字消失。", needs_reason_hub_unanswered: "從 {1} 起，Hub 房間的最近 {0} 個問題都沒有回答", needs_hub_unanswered_step: "傳一則訊息給它，看看有沒有回應。它下次在 Hub 房間回答或用表情回應後，這則就會消失。", needs_reason_deliveries_held: "訊息送不到這個 Agent", needs_deliveries_held_step: "它看起來閒置，但 AgEnD 無法確認它可以接收，訊息已經等了超過 10 分鐘。如果一直沒有恢復，請重新啟動這個 Agent。", needs_reason_hub_access: "開通申請", openHubAccess: "在 Hub 開啟", needs_reason_connector_signin: "等待 MCP 登入", needs_reason_mcp_missing: "切換 AI 帳號後缺少 MCP 伺服器", needs_reason_host_health: "主機狀態", needs_reason_claude_session_refused: "Claude 無法使用目前的 AI 帳號傳送這則訊息。請開始新的對話，或切回原本開始這段對話的帳號，再重新傳送訊息。如果是在 Claude 終端機內切換帳號，請先重新啟動 Agent 再傳送。", needs_reason_model_unavailable: "請選擇可用的 Codex 模型", needs_reason_stale_auth: "Codex 需要重新啟動", needs_stale_auth_detail: "Codex 無法更新這個 Agent 執行中使用的登入。請重新啟動 Agent；只有 Codex 要求時才需要重新登入。", needs_reason_hub_proposal: "Hub 提議操作：請在本機檢視", needs_reason_hub_execution_hold: "Hub 工作已暫停：請在本機檢視", needs_reason_hub_unavailable: "Hub 未在執行", needs_reason_hub_member_unavailable: "Hub 連線未就緒", needs_reason_tmux_hold: "已暫停：舊的 tmux 伺服器或視窗", needs_reason_claude_safeguard_undo: "已移除被擋下的那一輪" },
});

register("needs", {
  en: {
    safeguardSwitch: "Switch model", safeguardBack: "Go back to before the flagged message",
    safeguardConfirm: "AgEnD will back up the conversation, remove the flagged message and everything after it, then restart the agent.",
    safeguardSaved: "Conversation backed up to {0}", safeguardDone: "Model changed. Delivery has resumed.",
    safeguardFailed: "Couldn't finish this. Open the agent's screen to see what happened, then try again.",
    safeguardNone: "No other models are available.",
    safeguardTrim: "Remove flagged turn", safeguardTrimBusy: "Removing…",
    safeguardTrimTitle: "Remove the flagged turn?", safeguardTrimConfirmBtn: "Remove and restart",
    safeguardTrimBody0: "AgEnD will stop the agent, save a backup copy of the conversation, remove the turn flagged at {1}, and restart it so the session continues on {0}. The agent won't remember what was in the removed turns. Work already done (changed files, sent messages, task cards) stays. You can undo this before the next message.",
    safeguardTrimBody1: "AgEnD will stop the agent, save a backup copy of the conversation, remove the turn flagged at {1} and 1 later turn, and restart it so the session continues on {0}. The agent won't remember what was in the removed turns. Work already done (changed files, sent messages, task cards) stays. You can undo this before the next message.",
    safeguardTrimBodyN: "AgEnD will stop the agent, save a backup copy of the conversation, remove the turn flagged at {1} and {2} later turns, and restart it so the session continues on {0}. The agent won't remember what was in the removed turns. Work already done (changed files, sent messages, task cards) stays. You can undo this before the next message.",
    safeguardTrimBodyNoTime0: "AgEnD will stop the agent, save a backup copy of the conversation, remove the flagged turn, and restart it so the session continues on {0}. The agent won't remember what was in the removed turns. Work already done (changed files, sent messages, task cards) stays. You can undo this before the next message.",
    safeguardTrimBodyNoTime1: "AgEnD will stop the agent, save a backup copy of the conversation, remove the flagged turn and 1 later turn, and restart it so the session continues on {0}. The agent won't remember what was in the removed turns. Work already done (changed files, sent messages, task cards) stays. You can undo this before the next message.",
    safeguardTrimBodyNoTimeN: "AgEnD will stop the agent, save a backup copy of the conversation, remove the flagged turn and {1} later turns, and restart it so the session continues on {0}. The agent won't remember what was in the removed turns. Work already done (changed files, sent messages, task cards) stays. You can undo this before the next message.",
    safeguardTrimResult: "Removed the flagged turn and restarted on {0}. A backup is kept on the AgEnD computer for 7 days.",
    safeguardTrimUndo: "Undo", safeguardTrimUndoBusy: "Restoring…", safeguardTrimDismiss: "Dismiss",
    safeguardTrimUndoTitle: "Restore the backed-up conversation?", safeguardTrimUndoConfirmBtn: "Restore and restart",
    safeguardTrimUndoBody: "AgEnD will stop the agent, save a backup copy of the current conversation, restore the earlier backup (including the flagged turn), and restart it. Safeguards may switch the model again.",
    safeguardTrimUndoResult: "Conversation restored and agent restarted.",
    safeguardTrim_transcript_changed: "The conversation changed while you were confirming, so nothing was modified. Try again to review the latest state.",
    safeguardTrim_undo_changed: "Can't undo automatically because new messages were added after the cut. The backup file is still saved on the AgEnD computer.",
    safeguardTrim_no_prior_turn: "The first turn of this session was flagged, so there is no earlier turn to go back to. Start a new session instead.",
    safeguardTrim_agent_busy: "This agent is still working or has unsent input, so nothing was changed. Wait until it is idle and try again.",
    safeguardTrim_compacted_after_flag: "This conversation was compacted after the flagged turn, so AgEnD can't go back before it. Nothing was changed.",
    safeguardTrim_missing_boundary: "AgEnD couldn't confirm exactly where that turn starts in the conversation file, so nothing was changed.",
    safeguardTrim_trim_restart_failed: "The flagged turn was removed and a backup kept, but the agent didn't restart. Start it from its screen.",
    safeguardTrim_undo_restart_failed: "The earlier conversation was restored, but the agent didn't restart. Start it from its screen.",
    otherEmpty: "No other items are waiting for you.", title: "Needs you", empty: "Nothing needs you right now", emptyHint: "When an agent waits for you, it shows here — and in your chat app's General.", emptyHintWeb: "When an agent waits for you, it shows here.",
    open: "Open chat", kiroOpen: "Open agent", kiroMigration: "Migration instructions", openCard: "Open the card", noAssignee: "Task board (nobody assigned)", hubGroup: "Hub", fleetSignIns: "AI accounts", signIn: "Connect account",
    signInDismiss: "Not using it", signInDismissing: "Saving…", signInDismissTitle: "Stop asking about {0}?", signInDismissConfirm: "Stop asking",
    signInDismissMessage: "{0} leaves Needs you and stays gone after a restart. You can still connect it later in Settings → AI accounts & keys.",
    deliveryGroup: "Could not confirm delivery of {0} messages", acknowledgeGroup: "Acknowledge all {0}",
    quotaAccountUnknownOne: "{0}: 1 agent out of quota · reset time unknown",
    quotaAccountUnknown: "{0}: {1} agents out of quota · reset time unknown",
    quotaAccountResetsOne: "{0}: 1 agent out of quota · resets {2}",
    quotaAccountResets: "{0}: {1} agents out of quota · resets {2}",
    quotaAccountPassedOne: "{0}: 1 agent out of quota · reset time passed",
    quotaAccountPassed: "{0}: {1} agents out of quota · reset time passed",
    quotaResumeFailed: "resume failed: {0}", quotaResumeFailedTag: "resume failed", quotaSep: ", ",
    quotaShowAgentsOne: "Show 1 paused agent", quotaShowAgents: "Show {0} paused agents",
    quotaGotIt: "Got it", quotaGotItBusy: "Saving…",
    checklist: "{0} of {1} checklist items ticked", acknowledge: "Acknowledge", acknowledging: "Acknowledging…", answering: "Answering…",
    hubClose: "Close this question", hubClosing: "Closing…", hubCloseTitle: "Close this question?", hubCloseConfirm: "Close question", hubCloseDetail: "Close this question to end it here.", hubCloseMessage: "The Hub tells the asker this question is closed, and closing is final. The asker can send a new question. An answer already sent stays visible, and work the agent has started carries on.", hubCloseDone: "The question is closed on the Hub.", hubCloseAnswered: "An answer already reached the Hub; it was kept.", hubCloseVerify: "Verify your admin account, then close this question again.", hubCloseForbidden: "Only an admin who manages this agent can close its question.", hubCloseUnsupported: "Update the Hub to close this question. It is still held.", hubCloseUnavailable: "The Hub didn't confirm the closure. Check its connection and close it again.",
    ownerQuestion: "Hub question waiting for your decision", ownerAllow: "Let {0} answer", ownerDecline: "Don’t answer", ownerDecided: "Decision saved.", ownerQuestionTest: "Test question from the Hub",
    hubRetry: "Try again", hubRetrying: "Trying again…", hubRetryDone: "Asked the Hub again.",
    hubRetryGone: "This item has already changed. The list will refresh.", hubRetryNot: "Ask the person to send the question again: the Hub refused this one, or the agent changed.",
    hubHoldDetail: "This question waits for the Hub's OK before it reaches the agent. Try again asks the Hub again.",
    hubPolicyAsk: "{0} Hub questions are waiting until you choose how this agent answers. It has asked you in its chat.",
    hubPolicyAskOne: "1 Hub question is waiting until you choose how this agent answers. It has asked you in its chat.",
    hubPolicyChoose: "{0} Hub questions are waiting. Pick how this agent answers on the Hub; the questions go to it as soon as you pick.",
    hubPolicyChooseOne: "1 Hub question is waiting. Pick how this agent answers on the Hub; the question goes to it as soon as you pick.",
    hubPolicyAdmin: "Only a verified Fleet administrator can save this.",
    hubPolicySaving: "Saving…", hubPolicySaved: "Saved. The waiting questions go to the agent now.",
    hubPolicyVerify: "Verify your administrator identity in Sign-in status, then choose again.", hubPolicyForbidden: "Only a Fleet administrator can save this.",
    ageNow: "just now", ageMin: "{0} min ago", ageHour: "{0} h ago", ageDay: "{0} d ago",
    notifySection: "This device", notifyTitle: "Notify me on this device", notifyOn: "Notifications are on for this browser while a tab is open.",
    notifyOff: "Get a desktop notification when something new needs you while this tab is in the background.",
    notifyDenied: "This browser blocked notifications for AgEnD. Allow them in the site settings to turn this on.",
    notifyMobile: "On a phone, rely on your chat app's notification: a new item is a new post in General.", notifyMobileWeb: "On a phone, open this page to see what needs you.",
    notifyInsecure: "Notifications need a secure address (localhost or the HTTPS public link), not a plain-HTTP LAN address.",
    notifyUnsupported: "This browser cannot show notifications.", turnOn: "Turn on", turnOff: "Turn off",
    typePrompt: "Fleet prompt", typeAwaiting: "Waiting for input", typeInstance: "Instance", typeDelivery: "Delivery", typeMissed: "Missed while offline",
    proposals: "Agent requests", proposalFrom: "Request from {0}", proposalHint: "Your approval runs it: AgEnD checks the request, the target computer and your sign-in again, then runs it once.",
    approve: "Approve", reject: "Reject", deciding: "Working…", expiresIn: "expires in {0} min", expiresSoon: "expires in under a minute",
    applying: "Being applied…", openAgent: "Open the new agent's chat", decided: "Decided here", failedReason: "Reason: {0}",
    f_runtime: "Runs on", f_machine: "Computer", f_thisPc: "The AgEnD computer (Windows)", f_topic_name: "Name", f_backend: "CLI", f_model: "Model", f_directory: "Folder",
    f_sandbox: "Access", f_description: "Description", f_display_name: "Display name", f_tags: "Tags", sb_read_only: "read-only", sb_workspace_write: "can write in its folder",
    createWindows: "Create a Windows agent", changeAgent: "Change {0}",
    r_applied: "Approved: the change is applied.", r_rejected: "Rejected: nothing was changed.", r_withdrawn: "Withdrawn by the agent: nothing was changed.",
    r_expired: "This request ran out before it was decided: nothing was changed.", r_fleet_stopped: "The fleet stopped before it was applied: nothing was changed.",
    r_request_no_longer_current: "The request is no longer current (the fleet or the Windows switch changed): nothing was changed.",
    r_settings_changed: "The settings changed since the request: nothing was changed.", r_apply_failed: "It could not be applied.",
    e_owner_required: "Only a fleet admin whose web sign-in is verified, or this fleet's owner on the AgEnD computer, can decide an agent's request.",
    e_confirmation_not_pending: "This request was already decided or ran out.", e_not_found: "This request is no longer here.",
  },
  "zh-TW": {
    safeguardSwitch: "切換模型", safeguardBack: "回到被標記的訊息之前",
    safeguardConfirm: "AgEnD 會先備份對話，移除被標記的訊息和之後的所有內容，再重新啟動 Agent。",
    safeguardSaved: "對話已備份到 {0}", safeguardDone: "已切換模型，訊息會繼續送出。",
    safeguardFailed: "沒有完成。請先打開這個 Agent 的畫面看看發生什麼，再試一次。",
    safeguardNone: "沒有其他可用的模型。",
    safeguardTrim: "移除被擋下的那一輪", safeguardTrimBusy: "移除中…",
    safeguardTrimTitle: "要移除被擋下的那一輪嗎？", safeguardTrimConfirmBtn: "移除並重新啟動",
    safeguardTrimBody0: "AgEnD 會先停止這個 Agent、保留對話備份，從對話中移除 {1} 被擋下的那一輪，再重新啟動，改回使用 {0}。Agent 不會記得被移除那幾輪的內容，已經完成的工作（改過的檔案、送出的訊息、任務卡）都會保留。在下一則訊息之前可以復原。",
    safeguardTrimBody1: "AgEnD 會先停止這個 Agent、保留對話備份，從對話中移除 {1} 被擋下的那一輪和之後的 1 輪，再重新啟動，改回使用 {0}。Agent 不會記得被移除那幾輪的內容，已經完成的工作（改過的檔案、送出的訊息、任務卡）都會保留。在下一則訊息之前可以復原。",
    safeguardTrimBodyN: "AgEnD 會先停止這個 Agent、保留對話備份，從對話中移除 {1} 被擋下的那一輪和之後的 {2} 輪，再重新啟動，改回使用 {0}。Agent 不會記得被移除那幾輪的內容，已經完成的工作（改過的檔案、送出的訊息、任務卡）都會保留。在下一則訊息之前可以復原。",
    safeguardTrimBodyNoTime0: "AgEnD 會先停止這個 Agent、保留對話備份，從對話中移除被擋下的那一輪，再重新啟動，改回使用 {0}。Agent 不會記得被移除那幾輪的內容，已經完成的工作（改過的檔案、送出的訊息、任務卡）都會保留。在下一則訊息之前可以復原。",
    safeguardTrimBodyNoTime1: "AgEnD 會先停止這個 Agent、保留對話備份，從對話中移除被擋下的那一輪和之後的 1 輪，再重新啟動，改回使用 {0}。Agent 不會記得被移除那幾輪的內容，已經完成的工作（改過的檔案、送出的訊息、任務卡）都會保留。在下一則訊息之前可以復原。",
    safeguardTrimBodyNoTimeN: "AgEnD 會先停止這個 Agent、保留對話備份，從對話中移除被擋下的那一輪和之後的 {1} 輪，再重新啟動，改回使用 {0}。Agent 不會記得被移除那幾輪的內容，已經完成的工作（改過的檔案、送出的訊息、任務卡）都會保留。在下一則訊息之前可以復原。",
    safeguardTrimResult: "已移除被擋下的那一輪，並以 {0} 重新啟動。備份會在 AgEnD 電腦上保留 7 天。",
    safeguardTrimUndo: "復原", safeguardTrimUndoBusy: "復原中…", safeguardTrimDismiss: "關閉",
    safeguardTrimUndoTitle: "還原備份的對話？", safeguardTrimUndoConfirmBtn: "還原並重新啟動",
    safeguardTrimUndoBody: "AgEnD 會先停止這個 Agent、備份目前的對話，再還原移除前的備份（包含被擋下的那一輪）並重新啟動。安全機制可能會再次切換模型。",
    safeguardTrimUndoResult: "已還原對話並重新啟動 Agent。",
    safeguardTrim_transcript_changed: "確認期間對話內容已經變動，因此沒有做任何修改。請再按一次以檢視最新狀態。",
    safeguardTrim_undo_changed: "移除後已有新的對話內容，無法自動復原。備份檔案仍保留在 AgEnD 電腦上。",
    safeguardTrim_no_prior_turn: "這段對話的第一輪就被擋下了，沒有更早的一輪可以退回。請改開新的對話。",
    safeguardTrim_agent_busy: "這個 Agent 還在處理中，或輸入框裡有尚未送出的內容，因此沒有做任何修改。請等它閒置後再試一次。",
    safeguardTrim_compacted_after_flag: "這段對話在被擋下的那一輪之後已經壓縮過，AgEnD 無法退回那之前，因此沒有做任何修改。",
    safeguardTrim_missing_boundary: "AgEnD 無法確認那一輪在對話檔案中的確切位置，因此沒有做任何修改。",
    safeguardTrim_trim_restart_failed: "被擋下的那一輪已移除，備份也已保留，但 Agent 沒有重新啟動。請到它的畫面手動啟動。",
    safeguardTrim_undo_restart_failed: "已還原之前的對話，但 Agent 沒有重新啟動。請到它的畫面手動啟動。",
    otherEmpty: "沒有其他待處理事項。", title: "等你處理", empty: "目前沒有需要你處理的事", emptyHint: "Agent 在等你時，會出現在這裡——也會出現在聊天 app 的 General。", emptyHintWeb: "Agent 在等你時，會出現在這裡。",
    open: "開啟聊天", kiroOpen: "開啟 Agent", kiroMigration: "遷移說明", openCard: "打開卡片", noAssignee: "任務看板（沒有負責人）", hubGroup: "Hub", fleetSignIns: "AI 帳號", signIn: "連接帳號",
    signInDismiss: "不使用", signInDismissing: "儲存中…", signInDismissTitle: "不再提醒 {0}？", signInDismissConfirm: "不再提醒",
    signInDismissMessage: "{0} 會從「等你處理」移除，重新啟動後也不會再出現。之後仍可在「設定 → AI 帳號與金鑰」連接。",
    deliveryGroup: "有 {0} 則訊息無法確認是否送達", acknowledgeGroup: "全部確認（{0} 則）",
    quotaAccountUnknownOne: "{0}：1 個 Agent 用量已達上限 · 恢復時間未知",
    quotaAccountUnknown: "{0}：{1} 個 Agent 用量已達上限 · 恢復時間未知",
    quotaAccountResetsOne: "{0}：1 個 Agent 用量已達上限 · 預計 {2} 恢復",
    quotaAccountResets: "{0}：{1} 個 Agent 用量已達上限 · 預計 {2} 恢復",
    quotaAccountPassedOne: "{0}：1 個 Agent 用量已達上限 · 已過預計恢復時間",
    quotaAccountPassed: "{0}：{1} 個 Agent 用量已達上限 · 已過預計恢復時間",
    quotaResumeFailed: "無法自動恢復：{0}", quotaResumeFailedTag: "無法自動恢復", quotaSep: "、",
    quotaShowAgentsOne: "顯示 1 個暫停中的 Agent", quotaShowAgents: "顯示 {0} 個暫停中的 Agent",
    quotaGotIt: "知道了", quotaGotItBusy: "儲存中…",
    checklist: "清單已勾 {0}/{1} 項", acknowledge: "確認", acknowledging: "確認中…", answering: "回覆中…",
    hubClose: "不處理這題", hubClosing: "結束中…", hubCloseTitle: "不處理這題？", hubCloseConfirm: "不處理這題", hubCloseDetail: "可以在這裡結束這題。", hubCloseMessage: "Hub 會告訴提問者這題已結束，結束後無法復原。提問者可以另問一題。已經送出的答案會保留，Agent 已經開始的工作會繼續進行。", hubCloseDone: "Hub 已確認結束這題。", hubCloseAnswered: "答案已經送達 Hub，原有答案會保留。", hubCloseVerify: "請先驗證管理員帳號，再結束這題。", hubCloseForbidden: "只有管理這個 Agent 的管理員可以結束這題。", hubCloseUnsupported: "請先更新 Hub，才能結束這題。目前仍保留暫停項目。", hubCloseUnavailable: "Hub 沒有確認結束，請檢查連線後再結束一次。",
    ownerQuestion: "Hub 提問正在等你決定", ownerAllow: "讓 {0} 回答", ownerDecline: "不要回答", ownerDecided: "已儲存決定。", ownerQuestionTest: "Hub 的測試提問",
    hubRetry: "再試一次", hubRetrying: "重試中…", hubRetryDone: "已重新詢問 Hub。",
    hubRetryGone: "這個項目已經有變化，清單會重新整理。", hubRetryNot: "請提問的人重新送出問題：Hub 已拒絕這一則，或 Agent 已變更。",
    hubHoldDetail: "這個問題要等 Hub 同意才會交給 Agent。按「再試一次」會重新詢問 Hub。",
    hubPolicyAsk: "Hub 上有 {0} 個問題在等你決定它可以回答到什麼程度。它已經在自己的聊天裡問你了。",
    hubPolicyAskOne: "Hub 上有 1 個問題在等你決定它可以回答到什麼程度。它已經在自己的聊天裡問你了。",
    hubPolicyChoose: "Hub 上有 {0} 個問題在等。請選它在 Hub 上可以回答到什麼程度，選了之後問題就會交給它。",
    hubPolicyChooseOne: "Hub 上有 1 個問題在等。請選它在 Hub 上可以回答到什麼程度，選了之後問題就會交給它。",
    hubPolicyAdmin: "只有已驗證的 Fleet 管理員可以儲存。",
    hubPolicySaving: "儲存中…", hubPolicySaved: "已儲存，等待中的問題會交給 Agent。",
    hubPolicyVerify: "請先在「登入狀態」驗證管理員身分，再選一次。", hubPolicyForbidden: "只有 Fleet 管理員可以儲存。",
    ageNow: "剛剛", ageMin: "{0} 分鐘前", ageHour: "{0} 小時前", ageDay: "{0} 天前",
    notifySection: "這台裝置", notifyTitle: "在這台裝置通知我", notifyOn: "這個瀏覽器的通知已開啟（需要開著分頁）。",
    notifyOff: "分頁在背景時，有新的事等你處理就跳出桌面通知。",
    notifyDenied: "這個瀏覽器封鎖了 AgEnD 的通知。請在網站設定中允許後再開啟。",
    notifyMobile: "在手機上請以聊天 app 的通知為主：每個新項目都會在 General 發一則新訊息。", notifyMobileWeb: "在手機上請打開這個頁面查看等你處理的事。",
    notifyInsecure: "通知需要安全的網址（localhost 或 HTTPS 公開連結），區網的一般 HTTP 網址不行。",
    notifyUnsupported: "這個瀏覽器無法顯示通知。", turnOn: "開啟", turnOff: "關閉",
    typePrompt: "Fleet 提示", typeAwaiting: "等待回應", typeInstance: "Agent", typeDelivery: "傳送", typeMissed: "離線時錯過",
    proposals: "Agent 的請求", proposalFrom: "{0} 的請求", proposalHint: "核准後才會執行：AgEnD 會再次檢查這個請求、目標電腦和你的登入，然後只執行一次。",
    approve: "核准", reject: "拒絕", deciding: "處理中…", expiresIn: "{0} 分鐘後過期", expiresSoon: "不到一分鐘後過期",
    applying: "正在套用…", openAgent: "開啟新 Agent 的聊天", decided: "已在這裡決定", failedReason: "原因：{0}",
    f_runtime: "執行於", f_machine: "電腦", f_thisPc: "AgEnD 電腦（Windows）", f_topic_name: "名稱", f_backend: "CLI", f_model: "模型", f_directory: "資料夾",
    f_sandbox: "存取權限", f_description: "說明", f_display_name: "顯示名稱", f_tags: "標籤", sb_read_only: "唯讀", sb_workspace_write: "可寫入它的資料夾",
    createWindows: "建立 Windows Agent", changeAgent: "修改 {0}",
    r_applied: "已核准：變更已套用。", r_rejected: "已拒絕：沒有任何變更。", r_withdrawn: "Agent 已撤回：沒有任何變更。",
    r_expired: "這個請求在決定前就過期了：沒有任何變更。", r_fleet_stopped: "套用前 Fleet 已停止：沒有任何變更。",
    r_request_no_longer_current: "這個請求已不再有效（Fleet 或 Windows 開關已改變）：沒有任何變更。",
    r_settings_changed: "提出請求後設定已變更：沒有任何變更。", r_apply_failed: "無法套用。",
    e_owner_required: "只有網頁登入已驗證的 Fleet 管理員，或在 AgEnD 電腦上的 Fleet 擁有者，才能決定 Agent 的請求。",
    e_confirmation_not_pending: "這個請求已經被決定或已過期。", e_not_found: "這個請求已不在這裡。",
  },
});
const tn = (k, ...v) => t(`needs.${k}`, ...v);
/** Stale shells keep the old app-i18n.js; a missing key would otherwise show as app.needs_reason_*. */
function itemReason(item) {
  if (item.deliveryCount) return tn("deliveryGroup", item.deliveryCount);
  if (item.runtimeUpdate) return runtimeUpdateText("attention");
  // Filled in here: an older shell's reasonText finds this panel's words for it, but gives them no number and no time (S-699).
  if (item.hubUnanswered) return t("app.needs_reason_hub_unanswered", item.hubUnanswered.count > 99 ? "99+" : item.hubUnanswered.count, dateTimeText(new Date(item.since), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }));
  const text = reasonText(item);
  if (item.reason === "claude_session_refused" && text === "app.needs_reason_claude_session_refused") return item.detail;
  if (typeof text === "string" && text.startsWith("app.needs_reason_") && (item.type === "missed" || item.reason === "missed_offline")) {
    return tn("typeMissed");
  }
  return text;
}

/**
 * The page's claims on what Needs you writes, kept for the life of the page — not of a panel or a render (#1463
 * review): a second click in the same turn, the panel left and opened again, or a list that has not caught up yet all
 * see the same claim.
 * - `acks[id]`: "busy" while its POST is out, "done" once the server took it, until the server's next list drops the
 *   item (then forgotten); a failure gives it back. M-3632: a held Hub item's Try again is claimed per hold, under
 *   hubRetryKey(item) (its id and since): the same question held again is a new hold with its own button.
 * - `prompts[nonce]`: the same, for a prompt answered while the page has no chat store yet (before Chat boots). When
 *   it arrives, each such claim is handed to it (holdPrompt) — one claim, never two — and its outcome settles there.
 */
export const claims = createStore({ acks: {}, prompts: {} });
const promptConfirmations = new Map();
/** M-3632: one held Hub question's hold, as Try again claims it (a re-hold of the same question has a newer `since`). */
export const hubRetryKey = (item) => `${item.id}@${item.since}`;
/** M-4274: "Not using it" on one installer-selected CLI's item: its claim lives while the item is listed. */
const dismissKeyOf = (item) => `signin-dismiss:${item.id}`;
const chatOwner = () => appStore.get().chatOwner || null;
let handedTo = null;
appStore.subscribe((st) => {
  // The chat store arrived (or was replaced by a Retry's): the claims taken without it become its own.
  if (st.chatOwner && st.chatOwner !== handedTo) {
    handedTo = st.chatOwner;
    const items = Array.isArray(st.needs) ? st.needs : [];
    for (const nonce of Object.keys(claims.get().prompts)) {
      const claim = claims.get().prompts[nonce];
      const item = items.find(i => i.nonce === nonce);
      if (claim === "confirming" && !item) continue;
      handedTo.holdPrompt(item || { nonce, instance: "" },
        claim === "confirming", claim === "handoff" || claim === "handoff-done" ? "handoff" : undefined);
    }
  }
  const items = Array.isArray(st.needs) ? st.needs : [];
  const listed = new Set([...items.map((i) => i.id), ...items.filter((i) => i.hubRetry).map(hubRetryKey), ...items.filter((i) => i.signInChecklist).map(dismissKeyOf)]), nonces = new Set(items.map((i) => i.nonce).filter(Boolean));
  for (const nonce of promptConfirmations.keys()) {
    if (nonces.has(nonce)) continue;
    promptConfirmations.delete(nonce);
    if (st.chatOwner?.state.prompts[nonce]?.confirming) st.chatOwner.releasePrompt(nonce);
  }
  const c = claims.get();
  const acks = Object.fromEntries(Object.entries(c.acks).filter(([id, v]) => v === "busy" || listed.has(id)));
  const prompts = Object.fromEntries(Object.entries(c.prompts).filter(([n, v]) => v === "busy" || v === "handoff" || nonces.has(n)));
  if (Object.keys(acks).length !== Object.keys(c.acks).length || Object.keys(prompts).length !== Object.keys(c.prompts).length) claims.set({ acks, prompts });
});
const setClaim = (kind, key, value) => claims.set((c) => {
  const next = { ...c[kind] };
  if (value) next[key] = value; else delete next[key];
  return { ...c, [kind]: next };
});

const ICON = { prompt: "chat", awaiting_input: "clock", instance: "alert", delivery: "send", task: "tasks", missed: "clock" };
const BAD = new Set(["crashed", "delivery_failed", "hang", "exited"]);

/**
 * An item's line. A task board card's is said here, in the page's language (#2246 step 3): its number and title, then
 * its question or what it lacks; anything else is the server's own words.
 */
function detailOf(item) {
  if (item.reason === "claude_session_refused") return ""; // The title already carries the remedy.
  if (item.reason === "hub_unanswered") return t("app.needs_hub_unanswered_step");
  if (item.reason === "stale_auth") return t("app.needs_stale_auth_detail");
  if (item.modelSwitch) return modelSwitchText(item.modelSwitch);
  if (item.reason === "claude_safeguard_undo" && item.safeguardTrimUndo) return tn("safeguardTrimResult", modelName(item.safeguardTrimUndo.originalModel));
  // M-5468: said here too. A tab open since before the upgrade can have the older app-needs.js in memory, and that one doesn't know this item.
  if (item.hubAddress) return t(item.hubAddress.kind === "public" ? "app.needs_hub_address_public" : "app.needs_hub_address_verify", String(item.hubAddress.origin).replace(/^https:\/\//, ""));   // M-5838
  if (item.hubRoomHistory) return t("hubRoomHistoryNeed.text");   // S-1554: here too, for a tab whose app-needs.js is older
  if (item.hubShareBlocked) return t(`app.needs_hub_share_blocked_${item.hubShareBlocked === "windows" ? "windows" : "acp"}`);
  if (item.reason === "unsent_text") return t("app.needs_unsent_text_step");   // M-5539: here too, for a tab whose app-needs.js is older
  const c = item.type === "task" ? item.card : null;
  if (!c || !c.title) return configDetail(item);
  // M-4164: one fact for the person deciding, while items are unticked; an older fleet's gap (no total) shows nothing.
  const checklist = c.gap && c.gap.unchecked && typeof c.gap.total === "number" ? tn("checklist", c.gap.total - c.gap.unchecked, c.gap.total) : "";
  const tail = c.question || checklist;
  return `${c.code} ${c.title}${tail ? ` — ${tail}` : ""}`;
}

/** "3 min", "2 h": the age shown beside an item (refreshed by a display timer, never by a read). */
export function age(since, nowMs) {
  const minutes = Math.max(0, Math.floor((nowMs - since) / 60_000));
  if (minutes < 1) return tn("ageNow");
  if (minutes < 60) return tn("ageMin", minutes);
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? tn("ageHour", hours) : tn("ageDay", Math.floor(hours / 24));
}

/** The store's list, grouped by instance, in its order (instances by their oldest item; items oldest first). */
export function groupNeeds(items) {
  const groups = new Map();
  for (const item of items) {
    // Configuration issues belong to Settings, not the unassigned task/sign-in group. M-4148: so a Hub item that names no
    // agent (a held Hub side: server or this Fleet's connection) is its own "Hub" group, never the task board's.
    // M-4863 (#5607): account-level backend items ("AI accounts") stay separate from unassigned task cards too.
    const key = JSON.stringify([item.instance, !item.instance && item.type === "config", item.type === "host", !item.instance && item.type === "hub", !item.instance && item.type === "backend"]);
    const group = groups.get(key);
    if (group) group.items.push(item);
    else groups.set(key, { instance: item.instance, items: [item] });
  }
  return [...groups.values()];
}

/**
 * alpha.2 (M-2300): what this page decided, kept for the life of the page — the request's id → "busy" while its POST is
 * out, then the server's answer ({ view, agent, message }): it stays shown after the list drops the request.
 */
export const decisions = createStore({});

register("needsRead", {
  en: { show: "Show read", hide: "Hide read", mark: "Mark as read", undo: "Mark as unread", read: "Read", unread: "{0} unread",
    hint: "Only you see this as read. It still needs your attention.", failed: "Couldn’t save your read status. Try again." },
  "zh-TW": { show: "顯示已讀", hide: "隱藏已讀", mark: "標為已讀", undo: "標為未讀", read: "已讀", unread: "{0} 件未讀",
    hint: "只有你會看到已讀狀態。這項要求仍在等你處理。", failed: "無法儲存已讀狀態，請再試一次。" },
});

function PersonalRead({ item }) {
  const { needsReads, saveNeedsRead, savingNeedsRead } = useStore(appStore, s => ({ needsReads: s.needsReads, saveNeedsRead: s.saveNeedsRead, savingNeedsRead: s.savingNeedsRead }));
  if (!saveNeedsRead) return null;
  const read = isRead(item, needsReads);
  const hide = personalNotice(item);
  const save = async () => {
    try { await saveNeedsRead(item, !read); }
    catch { toast(t("needsRead.failed"), false); }
  };
  return html`<div class="n-personal n-actions">
    <button type="button" class="btn btn-sm btn-ghost" disabled=${savingNeedsRead} title=${hide ? undefined : t("needsRead.hint")} onClick=${save}>
      ${read ? t("needsRead.undo") : hide ? tn("quotaGotIt") : t("needsRead.mark")}</button>
    ${read ? html`<span class="muted">${t("needsRead.read")}</span>` : null}
    ${read && !hide ? html`<span class="muted">${t("needsRead.hint")}</span>` : null}
  </div>`;
}

export function NeedsPanel({ navKey }) {
  const lease = useLease(navKey);
  const app = useStore(appStore);
  const { ready, needsLoaded, needs, chatOwner: owner, instances, connections, proposals, needsReads } = app;
  const [showRead, setShowRead] = useState(false);
  // A tab opened before an upgrade has this panel but not the app.js that installs the list (it never set `proposals`):
  // install it here then. On a current page app.js already did, and this panel reads nothing itself (#1374).
  useEffect(() => { if (appStore.get().proposals === undefined) installProposals(); }, []);
  const asks = Array.isArray(proposals) ? proposals : [];
  const done = useStore(decisions);
  const decidedHere = Object.entries(done).filter(([id, d]) => d && d !== "busy" && !asks.some((p) => p.id === id));
  // #1854: a fleet with no chat connection (web only, or not known yet) has no General to point at.
  const chatApp = connections > 0;
  const names = useStore(namesStore);
  // #1630/#1722: a group is headed by the instance's leading name (the "Names" preference), as the sidebar shows it.
  const nameFor = (instance) => { const it = (instances || []).find((i) => i && i.name === instance); return it ? namesOf(it, names.primary).primary : instance; };
  const all = Array.isArray(needs) ? needs : [];
  const hidden = item => personalNotice(item) && isRead(item, needsReads);
  const items = showRead ? all : all.filter(item => !hidden(item));
  const [, tick] = useState(0);
  useEffect(() => { setTitle(tn("title")); }, [navKey]);
  // Ages move on: a redraw every 30 s while the panel is open (display only — nothing is read).
  useEffect(() => everyShown(() => tick((n) => n + 1), 30_000, lease), [lease]);
  // The chat store owns a prompt's busy/answered state; redraw when it changes (and when it arrives).
  useEffect(() => { if (owner) return owner.subscribe(() => tick((n) => n + 1)); return undefined; }, [owner, lease]);
  const updates = items.filter(item => item.runtimeUpdate);
  // M-3381: the rooms' restricted-mode suggestions are one group (below the rest), counted once.
  const suggestions = items.filter(isRestrictedSuggestion);
  // M-3710: "N contact requests need a verified browser" — on top, under no agent's heading.
  const verify = items.find(isContactVerify);
  const groups = groupNeeds(items.filter(item => !item.runtimeUpdate && !isRestrictedSuggestion(item) && !isContactVerify(item)));
  // M-3710: the verify line counts as the requests it stands for (as the badge and tab title do).
  // #4487 review P2: AgEnD's own update item — rendered, counted and weighed for the empty state from the one answer.
  const updateInfo = useStore(updateStore).info, kind = updateAttention(updateInfo);
  const updateRow = kind && updateNeedOf(updateInfo, kind);
  const updateNeed = updateRow && (showRead || !hidden(updateRow));
  const hasHidden = all.some(hidden) || (updateRow && hidden(updateRow));
  const shownCount = countNeeds(app);
  if (updates.length) groups.push({ instance: "", items: updates });
  const nowMs = Date.now();
  return html`<div data-effect-panel="needs" class="panel p-needs">
    <${PanelHeader} title=${tn("title")} sub=${shownCount ? t("app.needsCount", shownCount) : null} />
    <div data-trust="panel-content" class="panel-body"><div class="col">
      ${shownCount && needsReads ? html`<div class="n-actions n-read-summary">
        <span class="muted">${t("needsRead.unread", countNeeds(app, needsReads))}</span>
        ${hasHidden ? html`<button type="button" class="btn btn-sm" aria-expanded=${showRead} onClick=${() => setShowRead(!showRead)}>${t(showRead ? "needsRead.hide" : "needsRead.show")}</button>` : null}
      </div>` : null}
      ${asks.length || decidedHere.length ? html`<section class="n-group n-proposals" aria-label=${tn("proposals")}>
        <h2 class="n-group-head">${tn("proposals")}</h2>
        ${asks.map((p) => html`<${ProposalItem} key=${p.id} proposal=${p} nowMs=${nowMs} />`)}
        ${decidedHere.map(([id, d]) => html`<${ProposalResult} key=${id} result=${d} />`)}
      </section>` : null}
      ${verify ? html`<${ContactVerifyNeed} item=${verify} footer=${html`<${PersonalRead} item=${verify} />`} />` : null}
      ${updateNeed ? html`<div class="n-update-wrap"><${UpdateNeedsItem} info=${updateInfo} deps=${cardDeps} settingsHref=${`${settingsPath(SETTINGS_SECTIONS.includes("updates") ? "updates" : "advanced")}#settings-update`} /><${PersonalRead} item=${updateRow} /></div>` : null}
      ${(!ready || needsLoaded === false) && !items.length && !asks.length && !updateNeed ? html`<${Skeleton} variant="rows" lines=${3} />`
        : !items.length && !asks.length && !decidedHere.length ? updateNeed || hasHidden ? null : hostDirectoryNoticesOffered() ? html`<p class="muted">${tn("otherEmpty")}</p>` : html`<${Empty} icon="check" title=${tn("empty")} hint=${tn(chatApp ? "emptyHint" : "emptyHintWeb")} />`
        : groups.map((g) => html`<section key=${JSON.stringify([g.instance, g.items[0]?.type === "config", g.items[0]?.type === "host", !!g.items[0]?.runtimeUpdate, !g.instance && g.items[0]?.type === "hub", !g.instance && g.items[0]?.type === "backend"])} class="n-group" aria-label=${g.items[0]?.runtimeUpdate ? runtimeUpdateText("attention") : g.instance ? nameFor(g.instance) : g.items[0]?.type === "backend" ? tn("fleetSignIns") : g.items[0]?.type === "hub" ? tn("hubGroup") : ""}>
          <h2 class="n-group-head">${g.items[0]?.runtimeUpdate ? runtimeUpdateText("attention") : g.instance ? html`<a href=${chatPath(g.instance)} title=${g.instance}>${nameFor(g.instance)}</a>` : g.items[0]?.id==='host:monitoring-suggestion'?hostAlertText('monitoring'):g.items[0]?.type==='host'?hostAlertText('title'):g.items[0]?.type === "config" ? t("app.settings") : g.items[0]?.type === "hub" ? tn("hubGroup") : tn(g.items.some(i => i.type === "backend") ? "fleetSignIns" : "noAssignee")}</h2>
          ${g.items.map((item) => item.id === 'host:monitoring-suggestion'
            ? html`<article key=${item.id} class="n-item"><span class="n-icon"><${Icon} name="alert" size=${18} /></span><div class="n-body"><a class="n-detail" href=${sectionPath('notifications')+'#host-monitoring'}>${hostAlertText('suggest')}</a><${PersonalRead} item=${item} /></div></article>`
            : item.reason === "request_context_cutover" ? html`<${RequestContextNeed} key=${item.id} item=${item} footer=${html`<${PersonalRead} item=${item} />`} />` : item.type === "contact"
            // M-3339: a contact request or the restricted-mode suggestion — its own card (contact-needs.js; references only).
            ? html`<${ContactNeedsItem} key=${item.id} item=${item} footer=${html`<${PersonalRead} item=${item} />`} />`
            : html`<${NeedsItem} key=${item.id} item=${item} nowMs=${nowMs} owner=${owner} agentName=${nameFor(item.instance)} nameFor=${nameFor} />`)}
        </section>`).concat(suggestions.length ? [html`<${ContactSuggestionsGroup} footerOf=${(item) => html`<${PersonalRead} item=${item} />`} key="contact-suggestions" items=${suggestions} />`] : [])}
      <${HostDirectoryNotices} />
      <${NotifyToggle} />
    </div></div>
  </div>`;
}

function promptActions(item) {
  const prompt = item?.prompt ?? item;
  return prompt?.view?.kind === "usage-credits" ? usageCreditsActions(prompt.view, prompt.actions) : prompt?.actions;
}

function quotaResetText(resetsAt, nowMs) {
  const d = new Date(resetsAt), n = new Date(nowMs);
  if (!Number.isFinite(d.getTime())) return "";
  const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  return sameDay
    ? timeText(d, { hour: "2-digit", minute: "2-digit" })
    : dateTimeText(d, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function quotaGroupTitle(g, nowMs) {
  const count = Array.isArray(g.agents) ? g.agents.length : 0;
  const resetPassed = g.resetPassed || (g.resetsAt != null && nowMs >= g.resetsAt);
  if (resetPassed) return tn(count === 1 ? "quotaAccountPassedOne" : "quotaAccountPassed", g.accountLabel, count);
  if (g.resetsAt != null) return tn(count === 1 ? "quotaAccountResetsOne" : "quotaAccountResets", g.accountLabel, count, quotaResetText(g.resetsAt, nowMs));
  return tn(count === 1 ? "quotaAccountUnknownOne" : "quotaAccountUnknown", g.accountLabel, count);
}

function safeguardTrimErrorText(code) {
  if (typeof code === "string") {
    const key = `safeguardTrim_${code}`;
    const s = tn(key);
    if (s !== `needs.${key}`) return s;
  }
  return tn("safeguardFailed");
}

async function runSafeguardTrimUndo(itemId, setBusy) {
  const yes = await confirmDialog({
    title: tn("safeguardTrimUndoTitle"),
    message: tn("safeguardTrimUndoBody"),
    confirmLabel: tn("safeguardTrimUndoConfirmBtn"),
    danger: true,
  });
  if (!yes) return;
  setBusy?.(true);
  try {
    const res = await fetch("/ui/needs/claude-safeguard", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: itemId, action: "undo-trim", confirmed: true }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      toast(safeguardTrimErrorText(data.code), false, { detail: true });
      return;
    }
    toast(tn("safeguardTrimUndoResult"), true);
  } catch {
    toast(tn("safeguardFailed"), false);
  } finally {
    setBusy?.(false);
  }
}

function SafeguardTrimUndoAction({ item }) {
  const admin = useStore(appStore, s => !!s.saveNeedsRead);
  const [busy, setBusy] = useState(false);
  if (!admin || item.reason !== "claude_safeguard_undo") return null;
  return html`<button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => runSafeguardTrimUndo(item.id, setBusy)}>${busy ? tn("safeguardTrimUndoBusy") : tn("safeguardTrimUndo")}</button>`;
}

function SafeguardTrimActions({ item }) {
  const admin = useStore(appStore, s => !!s.saveNeedsRead);
  const [phase, setPhase] = useState("idle");
  if (!admin || !item.canTrimSafeguard) return null;
  async function handleTrim() {
    if (phase !== "idle") return;
    setPhase("inspecting");
    try {
      const inspectRes = await fetch("/ui/needs/claude-safeguard", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, action: "inspect-trim" }),
      });
      const plan = await inspectRes.json().catch(() => ({}));
      if (!inspectRes.ok || !plan.ok || !plan.planId) {
        toast(safeguardTrimErrorText(plan.code), false, { detail: true });
        return;
      }
      const modelLabel = modelName(plan.originalModel || item.modelSwitch?.original || "");
      const when = Number.isFinite(plan.flaggedAt)
        ? dateTimeText(new Date(plan.flaggedAt), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
        : "";
      const later = Math.max(0, Number(plan.laterTurns) || 0);
      const message = when
        ? (later === 0 ? tn("safeguardTrimBody0", modelLabel, when) : later === 1 ? tn("safeguardTrimBody1", modelLabel, when) : tn("safeguardTrimBodyN", modelLabel, when, later))
        : (later === 0 ? tn("safeguardTrimBodyNoTime0", modelLabel) : later === 1 ? tn("safeguardTrimBodyNoTime1", modelLabel) : tn("safeguardTrimBodyNoTimeN", modelLabel, later));
      const yes = await confirmDialog({
        title: tn("safeguardTrimTitle"),
        message,
        confirmLabel: tn("safeguardTrimConfirmBtn"),
        danger: true,
      });
      if (!yes) return;
      setPhase("removing");
      const applyRes = await fetch("/ui/needs/claude-safeguard", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, action: "trim", planId: plan.planId, confirmed: true }),
      });
      const out = await applyRes.json().catch(() => ({}));
      if (!applyRes.ok || !out.ok) {
        toast(safeguardTrimErrorText(out.code), false, { detail: true });
        return;
      }
      const resultModel = modelName(out.originalModel || plan.originalModel || "");
      const undoItemId = out.undoId && out.instance ? `trim-undo:${out.instance}:${out.undoId}` : "";
      toast(tn("safeguardTrimResult", resultModel), true, {
        detail: true,
        duration: 20000,
        ...(undoItemId ? { action: { label: tn("safeguardTrimUndo"), onClick: () => runSafeguardTrimUndo(undoItemId) } } : {}),
      });
    } catch {
      toast(tn("safeguardFailed"), false);
    } finally {
      setPhase("idle");
    }
  }
  return html`<button type="button" class="btn btn-sm btn-primary" disabled=${phase !== "idle"} onClick=${handleTrim}>${phase === "removing" ? tn("safeguardTrimBusy") : tn("safeguardTrim")}</button>`;
}

function SafeguardActions({ id }) {
  const admin = useStore(appStore, s => !!s.saveNeedsRead);
  const [models, setModels] = useState(null);
  const [busy, setBusy] = useState(false);
  if (!admin) return null;
  async function act(action, model) {
    if (busy) return;
    setBusy(true);
    try {
      if (action === "rewind" && !await confirmDialog({ title: tn("safeguardBack"), message: tn("safeguardConfirm"),
        confirmLabel: tn("safeguardBack"), danger: true })) return;
      const res = await fetch("/ui/needs/claude-safeguard", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, action, model, confirmed: action === "rewind" }) });
      if (!res.ok) throw Error();
      const data = await res.json();
      if (action === "models") setModels(data.models);
      else toast(data.backup ? tn("safeguardSaved", data.backup) : tn("safeguardDone"), true);
    } catch { toast(tn("safeguardFailed"), false); }
    finally { setBusy(false); }
  }
  return html`<div class="n-actions">
    ${models ? models.length ? models.map(m => html`<button key=${m.id} class="btn btn-sm" type="button"
      disabled=${busy} onClick=${() => act("switch", m.id)}>${m.label || m.id}</button>`) :
      html`<span role="status">${tn("safeguardNone")}</span>` :
      html`<button type="button" class="btn btn-sm btn-primary" disabled=${busy} onClick=${() => act("models")}>${tn("safeguardSwitch")}</button>`}
    <button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => act("rewind")}>${tn("safeguardBack")}</button>
  </div>`;
}

function NeedsItem({ item, nowMs, owner, agentName, nameFor }) {
  const c = useStore(claims);
  const policyRecourse = item.reason === "codex_policy_recourse";
  const policyHanded = policyRecourse && item.policyHandoff?.total > 0 && item.policyHandoff.done === item.policyHandoff.total;
  // A prompt: the page's chat store holds the one claim (Chat and Needs you, any panel, any render).
  const p = item.type === "prompt" && item.nonce && owner ? owner.state.prompts[item.nonce] : null;
  const fallback = item.nonce ? c.prompts[item.nonce] : undefined;
  const promptBusy = p ? p.busy || p.resolved : !!fallback;
  const handingOff = policyRecourse && promptBusy &&
    (p ? p.answerAction === "handoff" : fallback === "handoff" || fallback === "handoff-done");
  // M-3757: Claude's usage-credits prompt, compact: a one-line title, its options named by what they do, its own words folded.
  const ucView = item.type === "prompt" && item.view && item.view.kind === "usage-credits" ? item.view : null;
  const sharedPrompt = item.prompt ?? (ucView ? { view: ucView, text: item.detail, actions: item.actions } : null);
  const shownActions = promptActions(item);
  const answer = async (action, text) => {
    const store = chatOwner();
    if (store) { store.answerByNonce(item, action, text); return; }
    // Only before Chat has booted: the page's own claim on this nonce, taken now (synchronously), kept until the
    // server's list drops the prompt (or the answer fails).
    if (claims.get().prompts[item.nonce]) return;
    const selected = shownActions?.find(a => a.id === action);
    if (!selected) return;
    const confirmation = selected.confirmation;
    setClaim("prompts", item.nonce, confirmation ? "confirming" : "busy");
    if (confirmation) {
      const token = Symbol();
      promptConfirmations.set(item.nonce, token);
      const yes = await confirmDialog({ ...confirmation, danger: true });
      if (promptConfirmations.get(item.nonce) !== token) return;
      promptConfirmations.delete(item.nonce);
      if (claims.get().prompts[item.nonce] !== "confirming") return;
      const currentItem = appStore.get().needs.find(row => row.type === "prompt" && row.nonce === item.nonce && row.instance === item.instance);
      const currentAction = promptActions(currentItem)?.find(a => a.id === action);
      const owner = chatOwner();
      const adopted = owner?.state.prompts[item.nonce];
      if (!yes || JSON.stringify(currentAction) !== JSON.stringify(selected) ||
          (owner && (!adopted?.confirming || adopted.resolved || adopted.instance !== item.instance ||
            JSON.stringify(promptActions(adopted)?.find(a => a.id === action)) !== JSON.stringify(selected)))) {
        setClaim("prompts", item.nonce, null);
        if (adopted?.confirming) owner.releasePrompt(item.nonce);
        return;
      }
      owner?.holdPrompt(currentItem, false, action);
    }
    setClaim("prompts", item.nonce, action === "handoff" ? "handoff" : "busy");
    const answered = text === undefined ? showPromptResult.press?.(item.nonce) : null;   // M-5888: the result says what was chosen, if this press won
    let r = null;
    try {
      const res = await fetch("/ui/prompt", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ instance: item.instance, nonce: item.nonce, action, ...(text !== undefined ? { text } : {}) }) });
      r = await res.json().catch(() => ({}));
    } catch (err) { r = { error: err && err.message ? err.message : t("app.failed") }; }
    // The chat store may have arrived meanwhile and taken this claim over: its outcome is settled there.
    const now = chatOwner();
    const chose = text === undefined && r?.answered === true ? selected.label : undefined;
    answered?.(chose);
    const settled = showPromptResult(r?.completion, toast, chose);
    if (settled || r?.answered) {
      if (settled) {
        now?.resolvePrompt({ webPrompt: true, nonce: item.nonce });
        appStore.set({ needs: appStore.get().needs.filter(row => row.nonce !== item.nonce) });
      }
      setClaim("prompts", item.nonce, now ? null : action === "handoff" ? "handoff-done" : "done");
      return;
    }
    setClaim("prompts", item.nonce, null);
    if (now) now.releasePrompt(item.nonce);
    toast(r?.reason || item.prompt ? promptRefusalText(r?.reason) : r?.error || t("app.failed"), false);
  };
  const ack = c.acks[item.id];
  const acknowledge = async () => {
    if (claims.get().acks[item.id]) return;                       // the page's claim, taken synchronously
    setClaim("acks", item.id, "busy");
    let res = null, body = null;
    try {
      res = await fetch("/ui/needs/ack", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: item.id }) });
      body = await res.json().catch(() => ({}));
    } catch { body = { error: t("app.failed") }; }
    // Taken: it stays claimed until the server's next `needs` drops it — here, everywhere at once. Refused: free again.
    setClaim("acks", item.id, res && res.ok ? "done" : null);
    toast((body && (body.message || body.error)) || t("app.failed"), !!(res && res.ok));
  };
  // M-4274: a CLI chosen at install that the person won't use leaves the saved checklist (Settings → AI accounts & keys can still connect it).
  const dismissKey = dismissKeyOf(item), dismissAck = c.acks[dismissKey];
  const dismissSignIn = async () => {
    const backend = item.signInChecklist && item.signInChecklist.backend;
    if (!backend || claims.get().acks[dismissKey]) return;
    if (!await confirmDialog({ title: tn("signInDismissTitle", backend), message: tn("signInDismissMessage", backend), confirmLabel: tn("signInDismissConfirm") })) return;
    if (claims.get().acks[dismissKey]) return;
    setClaim("acks", dismissKey, "busy");
    let ok = false;
    try { ok = (await fetch("/ui/browser-backend-signins", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation: "dismiss", backend }) })).ok; } catch { /* failed */ }
    // Taken: it stays claimed until the server's next `needs` drops it. Refused: free again.
    setClaim("acks", dismissKey, ok ? "done" : null);
    if (!ok) toast(t("app.failed"), false);
  };
  // M-5838: "Keep it off" records the choice for that address through Settings' own save, on the Hub's computer only.
  const keepOff = async () => {
    if (claims.get().acks[item.id]) return;
    setClaim("acks", item.id, "busy");
    let r; try { r = await (await import("./settings-hub-web-aliases.js")).keepVerificationOff(item.hubAddress.origin); } catch { r = { ok: false }; }
    setClaim("acks", item.id, r.ok ? "done" : null);
    if (!r.ok) toast(r.text || t("app.failed"), false);
  };
  const closeKey = `hub-close:${item.id}`, closeAck = c.acks[closeKey];
  const closeHub = async () => {
    if (claims.get().acks[closeKey]) return;
    setClaim("acks", closeKey, "confirming");
    if (!await confirmDialog({ title: tn("hubCloseTitle"), message: tn("hubCloseMessage"), confirmLabel: tn("hubCloseConfirm"), danger: true })) {
      setClaim("acks", closeKey, null); return;
    }
    setClaim("acks", closeKey, "busy");
    let res = null, body = {};
    try {
      res = await fetch("/ui/needs/hub-close", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: item.id }) });
      body = await res.json().catch(() => ({}));
    } catch { /* clear, localised connection error below */ }
    setClaim("acks", closeKey, res?.ok ? "done" : null);
    const key = res?.ok ? body.code === "answered" ? "hubCloseAnswered" : "hubCloseDone"
      : body.code === "verification-required" ? "hubCloseVerify" : body.code === "forbidden" ? "hubCloseForbidden"
      : body.code === "unsupported" ? "hubCloseUnsupported" : body.code === "not-found" ? "hubRetryGone" : "hubCloseUnavailable";
    toast(tn(key), !!res?.ok);
  };
  // M-3632: held Hub work → back through the Hub's checks (the server re-asks the Hub for its lease; never delivered blind).
  const hubKey = hubRetryKey(item), hubAck = item.hubRetry ? c.acks[hubKey] : undefined;
  const retryHub = async () => {
    if (claims.get().acks[hubKey]) return;                        // this hold's claim, taken synchronously
    setClaim("acks", hubKey, "busy");
    let res = null, body = null;
    try {
      res = await fetch("/ui/needs/hub-retry", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: item.id }) });
      body = await res.json().catch(() => ({}));
    } catch { body = null; }
    const ok = !!(res && res.ok);
    setClaim("acks", hubKey, ok ? "done" : null);
    toast(ok ? tn("hubRetryDone") : res && res.status === 404 ? tn("hubRetryGone") : res && res.status === 409 ? tn("hubRetryNot") : t("app.failed"), ok);
  };
  // M-4097 P3: the owner chooses a first Hub sharing policy here (a room, an agent that cannot converse, P2's fallback).
  // The server saves only P2's rendered choice (choiceId + level) for a verified administrator; never text from the page.
  // Each choice's full text (exactly what its press saves) is shown above the buttons, as in P2's chat card.
  const policyKey = `hub-policy:${item.id}:${item.hubPolicy?.choiceId ?? ""}`, policyAck = c.acks[policyKey];
  const choosePolicy = async (level) => {
    if (claims.get().acks[policyKey] || !item.hubPolicy?.choiceId) return;
    setClaim("acks", policyKey, "busy");
    let res = null, body = {};
    try {
      res = await fetch("/ui/needs/hub-policy", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent: item.instance, id: item.hubPolicy.choiceId, level }) });
      body = await res.json().catch(() => ({}));
    } catch { /* a connection error: the generic failure below */ }
    setClaim("acks", policyKey, res?.ok ? "done" : null);
    toast(res?.ok ? (typeof body.text === "string" && body.text ? body.text : tn("hubPolicySaved")) : body.code === "verification-required" ? tn("hubPolicyVerify")
      : body.code === "forbidden" ? tn("hubPolicyForbidden") : body.code === "not-found" || body.code === "conflict" ? tn("hubRetryGone") : t("app.failed"), !!res?.ok,
      { detail: true });   // S-284 walk: a phone's one-line toast cut these to "…in Sign-in st…" and a tap dismisses it
  };
  const decideOwnerQuestion = async decision => {
    if (claims.get().acks[item.id]) return;
    setClaim("acks", item.id, "busy");
    let ok = false;
    try {
      const response = await fetch("/ui/needs/hub-owner-question", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, decision }) });
      ok = response.ok;
    } catch { ok = false; } finally {
      setClaim("acks", item.id, ok ? "done" : null);
      toast(ok ? tn("ownerDecided") : t("app.failed"), ok);
    }
  };
  // M-4350 PR 2 (§8): a sub-topic due for deletion holds uncommitted work — Keep, Commit to the branch or Discard (F1–F5).
  const pendingKey = `sub-topic:${item.id}`, pendingAck = c.acks[pendingKey];
  const resolvePending = async (action) => {
    if (claims.get().acks[pendingKey]) return;
    setClaim("acks", pendingKey, "busy");
    let res = null, body = {};
    try {
      res = await fetch("/ui/sub-topics/pending", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ child: item.subTopicPending.child, id: item.subTopicPending.id, action }) });   // this card's decision, not whichever card has the name now
      body = await res.json().catch(() => ({}));
    } catch { /* the generic failure below */ }
    setClaim("acks", pendingKey, res?.ok ? "done" : null);
    if (body?.error === "private_worktree_files") toast(t("subTopicNeeds.privateFiles"), false);
    else if (res?.ok && action === "keep") toast(t("subTopicNeeds.kept", item.subTopicPending.path));
    else if (!res?.ok) toast(typeof body.error === "string" && body.error ? body.error : t("app.failed"), false);
  };
  // S-1552: Discard deletes the folder for good, so it asks once. Another tab, or the chat, may decide meanwhile: the
  // server checks this card's id again.
  const discardPending = async () => {
    // S-1575: a folder AgEnD couldn't check is checked again first, and only a clean one goes: the question says so.
    const pending = item.subTopicPending, kind = pending.unchecked ? "recheck" : "discard";
    if (await confirmDialog({ title: t(`subTopicNeeds.${kind}Ask`, pending.title), message: t(`subTopicNeeds.${kind}Note`, pending.path),
      confirmLabel: t(`subTopicNeeds.${kind}Yes`), danger: true })) await resolvePending("discard");
  };
  if (item.quotaGroup) {
    const g = item.quotaGroup;
    const labelOf = (a) => (nameFor ? nameFor(a) : a);
    const failed = Array.isArray(g.resumeFailedAgents) ? g.resumeFailedAgents : [];
    const agents = Array.isArray(g.agents) ? g.agents : [];
    return html`<article data-trust="permission" class="n-item" data-quota-account=${g.accountKey}>
      <span class="n-icon"><${Icon} name="alert" size=${18} /></span>
      <div class="n-body">
        <div class="n-title"><strong>${quotaGroupTitle(g, nowMs)}</strong><span class="n-age">${age(item.since, nowMs)}</span></div>
        ${failed.length ? html`<p class="n-detail n-quota-resume-failed">${tn("quotaResumeFailed", failed.map(labelOf).join(tn("quotaSep")))}</p>` : null}
        ${agents.length ? html`<details class="n-detail n-quota-agents">
          <summary>${tn(agents.length === 1 ? "quotaShowAgentsOne" : "quotaShowAgents", agents.length)}</summary>
          <ul>${agents.map(agent => html`<li key=${agent}><a href=${chatPath(agent)}><bdi>${labelOf(agent)}</bdi></a>${failed.includes(agent) ? html` <span class="muted">(${tn("quotaResumeFailedTag")})</span>` : null}</li>`)}</ul>
        </details>` : null}
        <div class="n-actions">
          <button type="button" class="btn btn-sm" disabled=${!!ack} onClick=${acknowledge}>
            <${Icon} name="check" size=${14} />${ack === "busy" ? tn("quotaGotItBusy") : tn("quotaGotIt")}
          </button>
        </div>
        <${PersonalRead} item=${item} />
      </div>
    </article>`;
  }
  if (item.subTopicPending) return html`<article data-trust="permission" class="n-item" data-sub-topic-pending=${item.subTopicPending.child}>
    <span class="n-icon"><${Icon} name="alert" size=${18} /></span>
    <div class="n-body"><div class="n-title"><strong>${itemReason(item)}</strong><span class="n-age">${age(item.since, nowMs)}</span></div>
      ${item.subTopicPending.branch ? html`<p class="n-detail">${t("subTopicNeeds.body", item.subTopicPending.branch)}</p>` : null}
      ${item.subTopicPending.unchecked ? html`<p class="n-detail" data-sub-topic-unchecked="">${t("subTopicNeeds.unchecked", item.subTopicPending.path)}</p>` : null}
      ${item.subTopicPending.files?.length ? html`<details class="n-detail">
        <summary>${t("subTopicNeeds.files", item.subTopicPending.files.length)}</summary>
        <ul>${item.subTopicPending.files.map(file => html`<li key=${file}><bdi>${file}</bdi></li>`)}</ul>
      </details>` : null}
      <div class="n-actions">
        <button type="button" class="btn btn-sm btn-primary" disabled=${!!pendingAck} onClick=${() => resolvePending("keep")}>${t("subTopicNeeds.keep")}</button>
        ${item.subTopicPending.branch ? html`<button type="button" class="btn btn-sm" disabled=${!!pendingAck} onClick=${() => resolvePending("commit")}>${t("subTopicNeeds.commit")}</button>` : null}
        <button type="button" class="btn btn-sm btn-danger" disabled=${!!pendingAck} onClick=${discardPending}>${t("subTopicNeeds.discard")}</button>
        <a class="btn btn-sm btn-ghost" href=${chatPath(item.instance)}>${tn("open")}</a>
      </div><${PersonalRead} item=${item} /></div></article>`;
  if (item.ownerQuestion) return html`<article class="n-item">
    <div class="n-body"><div class="n-title"><strong>${tn("ownerQuestion")}</strong><time dateTime=${new Date(item.since).toISOString()}>${dateTimeText(item.since)}</time></div>
    <p class="n-detail">${item.ownerQuestion.test ? tn("ownerQuestionTest") : item.ownerQuestion.asker}</p><pre class="n-raw-text">${item.ownerQuestion.text}</pre>
    <div class="n-actions"><button type="button" class="btn btn-sm btn-primary" disabled=${!!ack} onClick=${() => decideOwnerQuestion("allow")}>${tn("ownerAllow", item.instance)}</button>
    <button type="button" class="btn btn-sm" disabled=${!!ack} onClick=${() => decideOwnerQuestion("decline")}>${tn("ownerDecline")}</button></div><${PersonalRead} item=${item} /></div></article>`;
  if (sharedPrompt && !policyRecourse) return html`<article class="n-item" data-trust="permission">
    <div class="n-body">
      <${PromptCard} prompt=${sharedPrompt} title=${item.reason === "web_prompt" ? undefined : itemReason(item)} answer=${answer} compact=${true}
        busy=${promptBusy} confirming=${p?.confirming || fallback === "confirming"} />
      ${sharedPrompt.kind !== "status" && item.instance ? html`<a class="btn btn-sm btn-ghost" href=${chatPath(item.instance)}>${tn("open")}</a>` : null}
      <${PersonalRead} item=${item} />
    </div>
  </article>`;
  return html`<article data-trust="permission" class=${`n-item${BAD.has(item.reason) ? " bad" : ""}${item.reason === "codex_policy_recourse" ? " n-policy-recourse" : ""}`}>
    <span class="n-icon"><${Icon} name=${item.reason === "claude_safeguard_undo" ? "check" : ICON[item.type] || "alert"} size=${18} /></span>
    <div class="n-body">
      <div class="n-title"><strong>${item.type==='host'?hostAlertName(item.hostAlert):itemReason(item)}</strong>${policyHanded ? null : html`<span class="n-age">${item.type==='host'?hostAlertText('started')+age(item.since, nowMs):age(item.since, nowMs)}${item.newestSince != null ? " → " + age(item.newestSince, nowMs) : ""}</span>`}</div>
      ${policyRecourse ? html`
        ${policyHanded ? html`<p class="n-detail" role="status">${t("app.needs_policy_recourse_handed")} · ${age(item.policyHandoff.at ?? item.since, nowMs)}</p>`
          : html`<p class="n-detail" aria-live="polite">${handingOff ? t("app.needs_policy_recourse_pending") : t("app.needs_policy_recourse_next")}</p>`}
        <p class="n-detail">${t("app.needs_policy_recourse_agent", agentName || item.instance)}</p>` : null}
      ${item.type==='host'&&item.hostAlert?html`<p class="n-detail">${hostAlertText(item.hostAlert.level)} · ${hostAlertDescription(item.hostAlert)}</p>`:item.type==='host'?html`<p class="n-detail">${hostAlertText('failed')}</p>`:detailOf(item)?html`<p class="n-detail">${detailOf(item)}</p>`:null}
      ${item.reason === "hub_access" && /^https:\/\//.test(item.hubAccessUrl) ? html`<a class="btn btn-primary btn-sm" href=${item.hubAccessUrl} target="_blank" rel="noopener noreferrer">${t("app.openHubAccess")}</a>` : null}
      ${item.type === "hub" && item.hubClose ? html`<p class="n-detail">${tn("hubCloseDetail")}</p>` : null}
      ${item.type === "hub" && item.hubRetry ? html`<p class="n-detail">${tn("hubHoldDetail")}</p>` : null}
      ${item.type === "hub" && item.hubPolicy ? html`<p class="n-detail">${tn((item.hubPolicy.choices ? "hubPolicyChoose" : "hubPolicyAsk") + (item.hubPolicy.count === 1 ? "One" : "")).replace("{0}", String(item.hubPolicy.count))}</p>` : null}
      ${item.type === "hub" && item.hubPolicy?.choices ? item.hubPolicy.choices.map((ch) => html`<pre key=${ch.level} class="n-raw-text n-policy-text">${ch.text}</pre>`) : null}
      ${item.type === "hub" && item.hubPolicy?.choices ? html`<p class="n-detail">${tn("hubPolicyAdmin")}</p>` : null}
      ${item.type === "hub" && item.hubProposal ? html`<p class="n-detail">${item.hubProposal.action}</p><pre>${item.hubProposal.arguments}</pre><p class="n-detail">${item.hubProposal.consequences}</p>` : null}
      ${item.generalLocation ? html`<${GeneralLocation} name=${item.instance} attentionOnly=${true} />` : null}
      ${item.type==='host'?(item.hostAlert?html`<${HostAlertActions} record=${item.hostAlert}/>`:html`<a class="btn btn-sm" href=${fleetPath('host-health')}>${hostAlertText('open')}</a>`):null}
      ${item.reason === "codex_policy_recourse" ? html`
        ${!policyHanded && item.policyOptionCount ? html`<p class="n-detail n-policy-explain">${t("app.needs_policy_recourse_explain")}${item.policyFeedback ? " " + t("app.needs_policy_recourse_feedback") : ""}</p>` : null}
        ${!policyHanded && item.policyHandoff?.done ? html`<p class="n-detail" role="status">${t("app.needs_policy_recourse_handed")}${item.policyHandoff.done < item.policyHandoff.total ? ` (${item.policyHandoff.done}/${item.policyHandoff.total})` : ""}</p>` : null}
        ${item.type === "prompt" && item.actions?.some(a => a.id === "handoff") && !policyHanded ? html`<div class="n-actions"><button type="button" class="btn btn-sm btn-primary" disabled=${promptBusy} aria-busy=${handingOff ? "true" : null} onClick=${() => answer("handoff")}>${handingOff ? t("app.needs_policy_recourse_handoff_busy") : t("app.needs_policy_recourse_handoff")}</button></div>` : null}
        ${!policyHanded && item.actions?.some(a => /^opt-/.test(a.id)) ? html`<p class="muted">${t("app.needs_policy_recourse_suggestions")}</p>` : null}
      ` : null}
      ${item.reason === "claude_safeguard" ? html`<${SafeguardActions} key=${item.id} id=${item.id}/>` : null}
      <div class="n-actions">
        ${item.reason === "model_switch" && item.canTrimSafeguard ? html`<${SafeguardTrimActions} key=${item.id} item=${item}/>` : null}
        ${item.reason === "claude_safeguard_undo" ? html`<${SafeguardTrimUndoAction} key=${item.id} item=${item}/>` : null}
        ${sharedPrompt && !policyHanded ? html`<${PromptCard} prompt=${sharedPrompt} answer=${answer} compact=${true} busy=${promptBusy} skipAction="handoff" />` : !policyHanded && item.type === "prompt" && Array.isArray(item.actions) ? item.actions.filter((a) => !a.input && !(item.reason === "codex_policy_recourse" && a.id === "handoff")).map((a) => html`<button key=${a.id} type="button" class="btn btn-sm"
            disabled=${promptBusy} onClick=${() => answer(a.id)}>${!handingOff && (p ? p.busy && !p.confirming : fallback === "busy") ? tn("answering") : a.label}${a.hint ? html`<span class="btn-hint">${a.hint}</span>` : null}</button>`) : null}
        ${item.type === "hub" && item.hubRetry ? html`<button type="button" class="btn btn-sm btn-primary" disabled=${!!hubAck || !!closeAck} onClick=${retryHub}>
            <${Icon} name="restart" size=${14} />${hubAck === "busy" ? tn("hubRetrying") : tn("hubRetry")}</button>` : null}
        ${item.type === "hub" && item.hubPolicy?.choices ? item.hubPolicy.choices.map((ch) => html`<button key=${ch.level} type="button" class="btn btn-sm"
            disabled=${!!policyAck} onClick=${() => choosePolicy(ch.level)}>${policyAck === "busy" ? tn("hubPolicySaving") : ch.title}</button>`) : null}
        ${item.type === "hub" && item.hubClose ? html`<button type="button" class="btn btn-sm hub-close" disabled=${!!closeAck || !!hubAck} onClick=${closeHub}>${tn(closeAck === "busy" ? "hubClosing" : "hubClose")}</button>` : null}
        ${item.hubAddress ? html`<a class="btn btn-sm btn-primary" href=${settingsPath("hub")}>${t("app.needs_hub_address_settings")}</a>
          <button type="button" class="btn btn-sm" disabled=${!!ack} onClick=${item.hubAddress.kind === "public" ? acknowledge : keepOff}>${t(item.hubAddress.kind === "public" ? "app.needs_hub_address_got_it" : "app.needs_hub_address_keep_off")}</button>` : null}
        ${item.hubRoomHistory ? html`<a class="btn btn-sm btn-primary" href=${settingsPath("hub")}>${t("app.needs_hub_address_settings")}</a>
          <button type="button" class="btn btn-sm" disabled=${!!ack} onClick=${acknowledge}>${t("app.needs_hub_address_got_it")}</button>` : null}
        ${item.hubExternalSpike ? html`<button type="button" class="btn btn-sm" disabled=${!!ack} onClick=${acknowledge}>${t("app.needs_hub_address_got_it")}</button>` : null}
        ${item.type === "delivery" || item.type === "missed" || item.reason === "mcp_missing" ? html`<button type="button" class="btn btn-sm" disabled=${!!ack} onClick=${acknowledge}>
            <${Icon} name="check" size=${14} />${ack === "busy" ? tn("acknowledging") : item.deliveryCount ? tn("acknowledgeGroup", item.deliveryCount) : tn("acknowledge")}</button>` : null}
        ${(item.reason === "auth_paused" || item.reason === "backend_signin") && item.signIn && signInOffered() ? html`<button type="button" class="btn btn-sm btn-primary" onClick=${() => openSignIn(item.signIn)}>${tn("signIn")}</button>` : null}
        ${item.reason === "backend_signin" && item.signInChecklist && signInOffered() ? html`<button type="button" class="btn btn-sm" disabled=${!!dismissAck} onClick=${dismissSignIn}>${dismissAck === "busy" ? tn("signInDismissing") : tn("signInDismiss")}</button>` : null}
        ${item.type === "task" && item.card ? html`<a class="btn btn-sm" href=${`/ui/fleet?card=${encodeURIComponent(item.card.code)}`}>${tn("openCard")}</a>` : null}
        ${item.runtimeUpdate ? html`<a class="btn btn-sm" href="/settings/runtimes">${runtimeUpdateText("open")}</a>` : null}
        ${item.kiroChoice === true ? html`<a class="btn btn-sm" href="https://github.com/songsid/AgEnD/blob/main/src/general-knowledge/skills/kiro-engine-migration/SKILL.md" target="_blank" rel="noopener noreferrer">${tn("kiroMigration")}</a>` : null}
        ${item.instance ? html`<a class="btn btn-sm btn-ghost" href=${chatPath(item.instance)}>${tn(item.kiroChoice === true ? "kiroOpen" : "open")}</a>` : null}
      </div>
      <${PersonalRead} item=${item} />
    </div>
  </article>`;
}

/**
 * alpha.2 (M-2300): the request's summary as the owner reads it (junsion's §6: the machine, the CLI, the model, the
 * folder, the access). The server's lines are the settings diff, escaped for a chat's markdown ("new\_instance.directory:
 * absent → C:\\work"): here, unescaped and named — a create's fields as "Folder: C:\work", "Machine: This PC" when it
 * names none; a change's as "Model: a → b"; any other line as it is. Text only (rendered as text, never markup).
 */
export function proposalLines(summary) {
  const unescape = (s) => String(s).replace(/\\([\\`*_~[\]()<>|])/g, "$1").replace(/\[at\]/g, "@");
  const lines = (Array.isArray(summary) ? summary : []).map(unescape);
  const create = lines.some((l) => /^POST \/ui\/instances$/.test(l));
  const out = [], label = (k) => { const key = `f_${k}`, s = tn(key); return s === `needs.${key}` ? k : s; };
  // The access field's values, in words (matched by value: the two the request's schema allows).
  const ACCESS = { "read-only": "sb_read_only", "workspace-write": "sb_workspace_write" };
  const value = (_k, v) => (Object.hasOwn(ACCESS, v) ? tn(ACCESS[v]) : v);
  let machine = false;
  for (const l of lines) {
    if (/^POST \/ui\/instances$/.test(l)) continue;
    const m = /^new_instance\.([A-Za-z_]+): absent → (.*)$/.exec(l);
    if (m) { if (m[1] === "machineId") machine = true; out.push(`${label(m[1] === "machineId" ? "machine" : m[1])}: ${value(m[1], m[2])}`); continue; }
    const ch = /^(\S+) ([A-Za-z_]+): (.*) → (.*)$/.exec(l);
    if (ch) { out.push(`${tn("changeAgent", ch[1])} · ${label(ch[2])}: ${ch[3]} → ${ch[4]}`); continue; }
    out.push(l);
  }
  if (create && !machine) out.splice(1, 0, `${label("machine")}: ${tn("f_thisPc")}`);
  return create ? [tn("createWindows"), ...out] : out;
}

/**
 * alpha.2 polish: a decided request's outcome in the PAGE's language (the server says it in the fleet's — an English page
 * read 「變更已套用。」): by its reason code, else its state; the server's words only for a code this page does not know.
 */
export function outcomeText(outcome) {
  if (!outcome) return t("app.failed");
  for (const code of [outcome.reason_code, outcome.state]) {
    if (typeof code !== "string") continue;
    const key = `r_${code}`, s = tn(key);
    if (s !== `needs.${key}`) return s;
  }
  return outcome.message || t("app.failed");
}
/** Why a click decided nothing, in the page's language (by the server's error code; its words only as a fallback). */
export function decideErrorText(r) {
  const key = r && r.error ? `e_${r.error}` : "";
  const s = key ? tn(key) : "";
  return key && s !== `needs.${key}` ? s : (r && r.message) || t("app.failed");
}

/**
 * alpha.2 (M-2300): one agent's request waiting for this web-only fleet's owner — what it would do (the server's own
 * summary: the machine, the CLI, the model, the folder, the access), when it runs out, and Approve / Reject. One click
 * per request on this page (claimed before the POST); the answer is the server's: applied, rejected, run out, already
 * decided elsewhere, or failed with its reason.
 */
function ProposalItem({ proposal: p, nowMs }) {
  const d = useStore(decisions)[p.id];
  const busy = d === "busy" || p.state === "applying";
  const [failed, setFailed] = useState(null);
  const decide = async (decision) => {
    if (decisions.get()[p.id]) return;                                 // one POST in flight per request on this page
    setFailed(null);
    decisions.set((s) => ({ ...s, [p.id]: "busy" }));
    const r = await decideProposal(p.id, decision);
    // #2997 review (Prism P2): nothing decided (the network failed, the owner was refused, a bad answer) and the request
    // still waits — the claim is released and why is said here, so the next click is taken; a decided one is kept.
    const decided = r.view && r.view.state !== "pending";
    if (!decided) {
      decisions.set((s) => { const next = { ...s }; delete next[p.id]; return next; });
      setFailed(decideErrorText(r));
      return;
    }
    decisions.set((s) => ({ ...s, [p.id]: { ...r, decision } }));
    toast(r.view.outcome ? outcomeText(r.view.outcome) : decideErrorText(r), r.view.state === "applied");
  };
  const minutes = Math.floor((p.remaining_ms || 0) / 60_000);
  return html`<article data-trust="permission" class="n-item">
    <span class="n-icon"><${Icon} name="alert" size=${18} /></span>
    <div class="n-body">
      <div class="n-title"><strong>${tn("proposalFrom", p.requested_by)}</strong><span class="n-age">${age(p.requested_at, nowMs)} · ${minutes >= 1 ? tn("expiresIn", minutes) : tn("expiresSoon")}</span></div>
      <ul class="n-detail">${proposalLines(p.summary).map((line, i) => html`<li key=${i}>${line}</li>`)}</ul>
      <p class="note">${tn("proposalHint")}</p>
      ${failed ? html`<p class="note n-proposal-error" role="alert">${failed}</p>` : null}
      <div class="n-actions">
        <button type="button" class="btn btn-sm btn-primary" disabled=${busy} onClick=${() => decide("confirm")}>${busy ? (p.state === "applying" ? tn("applying") : tn("deciding")) : tn("approve")}</button>
        <button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => decide("reject")}>${tn("reject")}</button>
      </div>
      <${PersonalRead} item=${proposalNeed(p)} />
    </div>
  </article>`;
}

/** A request decided on this page: the server's outcome (and its reason), and the new agent's chat when one was created. */
function ProposalResult({ result: r }) {
  const v = r.view, outcome = v && v.outcome;
  const ok = !!(v && v.state === "applied");
  return html`<article data-trust="permission" class=${`n-item${ok || (v && v.state === "rejected") ? "" : " bad"}`}>
    <span class="n-icon"><${Icon} name=${ok ? "check" : "alert"} size=${18} /></span>
    <div class="n-body">
      <div class="n-title"><strong>${outcome ? outcomeText(outcome) : decideErrorText(r)}</strong><span class="n-age">${tn("decided")}</span></div>
      ${v ? html`<ul class="n-detail">${proposalLines(v.summary).map((line, i) => html`<li key=${i}>${line}</li>`)}</ul>` : null}
      ${outcome && outcome.detail ? html`<p class="note">${tn("failedReason", outcome.detail)}</p>` : null}
      ${ok && r.agent ? html`<div class="n-actions"><a class="btn btn-sm btn-primary" href=${chatPath(r.agent)} title=${r.agent}>${tn("openAgent")}</a></div>` : null}
    </div>
  </article>`;
}

/** The device's choice, as the page knows it (app-needs.js notifyStore): every mounted toggle shows the same. */
function NotifyToggle() {
  const support = notifySupport();
  const { state, asking } = useStore(notifyStore);
  useEffect(() => { refreshNotify(); }, []);
  const on = state === "on";
  const toggle = () => { setNotify(!on); };
  const { connections } = useStore(appStore);
  const note = support === "mobile" ? tn(connections > 0 ? "notifyMobile" : "notifyMobileWeb") : support === "insecure" ? tn("notifyInsecure")
    : support !== "ok" ? tn("notifyUnsupported") : state === "denied" ? tn("notifyDenied") : on ? tn("notifyOn") : tn("notifyOff");
  // M-3503 (the user): a setting of this device, not an item waiting — its own section under the list (a rule above it,
  // its own heading), drawn as an item row (icon, then the words and the button) so every card's text and buttons share
  // one edge. Its own class names (styled with the items' in app.css): nothing that counts the items counts it.
  return html`<section class="n-settings" aria-labelledby="n-settings-head"><h2 class="n-settings-head" id="n-settings-head">${tn("notifySection")}</h2>
    <article class="n-notify">
      <span class="n-notify-icon"><${Icon} name="bell" size=${18} /></span>
      <div class="n-notify-body">
        <div class="n-notify-title"><strong>${tn("notifyTitle")}</strong></div>
        <p class="n-notify-note note">${note}</p>
        ${support === "ok" ? html`<div class="n-notify-actions"><button type="button" class=${`btn btn-sm${on ? "" : " btn-primary"}`} aria-pressed=${on ? "true" : "false"} disabled=${asking} onClick=${toggle}>
          <${Icon} name="bell" size=${14} />${on ? tn("turnOff") : tn("turnOn")}</button></div>` : null}
      </div>
    </article>
    <${InstallAppSection} />
  </section>`;
}
