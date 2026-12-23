/**
 * M-5292 (Fable on #5786): code that reads fleet.yaml as written follows the loader's rule. `channels`, when it is a list, decides, even an
 * empty one; a `channel` left beside it is ignored, as the validator says.
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadFleetConfigSource } from "../src/config.js";
import { validateFleetConfig } from "../src/config-validator.js";
import { dashboardLines, webOnlyConfigFile } from "../src/next-steps.js";
import { discordConnection } from "../src/quickstart.js";
import { chatConnections, daemonTopicMode, isWebOnlyFleetConfig } from "../src/web-only-fleet.js";
import { loadYamlKeepingIds } from "../src/yaml-id-safe.js";

const OLD = 'channel: { id: old, type: telegram, mode: topic, bot_token_env: OLD_TG, group_id: "-100200" }\n';
const GENERALS = "instances:\n  one: { working_directory: /w/one, general_topic: true }\n  two: { working_directory: /w/two, general_topic: true }\n";
const FILES: Record<string, string> = {
  "an old `channel` beside an empty list": `${OLD}channels: []\n${GENERALS}`,
  "an old `channel` beside a list": `${OLD}channels:\n  - { id: dc, type: discord, mode: dm, bot_token_env: MY_DC, group_id: guild-1 }\n${GENERALS}`,
  "only the old `channel`": OLD + GENERALS,
  "only a list": `channels:\n  - { id: dc, type: discord, mode: topic, bot_token_env: MY_DC, group_id: guild-1 }\n${GENERALS}`,
  "neither": GENERALS,
};
const raw = (name: string) => loadYamlKeepingIds(FILES[name]!) as any;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("M-5292: a config read as written agrees with the loaded one", () => {
  it.each(Object.keys(FILES))("%s: the same connections, web-only answer and topic mode", name => {
    const file = raw(name), loaded = loadFleetConfigSource(FILES[name]!) as any;
    expect(chatConnections<any>(file).map(c => c.id)).toEqual(chatConnections<any>(loaded).map(c => c.id));
    expect(isWebOnlyFleetConfig(file)).toBe(isWebOnlyFleetConfig(loaded));
    expect(daemonTopicMode(file)).toBe(daemonTopicMode(loaded));
  });
  it("an old `channel` beside an empty list is a web-only fleet: two Generals are warned about, and no bot is named at sign-in", () => {
    const name = "an old `channel` beside an empty list", dir = mkdtempSync(join(tmpdir(), "agend-5292-")), file = join(dir, "fleet.yaml"); dirs.push(dir);
    writeFileSync(file, FILES[name]!);
    expect(isWebOnlyFleetConfig(raw(name))).toBe(true);
    expect(validateFleetConfig(raw(name)).warnings.map(i => i.message).join("\n")).toContain("more than one general_topic instance");
    expect(webOnlyConfigFile(file)).toBe(true);
    expect(dashboardLines(19280, { webOnly: webOnlyConfigFile(file) })[1]).not.toContain("bot");
  });
  it("quickstart takes the Discord bot from the connections in force, never another platform's token", () => {
    expect(discordConnection(raw("only a list"))?.bot_token_env).toBe("MY_DC");
    expect(discordConnection(raw("an old `channel` beside a list"))?.bot_token_env).toBe("MY_DC");
    for (const name of ["only the old `channel`", "an old `channel` beside an empty list", "neither"]) expect(discordConnection(raw(name)), name).toBeUndefined();
    expect(discordConnection({ channel: { type: "discord", bot_token_env: "SINGLE" } })?.bot_token_env).toBe("SINGLE");
  });
});
