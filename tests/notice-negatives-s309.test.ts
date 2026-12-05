/**
 * S-309 (M-4164, rule 7093bf80): user-facing notices say what happened or what to do, in positive words. A negative
 * stays only when it is the fact itself, once. These keys were rewritten from stacked or defensive negatives; the
 * guard keeps them from drifting back, and the pins hold the wordings the leader ruled on (en + zh-TW).
 */
import { afterEach, describe, expect, it } from "vitest";
import { setLocale, t } from "../src/locale.js";

const REWRITTEN = ["inst.context_lost", "inst.mcp_never_connected_auto", "inst.mcp_never_connected_manual", "inst.mcp_connected_late", "inst.unrecognised_prompt", "inst.dialog_parked_hold", "inst.dialog_parked_claude_repo_trust", "interactive.self_assist", "card.stopped", "inst.backend_unreachable", "fleet.cli_unsupported", "delivery.handoff_unverified_after_restart", "delivery.restart_blocked", "delivery.expired", "storm.recovered", "storm.timed_out", "interaction.suspected", "inst.cli_update_needed", "kiro3.classic", "codex.precaution.new_chat_confirm", "codex.policy_recourse.handoff_failed", "classic.mode_menu_failed", "classic.backend_menu_failed", "menu.click_stale", "visibility.save_failed", "backend.refused", "backend.changed", "backend.model_menu_empty", "model.switch_mismatch", "model.unknown_name", "model.switch_not_sent", "steer.unsupported", "steer.unsupported_launch", "btw.unsupported", "compact.unsupported_version", "compact.instructions_ignored", "compact.instructions_too_long", "slash.ack_failed", "slash.reply_failed", "login.recovered_none", "login.recover_pending", "login.install_by_name", "login.install_on_host", "login.profile_host_only", "login.web_token_dm_failed", "login.tunnel_dm_failed", "login.tunnel_failed", "login.web_link_failed", "login.web_token_failed", "login.web_cleanup_failed", "login.remote_unsupported_agent_cli", "dashboard.private_failed", "dashboard.private_failed_tg_nolink", "dashboard.link_failed", "web.guest_nothing", "web.guest_not_set_up", "web.resend_code", "signin.totp_notice_paused", "hub_sharing.pending", "hub_sharing.uncertain", "hub_sharing.shared", "hub_sharing.classic", "hub.room.clockSkew", "hub.hold.hub-incomplete", "hub_fleet_update.rolled-back", "hub_update.changed", "hub_update.expired", "update.chatcard.back", "update.chatcard.noWayBack", "update.offer.cant", "update.failure.network", "update.failure.shell", "update.preflight.refused", "update.preflight.code.not-service", "host_cli.update", "host_cli.update_latest", "general_location.offline", "general_location.confirm_windows", "general_location.input_not_replayed", "general_location.exit_unconfirmed", "general_location.start_failed", "native_pane.fresh_started", "native_pane.codex_fresh_started", "native_pane.exit_unconfirmed", "settings_confirm.result.request_context_blocked", "request_context_control.ackBody", "request_context_control.ackManyBody", "needs.task_reply_empty", "kiro_migrate.expired", "office_packs.expired", "claude.usage_credits.hint_request", "liveness.what_quiet", "liveness.what_crashed", "liveness.what_prompt", "liveness.kind_prompt", "usage.hint.statusline_token_now", "usage.hint.statusline_token_minutes", "usage.hint.statusline_token_hours", "usage.error.rate_limited_transient", "usage.capacity.not_enough", "setup.platform_general.skipped", "qs.mode_web_chosen", "cli.setup_required", "launchers.restart_not_running", "launchers.dash_not_up", "config_history.no_history", "eventlog.locked", "eventlog.unopenable", "eventlog.abi", "startfail.restored_banner", "bugreport.next_link", "bugreport.next_submit"] as const;

/** Defensive or stacked forms the rule names: "not … yet", "nobody", reassurances that nothing changed or was sent. */
const EN_DEFENSIVE = /\byet\b|\bnobody\b|\b[Nn]othing (?:was )?(?:changed|sent|created|written|opened|updated)\b|no input was replayed|\bNOT\b|not (?:re-?)?sent again|not deleted/;
const ZH_DEFENSIVE = /還沒|尚未|不需要|無需|沒人|沒有任何變更|什麼都沒改|沒有重送|不會重送|未經.*不會|沒有刪除/;

afterEach(() => setLocale("en"));

describe("S-309: rewritten notices carry no defensive negatives", () => {
  it.each(REWRITTEN)("%s (en + zh-TW)", (key) => {
    setLocale("en");
    const en = t(key);
    expect(en).not.toBe(key);
    expect(en).not.toMatch(EN_DEFENSIVE);
    setLocale("zh-TW");
    const zh = t(key);
    expect(zh).not.toBe(key);
    expect(zh).not.toMatch(ZH_DEFENSIVE);
  });
});

describe("S-309: the leader's rulings, pinned to the byte", () => {
  const pin = (key: string, args: string[], en: string, zh: string) => {
    setLocale("en"); expect(t(key, ...args)).toBe(en);
    setLocale("zh-TW"); expect(t(key, ...args)).toBe(zh);
  };
  it("#10 backend outage: AgEnD restarts them; a second notice after the retries end", () => pin("inst.backend_unreachable", ["kiro", "timeout"],
    "🌐 `kiro` backend unreachable — timeout\nEvery instance on this backend is affected; sessions are kept, and AgEnD starts them again by itself once the backend answers. This notice is sent once per outage; if the outage outlasts the automatic retries (about an hour), a second notice asks you to start them.",
    "🌐 `kiro` 後端無法連線 — timeout\n此後端上的所有 Agent 都受影響；工作階段會保留，後端恢復後 AgEnD 會自己重新啟動它們。此通知每次故障只發一次；若故障超過自動重試的時間（約一小時），會再通知你手動啟動。"));
  it("#11 a CLI that cannot run them: they could not start", () => pin("fleet.cli_unsupported", ["kiro", "w1, w2"],
    "⛔ Couldn't start (kiro): w1, w2\nStart them again after changing the CLI or the configuration.",
    "⛔ 無法啟動（kiro）：w1, w2\n換了 CLI 或修改設定之後，再啟動它們。"));
  it("#12 the reason survives: the ❌ reaction has no tooltip", () => pin("delivery.handoff_unverified_after_restart", ["2", "dev"],
    "⚠️ dev restarted while 2 message(s) you sent were waiting in its CLI's queue; whether it took them is unknown (marked ❌). Send them again if you still need them.",
    "⚠️ dev 重新啟動時，你傳的 2 則訊息還在它的 CLI 佇列中，是否已處理無法確認（已標 ❌）。還需要的話請再傳一次。"));
  it("#19 Kiro 3 without Classic: the agent can't start", () => pin("kiro3.classic", ["3.0.0"],
    "Kiro CLI 3.0.0 dropped Classic, so this agent can't start; its saved conversation is kept. Use Kiro CLI 2.x to continue, or migrate this agent on 2.x before upgrading to 3.x.",
    "Kiro CLI 3.0.0 已移除 Classic，所以這個 Agent 無法啟動，已存的對話都保留。要繼續使用，請改用 Kiro CLI 2.x；或先在 2.x 把這個 Agent 遷移到新介面，再升級到 3.x。"));
  it("#29 the model dialog named another model: AgEnD answered No", () => pin("model.switch_mismatch", ["alpha", "Haiku 5.5", "opus"],
    "⚠️ alpha stays on its current model: Claude offered “Haiku 5.5” instead of `opus`, so AgEnD answered No.",
    "⚠️ alpha 維持目前的模型：Claude 要切換的是「Haiku 5.5」而不是 `opus`，所以 AgEnD 選了「否」。"));
  it("#56 guest sign-in in a group: an admin sets it up", () => pin("web.guest_not_set_up", [],
    "Guest web sign-in in this group needs an admin to set it up: turn it on and choose which agents guests may use.",
    "這個群組的訪客網頁登入要由管理員設定：開啟它，並選好訪客可以使用的 Agent。請洽管理員。"));
  it("#72 an update that could not finish: try again once the cause is fixed (no host-command detour, #3326)", () => pin("update.failure.shell", [],
    "AgEnD could not finish the update automatically. Once the cause is fixed, try the update again.",
    "AgEnD 無法自動完成更新。排除原因後，請再試一次更新。"));
  it("#91 asking an admin for usage credits: only what is known", () => pin("claude.usage_credits.hint_request", [],
    "Asks your admin; the request itself is free", "向管理員申請，申請本身免費"));
  it("#102 web only keeps the useful fact, positively", () => pin("qs.mode_web_chosen", [],
    "Web only: you'll use AgEnD from the web dashboard, and the bot-token step is skipped.",
    "只用網頁：之後都在網頁儀表板使用 AgEnD，並略過 bot token 步驟。"));
  it("review #4830: an admin turns request-based approvals on again after the listed items", () => pin("settings_confirm.result.request_context_blocked", [],
    "Finish the items in Settings → Access & security, then turn this on again.",
    "請先完成「設定 → 存取與安全」列出的項目，再重新開啟。"));
  it("review #4830: General's held input — resend a failed one, check an uncertain one first", () => {
    pin("general_location.input_not_replayed", [],
      "General went offline or moved before this was confirmed. Resend it only if it shows failed; if it is uncertain, check whether it already ran first.",
      "General 在確認之前離線或移動了。只有顯示失敗時才重送；結果不明的，請先確認是否已經執行。");
    for (const key of ["general_location.offline", "general_location.confirm_windows"]) {
      setLocale("en"); expect(t(key, "PC")).toMatch(/resend .*failed.*check .*uncertain/i);
      setLocale("zh-TW"); expect(t(key, "PC")).toMatch(/失敗.*再送一次.*結果不明.*先確認/);
    }
  });
  it("review #4830: the Hub clock warning — not delivered; delivered only if a retry succeeds before expiry", () => pin("hub.room.clockSkew", [],
    "This computer's clock may differ from the Hub's, or the request arrived too late, so the question has not reached the agent. Check both clocks; it reaches the agent if a Hub retry succeeds before it expires.",
    "這台電腦與 Hub 的時鐘可能不同，或問題送達得太晚，所以問題沒有交給 Agent。請檢查兩邊的時間；若 Hub 在問題到期前重試成功，問題就會交給 Agent。"));
  it("Needs you: one checklist fact for the person deciding (no 'not wrapped up', no 'no result')", () => {
    pin("needs.task_checklist", ["1", "3"], "1 of 3 checklist items ticked", "清單已勾 1/3 項");
    for (const gone of ["needs.task_gap", "needs.task_gap_unchecked", "needs.task_gap_no_result", "needs.task_gap_join"]) {
      setLocale("en"); expect(t(gone)).toBe(gone);
    }
  });
});
