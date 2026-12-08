/**
 * M-4272: a person's own Codex hook trust, carried into an instance's CODEX_HOME; and Codex's "Hooks need review"
 * screen held with a notice that says what to do. The pane fixture is real Codex 0.174 (repro.sh in
 * scripts/manual/codex-hook-trust-m4272, home path replaced). Rules from Fable: a record is carried only when its
 * event:group:handler exists in the person's file now; a carried key never replaces one already present.
 */
import { EventEmitter } from "node:events";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodexBackend } from "../src/backend/codex.js";
import { type HookSource, withCarriedHookTrust } from "../src/backend/codex-hook-trust.js";
import { InstanceLifecycle, type LifecycleContext } from "../src/instance-lifecycle.js";
import { setLocale, t } from "../src/locale.js";

const dirs: string[] = [];
const envBackup = { ...process.env };
const tempDir = () => { const d = mkdtempSync(join(tmpdir(), "agend-m4272-")); dirs.push(d); return d; };
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  for (const key of ["AGEND_HOME", "CODEX_HOME"]) {
    if (envBackup[key] === undefined) delete process.env[key]; else process.env[key] = envBackup[key];
  }
  setLocale("en");
});

const SHARED = "/home/u/.codex", INSTANCE = "/home/u/.agend/cx/abcd1234";
const HJ = { hooks: { PostToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "true" }] }] } }.hooks;
const jsonSource = (hooks: unknown = HJ, sharedPaths = [`${SHARED}/hooks.json`]): HookSource =>
  ({ sharedPaths, instancePath: `${INSTANCE}/hooks.json`, hooks });
const tomlSource = (hooks: unknown): HookSource => ({ sharedPaths: [`${SHARED}/config.toml`], instancePath: `${INSTANCE}/config.toml`, hooks });
const state = (content: string) => (parseToml(content) as any).hooks?.state ?? {};

describe("withCarriedHookTrust", () => {
  const trusted = `[hooks.state."${SHARED}/hooks.json:post_tool_use:0:0"]\ntrusted_hash = "sha256:abc"\n`;

  it("adds the person's record under the instance's path, hash unchanged, and keeps theirs", () => {
    const r = withCarriedHookTrust(`model = "m"\n\n${trusted}`, [jsonSource()]);
    expect(r.carried).toEqual([`${INSTANCE}/hooks.json:post_tool_use:0:0`]);
    expect(state(r.content)).toEqual({
      [`${SHARED}/hooks.json:post_tool_use:0:0`]: { trusted_hash: "sha256:abc" },
      [`${INSTANCE}/hooks.json:post_tool_use:0:0`]: { trusted_hash: "sha256:abc" },
    });
    expect((parseToml(r.content) as any).model).toBe("m");
  });

  it("carries enabled = false, with or without a hash", () => {
    const r = withCarriedHookTrust(`[hooks.state."${SHARED}/hooks.json:post_tool_use:0:0"]\nenabled = false\n`, [jsonSource()]);
    expect(state(r.content)[`${INSTANCE}/hooks.json:post_tool_use:0:0`]).toEqual({ enabled: false });
    const both = withCarriedHookTrust(`[hooks.state."${SHARED}/hooks.json:post_tool_use:0:0"]\ntrusted_hash = "sha256:abc"\nenabled = false\n`, [jsonSource()]);
    expect(state(both.content)[`${INSTANCE}/hooks.json:post_tool_use:0:0`]).toEqual({ trusted_hash: "sha256:abc", enabled: false });
  });

  it("does not carry a stale record: the group, event or handler is not in the person's file now", () => {
    // The danger guard (#4992) is config.toml:pre_tool_use:<own groups>:0 in the instance: a stale `enabled = false`
    // there would switch it off.
    const stale = `[hooks.state."${SHARED}/config.toml:pre_tool_use:0:0"]\nenabled = false\n`
      + `[hooks.state."${SHARED}/hooks.json:post_tool_use:1:0"]\ntrusted_hash = "sha256:x"\n`
      + `[hooks.state."${SHARED}/hooks.json:post_tool_use:0:1"]\ntrusted_hash = "sha256:y"\n`
      + `[hooks.state."${SHARED}/hooks.json:pre_tool_use:0:0"]\ntrusted_hash = "sha256:z"\n`;
    const r = withCarriedHookTrust(stale, [tomlSource(undefined), jsonSource()]);
    expect(r.content).toBe(stale);
    expect(r.carried).toEqual([]);
    expect(r.skipped).toEqual(["pre_tool_use:0:0 is not in the file now", "post_tool_use:1:0 is not in the file now",
      "post_tool_use:0:1 is not in the file now", "pre_tool_use:0:0 is not in the file now"]);
  });

  it("carries config.toml records for the person's own groups, by event table name", () => {
    const hooks = { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "a" }] }], UserPromptSubmit: [{ hooks: [{ type: "command", command: "b" }] }] };
    const r = withCarriedHookTrust(`[hooks.state."${SHARED}/config.toml:pre_tool_use:0:0"]\ntrusted_hash = "sha256:a"\n`
      + `[hooks.state."${SHARED}/config.toml:user_prompt_submit:0:0"]\ntrusted_hash = "sha256:b"\n`, [tomlSource(hooks)]);
    expect(r.carried).toEqual([`${INSTANCE}/config.toml:pre_tool_use:0:0`, `${INSTANCE}/config.toml:user_prompt_submit:0:0`]);
  });

  it("never replaces a record already present for the instance key", () => {
    const content = `${trusted}[hooks.state."${INSTANCE}/hooks.json:post_tool_use:0:0"]\ntrusted_hash = "sha256:mine"\n`;
    const r = withCarriedHookTrust(content, [jsonSource()]);
    expect(r.content).toBe(content);
    expect(r.skipped).toEqual(["post_tool_use:0:0 already has a record"]);
  });

  it("leaves other sources' records alone (a repo's .codex, a plugin): their keys don't change between homes", () => {
    const content = `[hooks.state."/repo/.codex/hooks.json:post_tool_use:0:0"]\ntrusted_hash = "sha256:r"\n`;
    expect(withCarriedHookTrust(content, [jsonSource()])).toEqual({ content, carried: [], skipped: [] });
  });

  it("matches either spelling of the person's path (as given and resolved)", () => {
    const r = withCarriedHookTrust(`[hooks.state."/real/.codex/hooks.json:post_tool_use:0:0"]\ntrusted_hash = "sha256:abc"\n`,
      [jsonSource(HJ, [`${SHARED}/hooks.json`, "/real/.codex/hooks.json"])]);
    expect(r.carried).toEqual([`${INSTANCE}/hooks.json:post_tool_use:0:0`]);
  });

  describe("records under both spellings of the person's path (Codex reads only one)", () => {
    const two = [`${SHARED}/hooks.json`, "/real/.codex/hooks.json"];
    const rec = (path: string, body: string) => `[hooks.state."${path}:post_tool_use:0:0"]\n${body}\n`;
    it.each([
      ["a different hash, given first", rec(two[0]!, 'trusted_hash = "sha256:old"') + rec(two[1]!, 'trusted_hash = "sha256:new"')],
      ["a different hash, resolved first", rec(two[1]!, 'trusted_hash = "sha256:new"') + rec(two[0]!, 'trusted_hash = "sha256:old"')],
      ["disabled under one, given first", rec(two[0]!, 'trusted_hash = "sha256:abc"\nenabled = false') + rec(two[1]!, 'trusted_hash = "sha256:abc"')],
      ["disabled under one, resolved first", rec(two[1]!, 'trusted_hash = "sha256:abc"') + rec(two[0]!, 'trusted_hash = "sha256:abc"\nenabled = false')],
      ["a hash under one, a record without one under the other, given first", rec(two[0]!, 'trusted_hash = "sha256:abc"') + rec(two[1]!, "enabled = true")],
      ["a hash under one, a record without one under the other, resolved first", rec(two[1]!, "enabled = true") + rec(two[0]!, 'trusted_hash = "sha256:abc"')],
    ])("carries nothing when they disagree: %s", (_name, content) => {
      const r = withCarriedHookTrust(content, [jsonSource(HJ, two)]);
      expect(r.content).toBe(content);
      expect(r.skipped).toEqual(["post_tool_use:0:0 has records that disagree under two spellings of the path"]);
    });
    it("writes nothing when the only records hold no decision (no hash, enabled by default)", () => {
      const content = rec(two[0]!, "enabled = true") + rec(two[1]!, "enabled = true");
      expect(withCarriedHookTrust(content, [jsonSource(HJ, two)])).toEqual({ content, carried: [], skipped: [] });
    });
    it("carries one record when they agree", () => {
      const content = rec(two[0]!, 'trusted_hash = "sha256:abc"\nenabled = false') + rec(two[1]!, 'trusted_hash = "sha256:abc"\nenabled = false');
      const r = withCarriedHookTrust(content, [jsonSource(HJ, two)]);
      expect(r.skipped).toEqual([]);
      expect(r.carried).toEqual([`${INSTANCE}/hooks.json:post_tool_use:0:0`]);
      expect(state(r.content)[`${INSTANCE}/hooks.json:post_tool_use:0:0`]).toEqual({ trusted_hash: "sha256:abc", enabled: false });
    });
  });

  it.each([
    ["an inline state table", `[hooks]\nstate = { "${SHARED}/hooks.json:post_tool_use:0:0" = { trusted_hash = "sha256:abc" } }\n`,
      "config.toml layout does not allow appending the records"],
    ["a config that does not parse", "model = \n", "config.toml does not parse"],
  ])("leaves the config as it is for %s", (_name, content, reason) => {
    const r = withCarriedHookTrust(content, [jsonSource()]);
    expect(r.content).toBe(content);
    expect(r.skipped).toContain(reason);
  });

  it("does nothing without records, and never throws", () => {
    expect(withCarriedHookTrust('model = "m"\n', [jsonSource()])).toEqual({ content: 'model = "m"\n', carried: [], skipped: [] });
    expect(() => withCarriedHookTrust(undefined as never, [jsonSource()])).not.toThrow();
  });
});

/** A shared `~/.codex` with a hooks.json hook the person trusted, then the production writeConfig. */
function launch(opts: { trust?: string; hooksJson?: unknown; instanceHooksJson?: string; config?: string } = {}) {
  process.env.AGEND_HOME = tempDir();
  const shared = join(tempDir(), "codex");
  mkdirSync(shared, { recursive: true });
  const hooksJson = JSON.stringify({ hooks: opts.hooksJson ?? HJ }) + "\n";
  writeFileSync(join(shared, "hooks.json"), hooksJson);
  const sharedReal = realpathSync(shared);
  const config = (opts.config ?? 'model = "m"\n') + (opts.trust ?? `\n[hooks.state."${sharedReal}/hooks.json:post_tool_use:0:0"]\ntrusted_hash = "sha256:abc"\n`);
  writeFileSync(join(shared, "config.toml"), config);
  process.env.CODEX_HOME = shared;
  const instanceDir = tempDir();
  const backend = new CodexBackend(instanceDir);
  const home = (backend as any).isolatedCodexHome as string;
  if (opts.instanceHooksJson !== undefined) { mkdirSync(home, { recursive: true }); writeFileSync(join(home, "hooks.json"), opts.instanceHooksJson); }
  backend.writeConfig({ workingDirectory: instanceDir, instanceDir, instanceName: "probe", mcpServers: {} } as never);
  return { backend, shared, home, sharedConfig: config, hooksJson, instance: readFileSync(join(home, "config.toml"), "utf8") };
}

describe("CodexBackend.writeConfig carries the person's hook trust", () => {
  it("re-keys a trusted hooks.json hook to the instance's resolved path; ~/.codex is untouched", () => {
    const { shared, home, sharedConfig, hooksJson, instance } = launch();
    expect(lstatSync(join(home, "hooks.json")).isSymbolicLink()).toBe(true);
    expect(state(instance)[`${join(realpathSync(home), "hooks.json")}:post_tool_use:0:0`]).toEqual({ trusted_hash: "sha256:abc" });
    expect(readFileSync(join(shared, "config.toml"), "utf8")).toBe(sharedConfig);
    expect(readFileSync(join(shared, "hooks.json"), "utf8")).toBe(hooksJson);
  });

  it("re-keys a config.toml record named by the person's own path", () => {
    process.env.AGEND_HOME = tempDir();
    const shared = join(tempDir(), "codex");
    mkdirSync(shared);
    writeFileSync(join(shared, "config.toml"), 'model = "m"\n\n[[hooks.PreToolUse]]\nmatcher = "*"\n[[hooks.PreToolUse.hooks]]\ntype = "command"\ncommand = "mine"\n'
      + `\n[hooks.state."${realpathSync(shared)}/config.toml:pre_tool_use:0:0"]\ntrusted_hash = "sha256:c"\n`);
    process.env.CODEX_HOME = shared;
    const instanceDir = tempDir();
    const backend = new CodexBackend(instanceDir);
    backend.writeConfig({ workingDirectory: instanceDir, instanceDir, instanceName: "probe", mcpServers: {} } as never);
    const home = (backend as any).isolatedCodexHome as string;
    expect(state(readFileSync(join(home, "config.toml"), "utf8"))[`${join(realpathSync(home), "config.toml")}:pre_tool_use:0:0`])
      .toEqual({ trusted_hash: "sha256:c" });
  });

  it("keys by the resolved instance path when AGEND_HOME is reached through a link", () => {
    const real = tempDir(), link = join(tempDir(), "agend-link");
    symlinkSync(real, link);
    const shared = join(tempDir(), "codex");
    mkdirSync(shared);
    writeFileSync(join(shared, "hooks.json"), JSON.stringify({ hooks: HJ }));
    writeFileSync(join(shared, "config.toml"), `[hooks.state."${realpathSync(shared)}/hooks.json:post_tool_use:0:0"]\ntrusted_hash = "sha256:abc"\n`);
    process.env.CODEX_HOME = shared;
    process.env.AGEND_HOME = link;
    const instanceDir = tempDir();
    const backend = new CodexBackend(instanceDir);
    backend.writeConfig({ workingDirectory: instanceDir, instanceDir, instanceName: "probe", mcpServers: {} } as never);
    const home = (backend as any).isolatedCodexHome as string;
    expect(home.startsWith(link)).toBe(true);
    const keys = Object.keys(state(readFileSync(join(home, "config.toml"), "utf8")));
    expect(keys).toContain(`${join(realpathSync(home), "hooks.json")}:post_tool_use:0:0`);
    expect(keys.some(k => k.startsWith(link))).toBe(false);
  });

  it("does not carry hooks.json trust when the instance's hooks.json is not the person's file", () => {
    const { home, instance } = launch({ instanceHooksJson: '{"hooks":{}}\n' });
    expect(lstatSync(join(home, "hooks.json")).isSymbolicLink()).toBe(false);
    expect(Object.keys(state(instance)).some(k => k.startsWith(join(realpathSync(home), "hooks.json")))).toBe(false);
  });

  it("does not carry a record for a hook the person removed", () => {
    const { home, instance } = launch({ hooksJson: {} });
    expect(Object.keys(state(instance)).some(k => k.startsWith(join(realpathSync(home), "hooks.json")))).toBe(false);
  });

  it("a stale `enabled = false` at the danger guard's index (#4992) does not switch the guard off", () => {
    process.env.AGEND_HOME = tempDir();
    const shared = join(tempDir(), "codex");
    mkdirSync(shared);
    writeFileSync(join(shared, "config.toml"), `model = "m"\n\n[hooks.state."${realpathSync(shared)}/config.toml:pre_tool_use:0:0"]\nenabled = false\n`);
    process.env.CODEX_HOME = shared;
    const instanceDir = tempDir();
    const backend = new CodexBackend(instanceDir);
    backend.writeConfig({ workingDirectory: instanceDir, instanceDir, instanceName: "probe", mcpServers: {} } as never);
    const home = (backend as any).isolatedCodexHome as string;
    const parsed = parseToml(readFileSync(join(home, "config.toml"), "utf8")) as any;
    expect(parsed.hooks.PreToolUse[0].hooks[0].command).toContain(join(instanceDir, "danger-guard.js"));
    const guardKey = `${join(realpathSync(home), "config.toml")}:pre_tool_use:0:0`;
    expect(Object.keys(parsed.hooks.state[guardKey])).toEqual(["trusted_hash"]);
  });

  it("is rebuilt, not stacked, at every launch", () => {
    const { backend, home } = launch();
    backend.writeConfig({ workingDirectory: home, instanceDir: home, instanceName: "probe", mcpServers: {} } as never);
    const keys = Object.keys(state(readFileSync(join(home, "config.toml"), "utf8")));
    expect(keys.filter(k => k.startsWith(join(realpathSync(home), "hooks.json")))).toHaveLength(1);
  });

  it("carries nothing on Windows (the key's path form there is not verified)", () => {
    const { backend } = launch();
    const content = `[hooks.state."${realpathSync(process.env.CODEX_HOME!)}/hooks.json:post_tool_use:0:0"]\ntrusted_hash = "sha256:abc"\n`;
    expect((backend as any).carryHookTrust(content, "win32")).toBe(content);
    expect((backend as any).carryHookTrust(content, "linux")).not.toBe(content);
  });
});

describe("Codex's \"Hooks need review\" screen", () => {
  const pane = readFileSync(new URL("./fixtures/codex-hooks-review-m4272/startup.pane.txt", import.meta.url), "utf8");
  const backend = new CodexBackend("/nonexistent-m4272");
  type Entry = { pattern: RegExp; isActive?: (p: string) => boolean; keys: string[]; holdOnly?: boolean; blocksDelivery?: boolean;
    inputBlocked?: boolean; humanOnly?: boolean; parkedAdvice?: string; description: string; remoteCard?: unknown };
  const first = (list: Entry[], p: string) => list.find(d => (d.isActive ? d.isActive(p) : d.pattern.test(p))) ?? null;

  it.each([["startup", () => backend.getStartupDialogs()], ["runtime", () => backend.getRuntimeDialogs()]] as const)(
    "%s: held with its own advice ahead of the generic selection hold, never answered", (_kind, list) => {
    const d = first(list() as Entry[], pane)!;
    expect(d).toMatchObject({ keys: [], holdOnly: true, blocksDelivery: true, inputBlocked: true, humanOnly: true, parkedAdvice: "codex-hooks-review" });
    expect(d.remoteCard).toBeUndefined();
    expect(backend.isDeliveryInputReadyPane(pane)).toBe(false);
  });

  it("a changed hooks screen without the trust option falls back to the generic hold", () => {
    const changed = pane.replace(/Trust all and continue/, "Something new");
    const d = first(backend.getStartupDialogs() as Entry[], changed);
    expect(d?.parkedAdvice).toBeUndefined();
    expect(d?.holdOnly).toBe(true);
  });

  it("is not active once the screen is gone (quoted in the transcript above a composer)", () => {
    const quoted = `${pane.replace(/\s+$/, "")}\n\n› Ask Codex to do anything\n\n  gpt-5.6 · Context 100% left\n`;
    const list = backend.getStartupDialogs() as Entry[];
    expect(first(list, quoted)?.parkedAdvice).not.toBe("codex-hooks-review");
  });

  function lifecycle() {
    const notifyInstanceTopic = vi.fn();
    const ctx = {
      fleetConfig: { instances: { worker: { backend: "codex" } }, defaults: {} },
      logger: { info() {}, warn() {}, error() {}, debug() {} }, eventLog: null, isPlannedRestart: () => false, notifyInstanceTopic,
      webhookEmit: vi.fn(), clearCancelButton: vi.fn(), checkModelFailover() {}, restartSingleInstance: async () => {},
      getInstanceDir: (n: string) => `/nonexistent/${n}`,
    } as unknown as LifecycleContext;
    const daemon = Object.assign(new EventEmitter(), { requestPauseWhenIdle: vi.fn() });
    new InstanceLifecycle(ctx).attachIncidentHandlers("worker", daemon as any);
    return { daemon, text: () => String(notifyInstanceTopic.mock.calls.at(-1)?.[1] ?? "") };
  }

  it.each([
    ["en", [/Codex's "Hooks need review" screen/, /Review it with `\/hooks` in your own Codex/, /open Codex in the same project folder/,
      /then restart worker\. If the screen comes back, answer it in worker's View tab\./]],
    ["zh-TW", [/Codex 的「Hooks need review」畫面/, /用 `\/hooks` 檢查/, /請在同一個專案資料夾開啟 Codex/, /再重新啟動 worker。如果畫面再次出現，請到 worker 的「檢視」分頁回答。/]],
  ] as const)("%s: the parked notice says what to do, not the generic hold", (lang, want) => {
    setLocale(lang);
    const d = first(backend.getStartupDialogs() as Entry[], pane)!;
    const { daemon, text } = lifecycle();
    daemon.emit("dialog_parked", { name: "worker", description: d.description, holdOnly: true, advice: d.parkedAdvice });
    for (const re of want) expect(text()).toMatch(re);
    expect(text()).not.toContain(d.description);
    expect(t("inst.dialog_parked_codex_hooks_review", "x")).not.toBe("inst.dialog_parked_codex_hooks_review");
  });
});

