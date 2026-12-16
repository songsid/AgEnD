import Database from "better-sqlite3";
import { homedir } from "node:os";
import { join } from "node:path";

export type OpenCodeLimit = "opencode2_ultra" | "opencode2_rate";
const monthly = /^You've reached your monthly Google AI Ultra allowance in third-party apps\./i;
const rate = /^(?:HTTP(?: error)?[ :]+429\b|429\b|too many requests\b|rate[ _-]?limit(?:ed| exceeded| reached)\b)/i;

// Only the error field belongs to the provider. A conversation can quote the same words.
export function openCodeLimit(error: unknown): OpenCodeLimit | null {
  if (!error || typeof error !== "object") return null;
  const { type, status, message } = error as Record<string,unknown>;
  if (typeof type !== "string" || !type.startsWith("provider.")) return null;
  if (type === "provider.quota" && status === 402 && typeof message === "string" && monthly.test(message)) return "opencode2_ultra";
  return type === "provider.quota" || status === 429 || type === "provider.rate_limit" || (typeof message === "string" && rate.test(message)) ? "opencode2_rate" : null;
}

/** At the idle edge read only the last record of the launched session. Never search backwards
 * for a match: a newer user message, success or unrelated error supersedes an old limit. */
export function latestOpenCodeLimit(session: string, since: number,
  file = join(process.env.XDG_DATA_HOME?.trim() || join(homedir(), ".local", "share"), "opencode", "opencode.db"),
): OpenCodeLimit | null | undefined {
  if (!since || !session) return null;
  let db: Database.Database | undefined;
  try {
    db = new Database(file, { readonly:true, fileMustExist:true, timeout:0 });
    const row = db.prepare(`SELECT type, time_created, json_extract(data,'$.outcome') AS outcome, json_extract(data,'$.error') AS error
      FROM session_message WHERE session_id=? ORDER BY seq DESC LIMIT 1`).get(session) as
      { type:string; outcome:string; time_created:number; error:string|null } | undefined;
    if (!row || row.type !== "idle" || row.outcome !== "failed" || row.time_created < since || !row.error) return null;
    return openCodeLimit(JSON.parse(row.error));
  } catch { return undefined; } finally { db?.close(); }
}

// The real 2.5.1 footer remains visible on a failed turn. Only consider the final
// error immediately before an empty composer, never an earlier transcript quote.
export function openCodePaneLimit(pane: string): OpenCodeLimit | null {
  const rows = pane.trimEnd().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!/ctrl\+p commands$/.test(rows.at(-1) ?? "") || /esc (?:again to )?interrupt/.test(rows.at(-1)!)) return null;
  const composer = rows.length - 3;
  if (!/^┃\s*\S+ · /.test(rows[composer] ?? "")) return null;
  if (composer < 3 || rows[composer-1] !== "┃" || rows[composer-2] !== "┃") return null;
  const tail = rows.slice(0,composer-2);
  let start = tail.length-1;
  while (start >= 0 && !tail[start]!.startsWith("Error: ")) start--;
  if (start < 0 || start < tail.length-3) return null;
  const error = tail.slice(start).join(" ").slice(7);
  if (monthly.test(error) && / or wait for it to reset\. Learn more: https:\/\/ai\.dev\/connect$/.test(error)) return "opencode2_ultra";
  return start === tail.length-1 && rate.test(error) ? "opencode2_rate" : null;
}
