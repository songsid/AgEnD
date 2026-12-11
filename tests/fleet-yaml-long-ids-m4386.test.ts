/**
 * M-4386: an unquoted 19-digit Discord ID in fleet.yaml loaded as a rounded JS number when the list was a flow list or the
 * line had a comment (the old line-by-line quoting missed both), and every access change then failed with a bare
 * unsupported_sensitive_identity. The loader now keeps every bare 16+ digit integer as its text; a change that still
 * carries such a number (sent as JSON) is refused with a sentence naming the list, the ID and the fix.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadFleetConfigSource, loadRawFleetConfigSource } from "../src/config.js";
import { checkConfigSyntax } from "../src/config-history.js";
import { settingsChangeDiff } from "../src/settings-change.js";
import { SettingsConfirmationError, SettingsConfirmationStore } from "../src/settings-confirmation.js";
import { SettingsHttpConfirmation } from "../src/settings-http-confirmation.js";
import { SettingsBaselines } from "../src/settings-baseline.js";
import { handleSettingsRequest } from "../src/settings-api.js";
import { FleetManager } from "../src/fleet-manager.js";
import { setLocale } from "../src/locale.js";
import { loadYamlKeepingIds } from "../src/yaml-id-safe.js";
import yaml from "js-yaml";

vi.mock("../src/logger.js", () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child() { return this; } }),
  rotateLogIfNeeded: () => { throw new Error("log rotation is outside this harness"); },
  rotateLogIfNeededAsync: async () => { throw new Error("log rotation is outside this harness"); },
}));
vi.mock("node:child_process", async importOriginal => {
  const original = await importOriginal<typeof import("node:child_process")>();
  const blocked = () => { throw new Error("process execution is outside this harness"); };
  return { ...original, spawn: blocked, spawnSync: blocked, exec: blocked, execSync: blocked, execFile: blocked, execFileSync: blocked, fork: blocked };
});

const roots: string[] = [], stores: SettingsConfirmationStore[] = [];
afterEach(() => {
  setLocale("en");
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) { if (!resolve(root).startsWith(resolve(tmpdir()) + sep)) throw Error("unsafe cleanup"); rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
});

const ID = "1234567890123456789", ID2 = "1234567890123456780";        // both round to 1234567890123456800 as numbers
const fleet = (users: string) => `channel:\n  type: discord\n  bot_token_env: BOT\n  access:\n    mode: locked\n    allowed_users: ${users}\ninstances: {}\n`;
const users = (cfg: any) => cfg.channel.access.allowed_users;

describe("M-4386: fleet.yaml keeps long platform IDs as written", () => {
  it.each([
    ["a flow list", fleet(`[${ID}, ${ID2}]`), [ID, ID2]],
    ["a flow list with a comment", fleet(`[${ID}]   # me`), [ID]],
    ["a block list with a comment", fleet(`\n      - ${ID} # me\n      - ${ID2}`), [ID, ID2]],
    ["a block list", fleet(`\n      - ${ID}`), [ID]],
    ["a quoted ID", fleet(`["${ID}", '${ID2}']`), [ID, ID2]],
    ["a numeric Telegram ID", fleet(`[123456789, -1001234567890]`), [123456789, -1001234567890]],
    // Prism #5128 P3: a leading + and an explicit int tag take the same path.
    ["a signed ID and an explicit !!int", fleet(`[+${ID}, !!int ${ID2}, !!int "${ID}"]`), [ID, ID2, ID]],
  ])("%s", (_name, source, expected) => {
    expect(users(loadFleetConfigSource(source))).toEqual(expected);
    expect(users(loadRawFleetConfigSource(source))).toEqual(expected);
    expect(users(checkConfigSyntax(source, "fleet.yaml"))).toEqual(expected);
  });

  it("ordinary integers and other int forms are unchanged", () => {
    expect(loadYamlKeepingIds("a: [12, -3, 0x1F, 0o17, 9007199254740991, 1.5, !!int 12]")).toEqual({ a: [12, -3, 31, 15, "9007199254740991", 1.5, 12] });
  });

  it("Fable #5128: quickstart's fleet.yaml write-backs read with the same schema, so a long ID is dumped as it was written", () => {
    const source = readFileSync(new URL("../src/quickstart.ts", import.meta.url), "utf8");
    const loads = source.split("\n").filter(line => /yaml\.load\(/.test(line));
    expect(loads.length).toBeGreaterThan(0);
    for (const line of loads) expect(line, line).toContain("CLASSIC_BOT_PATH");          // only classicBot.yaml keeps the plain load
    expect(source.match(/loadYamlKeepingIds\(/g)?.length).toBe(6);
    const config = loadYamlKeepingIds(fleet(`[${ID}]`)) as any;
    config.channel.access.allowed_users.push("42");
    expect(users(loadYamlKeepingIds(yaml.dump(config, { quotingType: '"', forceQuotes: false })))).toEqual([ID, "42"]);
  });

  it("text that only looks like an ID (a block scalar) is not touched", () => {
    const source = `instances:\n  a:\n    working_directory: /tmp/a\n    description: |\n      owner: ${ID}\n`;
    expect((loadFleetConfigSource(source).instances.a as any).description).toBe(`owner: ${ID}\n`);
  });

  it("adding a user to a list whose IDs were unquoted is shown with every ID exact", () => {
    const before = loadFleetConfigSource(fleet(`[${ID}]`)) as any, after = structuredClone(before);
    after.channel.access.allowed_users = [ID, ID2];
    const diff = settingsChangeDiff({ fleet: before }, { fleet: after }, { operation: "test" })!;
    expect(diff.summary.join("\n")).toContain(`add fleet admin (F) ID ${ID2}`);
    expect(diff.summary.join("\n")).not.toContain("1234567890123456800");
  });

  it("a numeric Telegram ID is still an ID: a change to its list is shown", () => {
    const diff = settingsChangeDiff({ fleet: { channel: { access: { allowed_users: [123456789] } } } },
      { fleet: { channel: { access: { allowed_users: [123456789, "987654321"] } } } }, { operation: "test" })!;
    expect(diff.summary.join("\n")).toContain("ID 987654321");
  });

  it.each([["en", "this change was not saved", "put it in quotes"], ["zh-TW", "這次的變更沒有儲存", "加上引號"]] as const)
  ("a long ID sent as a number is refused, naming the list, the ID and the fix (%s)", (locale, start, fix) => {
    setLocale(locale);
    let error: unknown;
    try { settingsChangeDiff({ fleet: { channel: { access: { allowed_users: [ID] } } } },
      { fleet: { channel: { access: { allowed_users: [ID, Number(ID2)] } } } }, { operation: "test" }); } catch (err) { error = err; }
    expect(error).toBeInstanceOf(SettingsConfirmationError);
    const e = error as SettingsConfirmationError;
    expect([e.status, e.code]).toEqual([400, "unsupported_sensitive_identity"]);
    expect(e.detail).toContain(start);
    expect(e.detail).toContain("fleet.channel.access.allowed_users");
    expect(e.detail).toContain("1234567890123456800");
    expect(e.detail).toContain(fix);
  });
});

describe("Prism #5128 P3: only an unsafe integer gets the long-ID sentence", () => {
  it.each([[true], [null], [1.5], [{ id: ID }]])("%j is refused with the bare code", (entry) => {
    let error: unknown;
    try { settingsChangeDiff({}, { fleet: { channel: { access: { allowed_users: [ID, entry] } } } }, { operation: "test" }); } catch (err) { error = err; }
    expect((error as SettingsConfirmationError).code).toBe("unsupported_sensitive_identity");
    expect((error as SettingsConfirmationError).detail).toBeUndefined();
  });
});

describe("M-4386: through the settings gate, on a fleet.yaml with an unquoted ID", () => {
  function harness() {
    const root = mkdtempSync(join(tmpdir(), "agend-m4386-")); roots.push(root);
    const path = join(root, "fleet.yaml");
    writeFileSync(path, `channels:\n  - id: discord\n    type: discord\n    bot_token_env: BOT\n    group_id: "1"\n    access:\n      mode: locked\n      allowed_users: [${ID}]\ninstances: {}\n`);
    const fm = new FleetManager(root) as any;
    fm.loadConfig(path);
    const store = new SettingsConfirmationStore({ audit: vi.fn() }); stores.push(store);
    const baselines = new SettingsBaselines({ dataDir: root, configPath: () => fm.configPath, config: () => fm.fleetConfig, current: () => 0 });
    const gate = new SettingsHttpConfirmation(store, {
      principal: () => ({ id: "session-a", label: "browser", source: "web_session", current: () => true, localAdmin: () => true }),
      baseline: () => baselines.read(), snapshot: () => baselines.snapshot(),
    });
    const URL_PATH = "/api/settings/fleet/channels";
    let key = 0;
    const request = (raw: string) => new Promise<{ status: number; body: any }>((done, fail) => {
      const req = new EventEmitter() as any;
      req.method = "PUT"; req.url = URL_PATH; req.headers = { "idempotency-key": `k-${++key}`, cookie: "opaque" }; req.destroy = () => undefined;
      let status = 0;
      const res = { headersSent: false, destroyed: false, writeHead(code: number) { status = code; this.headersSent = true; }, setHeader: vi.fn(),
        end(text: string) { done({ status, body: JSON.parse(text) }); } } as any;
      const next = (r: any, s: any, u: URL) => handleSettingsRequest(r, s, u, fm);
      try {
        expect(gate.handle(req, res, new URL(URL_PATH, "http://localhost"), next)).toBe(true);
        queueMicrotask(() => { req.emit("data", Buffer.from(raw)); req.emit("end"); });
      } catch (err) { fail(err); }
    });
    const channels = (list: string) => `[{"id":"discord","type":"discord","mode":"topic","bot_token_env":"BOT","group_id":"1","access":{"mode":"locked","allowed_users":${list}}}]`;
    return { fm, request, channels };
  }

  it("the loaded list holds the ID as written", () => {
    expect(harness().fm.fleetConfig.channels[0].access.allowed_users).toEqual([ID]);
  });

  it("adding a user as text is proposed for confirmation, not refused", async () => {
    const h = harness();
    const r = await h.request(h.channels(`["${ID}","${ID2}"]`));
    expect([r.status, r.body.result], JSON.stringify(r.body)).toEqual([202, "pending_confirmation"]);
  });

  it("an ID list the editor left as text (`[,]`) is refused before anything is written", async () => {
    const h = harness();
    const r = await h.request(h.channels(`"[,]"`));
    expect([r.status, r.body.error]).toEqual([400, "invalid_settings_effect"]);
    expect(h.fm.fleetConfig.channels[0].access.allowed_users).toEqual([ID]);
  });

  it("a long ID sent as a JSON number is refused with a sentence the requester can act on", async () => {
    const h = harness();
    const r = await h.request(h.channels(`["${ID}",${ID2}]`));
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("unsupported_sensitive_identity");
    expect(r.body.message).toContain("1234567890123456800");
    expect(r.body.message).toContain("put it in quotes");
  });
});
