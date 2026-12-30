/** Discovery and per-loader budgets. Only measurements (never file bodies) survive a scan. */
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { parse } from "smol-toml";

export const CODEX_PROJECT_DOC_MAX_BYTES = 32 * 1024;
export const AGY_RULE_FILE_MAX_BYTES = 24_000;
export type Budget = {
  unit: "bytes" | "lines" | "chars";
  used: number;
  max: number;
  status: "ok" | "near" | "full" | "over";
  effect: "truncate" | "skip" | "guide";
  shared?: boolean;
};

export function budget(used: number, max: number, unit: Budget["unit"], effect: Budget["effect"], shared = false): Budget {
  const status = used > max ? "over" : used === max ? "full" : used * 5 >= max * 4 ? "near" : "ok";
  return { unit, used, max, status, effect, ...(shared ? { shared } : {}) };
}

export type Measurement = { label: string; bytes: number; budgets?: Budget[]; memory?: boolean; uncertain?: boolean };
type Stamp = NonNullable<ReturnType<typeof file>>;
type ScanError = (error: unknown) => void;
function file(path: string, onError: ScanError) {
  try {
    const s = lstatSync(path);
    if (s.isFile()) return { identity: s.dev + ":" + s.ino, bytes: s.size, key: [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join("/") };
  } catch (error) { onError(error); }
}

// A changed file may be a pipe, symlink or much larger by the time it is opened.
const memo = new Map<string, { key: string; result: unknown }>();
function measured<T>(metric: string, path: string, stamp: Stamp, read: (text: string) => T): T | undefined {
  const cacheKey = metric + ":" + path;
  const hit = memo.get(cacheKey);
  if (hit?.key === stamp.key && hit.result !== undefined) return hit.result as T;
  // Rule discovery needs only front matter. Never count a prefix as the entire file.
  const length = metric === "always" ? Math.min(stamp.bytes, 16 * 1024) : stamp.bytes;
  if (length > 512 * 1024) return;
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const matches = (s: import("node:fs").Stats) =>
      s.isFile() && [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join("/") === stamp.key;
    if (!matches(fstatSync(fd))) return;
    const buf = Buffer.alloc(length);
    if (length && readSync(fd, buf) !== length) return;
    if (!matches(fstatSync(fd))) return;
    const result = read(buf.toString("utf8"));
    if (memo.size >= 2048) memo.delete(memo.keys().next().value!);
    memo.set(cacheKey, { key: stamp.key, result });
    return result;
  } catch { return; }
  finally { if (fd !== undefined) closeSync(fd); }
}

function roots(cwd: string, onError: ScanError) {
  const chain: string[] = [];
  for (let dir = resolve(cwd); chain.length < 64; dir = dirname(dir)) {
    chain.push(dir);
    try { lstatSync(join(dir, ".git")); return chain.reverse(); } catch (error) { onError(error); }
    if (dirname(dir) === dir) break;
  }
  return [resolve(cwd)];
}

function markdown(dir: string, onError: ScanError) {
  try {
    if (!lstatSync(dir).isDirectory()) return [];
    const names = readdirSync(dir).filter(n => n.endsWith(".md")).sort();
    if (names.length > 256) onError(new RangeError("markdown scan limit"));
    return names.slice(0, 256);
  } catch (error) { onError(error); return []; }
}

function codexSettings(home: string | undefined, onError: ScanError) {
  const defaults = { max: CODEX_PROJECT_DOC_MAX_BYTES, names: [] as string[], uncertain: false };
  if (!home) return defaults;
  const path = join(home, "config.toml");
  const stamp = file(path, onError);
  if (!stamp) return defaults;
  return measured("config", path, stamp, text => {
    const cfg = parse(text);
    const max = cfg.project_doc_max_bytes ?? defaults.max;
    const names = cfg.project_doc_fallback_filenames;
    return {
      max: typeof max === "number" && Number.isSafeInteger(max) && max >= 0 ? max : defaults.max,
      names: Array.isArray(names) ? names.filter((n): n is string => typeof n === "string" && /^[\w.-]+$/.test(n)).slice(0, 32) : [],
      uncertain: cfg.project_root_markers !== undefined || typeof max !== "number",
    };
  }) ?? { ...defaults, uncertain: true };
}

export function measureInstructions(cwd: string, backend: string, home?: string, memoryDir?: string) {
  const rows: Measurement[] = [];
  const seen = new Set<string>();
  // Missing optional paths are normal. Other failures cannot establish recovery,
  // even when there is no row on which to record the failed measurement.
  let incomplete = false;
  const onError: ScanError = error => {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") incomplete = true;
  };
  const dirs = roots(cwd, onError);
  // Do not follow a project-controlled directory link into another workspace.
  function safeDir(base: string, name: string) {
    let dir = base;
    try {
      for (const segment of name.split("/")) {
        dir = join(dir, segment);
        if (!lstatSync(dir).isDirectory()) return;
      }
      return dir;
    } catch (error) { onError(error); return; }
  }
  function add(dir: string, name: string, label = relative(cwd, join(dir, name))) {
    if (name.includes("/") && !safeDir(dir, dirname(name))) return;
    const path = join(dir, name);
    const stamp = file(path, onError);
    if (!stamp) return;
    if (seen.has(stamp.identity)) return null;
    seen.add(stamp.identity);
    const row: Measurement = { label, bytes: stamp.bytes };
    rows.push(row);
    return { row, path, stamp };
  }
  function first(dir: string, names: string[], global = false) {
    for (const name of names) {
      const hit = add(dir, name, global ? "~/" + name : undefined);
      // A duplicate still wins filename precedence over lower-priority fallbacks.
      if (hit !== undefined) return hit;
    }
  }
  function rules(base: string, relativeDir: string, global = false) {
    const dir = safeDir(base, relativeDir);
    if (!dir) return;
    for (const name of markdown(dir, onError)) {
      const hit = add(dir, name, global ? "~/" + relativeDir + "/" + name : undefined);
      if (!hit) continue;
      const active = measured("always", hit.path, hit.stamp, text => {
        const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
        if (!front && /^---\r?\n/.test(text) && hit.stamp.bytes > 16 * 1024) return undefined;
        return !front || (!/^paths:/m.test(front[1]) && !/^trigger:(?!\s*always_on\s*$)/m.test(front[1]));
      });
      if (active === false) {
        rows.pop();
        seen.delete(hit.stamp.identity);
      } else if (active === undefined) hit.row.uncertain = true;
    }
  }
  if (backend === "codex") {
    const cfg = codexSettings(home, onError);
    const names = ["AGENTS.override.md", "AGENTS.md"];
    if (home) first(home, names, true);
    let used = 0;
    const project = [];
    for (const dir of dirs) {
      const hit = first(dir, [...names, ...cfg.names]);
      if (!hit) continue;
      const { row } = hit;
      row.budgets = [budget(row.bytes, Math.max(0, cfg.max - used), "bytes", "truncate")];
      used += row.bytes;
      project.push(row);
    }
    const uncertain = cfg.uncertain || dirs.some(d => file(join(d, ".codex", "config.toml"), onError));
    for (const row of project) {
      if (uncertain || incomplete) { row.uncertain = true; delete row.budgets; }
    }
    if (!incomplete && !uncertain && project.length > 1) project.at(-1)!.budgets!.push(budget(used, cfg.max, "bytes", "truncate", true));
  } else if (backend === "claude-code") {
    if (home) { first(home, ["CLAUDE.md"], true); rules(home, "rules", true); }
    const projectStart = rows.length;
    for (const dir of dirs) {
      first(dir, ["CLAUDE.md", ".claude/CLAUDE.md"]);
      add(dir, "CLAUDE.local.md");
      rules(dir, ".claude/rules");
    }
    if (rows.length === projectStart) for (const dir of dirs) add(dir, "AGENTS.md");
    if (memoryDir && !/^(1|true)$/i.test(process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY ?? "")) {
      const hit = add(memoryDir, "MEMORY.md", "MEMORY.md (Claude Code memory)");
      if (hit) {
        const { row, path, stamp } = hit;
        row.memory = true;
        // Docs specify 25 KB. Use the larger interpretation for a confirmed loss.
        row.budgets = [budget(row.bytes, 25 * 1024, "bytes", "truncate")];
        const lines = measured("lines", path, stamp, text => text ? text.split("\n").length - Number(text.endsWith("\n")) : 0);
        if (lines !== undefined) row.budgets.push(budget(lines, 200, "lines", "truncate"));
        else incomplete = true; // A known byte overrun still counts independently.
      }
    }
  } else if (backend === "kiro-cli") {
    let total = 0;
    const steer = (dir: string, name: string, global = false) => {
      const hit = add(dir, name, global ? "~/.kiro/steering/" + name : undefined);
      if (!hit) return;
      const chars = measured("steering", hit.path, hit.stamp, text => {
        const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
        if (front && /^inclusion:\s*(?:auto|manual|fileMatch)/m.test(front[1])) return -1;
        return Array.from(text.slice(front?.[0].length ?? 0)).length;
      });
      if (chars === -1) { rows.pop(); seen.delete(hit.stamp.identity); return; }
      if (chars !== undefined) {
        hit.row.budgets = [budget(chars, 40_000, "chars", "guide")];
        total += chars;
      } else incomplete = true;
    };
    if (home) for (const name of markdown(join(home, "steering"), onError)) steer(join(home, "steering"), name, true);
    steer(cwd, "AGENTS.md");
    const steering = safeDir(cwd, ".kiro/steering");
    if (steering) for (const name of markdown(steering, onError)) steer(steering, name);
    const last = rows.at(-1);
    if (last && !incomplete) (last.budgets ??= []).push(budget(total, 100_000, "chars", "guide", true));
  } else if (backend === "antigravity") {
    for (const dir of dirs) {
      first(dir, ["AGENTS.md", "GEMINI.md"]);
      first(dir, [".agents/AGENTS.md", ".agents/GEMINI.md"]);
      rules(dir, ".agents/rules");
    }
    for (const row of rows) row.budgets = [budget(row.bytes, AGY_RULE_FILE_MAX_BYTES, "bytes", "truncate")];
  } else if (backend === "grok") {
    if (home) { first(home, ["AGENTS.md"], true); rules(home, "rules", true); }
    for (const dir of dirs) rules(dir, ".grok/rules");
    for (const dir of dirs) for (const name of ["AGENTS.md", "Agents.md", "AGENT.md", "CLAUDE.md", "Claude.md", "CLAUDE.local.md"]) add(dir, name);
  } else if (backend === "muse") {
    for (const dir of dirs) first(dir, ["AGENTS.md", "CLAUDE.md", ".agents/AGENTS.md", ".claude/CLAUDE.md"]);
    const mem = add(cwd, ".agents/memory/MEMORY.md");
    if (mem) mem.row.memory = true;
  } else if (backend === "opencode") {
    // 1.x selects one filename family across the project.
    if (home) first(home, ["AGENTS.md"], true);
    const start = rows.length;
    for (const name of ["AGENTS.md", "CLAUDE.md", "CONTEXT.md"]) {
      for (const dir of dirs) add(dir, name);
      if (rows.length > start) break;
    }
  } else if (backend === "opencode2") {
    // 2.x selects per directory and skips oversized files.
    if (home) first(home, ["AGENTS.md"], true);
    for (const dir of dirs) first(dir, ["AGENTS.md", "CLAUDE.md"]);
    for (const row of rows) row.budgets = [budget(row.bytes, 512 * 1024, "bytes", "skip")];
  }
  return { rows, incomplete };
}
