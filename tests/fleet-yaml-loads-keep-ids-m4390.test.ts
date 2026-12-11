/**
 * M-4390 (follow-up to #5128, M-4386): every read of fleet.yaml keeps an unquoted long platform ID (a Discord snowflake)
 * as its text — through loadYamlKeepingIds (src/yaml-id-safe.ts), never a plain js-yaml `yaml.load`, which rounds it.
 * The scan holds js-yaml's import boundary: in every file that imports js-yaml (statically or `await import`), every
 * `.load(` / `.loadAll(` call, whatever the binding is called (`yaml.load`, `yaml.default.load`, `yamlMod.load`), must be
 * one of the known reads of classicBot.yaml (excepted: its IDs are reported at load by the classic manager) or the safe
 * loader itself; and `load` is never imported by name from js-yaml. A new fleet.yaml read must use loadYamlKeepingIds;
 * a new classicBot.yaml read goes on this list with its reason.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import yaml from "js-yaml";
import { chatNoticeTarget, readFleetForNotice } from "../src/start-failure-chat.js";
import { describe, expect, it } from "vitest";
import { loadYamlKeepingIds } from "../src/yaml-id-safe.js";

const ROOT = join(__dirname, "..");
/** [file, a substring of the one line] — the plain loads that are not fleet.yaml. Each entry must still match a line. */
const NOT_FLEET_YAML: Array<[string, string]> = [
  ["src/yaml-id-safe.ts", "yaml.load(source, { schema: ID_SAFE_SCHEMA })"],                       // the safe loader
  ["src/classic-bindings.ts", "raw = yaml.load(text)"],                                           // classicBot.yaml
  ["src/agent-file-read.ts", "raw = yaml.load(text)"],                                            // classicBot.yaml (classicPeerNames)
  ["src/settings-baseline.ts", "yaml.load(bytes[1].toString(\"utf8\"))"],                          // bytes[1] = classicBot.yaml
  ["src/classic-channel-manager.ts", "yaml.load(readFileSync(join(dataDir, \"classicBot.yaml\")"],
  ["src/classic-channel-manager.ts", "yaml.load(selected.source)"],                                // classicBot.yaml's selected source
  ["src/classic-channel-manager.ts", "yaml.load(readFileSync(this.configPath, \"utf8\")) as ClassicBotYaml : { defaults"],
  ["src/classic-channel-manager.ts", "yaml.load(readFileSync(this.configPath, \"utf8\")) as ClassicBotYaml : null"],
  ["src/settings-api.ts", "const parsed = yaml.load(readFileSync(p, \"utf-8\"))"],                 // readClassic
  ["src/settings-api.ts", "isDeepStrictEqual(yaml.load(s) ?? {}, classic)"],                       // classicBot.yaml round trip
  ["src/channel/tool-router.ts", ": yaml.load(readFileSync(p, \"utf-8\"))"],                       // the classicBot.yaml branch
  ["src/quickstart.ts", "yaml.load(readFileSync(CLASSIC_BOT_PATH"],
  ["src/cli.ts", ": yaml.load(readFileSync(path, \"utf-8\"))"],                                    // `agend config check`: classicBot.yaml
  ["src/cli.ts", "classicConfig = yaml.load(readFileSync(classicPath"],
  ["src/cli.ts", "const classic = yamlMod.load(readFileSync(classicPath"],                           // tmux-migrate's room names
  ["src/config-history.ts", ": yaml.load(source), file)"],                                         // the classicBot.yaml branch
];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return name === "ui" ? [] : sources(full);
    return /\.(ts|mts|cts|js)$/.test(name) ? [full] : [];
  });
}

const JS_YAML_IMPORT = /from\s+["']js-yaml["']|import\(\s*["']js-yaml["']\s*\)/;
const NAMED_LOAD_IMPORT = /import\s*\{[^}]*\bload(All)?\b[^}]*\}\s*from\s*["']js-yaml["']/;
/** A js-yaml load call, by any binding (not a method of the file's own class: `this.load(`). */
const LOAD_CALL = /(?<!this)\.load(All)?\(/;
/** The plain loads in one file (as the scan reads it), and which listed exceptions they matched. */
function plainLoads(rel: string, text: string): { stray: string[]; matched: number[] } {
  const stray: string[] = [], matched: number[] = [];
  if (NAMED_LOAD_IMPORT.test(text)) stray.push(`${rel}: imports load from js-yaml by name`);
  if (!JS_YAML_IMPORT.test(text)) return { stray, matched };
  text.split("\n").forEach((line, i) => {
    if (!LOAD_CALL.test(line)) return;
    const at = NOT_FLEET_YAML.findIndex(([f, part]) => f === rel && line.includes(part));
    if (at < 0) stray.push(`${rel}:${i + 1}: ${line.trim().slice(0, 140)}`);
    else matched.push(at);
  });
  return { stray, matched };
}

describe("M-4390: fleet.yaml is never read with a plain js-yaml load", () => {
  it("every js-yaml load in src/ is a known classicBot.yaml read (or the safe loader); each listed read still exists", () => {
    const used = new Set<number>(), stray: string[] = [];
    for (const file of sources(join(ROOT, "src"))) {
      const rel = relative(ROOT, file).split("\\").join("/");
      const r = plainLoads(rel, readFileSync(file, "utf8"));
      stray.push(...r.stray); r.matched.forEach(i => used.add(i));
    }
    expect(stray, "read fleet.yaml with loadYamlKeepingIds (src/yaml-id-safe.ts)").toEqual([]);
    expect(NOT_FLEET_YAML.filter((_, i) => !used.has(i)), "stale entries").toEqual([]);
  });

  it.each([
    ["a namespace-style load (Prism #5152)", 'const yaml = await import("js-yaml");\nconst f = yaml.default.load(readFileSync(p, "utf8"));'],
    ["an aliased module", 'const m = (await import("js-yaml")).default;\nconst f = m.load(text);'],
    ["a default import", 'import yaml from "js-yaml";\nconst f = yaml.load(text);'],
    ["a named import of load", 'import { load } from "js-yaml";\nconst f = load(text);'],
  ])("control: %s is caught", (_name, text) => {
    expect(plainLoads("src/new-file.ts", text).stray.length).toBeGreaterThan(0);
  });

  it("the swapped reads see a long unquoted ID as its text", () => {
    const fleet = "channels:\n  - id: d\n    type: discord\n    access:\n      allowed_users: [1234567890123456789]   # owner\n";
    expect((loadYamlKeepingIds(fleet) as any).channels[0].access.allowed_users).toEqual(["1234567890123456789"]);
  });
});

describe("M-4390 (Prism #5152): the Fleet start-failure notice reaches an administrator written without quotes", () => {
  it("the DM goes to exactly the ID on disk, not the rounded one", () => {
    const home = mkdtempSync(join(tmpdir(), "agend-m4390-"));
    try {
      const text = "channels:\n  - id: d\n    type: discord\n    bot_token_env: BOT\n    access:\n      allowed_users: [1234567890123456789]   # owner\ninstances: {}\n";
      writeFileSync(join(home, "fleet.yaml"), text);
      const env = (k: string) => (k === "BOT" ? "token" : undefined);
      expect(chatNoticeTarget(readFleetForNotice(home), env)).toEqual({ platform: "discord-dm", token: "token", userId: "1234567890123456789" });
      // What the plain load gave: another, rounded ID.
      expect(chatNoticeTarget(yaml.load(text), env)).toMatchObject({ userId: "1234567890123456800" });
      expect(readFleetForNotice(join(home, "missing"))).toBeNull();
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});
