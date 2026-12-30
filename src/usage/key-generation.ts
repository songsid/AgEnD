/**
 * #4957: the usage keys a page knows grow over releases. A tab opened before an upgrade keeps the renderer and view
 * dictionary it had, and that renderer shows a reference it has no text for as the raw key. The current page reads
 * with `?keys=<USAGE_KEYS_GENERATION>`; any other read gets the references newer than its generation dropped, so the
 * old page shows the row's own text (error or hint) instead. Two readers: /api/ai-usage (usage-api.ts) and
 * /ui/accounts (accounts-view.ts `accountsViewForKeys`). A key added later goes here with the next generation, and the
 * pages send that number (src/ui/shared/usage-dialog.js and src/ui/accounts-view.js `USAGE_KEYS`).
 */
export const USAGE_KEYS_GENERATION = 5;
const USAGE_KEY_GENERATION: ReadonlyMap<string, number> = new Map([
  ["usage.error.codex_profile_token_expired", 1], ["usage.error.codex_profile_token_rejected", 1],
  ["usage.error.codex_usage_refused", 4], ["usage.error.codex_profile_usage_refused", 4],
  ["usage.error.opencode2_ultra", 3], ["opencode2.wake_limit", 3],
  ["usage.error.agy_subscription_required", 2], ["usage.error.agy_access_denied", 2],
  ["usage.metric.agy_account_cap", 5],
]);
/** Whether a page of `generation` has text for this reference (none: nothing to drop). */
export function usageRefKnownTo(ref: { key: string } | undefined, generation: number): boolean {
  return !ref || (USAGE_KEY_GENERATION.get(ref.key) ?? 0) <= generation;
}
/** The key generation a read says its page knows (`?keys=N`); none: 0, a page from before #4957. */
export function usageKeysGeneration(url: URL): number {
  const n = Number(url.searchParams.get("keys"));
  return Number.isInteger(n) && n > 0 ? n : 0;
}
