/**
 * #4688 review (P2 ×2): module skew across an upgrade. A tab keeps the modules it loaded first (cached by URL), so the new
 * Settings entry points may meet the RELEASE settings-model.js and settings-strings.js (tests/fixtures/skew/*.base-513d2dd56.js:
 * the bytes at 513d2dd56, the release this PR is based on).
 * - Linking: panel-settings.js and agent-details-settings.js link against the base settings-model.js, with Node's real ESM
 *   linker in a child process. Every other import is a stub that exports exactly the names asked for, so the only way to
 *   fail is a name settings-model.js does not export. Control: the same entry with `stagedChangeCount` imported from
 *   settings-model.js (the first version of this PR) fails against the base copy.
 * - Words: the new filter words are registered by settings-filter-strings.js (a new URL the new panel imports), so the new
 *   panel with the base dictionary has them in both languages; and the new dictionary drops no key the base one had
 *   (the old panel still reads searchAll).
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const UI = join(__dirname, "..", "src", "ui"), SKEW = join(__dirname, "fixtures", "skew");
const BASE_MODEL = join(SKEW, "settings-model.base-513d2dd56.js"), BASE_STRINGS = join(SKEW, "settings-strings.base-513d2dd56.js");
const dirs: string[] = [];
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

const IMPORTS = /^import\s+(?:([^"';]*?)\s+from\s+)?["']([^"']+)["'];?/gm;
/** The names an import clause asks for (`a`, `b as c` → b, a default). A namespace or bare import asks for none. */
function asked(clause: string | undefined): { names: string[]; hasDefault: boolean } {
  if (!clause || clause.trim().startsWith("*")) return { names: [], hasDefault: false };
  const braces = /\{([\s\S]*)\}/.exec(clause);
  const names = braces ? braces[1]!.split(",").map((s) => s.trim().split(/\s+as\s+/)[0]!.trim()).filter(Boolean) : [];
  const head = clause.replace(/\{[\s\S]*\}/, "").replace(/,/g, " ").trim();
  return { names, hasDefault: !!head && !head.startsWith("*") };
}
/** Link `entry` (its source text) with `model` as ./settings-model.js and stubs for everything else; the child prints the outcome. */
function link(entryText: string, model: string): string {
  const dir = mkdtempSync(join(tmpdir(), "agend-skew-4688-")); dirs.push(dir);
  const flat = entryText.replace(/(["'])\/assets\//g, "$1./");
  const stubs = new Map<string, { names: Set<string>; hasDefault: boolean }>();
  for (const m of flat.matchAll(IMPORTS)) {
    const spec = m[2]!.replace(/^\.\//, "");
    if (spec === "settings-model.js") continue;
    const s = stubs.get(spec) ?? { names: new Set<string>(), hasDefault: false };
    const a = asked(m[1]); a.names.forEach((n) => s.names.add(n)); s.hasDefault ||= a.hasDefault;
    stubs.set(spec, s);
  }
  const S = "const S = new Proxy(function () {}, { get: (t, k) => (k === Symbol.toPrimitive ? () => \"\" : S), apply: () => S, construct: () => S });";
  for (const [spec, s] of stubs) writeFileSync(join(dir, spec), `${S}\n${[...s.names].map((n) => `export const ${n} = S;`).join("\n")}\n${s.hasDefault ? "export default S;" : ""}\n`);
  writeFileSync(join(dir, "settings-model.js"), readFileSync(model, "utf8"));
  writeFileSync(join(dir, "entry.js"), flat);
  const url = pathToFileURL(join(dir, "entry.js")).href;
  // Evaluation may stop on a stub (that is not this test); a link error is a SyntaxError naming the missing export.
  return execFileSync(process.execPath, ["--input-type=module", "-e", `import(${JSON.stringify(url)}).then(() => console.log("linked"), (e) => console.log(e instanceof SyntaxError && /does not provide an export/.test(e.message) ? "LINK " + e.message : /Cannot find module/.test(e.message) ? "MISSING " + e.message : "linked (evaluation: " + e.name + ": " + String(e.message).slice(0, 160) + ")"))`], { encoding: "utf8" }).trim();
}

describe("#4688 skew: the new Settings entry points link against the release settings-model.js", () => {
  for (const entry of ["panel-settings.js", "agent-details-settings.js"]) {
    it(`${entry}: links with the base model and with the new one`, () => {
      const text = readFileSync(join(UI, entry), "utf8");
      expect(link(text, BASE_MODEL)).toMatch(/^linked/);
      expect(link(text, join(UI, "settings-model.js"))).toMatch(/^linked/);
    });
    it(`${entry}: control — importing stagedChangeCount from settings-model.js fails against the base model`, () => {
      const text = readFileSync(join(UI, entry), "utf8") + `\nimport { stagedChangeCount as probe } from "./settings-model.js";\n`;
      expect(link(text, BASE_MODEL)).toMatch(/^LINK .*stagedChangeCount/);
    });
  }
});

/** The keys and words a strings module registers, per language (its register calls, run with a stub). */
function registered(...files: string[]): Record<string, Record<string, string>> {
  const tables: Record<string, Record<string, string>> = { en: {}, "zh-TW": {} };
  const register = (ns: string, by: any) => { for (const l of Object.keys(tables)) for (const [k, v] of Object.entries(by?.[l] ?? {})) tables[l]![`${ns}.${k}`] = String(v); };
  for (const f of files) new Function("register", readFileSync(f, "utf8").replace(/^import .*;$/gm, ""))(register);
  return tables;
}
const FILTER_KEYS = ["searchAgents", "searchChat", "noConnectionMatch", "noRoomMatch", "clearFilter"].map((k) => `settings.${k}`);

describe("#4688 skew: the words, whichever dictionary a tab kept", () => {
  it("the new panel registers its new filter words itself (from a module the base never had)", () => {
    expect(readFileSync(join(UI, "panel-settings.js"), "utf8")).toMatch(/^import "\.\/settings-filter-strings\.js";$/m);
    const base = registered(BASE_STRINGS);
    for (const k of FILTER_KEYS) expect(base.en[k], `${k} absent from the base dictionary (the reason for the module)`).toBeUndefined();
    const mixed = registered(BASE_STRINGS, join(UI, "settings-filter-strings.js"));
    for (const lang of ["en", "zh-TW"]) for (const k of FILTER_KEYS) expect(mixed[lang]![k], `${lang} ${k}`).toBeTruthy();
    expect([mixed.en["settings.searchChat"], mixed["zh-TW"]["settings.searchChat"]]).toEqual(["Filter connections and ClassicBot rooms…", "篩選連線與 ClassicBot 房間…"]);
  });
  it("the new dictionary keeps every key the base one had (the old panel reads searchAll), in both languages", () => {
    const base = registered(BASE_STRINGS), now = registered(join(UI, "settings-strings.js"), join(UI, "settings-filter-strings.js"));
    for (const lang of ["en", "zh-TW"]) expect(Object.keys(base[lang]!).filter((k) => !(k in now[lang]!)), lang).toEqual([]);
    expect([now.en["settings.searchAll"], now["zh-TW"]["settings.searchAll"]]).toEqual(["Search agents, bots, channels…", "搜尋 agent、機器人、頻道…"]);
  });
});
