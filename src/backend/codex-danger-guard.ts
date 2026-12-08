/**
 * M-4271: AgEnD's dangerous-command guard (M-4269, fleet rule 00e0086b) for Codex instances.
 *
 * Codex runs a PreToolUse hook only once it is trusted: `[hooks.state."<source>:pre_tool_use:<group>:<handler>"]`
 * with `trusted_hash` = Codex's own hash of the hook. AgEnD writes the hook and that trust record for its own hook
 * only, into the instance's private config.toml (its CODEX_HOME). The person's ~/.codex is never written, a repo's
 * `.codex` hooks stay untrusted, and nothing like --dangerously-bypass-hook-trust is used. Never hooks.json: in the
 * instance home that name can be a link into ~/.codex.
 *
 * The hash is Codex's (codex-rs hooks `version_for_toml` + `hook_hash`, verified against `hooks/list` currentHash on
 * 0.169 and 0.174): sha256 of the compact JSON, keys sorted, of
 * `{event_name: "pre_tool_use", matcher, hooks: [{type: "command", command, timeout, async: false}]}`.
 *
 * Not covered: a config with the hooks feature off (left out and logged), a managed policy that allows managed hooks
 * only (requirements.toml; not visible here), and Windows (see installDangerGuard). The script reads Codex's input as
 * `tool_name: "Bash"` with a string `tool_input.command` (0.169, 0.174); any other shape is allowed and logged
 * ("Bash input without a command"), so a Codex that changes it fails open and the log shows it.
 */
import { createHash } from "node:crypto";
import { parse as parseToml } from "smol-toml";

export const CODEX_DANGER_GUARD_TIMEOUT = 10;

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
const sortKeys = (v: Json): Json => Array.isArray(v) ? v.map(sortKeys)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys(v[k])])) : v;

/** Codex's trusted_hash for one PreToolUse group holding one command handler. */
export function codexPreToolUseHash(matcher: string, command: string, timeout = CODEX_DANGER_GUARD_TIMEOUT): string {
  const identity = { event_name: "pre_tool_use", matcher, hooks: [{ type: "command", command, timeout, async: false }] };
  return "sha256:" + createHash("sha256").update(JSON.stringify(sortKeys(identity))).digest("hex");
}

const isTable = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date);

/**
 * Appends AgEnD's guard hook and its trust record to an instance config.toml.
 * `configPath` is the config's path as Codex names it (CODEX_HOME resolved, + "/config.toml"): it is part of the key.
 * Returns the new content, or a reason it was left out (the content then stays as it was). Never throws.
 */
export function withCodexDangerGuard(content: string, configPath: string, command: string):
  { content: string } | { skipped: string } {
  try {
    let before: Record<string, unknown>;
    try { before = parseToml(content) as Record<string, unknown>; } catch { return { skipped: "config.toml does not parse" }; }
    // Codex runs no hook when the hooks feature is off (`hooks`, or the legacy `codex_hooks` when `hooks` is unset;
    // checked on 0.174). The person's setting stays; the guard is left out and the log says so.
    const features = isTable(before.features) ? before.features : {};
    const enabled = "hooks" in features ? features.hooks : features.codex_hooks;
    if (enabled === false) return { skipped: `hooks are turned off in config.toml ([features] ${"hooks" in features ? "hooks" : "codex_hooks"} = false)` };
    const hooks = before.hooks;
    if (hooks !== undefined && !isTable(hooks)) return { skipped: "hooks in config.toml is not a table" };
    const existing = isTable(hooks) ? hooks.PreToolUse : undefined;
    if (existing !== undefined && !Array.isArray(existing)) return { skipped: "hooks.PreToolUse in config.toml is not a list" };
    // The person's own PreToolUse groups keep their places; ours is the next one.
    const group = Array.isArray(existing) ? existing.length : 0;
    const key = `${configPath}:pre_tool_use:${group}:0`;
    const hash = codexPreToolUseHash("Bash", command);
    const base = content.length && !content.endsWith("\n") ? `${content}\n` : content;
    const next = `${base}\n# AgEnD safety guard (find -delete, cd on a variable that may be empty). Rebuilt at every launch.\n`
      + `[[hooks.PreToolUse]]\nmatcher = "Bash"\n\n[[hooks.PreToolUse.hooks]]\ntype = "command"\n`
      + `command = ${JSON.stringify(command)}\ntimeout = ${CODEX_DANGER_GUARD_TIMEOUT}\n\n`
      + `[hooks.state.${JSON.stringify(key)}]\ntrusted_hash = ${JSON.stringify(hash)}\n`;
    // Parse it back: an inline `hooks = {…}`, a `PreToolUse = […]` array or an existing state entry makes the append
    // invalid or ambiguous, and then the guard is left out rather than the config broken.
    let after: Record<string, unknown>;
    try { after = parseToml(next) as Record<string, unknown>; } catch { return { skipped: "config.toml layout does not allow appending the hook" }; }
    const ours = isTable(after.hooks) && Array.isArray(after.hooks.PreToolUse) ? after.hooks.PreToolUse[group] : undefined;
    const handler = isTable(ours) && Array.isArray(ours.hooks) && ours.hooks.length === 1 ? ours.hooks[0] : undefined;
    const state = isTable(after.hooks) && isTable(after.hooks.state) ? after.hooks.state[key] : undefined;
    if (!isTable(ours) || ours.matcher !== "Bash" || Object.keys(ours).length !== 2 || !isTable(handler)
      || handler.type !== "command" || handler.command !== command || handler.timeout !== CODEX_DANGER_GUARD_TIMEOUT
      || Object.keys(handler).length !== 3 || !isTable(state) || state.trusted_hash !== hash || Object.keys(state).length !== 1) {
      return { skipped: "config.toml did not read back as written" };
    }
    return { content: next };
  } catch (e) {
    return { skipped: `guard error ${String((e as Error)?.message ?? e).slice(0, 200)}` };
  }
}
