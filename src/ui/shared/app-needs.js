import { modelSwitchText } from "./model-observation.js";
// #1386 §6.3 (#1408 step 4): browser notifications for "Needs you", per device and opt-in, desktop browsers only.
//
// The list itself is the app store's `needs` (SSE `needs` / the /ui/poll field — no read of its own, #1374). This
// module only watches it, while a signed-in page is open in any panel:
// - a notification only for an item id this page has not seen, and only while the page is hidden (a visible page
//   shows the list; what it showed is seen);
// - a terminal wait (awaiting_input) only once it is ≥ 5 s old, so a dialog AgEnD answers by itself never pings
//   anyone; the list is never delayed;
// - tag = item id, so the same item never stacks; a click focuses the tab and opens that instance's chat.
// The toggle asks Notification.requestPermission() on that click only. Not offered on a phone (the constructor is
// missing or throws there; Discord's notification is the one to rely on) or on a plain-HTTP LAN address.
import { appStore, createStore } from "./app-store.js";
import { register, t } from "./app-i18n.js";
import { dateTimeText } from "./clock-text.js";
// M-3749: a tab that retains an older app-i18n.js still words the missing-MCP item (registered by its consumer, too).
register("app", {
  en: { needs_reason_hub_address: "Hub address", needs_hub_address_verify: "The external address {0} can be opened from outside without email verification. Turn it on so a new browser needs a code first.", needs_hub_address_public: "The Hub was opened from a public network address at {0}, where email verification doesn't apply. If you didn't expect this, check your router's port forwarding and your proxy.", needs_reason_hub_share_blocked: "Shared on the Hub, but can't take questions", needs_hub_share_blocked_acp: "It runs over ACP, so Hub questions can't reach it and end without an answer. Change its execution mode to Terminal (tmux), or stop sharing it.", needs_hub_share_blocked_windows: "It runs in the Windows Runtime, so Hub questions can't reach it and end without an answer. Stop sharing it.", needs_reason_unsent_text: "Unsent text is blocking this agent's messages", needs_unsent_text_step: "Its input box holds unsent text. AgEnD won't type over it, so messages have waited over 10 minutes. On the AgEnD computer, open the agent with agend attach, then send or clear the text. A restart would lose it.", needs_reason_hub_unanswered: "Hasn't answered the last {0} questions from Hub rooms, since {1}", needs_hub_unanswered_step: "Send it a message to see if it responds. This goes away the next time it answers or reacts in a Hub room.", needs_reason_deliveries_held: "Messages are not reaching this agent", needs_deliveries_held_step: "It looks idle, but AgEnD can't confirm it is ready, so its messages have waited over 10 minutes. If this doesn't clear, restart the agent.", needs_reason_connector_signin: "Waiting for an MCP sign-in", needs_connector_signin_detail: "{0}: {1}", needs_connector_signin_step: "connect it in claude.ai's connector settings or the Claude app, signed in to the same account", needs_reason_mcp_missing: "MCP servers missing after an AI account switch", needs_mcp_missing_detail: "{0} ({1} → {2})", needs_mcp_missing_sep: ", ", needs_reason_grok_free_usage: "Grok's free usage is used up. Press Shift+x in its View tab to close the upgrade offer." },
  "zh-TW": { needs_reason_hub_address: "Hub 位址", needs_hub_address_verify: "外部位址 {0} 目前從外部開啟時不需要電子郵件驗證。開啟後，新的瀏覽器必須先輸入驗證碼。", needs_hub_address_public: "有人從公開網路位址開啟了 Hub 的 {0}，這個位址不會要求電子郵件驗證。如果不是你預期的，請檢查路由器的連接埠轉發和反向代理設定。", needs_reason_hub_share_blocked: "已分享到 Hub，但收不到問題", needs_hub_share_blocked_acp: "它以 ACP 執行，收不到 Hub 的問題，所以問題都會直接結束，沒有回答。請把執行模式改成「終端機（tmux）」，或停止分享。", needs_hub_share_blocked_windows: "它在 Windows Runtime 執行，收不到 Hub 的問題，所以問題都會直接結束，沒有回答。請停止分享。", needs_reason_unsent_text: "輸入框裡沒送出的文字擋住了這個 Agent 的訊息", needs_unsent_text_step: "它的輸入框裡有還沒送出的文字，AgEnD 不會蓋掉它，所以訊息已經等了超過 10 分鐘。請在 AgEnD 電腦執行 agend attach 打開這個 Agent，再送出或清掉這段文字。重新啟動會讓這段文字消失。", needs_reason_hub_unanswered: "從 {1} 起，Hub 房間的最近 {0} 個問題都沒有回答", needs_hub_unanswered_step: "傳一則訊息給它，看看有沒有回應。它下次在 Hub 房間回答或用表情回應後，這則就會消失。", needs_reason_deliveries_held: "訊息送不到這個 Agent", needs_deliveries_held_step: "它看起來閒置，但 AgEnD 無法確認它可以接收，訊息已經等了超過 10 分鐘。如果一直沒有恢復，請重新啟動這個 Agent。", needs_reason_connector_signin: "等待 MCP 登入", needs_connector_signin_detail: "{0}：{1}", needs_connector_signin_step: "請用同一個帳號，在 claude.ai 的連接器設定或 Claude App 中連接它", needs_reason_mcp_missing: "切換 AI 帳號後缺少 MCP 伺服器", needs_mcp_missing_detail: "{0}（{1} → {2}）", needs_mcp_missing_sep: "、", needs_reason_grok_free_usage: "Grok 的免費用量已用完。到這個 Agent 的「檢視」分頁按 Shift+x 關閉升級畫面。" },
});

const STORE_KEY = "agend_needs_notify";
const TERMINAL_WAIT_MS = 5000;
const now = () => Date.now();          // item.since is the server's epoch ms: an age compares wall clocks

/** Why notifications cannot be offered here, or "ok". */
export function notifySupport(env = globalThis) {
  if (typeof env.Notification !== "function") return "unsupported";
  const ua = (env.navigator && env.navigator.userAgent) || "";
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return "mobile";
  if (env.isSecureContext === false) return "insecure";
  return "ok";
}

function stored() { try { return localStorage.getItem(STORE_KEY) === "1"; } catch { return false; } }
function store(on) { try { if (on) localStorage.setItem(STORE_KEY, "1"); else localStorage.removeItem(STORE_KEY); } catch { /* this page only */ } }

/** On: chosen on this device and still permitted by the browser. */
export function notifyOn(env = globalThis) {
  return notifySupport(env) === "ok" && stored() && env.Notification.permission === "granted";
}

/**
 * The choice as the page knows it, for every toggle mounted now or later (#1463 review: a toggle that mounted while a
 * permission request was open must still learn its answer). `state`: "on" | "off" | "denied"; `asking` while the
 * browser's permission prompt is open (the toggle is off meanwhile, and a second click asks nothing).
 */
export const notifyStore = createStore({ state: (() => { try { return notifyOn() ? "on" : "off"; } catch { return "off"; } })(), asking: false });
export function refreshNotify(env = globalThis) {
  notifyStore.set((s) => ({ ...s, state: notifyOn(env) ? "on" : s.state === "denied" ? "denied" : "off" }));
}

/** The toggle: asks the browser on this click only. Resolves to the state after it ("on", "denied", "off"). */
export async function setNotify(on, env = globalThis) {
  if (notifyStore.get().asking) return notifyStore.get().state;
  if (!on) { store(false); notifyStore.set({ state: "off", asking: false }); return "off"; }
  if (notifySupport(env) !== "ok") return "off";
  let permission = env.Notification.permission;
  if (permission !== "granted") {
    notifyStore.set((s) => ({ ...s, asking: true }));
    try { permission = await env.Notification.requestPermission(); } catch { permission = "denied"; }
  }
  const state = permission === "granted" ? "on" : "denied";
  store(state === "on");
  notifyStore.set({ state, asking: false });
  return state;
}

export const configDetail = (item) => {
  if (item.modelSwitch) return modelSwitchText(item.modelSwitch);
  // M-3749: the missing MCP servers in the page's language (zh: 「、」 and 「（）」).
  if (item.mcpMissing && Array.isArray(item.mcpMissing.names)) return t("app.needs_mcp_missing_detail", item.mcpMissing.names.join(t("app.needs_mcp_missing_sep")), item.mcpMissing.from, item.mcpMissing.to);
  // M-4600 (#5372): the connectors the turn waits on, and where to connect them.
  if (item.connectorSignin && Array.isArray(item.connectorSignin.connectors)) return t("app.needs_connector_signin_detail", item.connectorSignin.connectors.join(t("app.needs_mcp_missing_sep")), t("app.needs_connector_signin_step"));
  if (item.hubAddress) return t(item.hubAddress.kind === "public" ? "app.needs_hub_address_public" : "app.needs_hub_address_verify", String(item.hubAddress.origin).replace(/^https:\/\//, ""));   // M-5838
  if (item.hubShareBlocked) return t(`app.needs_hub_share_blocked_${item.hubShareBlocked === "windows" ? "windows" : "acp"}`);   // M-5468
  if (item.hubRoomHistory) return t("hubRoomHistoryNeed.text");   // S-1554
  if (item.reason === "deliveries_held") return t("app.needs_deliveries_held_step");   // M-5386
  if (item.reason === "unsent_text") return t("app.needs_unsent_text_step");   // M-5539
  const issue = item.configIssue;
  return issue ? t(`app.config_history_${issue.mode === "fallback" ? "fallback" : issue.time ? "edit" : "no_history"}`, issue.file, issue.line, issue.column, issue.reason, issue.time || "") : item.detail;
};
// M-4350 PR 2 (leader copy PASS, F): a sub-topic due for deletion with uncommitted work — its title names it and where.
register("subTopicNeeds", {
  en: { title: "Sub-topic {0} has uncommitted changes in {1}", body: "It is due to be deleted. Its branch {0} stays either way.",
    files: "Files to commit ({0})", privateFiles: "Some files weren't committed automatically because they may be private. Review them in the worktree and commit them there yourself.",
    keep: "Keep", commit: "Commit to the branch", discard: "Discard", kept: "Kept. The folder stays at {0}.",
    unchecked: "AgEnD can't check what this worktree holds (for example, a nested repository). Discard checks it again: if changes are left, the folder stays. If it's clean, it's deleted. To have it deleted, clean it up in {0} yourself first." },
  "zh-TW": { title: "子主題 {0} 在 {1} 有尚未提交的變更", body: "它即將被刪除。不論選哪一項，分支 {0} 都會保留。",
    files: "將提交的檔案（{0}）", privateFiles: "有些檔案可能含機密，沒有自動提交。請在工作資料夾裡檢查後自行提交。",
    keep: "保留", commit: "提交到分支", discard: "捨棄", kept: "已保留，資料夾仍在 {0}。",
    unchecked: "AgEnD 無法檢查這個 worktree 的內容（例如裡面有另一個儲存庫）。選「捨棄」會再檢查一次。如果還有變更，資料夾會保留。如果沒有，資料夾就會刪除。想刪除的話，請先自行到 {0} 清理。" },
});
register("app", { en: { needs_reason_compatibility: "Automatic compatibility updates", needs_reason_hub_external_spike: "Hub external address" }, "zh-TW": { needs_reason_compatibility: "自動相容性更新", needs_reason_hub_external_spike: "Hub 外部位址" } });
register("hubRoomHistoryNeed", { en: { text: "Agents on this Fleet can now read earlier text messages in the Hub rooms they belong to. When they answer a question in a room, they read only that room. This is now on by default. To turn it off, go to Settings → Hub → Let agents read Hub room history." }, "zh-TW": { text: "這個 Fleet 的 Agent 現在可以讀取自己所在 Hub 房間較早的文字訊息。回答房間裡的提問時，只會讀那個房間。這項功能現在預設開啟。如果要關閉，請到「設定 → Hub → 允許 Agent 讀取 Hub 房間歷史」。" } });
register("app", { en: { needs_reason_hub_room_history: "Hub room history" },
  "zh-TW": { needs_reason_hub_room_history: "Hub 房間歷史" } });
export const reasonText = (item) => item.hubUnanswered
  ? t("app.needs_reason_hub_unanswered", item.hubUnanswered.count > 99 ? "99+" : item.hubUnanswered.count, dateTimeText(new Date(item.since), { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }))
  : item.subTopicPending ? t("subTopicNeeds.title", item.subTopicPending.title, item.subTopicPending.path)
  : t(`app.needs_reason_${item.kiroChoice ? "kiro_choice" : item.reason}`);

let stop = null;

/**
 * Follow the store for the life of the page (full mode only). `open(instance)` is how a click opens a chat.
 * Returns the stop function (for tests); a second start replaces the first.
 */
export function startNeedsNotifier({ open, env = globalThis } = {}) {
  if (stop) stop();
  const seen = new Set();
  const timers = new Map();                       // id → a terminal wait's 5-s check
  const doc = env.document;
  const hidden = () => !!(doc && doc.hidden);
  const notify = (item) => {
    seen.add(item.id);
    if (!notifyOn(env)) return;
    try {
      const n = new env.Notification(item.instance || reasonText(item), { body: item.detail ? `${reasonText(item)}: ${configDetail(item)}` : reasonText(item), tag: item.id });
      n.onclick = () => { try { env.focus && env.focus(); } catch { /* ignore */ } if (open && item.instance) open(item.instance); n.close(); };
    } catch { /* a browser that refuses at the last moment: the list still shows it */ }
  };
  const consider = (items) => {
    const listed = new Set(items.map((i) => i.id));
    for (const [id, h] of timers) if (!listed.has(id)) { clearTimeout(h); timers.delete(id); }
    for (const item of items) {
      if (item.quiet) { seen.add(item.id); continue; }
      if (seen.has(item.id) || timers.has(item.id)) continue;
      if (!hidden()) { seen.add(item.id); continue; }
      const wait = item.type === "awaiting_input" ? TERMINAL_WAIT_MS - (now() - item.since) : 0;
      if (wait > 0) {
        timers.set(item.id, setTimeout(() => {
          timers.delete(item.id);
          const still = (appStore.get().needs || []).find((i) => i.id === item.id);
          if (!still || seen.has(item.id)) return;
          if (hidden()) notify(still); else seen.add(item.id);
        }, wait));
      } else notify(item);
    }
  };
  // Coming back to the page: what is listed now has been seen.
  const onVisible = () => { if (!hidden()) for (const i of appStore.get().needs || []) seen.add(i.id); };
  if (doc && doc.addEventListener) doc.addEventListener("visibilitychange", onVisible);
  consider(appStore.get().needs || []);
  const off = appStore.subscribe((s) => consider(Array.isArray(s.needs) ? s.needs : []));
  stop = () => {
    off();
    if (doc && doc.removeEventListener) doc.removeEventListener("visibilitychange", onVisible);
    for (const h of timers.values()) clearTimeout(h);
    timers.clear();
    stop = null;
  };
  return stop;
}
