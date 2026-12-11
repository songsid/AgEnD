/**
 * M-4390 (follow-up to #5128, M-4386): every read of fleet.yaml keeps an unquoted long platform ID (a Discord snowflake)
 * as its text — through loadYamlKeepingIds (src/yaml-id-safe.ts), never a plain js-yaml `yaml.load`, which rounds it.
 * This scan fails on any `yaml.load(` in src/ that is not one of the known reads of classicBot.yaml (excepted: its IDs are
 * reported at load by the classic manager) or the safe loader itself. A new fleet.yaml read must use loadYamlKeepingIds;
 * a new classicBot.yaml read goes on this list with its reason.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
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
  ["src/config-history.ts", ": yaml.load(source), file)"],                                         // the classicBot.yaml branch
];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return name === "ui" ? [] : sources(full);
    return /\.(ts|mts|cts|js)$/.test(name) ? [full] : [];
  });
}

describe("M-4390: fleet.yaml is never read with a plain yaml.load", () => {
  it("every plain yaml.load in src/ is a known classicBot.yaml read (or the safe loader); each listed read still exists", () => {
    const used = new Set<number>(), stray: string[] = [];
    for (const file of sources(join(ROOT, "src"))) {
      const rel = relative(ROOT, file).split("\\").join("/");
      readFileSync(file, "utf8").split("\n").forEach((line, i) => {
        if (!/\byaml\.load\(/.test(line)) return;
        const at = NOT_FLEET_YAML.findIndex(([f, part]) => f === rel && line.includes(part));
        if (at < 0) stray.push(`${rel}:${i + 1}: ${line.trim().slice(0, 140)}`);
        else used.add(at);
      });
    }
    expect(stray, "read fleet.yaml with loadYamlKeepingIds (src/yaml-id-safe.ts)").toEqual([]);
    expect(NOT_FLEET_YAML.filter((_, i) => !used.has(i)), "stale entries").toEqual([]);
  });

  it("the swapped reads see a long unquoted ID as its text", () => {
    const fleet = "channels:\n  - id: d\n    type: discord\n    access:\n      allowed_users: [1234567890123456789]   # owner\n";
    expect((loadYamlKeepingIds(fleet) as any).channels[0].access.allowed_users).toEqual(["1234567890123456789"]);
  });
});
