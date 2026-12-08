/**
 * M-4272: carry the person's own Codex hook trust into an instance's CODEX_HOME.
 *
 * Codex keys a hook's trust by its source file's path: `[hooks.state."<file>:<event>:<group>:<handler>"]` with
 * `trusted_hash` (and `enabled = false` for a hook the person switched off). An instance home links `hooks.json` into
 * ~/.codex and copies `config.toml`, so the person's records name ~/.codex paths and every hook they trusted reads as
 * untrusted there: Codex starts on "Hooks need review" at every launch.
 *
 * For each of the person's records on ~/.codex/hooks.json or ~/.codex/config.toml, the same record is added under the
 * instance's path for the same file. The hash is copied as it is, so it still binds the hook's exact content: a hook
 * that is new or changed since they trusted it stays untrusted, as in their own Codex. Rules (Fable, M-4272):
 *   1. A record is carried only when its event:group:handler exists in the person's own file now. A stale record for
 *      a group they removed could otherwise land on a group AgEnD appends (the danger guard) and switch it off.
 *   2. AgEnD's own records are written after this and win.
 *   3. A carried key never replaces one already present.
 * hooks.json is carried only when the instance's hooks.json resolves to the person's file. ~/.codex is never written.
 */
import { parse as parseToml } from "smol-toml";

const isTable = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date);

/** `pre_tool_use` → `PreToolUse`: the key's event as the hooks table names it. */
const eventTable = (event: string) => event.split("_").map(w => w.charAt(0).toUpperCase() + w.slice(1)).join("");

/** One hook source as the person has it now, and the paths Codex may have named it by. */
export interface HookSource {
  /** The paths the person's records may use for this file (as given and resolved). */
  sharedPaths: string[];
  /** The path Codex names this file by in the instance (resolved CODEX_HOME + file name). */
  instancePath: string;
  /** The file's `hooks` table as the person has it now (config.toml's `hooks`, hooks.json's `hooks`), or undefined. */
  hooks: unknown;
}

function handlerExists(hooks: unknown, event: string, group: number, handler: number): boolean {
  if (!isTable(hooks)) return false;
  const groups = hooks[eventTable(event)];
  if (!Array.isArray(groups)) return false;
  const g = groups[group];
  return isTable(g) && Array.isArray(g.hooks) && isTable(g.hooks[handler]);
}

/**
 * Appends the carried records to an instance config.toml. Returns the new content and what was carried, or the
 * content unchanged with the reason nothing was. Never throws.
 */
export function withCarriedHookTrust(content: string, sources: HookSource[]):
  { content: string; carried: string[]; skipped: string[] } {
  const unchanged = (why: string) => ({ content, carried: [], skipped: [why] });
  try {
    let parsed: Record<string, unknown>;
    try { parsed = parseToml(content) as Record<string, unknown>; } catch { return unchanged("config.toml does not parse"); }
    const hooks = isTable(parsed.hooks) ? parsed.hooks : undefined;
    const state = hooks && isTable(hooks.state) ? hooks.state : undefined;
    if (!state) return { content, carried: [], skipped: [] };
    const records: Array<{ key: string; hash?: string; enabled?: false }> = [];
    const skipped: string[] = [];
    for (const [key, value] of Object.entries(state)) {
      const m = /^(.*):([a-z_]+):(\d+):(\d+)$/.exec(key);
      const source = m ? sources.find(s => s.sharedPaths.includes(m[1]!)) : undefined;
      if (!m || !source) continue; // not one of the person's ~/.codex files: copied as it is, nothing to carry
      const newKey = `${source.instancePath}:${m[2]}:${m[3]}:${m[4]}`;
      if (!handlerExists(source.hooks, m[2]!, Number(m[3]), Number(m[4]))) { skipped.push(`${m[2]}:${m[3]}:${m[4]} is not in the file now`); continue; }
      if (newKey in state || records.some(r => r.key === newKey)) { skipped.push(`${m[2]}:${m[3]}:${m[4]} already has a record`); continue; }
      if (!isTable(value)) continue;
      const hash = typeof value.trusted_hash === "string" ? value.trusted_hash : undefined;
      const enabled = value.enabled === false ? false as const : undefined;
      if (hash === undefined && enabled === undefined) continue;
      records.push({ key: newKey, ...(hash !== undefined ? { hash } : {}), ...(enabled !== undefined ? { enabled } : {}) });
    }
    if (!records.length) return { content, carried: [], skipped };
    const base = content.length && !content.endsWith("\n") ? `${content}\n` : content;
    const next = base + "\n# Your own hook trust from ~/.codex, carried to this instance's paths by AgEnD. Rebuilt at every launch.\n"
      + records.map(r => `[hooks.state.${JSON.stringify(r.key)}]\n`
        + (r.hash !== undefined ? `trusted_hash = ${JSON.stringify(r.hash)}\n` : "")
        + (r.enabled !== undefined ? "enabled = false\n" : "")).join("\n");
    // Read it back: a layout that can't take the tables (an inline `state = {…}`) leaves the config as it was.
    let after: Record<string, unknown>;
    try { after = parseToml(next) as Record<string, unknown>; } catch { return { content, carried: [], skipped: [...skipped, "config.toml layout does not allow appending the records"] }; }
    const afterState = isTable(after.hooks) && isTable(after.hooks.state) ? after.hooks.state : {};
    for (const r of records) {
      const got = afterState[r.key];
      if (!isTable(got) || got.trusted_hash !== r.hash || got.enabled !== r.enabled) {
        return { content, carried: [], skipped: [...skipped, "config.toml did not read back as written"] };
      }
    }
    return { content: next, carried: records.map(r => r.key), skipped };
  } catch (e) {
    return unchanged(`error ${String((e as Error)?.message ?? e).slice(0, 200)}`);
  }
}
