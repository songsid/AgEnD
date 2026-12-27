/**
 * M-5220 (the beta.7 text audit, M-5203): what the dashboard writes. docs/terminology.md says "Agent" and "Fleet" in every
 * zh-TW string; a Fleet is 這個, never 這台; a CLI is shown by its product name; and a menu path names a Settings section
 * that exists.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = process.cwd();
const walk = (dir: string, ext: RegExp): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return n === "vendor" ? [] : statSync(p).isDirectory() ? walk(p, ext) : ext.test(n) ? [p] : [];
});
const UI = walk(join(ROOT, "src", "ui"), /\.(js|html)$/);
const at = (p: string, i: number) => `${relative(ROOT, p).split("\\").join("/")}:${i + 1}`;

const CJK = /[㐀-鿿]/;
const LITERAL = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\\n]|\\.)*`/g;
/** The word in prose: not part of a key, a path, a command or an interpolation. */
const LOWER = /(?<![A-Za-z0-9_\-./{$@#])(agents?|fleet)(?![A-Za-z0-9_\-/.:({=])/g;
/** Not AgEnD's Agent (docs/terminology.md): Kiro's own agent, any AI agent, and the "Hub agent" folder's name. */
const OTHER = /(Kiro|kiro|AI|Hub) $/;
/** M-5228: the exact phrases about Claude Code's, OpenCode's and kiro-cli's own agents, and a CLI that is an agent (/login). Naming
 *  such a product elsewhere in the sentence exempts nothing (Prism, #5784). */
const PHRASES = ["可在主 agent 整合結果時", "主要工作的 primary agent 與", "可能改變可用 agent 與權限", "OpenCode 支援的模型或 agent 設定", "是完整的 agent CLI", "與獨立 agent 的 kiro-cli"];
/** "fleet" stays only in a command (`agend fleet restart`). */
const allowed = (s: string, m: RegExpExecArray) => m[1] === "fleet" ? /agend $/.test(s.slice(0, m.index))
  : OTHER.test(s.slice(0, m.index)) || PHRASES.some((p) => { const at = m.index - p.indexOf("agent"); return at >= 0 && s.startsWith(p, at); });

function lowerCase(lines: string[]): number[] {
  return lines.flatMap((line, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return [];
    const bad = (line.match(LITERAL) ?? []).some((s) => CJK.test(s) && [...s.matchAll(LOWER)].some((m) => !allowed(s, m)));
    return bad ? [i] : [];
  });
}

/** M-5228: the chat and CLI messages, the tips, first setup and the Hub's installer. */
const OUTSIDE = ["src/locale.ts", "src/tips.ts", "src/setup-i18n.ts", "src/hub/init/text.ts"].map((f) => join(ROOT, f));

describe("M-5220: the dashboard's zh-TW strings", () => {
  it("M-5228: so do the messages outside the dashboard", () => {
    for (const p of OUTSIDE) expect(readFileSync(p, "utf8").split("\n").filter((l) => CJK.test(l)).length, p).toBeGreaterThan(10);
    expect(OUTSIDE.flatMap((p) => lowerCase(readFileSync(p, "utf8").split("\n")).map((i) => at(p, i)))).toEqual([]);
  });

  it("M-5228: a Fleet is Fleet, never 機群 (docs/terminology.md), in any message", () => {
    const files = walk(join(ROOT, "src"), /\.(ts|js|html|md)$/);
    expect(files.flatMap((p) => readFileSync(p, "utf8").split("\n").flatMap((l, i) => (l.includes("機群") ? [at(p, i)] : [])))).toEqual([]);
  });

  it("M-5228 control: commands and other products' agents stay lowercase", () => {
    expect(lowerCase(['a: "請執行 `agend fleet restart`",', 'b: "這個 Agent 的 kiro agent",', 'c: "它是完整的 agent CLI、沒有登入指令",', 'd: "OpenCode 的設定可能改變可用 agent 與權限",',
      'e: "重啟 fleet",', 'f: "第一個 agent 名稱",'])).toEqual([4, 5]);
  });

  it("M-5228 control: naming another product exempts only its own agent, not the rest of the string", () => {
    expect(lowerCase(['a: "新增 agent，選擇 OpenCode",', 'b: "請讓這個 agent 使用 OpenCode",', 'c: "這個 agent 可能改變可用 agent 與權限",', 'd: "選擇這個 agent CLI",',
      'e: "主 agent 會回覆",', 'f: "Kiro agent 與這個 agent",', 'g: "請對這個 agent 執行 agend fleet restart",'])).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("write Agent and Fleet with a capital", () => {
    expect(UI.length).toBeGreaterThan(100);   // the walk reached the dashboard
    expect(UI.flatMap((p) => lowerCase(readFileSync(p, "utf8").split("\n")).map((i) => at(p, i)))).toEqual([]);
  });

  it("control: a lowercase word is caught; a comment, a command, a key and another product's agent are not", () => {
    expect(lowerCase(['a: "新增 agent",', '// 新增 agent', 'b: "執行 agend-fleet 或 /ui/fleet/usage",', 'c: "儲存的 Kiro agent 設定",',
      'd: "這個 fleet 的",', 'e: "在 fleet.yaml 設定",', 'f: "new agent",', 'g: "這個 Hub fleet 的設定",'])).toEqual([0, 4, 7]);
  });

  it("call it 這個 Fleet, never 這台 or 那台 (a count, 幾台 Fleet, is right)", () => {
    expect(UI.flatMap((p) => readFileSync(p, "utf8").split("\n").flatMap((l, i) => (/[這那]台 ?Fleet/i.test(l) ? [at(p, i)] : [])))).toEqual([]);
  });
});

describe("M-5220: menu paths name sections that exist", () => {
  // The names before #2347's regrouping and AGEND-288's "AI accounts & keys".
  // M-5725 restored Updates / 更新 as a top-level Settings section; singular "Settings → Update" stays stale.
  const OLD = /(Settings|設定)\*{0,2} ?→ ?(Agents? → (Accounts|Sign-ins|AI accounts|帳號|登入)|Accounts\b|帳號(?!與)|Update\b|Quick replies|Windows CLI|Web appearance|網頁外觀)/;
  // A comment is code's: in Markdown a leading * is a list item or bold text.
  const comment = (l: string) => /^\s*(\/\/|\*|\/\*)/.test(l) || /\/\*\*? .*(Settings|設定) → .*\*\/|\/\/ .*(Settings|設定) →/.test(l);

  const stale = (path: string, l: string) => OLD.test(l) && (path.endsWith(".md") || !comment(l));

  it("control: an old path is caught in a message and in any Markdown line; a code comment is not a message", () => {
    expect(["**Settings → Update**", "* Settings → Windows CLI", "設定 → 網頁外觀"].map((l) => stale("docs/x.md", l))).toEqual([true, true, true]);
    expect(['"see Settings → Update"', " * Settings → Update", "// Settings → Update"].map((l) => stale("src/x.ts", l))).toEqual([true, false, false]);
    expect(stale("docs/x.md", "**Settings → AI accounts & keys**")).toBe(false);
    expect(["Settings → Accounts", "設定 → 帳號", "設定 → AI 帳號與金鑰"].map((l) => stale("docs/x.md", l))).toEqual([true, true, false]);   // M-5228
    expect(["Settings → Updates", "**Settings → Updates**", "Settings › Updates", "設定 → 更新", "**設定 → 更新**", "設定 › 更新"].map((l) => stale("docs/x.md", l))).toEqual([false, false, false, false, false, false]);   // M-5725
    expect(['"see Settings → Updates"', '"到「設定 → 更新」"'].map((l) => stale("src/x.ts", l))).toEqual([false, false]);   // M-5725
    expect(["Settings → Update", "**Settings → Update**"].map((l) => stale("docs/x.md", l))).toEqual([true, true]);   // old singular EN form stays stale
  });

  it("in messages, skills and docs", () => {
    const files = [...walk(join(ROOT, "src"), /\.(ts|js|html|md)$/), ...walk(join(ROOT, "docs"), /\.md$/)]
      .filter((p) => !/docs[\\/](CHANGELOG|whats-new|evidence|design|release-notes|screenshots|upgrade)|src[\\/]agent-whats-new\.ts$/.test(p));   // released notes and records keep their words
    expect(files.length).toBeGreaterThan(300);
    expect(files.flatMap((p) => readFileSync(p, "utf8").split("\n").flatMap((l, i) => (stale(p, l) ? [at(p, i)] : [])))).toEqual([]);
  });
});
