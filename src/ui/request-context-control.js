import { clockFormat } from "/assets/clock-text.js";
// S-230: the owner switch. Status comes from the host, never from a browser preference or an agent argument.
import { html, useEffect, useRef, useState } from "/assets/app-html.js";
import { lang, register, t } from "/assets/app-i18n.js";
import { appStore, useStore } from "/assets/app-store.js";
import { useLease } from "/assets/app-ctx.js";
import { confirmedWrite } from "./settings-confirm.js";
import { answerConfirm, confirmDialog, confirmStore } from "/assets/ui-confirm.js";
import { toast } from "/assets/ui-toast.js";
import { detailsPath, settingsPath, SETTINGS_SECTIONS } from "/assets/app-route.js";
import { AuthorizeChip } from "/assets/web-authorize.js";

register("requestContextControl", {
  en: {
    enableUnavailable: "Request-based approvals can't be turned on in this version yet.",
    restart: "Turning this on restarts {0} agents (their conversations are kept); they can't chat for a minute or two.", goBack: "Go back for the latest update is available until {0}; turning this on ends it immediately.", viewUpdate: "View AgEnD update", viewOwners: "View these agents", waitTitle: "End this wait?", enableTitle: "Turn on request-based contact approvals?", enable: "Confirm turn on", unknown: "State unknown", inspect: "View held messages", update: "Finish or resolve the AgEnD update first, then check again.", stopTitle: "Stop this work?", stopBody: "This ends the saved work and prevents it from resuming. History stays. Other outside requests still wait for your decision.", waitBody: "A late reply will not resume this work. Other outside requests still wait for your decision.", title: "Request-based contact approvals", on: "On: approval applies only to this request.",
    off: "Off. Your own messages go through as usual; requests that came from outside wait for your decision.",
    offBefore: "Not enabled. Contacts haven't changed.",
    draining: "Turning off. Waiting for current work to finish.", blocked: "Request-based approvals aren't on yet.", blockedBefore: "Turning this on waits for these first:",
    legacyPending: "Decide these earlier contact requests first, in Fleet → Authorizations: {0}.",
    legacyInflight: "These earlier approved messages are still being delivered: {0}. This clears by itself once each is delivered or fails.",
    legacyUnsettled: "These earlier requests have no readable delivery record, so AgEnD can't tell whether they happened: {0}. They can't be settled from this page yet; leave request-based approvals off for now.",
    legacyDeliveries: "These earlier messages are being sent right now: {0}. This clears by itself once each is delivered or fails.",
    legacyRetire: "This earlier request has no readable delivery record, so AgEnD can't tell whether it happened: {0}. Retire it to stop waiting for it.",
    legacyWithdraw: "This earlier message is still waiting to be sent: {0}. Withdraw it, or wait until it is delivered.",
    retire: "Retire", retireGoBack: "Go back for the latest update (available until {0}) will no longer be available once you retire it.", retireTitle: "Retire this earlier request?", retireBody: "AgEnD stops waiting for this earlier request. It may already have happened; it won't be repeated, and its record stays.",
    recoveryBlocked: "Request-based approvals need your attention.",
    confirmTitle: "Turn off request-based approvals?", confirm: "Confirm turn off",
    confirmBody: "New outside requests will wait while current work finishes. Then your own messages go through as usual; outside requests wait for your decision.",
    legacy: "Resolve these earlier held messages first: {0}.", peers: "Update AgEnD on {0}, then press Check again.",
    owners: "These agents need preparation: {0}.", ownersWork: "Finish the current work for these agents first: {0}. Wait for them to finish, or restart an agent that stays busy.", ownersUpdate: "Complete the AgEnD update for these agents first: {0}.", recovery: "This work needs your decision: {0}.",
    returns: "Waiting for a reply: {0}.", tickets: "Resolve these held messages: {0}.", work: "Waiting for this work to finish: {0}.",
    previous: "Until this is on, nothing changes: contacts between agents keep following your current contact settings.",
    "busy-not-running": "not running", "busy-starting": "starting", "busy-stopping": "stopping", "busy-turn": "working on a reply",
    "busy-unconfirmed-end": "its last conversation's end isn't confirmed", "busy-tool-calls": "waiting on tool results", "busy-queued-input": "has queued messages",
    "busy-connected-computer": "work on a connected computer",
    notRunning: "Not running: {0}. Check again in a moment.", paused: "Paused: {0}. Wake it, or stop it.",
    crashed: "Stopped unexpectedly: {0}. Start it again, or stop it.",
    unconfirmedEnd: "{0}: the end of its last conversation hasn't been confirmed for a while. Restarting it ends a turn that may still be running; nothing is resent.",
    "agent-wake": "Wake", "agent-start": "Start", "agent-restart": "Restart", "agent-stop": "Stop",
    "agent-wake-name": "Wake {0}", "agent-start-name": "Start {0}", "agent-restart-name": "Restart {0}", "agent-stop-name": "Stop {0}",
    agentStopTitle: "Stop {0}?", agentStopBody: "It stays stopped until someone starts it, and turning this on no longer waits for it.",
    agentRestartTitle: "Restart {0}?", agentRestartBody: "A turn that may still be running is ended. Its conversation is kept, and nothing is resent.",
    roomRestart: "{0} (a ClassicBot room) isn't running. Restart brings it back.",
    agentRestartRoomBody: "It starts again, and its conversation is kept.",
    agentWithdrawn: "Nothing was done: {0}'s status changed, and this is no longer offered.",
    connectedWork: "Work on a connected computer: {0}. Wait for it to finish, then check again.",
    agentChanged: "Nothing was done: {0}'s status changed, and so has what this does. Read it again before you choose.",
    agentFailed: "That didn't work: {0}", floor: "You can no longer downgrade to older AgEnD versions.",
    floorBefore: "Note: once on, you can't go back to an older AgEnD, even if you turn this off later.",
    check: "Check again", error: "Couldn't read the current state. Try again.", failed: "Couldn't confirm whether anything changed. Press Check again.",
    notice: "Request-based contact approvals are on: approval applies only to this request. Earlier conversations won't block an administrator's new request. The switch is in Settings → Access & security. Warning: you can no longer downgrade to older AgEnD versions.",
    open: "Open settings", loading: "Checking the current state…",
    acknowledge: "Acknowledge", ackConfirm: "Acknowledge", unknownHint: "Open the agent to inspect this work, then press Check again.", ackTitle: "Acknowledge this message?", ackBody: "AgEnD couldn't confirm this message was received. Acknowledge records that you've seen it.",
    legacyUncertain: "Earlier messages AgEnD couldn't confirm: {0}.",
    uncertainIntro: "Some earlier messages were sent, but AgEnD couldn't confirm the agent received them. Nothing is resent; acknowledging only records that you've seen them.",
    uncertainOne: "1 message", uncertainMany: "{0} messages", uncertainMore: "{0} more pairs (shown after you acknowledge the ones above)", uncertainLatest: "latest {0}", acknowledgeAll: "Acknowledge all ({0})",
    ackManyTitle: "Acknowledge these {0} messages?", ackAllTitle: "Acknowledge all {0} messages?", ackManyBody: "AgEnD couldn't confirm these messages were received. Acknowledge records that you've seen them.",
    stopGoBack: "After you stop this work, this update can no longer be rolled back with Go back.",
    workFamilies: "Waiting on {0}: {1}.", unknownEnd: "The conversation's end isn't confirmed.",
    "family-turns": "an active conversation", "family-daemon-calls": "agent tool calls", "family-fleet-calls": "pending tool results",
    "family-native-exec": "work on a connected computer", "family-native-grants": "active tool connections", "family-pane-proofs": "an agent window still in use",
    "family-pane-ledgers": "an agent window awaiting confirmation", "family-registered-work": "queued or scheduled input", "family-human-input": "a message whose delivery isn't confirmed", "family-pending-stop": "work whose stop isn't confirmed", "family-unknown": "work that needs inspection",
    "stop-waiting": "End this wait", decline: "Decline", withdraw: "Withdraw", "stop-work": "Stop this work",
  },
  "zh-TW": {
    enableUnavailable: "這一版還不能開啟依請求核准聯絡。",
    restart: "開啟時會重新啟動 {0} 個 Agent（對話會保留），大約一兩分鐘內無法對話。", goBack: "最近一次更新的「退回上一版」原本可以用到 {0}，開啟後會立刻結束。", viewUpdate: "查看 AgEnD 更新", viewOwners: "查看這些 Agent", waitTitle: "結束這次等候？", enableTitle: "開啟依請求核准聯絡？", enable: "確認開啟", unknown: "狀態不明", inspect: "查看擱置的訊息", update: "請先完成或處理 AgEnD 更新，再重新檢查。", stopTitle: "結束這項工作？", stopBody: "這會結束已儲存的工作，不會再繼續執行。歷史會保留，其他外部請求仍會等你決定。", waitBody: "之後的回覆不會再繼續這項工作；其他外部請求仍會等你決定。", title: "依請求核准聯絡", on: "已開啟：核准只對這一次請求有效。",
    off: "已關閉。你自己的訊息照常；從外部來的請求會等你決定。",
    offBefore: "尚未開啟，聯絡方式沒有變更。",
    draining: "正在關閉，等目前的工作結束。", blocked: "依請求核准聯絡尚未開啟。", blockedBefore: "開啟前需要先處理這些項目：",
    legacyPending: "請先在「Fleet → 授權」決定這些先前的聯絡申請：{0}。",
    legacyInflight: "這些先前已核准的訊息仍在送出中：{0}。每則送達或失敗後就會自動解除。",
    legacyUnsettled: "這些先前的申請沒有可讀取的送出紀錄，AgEnD 無法判斷是否已經發生：{0}。目前還無法在這一頁處理；請暫時不要開啟依請求核准聯絡。",
    legacyDeliveries: "這些先前的訊息正在送出：{0}。每則送達或失敗後就會自動解除。",
    legacyRetire: "這筆先前的申請沒有可讀取的送出紀錄，AgEnD 無法判斷是否已經發生：{0}。選「不再等候」就不會再等它。",
    legacyWithdraw: "這則先前的訊息仍在等候送出：{0}。可以撤回，或等它送達。",
    retire: "不再等候", retireGoBack: "這樣做之後，最近一次更新就不能再「退回上一版」（原本可用到 {0}）。", retireTitle: "不再等候這筆先前的申請？", retireBody: "AgEnD 會停止等候這筆先前的申請。它可能已經發生；不會再重複執行，紀錄會保留。",
    recoveryBlocked: "依請求核准聯絡需要你處理。",
    confirmTitle: "關閉依請求核准聯絡？", confirm: "確認關閉",
    confirmBody: "新的外部請求會先等候，直到目前的工作結束。之後，你自己的訊息照常；從外部來的請求會等你決定。",
    legacy: "請先處理這些先前擱置的訊息：{0}。", peers: "請在 {0} 上更新 AgEnD，完成後按「重新檢查」。",
    owners: "這些 Agent 需要先完成準備：{0}。", ownersWork: "請先等這些 Agent 完成目前的工作：{0}。請等它們完成，或重新啟動一直忙碌的 Agent。", ownersUpdate: "請先完成這些 Agent 的 AgEnD 更新：{0}。", recovery: "這項工作需要你決定：{0}。",
    returns: "正在等候回覆：{0}。", tickets: "請先處理這些擱置的訊息：{0}。", work: "正在等這項工作結束：{0}。",
    previous: "開啟之前不會有任何變更：Agent 之間的聯絡仍照你現在的聯絡設定。",
    "busy-not-running": "未在執行", "busy-starting": "啟動中", "busy-stopping": "停止中", "busy-turn": "正在回覆",
    "busy-unconfirmed-end": "無法確認上一段對話已結束", "busy-tool-calls": "等待工具結果", "busy-queued-input": "還有排隊中的訊息",
    "busy-connected-computer": "連線電腦上的工作",
    notRunning: "未在執行：{0}（請稍後再確認一次）。", paused: "已暫停：{0}（可喚醒，或停止）。",
    crashed: "意外停止：{0}（可再次啟動，或停止）。",
    unconfirmedEnd: "{0}：上一段對話已有一段時間無法確認是否結束。重新啟動會結束可能仍在進行的對話，不會重送任何訊息。",
    "agent-wake": "喚醒", "agent-start": "啟動", "agent-restart": "重新啟動", "agent-stop": "停止",
    "agent-wake-name": "喚醒 {0}", "agent-start-name": "啟動 {0}", "agent-restart-name": "重新啟動 {0}", "agent-stop-name": "停止 {0}",
    agentStopTitle: "停止 {0}？", agentStopBody: "它會保持停止，直到有人再啟動它；開啟時也不會再等它。",
    agentRestartTitle: "重新啟動 {0}？", agentRestartBody: "可能仍在進行的對話會被結束。對話紀錄會保留，不會重送任何訊息。",
    roomRestart: "{0}（ClassicBot 房間）沒有在執行，按「重新啟動」就會恢復。",
    agentRestartRoomBody: "它會重新啟動，對話紀錄會保留。",
    agentWithdrawn: "沒有執行：{0} 的狀態已改變，這個動作已不再提供。",
    connectedWork: "已連接的電腦上有工作：{0}。等工作結束後，再確認一次。",
    agentChanged: "沒有執行：{0} 的狀態已改變，這個動作的影響也不同了。請重新閱讀說明後再選擇。",
    agentFailed: "沒有成功：{0}", floor: "已不能再降回舊版 AgEnD。",
    floorBefore: "注意：開啟後就不能再降回舊版 AgEnD，之後關閉也一樣。",
    check: "重新檢查", error: "無法讀取目前狀態，請再試一次。", failed: "無法確認是否已變更，請按「重新檢查」。",
    notice: "依請求核准聯絡已開啟：核准只對這一次請求有效，先前的對話不會再擋住管理員的新請求。開關在「設定」→「存取與安全」。注意：已不能再降回舊版 AgEnD。",
    open: "開啟設定", loading: "正在確認目前狀態…",
    acknowledge: "確認已看過", ackConfirm: "確認", unknownHint: "請開啟 Agent 檢查這項工作，再按「重新檢查」。", ackTitle: "確認已看過這則訊息？", ackBody: "AgEnD 無法確認這則訊息是否已收到。按「確認」會記下你已看過。",
    legacyUncertain: "無法確認是否送達的先前訊息：{0}。",
    uncertainIntro: "有些先前的訊息已送出，但 AgEnD 無法確認 Agent 已收到。不會重送；確認已看過只是記錄你看過了。",
    uncertainOne: "1 則", uncertainMany: "{0} 則", uncertainMore: "另外 {0} 組（確認上面的之後會列出）", uncertainLatest: "最近 {0}", acknowledgeAll: "全部確認已看過（{0} 則）",
    ackManyTitle: "確認已看過這 {0} 則訊息？", ackAllTitle: "全部確認已看過（{0} 則）？", ackManyBody: "AgEnD 無法確認這些訊息是否已收到。按「確認」會記下你已看過。",
    stopGoBack: "結束這項工作後，這次更新就不能再退回。",
    workFamilies: "正在等候 {0}：{1}。", unknownEnd: "無法確認這次對話是否已結束。",
    "family-turns": "尚未結束的對話", "family-daemon-calls": "Agent 的工具操作", "family-fleet-calls": "尚未回傳的操作結果",
    "family-native-exec": "連線電腦上執行的工作", "family-native-grants": "仍在使用的工具連線", "family-pane-proofs": "仍在使用的 Agent 視窗",
    "family-pane-ledgers": "等待確認的 Agent 視窗", "family-registered-work": "等待執行或排程的訊息", "family-human-input": "無法確認是否送達的訊息", "family-pending-stop": "還沒確認已結束的工作", "family-unknown": "需要檢查的工作",
    "stop-waiting": "結束這次等候", decline: "拒絕", withdraw: "撤回", "stop-work": "結束這項工作",
  },
});
export const requestContextControlText = (key, ...args) => t(`requestContextControl.${key}`, ...args);
const LEGACY_KEYS = { "legacy-pending": "legacyPending", "legacy-inflight": "legacyInflight", "legacy-unsettled": "legacyUnsettled", "legacy-deliveries": "legacyDeliveries", "legacy-uncertain": "legacyUncertain" };
// M-3897: one blocker per earlier ticket or delivery an owner can settle (its id carries the ticket or delivery id).
const legacyKeyOf = (id) => LEGACY_KEYS[id] || (id.startsWith("legacy-retire:") ? "legacyRetire" : id.startsWith("legacy-withdraw:") ? "legacyWithdraw" : null);
// M-3963: earlier unconfirmed results arrive grouped by pair (count, newest end), plus one "all" group when there are several.
const isUncertain = (blocker) => blocker.kind === "legacy" && /^legacy-uncertain(?:-all|-more)?:/.test(blocker.id);
const isUncertainAll = (blocker) => blocker.id.startsWith("legacy-uncertain-all:");
function uncertainGroupParts(blocker) {
  const parts = [blocker.id.startsWith("legacy-uncertain-more:") ? requestContextControlText("uncertainMore", blocker.pairs ?? "") : (blocker.labels || []).join(", ")];
  if (blocker.count) parts.push(blocker.count === 1 ? requestContextControlText("uncertainOne") : requestContextControlText("uncertainMany", blocker.count));
  if (blocker.latestAt) parts.push(requestContextControlText("uncertainLatest", clockFormat({ dateStyle: "short", timeStyle: "short" }, "en").format(new Date(blocker.latestAt))));
  return parts.filter(Boolean);
}
const uncertainGroupText = (blocker) => uncertainGroupParts(blocker).join(" · ");
function confirmAcknowledge(blocker) {
  const many = (blocker.count || 1) > 1;
  return confirmDialog({ title: isUncertainAll(blocker) ? requestContextControlText("ackAllTitle", blocker.count) : many ? requestContextControlText("ackManyTitle", blocker.count) : requestContextControlText("ackTitle"),
    message: requestContextControlText(many ? "ackManyBody" : "ackBody"), confirmLabel: requestContextControlText("ackConfirm"), danger: false });
}
/**
 * M-3963: a busy agent says what it is still doing, e.g. 「AgEnD Leader（正在回覆）」. One that isn't running (and isn't
 * starting or stopping) has nothing to finish, so it gets its own line instead of "wait for these agents".
 * M-3965 (Fable's call (A)): the host names the way out it offers (`actions`): a paused agent Wake or Stop, one that
 * stopped unexpectedly Start or Stop, and an idle agent whose last conversation's end stays unconfirmed Restart. Each has
 * its own line; the busy test itself is unchanged.
 */
const agentHas = (agent, action) => !!agent.actions?.includes(action);
const stoppedAgent = (agent) => agent.reasons?.includes("not-running") && !agent.reasons.some(reason => reason === "starting" || reason === "stopping");
/** M-3965: one agent's own line, for the rows that carry its buttons. */
function requestContextAgentLine(agent) {
  const key = stoppedAgent(agent) ? agentHas(agent, "wake") ? "paused" : agentHas(agent, "start") ? "crashed" : agentHas(agent, "restart") ? "roomRestart" : "notRunning" : "unconfirmedEnd";
  return requestContextControlText(key, agent.label);
}
function requestContextBusyLines(blocker, { rows = false } = {}) {
  const zh = lang() === "zh-TW", separator = zh ? "、" : ", ";
  // Prism on #4642: one still holding work on a connected computer has no button; it is named with its reasons in the
  // shared "finish the current work" line, never told to Start or Stop.
  const stopped = (agent) => stoppedAgent(agent) && !agent.reasons.includes("connected-computer");
  // rows: the agents with a way out get their own row (their line and buttons), so they are left out here.
  const agents = (blocker.agents || []).filter(agent => !rows || !agent.actions?.length), names = (list) => list.map(agent => agent.label).join(separator);
  const paused = agents.filter(agent => stopped(agent) && agentHas(agent, "wake")), crashed = agents.filter(agent => stopped(agent) && agentHas(agent, "start"));
  // Prism on #4642: a stopped ClassicBot room is offered Restart only, so its line never says Start or Stop (one line each).
  const rooms = agents.filter(agent => stopped(agent) && !paused.includes(agent) && !crashed.includes(agent) && agentHas(agent, "restart"));
  const idle = agents.filter(agent => stopped(agent) && !paused.includes(agent) && !crashed.includes(agent) && !rooms.includes(agent));
  const unconfirmed = agents.filter(agent => !stopped(agent) && agentHas(agent, "restart"));
  // Prism on #4642 (round 3): work on a connected computer isn't ended by any restart here, so those agents get their own
  // line that only says to wait for it (never "restart an agent that stays busy"), with their other reasons beside them.
  const remote = agents.filter(agent => agent.reasons?.includes("connected-computer") && !agent.actions?.length);
  const working = agents.filter(agent => !stopped(agent) && !unconfirmed.includes(agent) && !remote.includes(agent));
  const why = (agent, skip = "") => {
    const reasons = (agent.reasons || []).filter(reason => reason !== skip);
    return reasons.length ? `${agent.label}${zh ? "（" : " ("}${reasons.map(reason => requestContextControlText(`busy-${reason}`)).join(separator)}${zh ? "）" : ")"}` : agent.label;
  };
  const lines = [];
  if (working.length) lines.push(requestContextControlText("ownersWork", working.map(agent => why(agent)).join(separator)));
  if (remote.length) lines.push(requestContextControlText("connectedWork", remote.map(agent => why(agent, "connected-computer")).join(separator)));
  if (paused.length) lines.push(requestContextControlText("paused", names(paused)));
  if (crashed.length) lines.push(requestContextControlText("crashed", names(crashed)));
  for (const room of rooms) lines.push(requestContextControlText("roomRestart", room.label));
  // Not running with no way out offered (its paused process is still going to sleep, or a wake, start or stop is on its
  // way): it clears by itself, so the line advises no verb the card doesn't offer.
  if (idle.length) lines.push(requestContextControlText("notRunning", names(idle)));
  if (unconfirmed.length) lines.push(requestContextControlText("unconfirmedEnd", names(unconfirmed)));
  return lines;
}
/** M-3965: the existing lifecycle calls (Settings → Agents' Wake, Details' Start / Stop / Restart), confirmed where they end work. */
const AGENT_ACTION_CONFIRM = { stop: ["agentStopTitle", "agentStopBody"], restart: ["agentRestartTitle", "agentRestartBody"] };
/** Prism on #4642: what the confirm warns of, for this agent as the status shows it (a stopped room's Restart ends no turn). */
const agentConfirmBody = (agent, action) => action === "restart" && stoppedAgent(agent) ? "agentRestartRoomBody" : AGENT_ACTION_CONFIRM[action]?.[1] ?? null;
/**
 * Prism on #4642: a confirm can outlive its offer. `still()` says whether this card is still mounted and its latest status
 * still offers this action for this agent to someone who may change it; `opened(id)` hands the open confirm's id to the
 * card, which closes it when a newer status withdraws the offer. Nothing is posted unless the offer still stands.
 */
async function runAgentAction(agent, action, { still = () => true, opened = () => {} } = {}) {
  const confirm = AGENT_ACTION_CONFIRM[action];
  if (confirm) {
    const asked = confirmDialog({ title: requestContextControlText(confirm[0], agent.label),
      message: requestContextControlText(agentConfirmBody(agent, action)),
      confirmLabel: requestContextControlText(`agent-${action}`), danger: true });
    opened(confirmStore.get().queue.at(-1)?.id ?? null);
    const yes = await asked;
    opened(null);
    if (!yes) return false;
  }
  const stand = still();
  if (stand !== true) { toast(requestContextControlText(stand === "changed" ? "agentChanged" : "agentWithdrawn", agent.label), false, { detail: true }); return false; }
  const url = action === "wake" ? `/api/settings/instances/${encodeURIComponent(agent.id)}/wake` : `/ui/${action}/${encodeURIComponent(agent.id)}`;
  let body = {};
  try {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" } });
    body = await res.json().catch(() => ({}));
    if (!res.ok && !body.error) body = { error: String(res.status) };
  } catch (err) { body = { error: err && err.message ? err.message : String(err) }; }
  if (body.error) toast(requestContextControlText("agentFailed", body.error), false);
  else if (body.held && body.message) toast(body.message);
  return true;
}
export function requestContextBlockerLines(blocker) {
  if (blocker.kind === "owners" && blocker.ownerCause === "work" && blocker.agents?.some(agent => agent.reasons?.length)) return requestContextBusyLines(blocker);
  return [requestContextBlockerText(blocker)];
}
export function requestContextBlockerText(blocker) {
  if (blocker.kind === "owners" && blocker.ownerCause === "work" && blocker.agents?.some(agent => agent.reasons?.length)) return requestContextBusyLines(blocker).join(lang() === "zh-TW" ? "" : " ");
  if (isUncertain(blocker)) return isUncertainAll(blocker) ? requestContextControlText("acknowledgeAll", blocker.count) : requestContextControlText("legacyUncertain", uncertainGroupText(blocker));
  // S-272: an earlier ticket says what settles it (its own sentence by blocker id); an older server's "legacy" keeps its line.
  const legacyKey = blocker.kind === "legacy" && legacyKeyOf(blocker.id);
  if(blocker.kind === "work" && blocker.families?.length){
    const separator=lang()==="zh-TW"?"、":", ";
    const text=requestContextControlText("workFamilies",(blocker.labels||[]).join(separator),blocker.families.map(family=>requestContextControlText(`family-${family}`)).join(separator));
    const joiner=lang()==="zh-TW"?"":" ";
    return text+(blocker.unknownEnd?joiner+requestContextControlText("unknownEnd"):"")
      +(blocker.families.includes("unknown")?joiner+requestContextControlText("unknownHint"):"");
  }
  return requestContextControlText(legacyKey || (blocker.kind === "owners" && blocker.ownerCause ? blocker.ownerCause === "work" ? "ownersWork" : "ownersUpdate" : blocker.kind), (blocker.labels || []).join(lang() === "zh-TW" ? "、" : ", "));
}
export function RequestContextBlocked({ state, onCheck, onResolve, busy = false, settingsLink = false }) {
  // S-272: before the first attempt it shows what an On would wait for (Check runs the same inspection as the attempt).
  const [acting, setActing] = useState("");
  // Prism on #4642: the latest status and whether the card is still here, for a confirm that is still open. (Hooks stay
  // above the early return.)
  const latest = useRef(null), alive = useRef(true), open = useRef(null);
  latest.current = { state, canAcknowledge: !!(state?.canChange && onResolve) };
  // true: still offered with the warning the owner read; "changed": offered, but its warning is not the one they agreed to
  // (they must read the new one and press again); false: no longer offered to them.
  const offers = (agent, action, meaning) => {
    if (!alive.current || !latest.current.canAcknowledge) return false;
    const now = (latest.current.state?.blockers || []).filter(b => b.kind === "owners" && b.ownerCause === "work")
      .flatMap(b => b.agents || []).find(a => a.id === agent.id && agentHas(a, action));
    return !now ? false : agentConfirmBody(now, action) === meaning ? true : "changed";
  };
  useEffect(() => () => { alive.current = false; if (open.current?.id != null) answerConfirm(open.current.id, false); }, []);
  useEffect(() => {
    const asking = open.current;
    const stand = asking?.id != null ? offers(asking.agent, asking.action, asking.meaning) : true;
    if (stand !== true) { answerConfirm(asking.id, false); toast(requestContextControlText(stand === "changed" ? "agentChanged" : "agentWithdrawn", asking.agent.label), false, { detail: true }); }
  }, [state, onResolve]);
  const before = !state?.everActivated && !state?.attempted;
  if (!state || before && !(state.blockers || []).length) return null;
  const ownerAgents = [...new Map((state.blockers || []).filter(b => b.kind === "owners" || b.kind === "work").flatMap(b => b.agents || []).map(a => [a.id, a])).values()];
  const listed = (state.blockers || []).filter(b => !isUncertain(b)), uncertain = (state.blockers || []).filter(isUncertain);
  const all = uncertain.find(isUncertainAll), groups = uncertain.filter(b => !isUncertainAll(b)), canAcknowledge = !!(state.canChange && onResolve);
  // M-3965: an agent with a way out gets its own row; only someone who may change this card (the verified owner) sees its
  // buttons, and each call keeps its own permission.
  const rowsOf = (blocker) => blocker.kind === "owners" && blocker.ownerCause === "work" ? (blocker.agents || []).filter(agent => agent.actions?.length) : [];
  const act = async ({ agent, action }) => {
    if (acting) return;
    setActing(`${agent.id}:${action}`);
    try {
      const meaning = agentConfirmBody(agent, action);
      if (await runAgentAction(agent, action, { still: () => offers(agent, action, meaning), opened: (id) => { open.current = id == null ? null : { id, agent, action, meaning }; } })) await onCheck?.();
    } finally { if (alive.current) setActing(""); }
  };
  return html`<div class="request-context-blocked">
    <p>${requestContextControlText(state.phase === "draining" ? "draining" : state.everActivated ? "recoveryBlocked" : before ? "blockedBefore" : "blocked")}</p>
    ${state.enableFailed ? html`<p class="notice warn" role="alert">${requestContextControlText("failed")}</p>` : null}
    ${listed.map(blocker => html`<div key=${blocker.id}>${(rowsOf(blocker).length ? requestContextBusyLines(blocker, { rows: true }) : requestContextBlockerLines(blocker)).map(line => html`<p>${line}</p>`)}
      ${rowsOf(blocker).length ? html`<ul class="request-context-uncertain-list request-context-agent-list">${rowsOf(blocker).map(agent => html`<li key=${agent.id}><span>${requestContextAgentLine(agent)}</span>
        ${canAcknowledge ? html`<span class="request-context-agent-buttons">${agent.actions.map(action => html`<button type="button" key=${action} class=${`btn btn-sm ${action === "stop" || action === "restart" ? "btn-danger" : ""}`}
          aria-label=${requestContextControlText(`agent-${action}-name`, agent.label)}
          disabled=${busy || !!acting} onClick=${() => act({ agent, action })}>${requestContextControlText(`agent-${action}`)}</button>`)}</span>` : null}</li>`)}</ul>` : null}
      ${blocker.action === "stop-waiting" ? html`<p>${requestContextControlText("waitBody")}</p>` : null}</div>`)}
    ${groups.length ? html`<div class="request-context-uncertain"><p>${requestContextControlText("uncertainIntro")}</p>
      ${all && canAcknowledge ? html`<div class="request-context-actions"><button type="button" class="btn btn-sm" disabled=${busy} onClick=${() => onResolve(all)}>${requestContextControlText("acknowledgeAll", all.count)}</button></div>` : null}
      <ul class="request-context-uncertain-list">${groups.map(group => html`<li key=${group.id}><span>${uncertainGroupParts(group)[0]}${uncertainGroupParts(group).length > 1 ? html`<span class="request-context-uncertain-when">${uncertainGroupParts(group).slice(1).map((part, i, all) => html`<span class="request-context-nowrap">${part}${i < all.length - 1 ? " ·" : ""}</span>${i < all.length - 1 ? " " : ""}`)}</span>` : null}</span>
        ${canAcknowledge ? html`<button type="button" class="btn btn-sm" disabled=${busy} title=${requestContextBlockerText(group)} onClick=${() => onResolve(group)}>${requestContextControlText("acknowledge")}</button>` : null}</li>`)}</ul></div>` : null}
    ${!state.everActivated ? html`<p class="note">${requestContextControlText("previous")}</p>` : null}
    <div class="request-context-actions">
      ${(state.blockers || []).some(b => b.action === "inspect" && b.kind === "legacy") ? html`<a class="btn btn-sm" href="/ui/fleet/authorizations">${requestContextControlText("inspect")}</a>` : null}
      ${listed.map(blocker => blocker.action === "inspect"
        ? null   // S-272: one Authorizations link, for earlier held requests only; agents and the update have their own links below
        : state.canChange && onResolve && blocker.action ? html`<button key=${blocker.id} type="button" class=${`btn btn-sm ${["stop-work", "stop-waiting", "retire"].includes(blocker.action) ? "btn-danger" : ""}`} disabled=${busy}
          title=${requestContextBlockerText(blocker)} onClick=${() => onResolve(blocker)}>${requestContextControlText(blocker.action)}${blocker.kind === "work" && blocker.families?.length && blocker.labels?.length ? ` · ${blocker.labels.join(lang() === "zh-TW" ? "、" : ", ")}` : ""}</button>` : null)}
      ${(state.blockers || []).some(b => b.kind === "update") ? html`<a class="btn btn-sm" href=${settingsPath(SETTINGS_SECTIONS.includes("updates") ? "updates" : "advanced") + "#settings-update"}>${requestContextControlText("viewUpdate")}</a>` : null}
      ${ownerAgents.map(agent => html`<a class="btn btn-sm" key=${agent.id} href=${detailsPath(agent.id)}>${requestContextControlText("viewOwners")}${ownerAgents.length > 1 ? ` · ${agent.label}` : ""}</a>`)}
      ${onCheck ? html`<button type="button" class="btn btn-sm" disabled=${busy} onClick=${onCheck}>${requestContextControlText("check")}</button>` : null}
      ${settingsLink ? html`<a class="btn btn-sm" href="/settings/access#request-context">${requestContextControlText("open")}</a>` : null}
    </div>
  </div>`;
}
async function writeControl(lease, input) {
  if (input.action !== "check") return confirmedWrite("/api/settings/request-context", { body: input, label: requestContextControlText("title") });
  const response = await lease.fetch("/api/settings/request-context", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
  return { ok: response.ok, status: response.status, body: await response.json() };
}
/** Passive Needs-you payload, from the same owner status as Settings. No background GET or timer. */
export function RequestContextNeed({ item, footer = null }) {
  const lease = useLease(`request-context-need:${item.id}`), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false), writing = useRef(false);
  const state = item.requestContextCutover;
  useEffect(() => { setFailed(false); }, [state?.revision]);
  const change = async (blocker = null) => {
    if (writing.current || failed || !state || blocker && !state.canChange) return;
    writing.current = true; setBusy(true); setFailed(false);
    try {
      if(blocker?.action==="acknowledge" && !await confirmAcknowledge(blocker))return;
      if (["stop-work", "stop-waiting"].includes(blocker?.action) && !await confirmStopWork(blocker.action, state.goBack)) return;
      if (blocker?.action === "retire" && !await confirmRetire(state)) return;
      const input = blocker ? { revision: state.revision, action: "resolve", blockerId: blocker.id, resolution: blocker.action } : { revision: state.revision, action: "check" };
      const response = await writeControl(lease, input);
      if (!lease.current()) return;
      if (!response.ok && response.status !== 409) throw Error("refused");
    } catch { if (lease.current()) setFailed(true); }
    finally { writing.current = false; if (lease.current()) setBusy(false); }
  };
  return html`<article class="card request-context-need"><h3>${requestContextControlText("title")}</h3>
    <${RequestContextBlocked} state=${state} settingsLink=${true} busy=${busy || failed} onCheck=${() => change()} onResolve=${state?.canChange ? change : null} />
    ${state && !state.canChange ? html`<${AuthorizeChip} />` : null}
    ${failed ? html`<p class="notice warn" role="alert">${requestContextControlText("failed")}</p>` : null}
    ${footer}
    </article>`;
}
/** M-3897: Retire says what it does, and that it ends Go back for the latest update when that is still offered (Sentinel's contract). */
async function confirmRetire(state) {
  const goBack = state?.goBack ? "\n\n" + requestContextControlText("retireGoBack", clockFormat({ dateStyle: "medium", timeStyle: "short", timeZone: state.goBack.timeZone }, "en").format(new Date(state.goBack.availableUntil))) : "";
  return confirmDialog({ title: requestContextControlText("retireTitle"), message: requestContextControlText("retireBody") + goBack, confirmLabel: requestContextControlText("retire"), danger: true });
}
async function confirmStopWork(action, goBack) { return confirmDialog({ title: requestContextControlText(action === "stop-waiting" ? "waitTitle" : "stopTitle"), message: requestContextControlText(action === "stop-waiting" ? "waitBody" : "stopBody") + (action === "stop-work" && goBack ? "\n\n" + requestContextControlText("stopGoBack") : ""), confirmLabel: requestContextControlText(action), danger: true }); }
export function RequestContextSettings() {
  const lease = useLease("request-context-control"), [state, setState] = useState(undefined), [failed, setFailed] = useState(false), [busy, setBusy] = useState(false);
  const toggle = useRef(null);
  useEffect(() => { if (toggle.current) toggle.current.indeterminate = failed; }, [failed, state]);
  const writing = useRef(false), lastRevision = useRef(-1), { requestContextCutover: pushed } = useStore(appStore);
  const accept = value => {
    if (value !== null) {
      if (!Number.isSafeInteger(value?.revision) || value.revision < lastRevision.current) return;
      lastRevision.current = value.revision;
    }
    setState(value); setFailed(false);
  };
  const load = async () => {
    try {
      const response = await lease.fetch("/api/settings/request-context"), value = response.status === 404 ? null : await response.json();
      if (!lease.current()) return;
      if (response.status !== 404 && !response.ok) throw Error("unavailable");
      accept(value);
    } catch { if (lease.current()) setFailed(true); }
  };
  useEffect(() => { void load(); }, [lease]);
  useEffect(() => { if (pushed !== undefined && lease.current()) accept(pushed); }, [pushed, lease]);
  const change = async (action, blocker = null) => {
    if (writing.current || failed || !state || action !== "check" && !state.canChange) return;
    if (action === "enable" && state.enableUnavailable) return;
    writing.current = true; setBusy(true); setFailed(false);
    try {
      if (action === "enable" && !await confirmDialog({ title: requestContextControlText("enableTitle"), message: requestContextControlText("floorBefore") + (state.goBack ? "\n\n" + requestContextControlText("goBack", clockFormat({ dateStyle: "medium", timeStyle: "short", timeZone: state.goBack.timeZone }, "en").format(new Date(state.goBack.availableUntil))) : "") + (state.restartCount ? "\n\n" + requestContextControlText("restart", state.restartCount) : ""), confirmLabel: requestContextControlText("enable"), danger: true })) return;
      if(blocker?.action==="acknowledge" && !await confirmAcknowledge(blocker))return;
      if (["stop-work", "stop-waiting"].includes(blocker?.action) && !await confirmStopWork(blocker.action, state.goBack)) return;
      if (blocker?.action === "retire" && !await confirmRetire(state)) return;
      if (action === "disable" && !await confirmDialog({ title: requestContextControlText("confirmTitle"), message: requestContextControlText("confirmBody"), confirmLabel: requestContextControlText("confirm"), danger: false })) return;
      if (!lease.current()) return;
      const response = await writeControl(lease, blocker ? { revision: state.revision, action: "resolve", blockerId: blocker.id, resolution: blocker.action } : { revision: state.revision, action });
      if (!lease.current()) return;
      if (response.status === 409) { await load(); return; }
      if (!response.ok) throw Error("refused");
      const value = response.body; if (lease.current()) accept(value);
    } catch { if (lease.current()) setFailed(true); }
    finally { writing.current = false; if (lease.current()) setBusy(false); }
  };
  if (state === null) return null;
  const locked = !!state && state.enableUnavailable && !state.everActivated && !state.enabled;
  return html`<section id="request-context" class="card request-context-control"><h2>${requestContextControlText("title")}</h2>
    ${state ? html`<label class="check request-context-toggle"><input type="checkbox" class="s-ui-toggle" ref=${toggle} aria-checked=${failed ? "mixed" : state.enabled ? "true" : "false"} checked=${!failed && state.enabled}
      disabled=${busy || failed || !state.canChange || state.phase === "draining" || !state.enabled && state.enableUnavailable} onChange=${event => { event.target.checked = state.enabled; void change(state.enabled ? "disable" : "enable"); }} />
      <span>${requestContextControlText("title")}</span></label>
      ${!state.enabled && state.enableUnavailable ? html`<p role="status">${requestContextControlText("enableUnavailable")}</p>` : null}
      ${failed ? html`<p role="status">${requestContextControlText("unknown")}</p>`
        // M-3963: while this version can't turn it on at all, what an On would wait for is nothing anyone can act on.
        : locked ? html`<p class="note">${requestContextControlText("previous")}</p>`
        : ["blocked", "draining"].includes(state.phase) ? html`<${RequestContextBlocked} state=${state} busy=${busy || failed} onCheck=${() => change("check")} onResolve=${state.canChange ? blocker => change("resolve", blocker) : null} />`
        : html`<p role="status">${requestContextControlText(state.phase === "off" && !state.everActivated ? "offBefore" : state.phase)}</p>`}
      ${!state.everActivated && !state.enabled && state.enableUnavailable ? null : html`<p class="notice warn">${requestContextControlText(state.everActivated ? "floor" : "floorBefore")}</p>`}
      ${!state.canChange ? html`<${AuthorizeChip} />` : null}` : !failed ? html`<p>${requestContextControlText("loading")}</p>` : null}
    ${failed ? html`<p class="notice warn" role="alert">${requestContextControlText(state ? "failed" : "error")}</p><button class="btn btn-sm" type="button" disabled=${busy} onClick=${load}>${requestContextControlText("check")}</button>` : null}
  </section>`;
}
