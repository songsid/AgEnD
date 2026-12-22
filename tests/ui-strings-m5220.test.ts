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
/** Not AgEnD's Agent: Kiro's own agent, any AI agent (docs/terminology.md), and the "Hub agent" folder's name. Never a fleet. */
const OTHER = /(Kiro|AI|Hub) $/;
const allowed = (s: string, m: RegExpExecArray) => m[1] !== "fleet" && OTHER.test(s.slice(0, m.index));

function lowerCase(lines: string[]): number[] {
  return lines.flatMap((line, i) => {
    if (/^\s*(\/\/|\*|\/\*)/.test(line)) return [];
    const bad = (line.match(LITERAL) ?? []).some((s) => CJK.test(s) && [...s.matchAll(LOWER)].some((m) => !allowed(s, m)));
    return bad ? [i] : [];
  });
}

describe("M-5220: the dashboard's zh-TW strings", () => {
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
  const OLD = /(Settings|設定)\*{0,2} ?→ ?(Agents? → (Accounts|Sign-ins|AI accounts|帳號|登入)|Update\b|更新|Quick replies|Windows CLI|Web appearance|網頁外觀)/;
  // A comment is code's: in Markdown a leading * is a list item or bold text.
  const comment = (l: string) => /^\s*(\/\/|\*|\/\*)/.test(l) || /\/\*\*? .*(Settings|設定) → .*\*\/|\/\/ .*(Settings|設定) →/.test(l);

  const stale = (path: string, l: string) => OLD.test(l) && (path.endsWith(".md") || !comment(l));

  it("control: an old path is caught in a message and in any Markdown line; a code comment is not a message", () => {
    expect(["**Settings → Update**", "* Settings → Windows CLI", "設定 → 更新"].map((l) => stale("docs/x.md", l))).toEqual([true, true, true]);
    expect(['"see Settings → Update"', " * Settings → Update", "// Settings → Update"].map((l) => stale("src/x.ts", l))).toEqual([true, false, false]);
    expect(stale("docs/x.md", "**Settings → AI accounts & keys**")).toBe(false);
  });

  it("in messages, skills and docs", () => {
    const files = [...walk(join(ROOT, "src"), /\.(ts|js|html|md)$/), ...walk(join(ROOT, "docs"), /\.md$/)]
      .filter((p) => !/docs[\\/](CHANGELOG|whats-new|evidence|design|release-notes|screenshots)|src[\\/]agent-whats-new\.ts$/.test(p));   // released notes and records keep their words
    expect(files.length).toBeGreaterThan(300);
    expect(files.flatMap((p) => readFileSync(p, "utf8").split("\n").flatMap((l, i) => (stale(p, l) ? [at(p, i)] : [])))).toEqual([]);
  });
});
