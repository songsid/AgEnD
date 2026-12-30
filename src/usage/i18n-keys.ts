/**
 * Usage copy shared by the server renderers and the browser-only View renderer.
 * Keep this list explicit: the parity test rejects a key missing from either
 * locale surface before a mixed-language release can ship.
 */
export const USAGE_I18N_KEYS = [
  "usage.hint.kiro_account_unknown",
  "usage.hint.kiro_profile_unknown",
  "usage.hint.kiro_region_unknown",
  "usage.hint.kiro_quota_unknown",
  "usage.hint.kiro_bonus_unknown",
  "usage.hint.kiro_unauthorized",
  "usage.hint.kiro_rejected",
  "usage.metric.kiro_trial",
  "usage.metric.kiro_overage",

  "usage.title", "usage.title_plain", "usage.empty_active", "usage.not_logged_in", "usage.default_login", "usage.no_agents",
  "usage.error_fallback", "usage.no_data", "usage.reset.in", "usage.reset.soon",
  "usage.duration.days_hours", "usage.duration.hours_minutes", "usage.duration.minutes",
  "usage.metric.session", "usage.metric.weekly", "usage.metric.monthly", "usage.metric.days_window",
  "usage.metric.named", "usage.metric.named_session", "usage.metric.named_weekly",
  "usage.metric.named_monthly", "usage.metric.named_days", "usage.metric.extra_usage",
  "usage.metric.rate_limit_resets", "usage.ticket_expiry", "usage.metric.credits", "usage.metric.weekly_limit",
  "usage.metric.pay_as_you_go", "usage.metric.bonus_credits", "usage.metric.overage_charges",
  "usage.metric.pay_per_use", "usage.unit.available", "usage.unit.credits",
  "usage.metric.usage_monthly", "usage.note.used_limit_unit", "usage.note.bonus_codes",
  "usage.value.disabled", "usage.value.cap", "usage.value.unlimited", "usage.hint.q_developer_monthly_limit", "usage.note.binding",
  "usage.note.binding_severity", "usage.note.busiest_model", "usage.note.busiest_models",
  "usage.metric.agy_claude_others", "usage.metric.agy_claude_others_session", "usage.metric.agy_claude_others_weekly",
  "usage.metric.agy_account_cap",
  "usage.hint.statusline_now", "usage.hint.statusline_minutes",
  "usage.hint.statusline_token_now", "usage.hint.statusline_token_minutes", "usage.hint.statusline_token_hours", "usage.hint.claude_api_key",
  "usage.hint.login_claude", "usage.hint.login_agy", "usage.hint.no_quota",
  "usage.hint.login_codex", "usage.hint.codex_no_oauth", "usage.hint.login_grok",
  "usage.hint.grok_no_login", "usage.hint.login_kiro", "usage.hint.kiro_signed_out", "usage.hint.claude_managed_source", "usage.hint.claude_token_waiting", "usage.hint.claude_profile_signed_out", "usage.hint.claude_profile_signed_out_chat",
  "usage.hint.token_refreshing", "usage.hint.subscription_no_credit", "usage.hint.no_quota_account",
  "usage.error.unreachable", "usage.error.token_rejected", "usage.error.rate_limited", "usage.error.rate_limited_transient", "usage.stale_rate_limited",
  "usage.stale.expired", "usage.stale.transient", "usage.stale.error", "usage.metric.reset_since",
  "usage.error.http", "usage.error.billing_http", "usage.error.invalid_response",
  "usage.error.invalid_billing_response", "usage.error.invalid_kiro_response",
  "usage.error.claude_token_expired", "usage.error.codex_token_expired",
  "usage.error.codex_usage_refused", "usage.error.codex_profile_usage_refused",
  "usage.error.codex_profile_token_expired", "usage.error.codex_profile_token_rejected",
  "usage.error.grok_expired", "usage.error.grok_response_changed", "usage.error.agy_cap",
  "usage.error.opencode2_ultra", "opencode2.wake_limit",
  "usage.error.agy_subscription_required", "usage.error.agy_access_denied",
  "usage.error.agy_no_refresh", "usage.error.agy_token_expired", "usage.error.agy_login_expired",
  "usage.error.agy_refresh_empty", "usage.error.grok_auth_readonly", "usage.error.grok_no_refresh",
  "usage.error.grok_refresh_unreachable", "usage.error.grok_invalid_refresh", "usage.error.grok_persist",
  // #3066 §1: a weekly quota's measured 100%.
  "usage.capacity.line", "usage.capacity.line_tokens", "usage.capacity.not_enough", "usage.capacity.only_agend", "usage.capacity.mixed",
  "usage.capacity.best_fit_api", "usage.capacity.best_fit_output", "usage.capacity.best_fit_all",
] as const;

export type UsageI18nKey = typeof USAGE_I18N_KEYS[number];
