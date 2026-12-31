import { KNOWN_BACKENDS } from "../src/config-validator.js";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerExecutableFixture } from "./support/process-guard.js";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #1806 `/backend`: backend → model → effort → confirm, then ONE config write and ONE relaunch through
 * update_instance_config's backend switch. Nothing here starts a CLI, a fleet or a probe: the relaunch, the binary
 * lookup and the vendor probe are stubbed, and every store a check reads is under a scratch dir.
 */
// This file's own AGEND_HOME, under the run's: the cli-env cache it writes would otherwise race other files' (one
// AGEND_HOME serves every worker). Set before FleetManager is imported, so nothing is created under the shared one.
process.env.AGEND_HOME = mkdtempSync(join(process.env.AGEND_HOME as string, "backend-1806-home-"));
vi.mock("../src/logger.js", async () => ({
  createLogger: (await import("./helpers/probe-worker.js")).fakeProbeLogger,
  rotateLogIfNeeded: vi.fn(),
}));
vi.mock("../src/backend/factory.js", () => ({
  createBackend: () => { throw new Error("backend constructor on fleet thread"); },
}));

const { backendStep, planDisplay } = await import("../src/backend-command.js");
const { FleetManager } = await import("../src/fleet-manager.js");
const { runWebCommand } = await import("../src/web-commands.js");
const { t, getLocale, setLocale } = await import("../src/locale.js");
const { ClassicChannelManager } = await import("../src/classic-channel-manager.js");
const { default: yaml } = await import("js-yaml");
const { resetCliHelpCache } = await import("../src/backend/launch-effort.js");
import type { BackendCommandDeps } from "../src/backend-command.js";

// ── The steps (pure) ─────────────────────────────────────────────────────────

const tk = (key: string, ...args: string[]) => [key, ...args].join("|");
function deps(over: Partial<BackendCommandDeps> = {}): BackendCommandDeps {
  return {
    currentBackend: () => "claude-code",
    currentDisplay: () => "claude-code · opus",
    availability: () => ["claude-code", "codex", "opencode"].map(backend => ({ backend, state: "usable" as const })),
    models: async b => b === "codex" ? [{ id: "gpt-5.5", label: "GPT-5.5" }, { id: "gpt-5.5-mini", label: "mini", description: "fast" }] : [],
    modelKnown: () => false,
    effortLevels: b => b === "codex" || b === "claude-code" ? ["low", "medium", "high"] : [],
    inherited: () => undefined,
    modelCompatible: () => true,
    state: () => ({ running: true, busy: false, status: "running" }),
    t: tk,
    ...over,
  };
}

describe("the steps", () => {
  it("with nothing: the installed backends, the current one marked, and what it runs now", async () => {
    const step = await backendStep(deps(), "w", []);
    expect(step).toEqual({
      kind: "choose", step: "backend", args: [], current: "claude-code", text: "backend.menu|claude-code · opus",
      choices: [{ token: "claude-code", label: "✓ claude-code" }, { token: "codex", label: "codex" }, { token: "opencode", label: "opencode" }],
    });
  });

  it("a backend that is not one — unknown, removed or test-only — is refused with the backends", async () => {
    for (const name of ["nope", "gemini-cli", "mock"]) {
      expect(await backendStep(deps(), "w", [name])).toEqual({ kind: "refuse", text: `backend.unknown_backend|${name}|claude-code, codex, opencode` });
    }
    // A name is matched without regard to case, and nothing else is looked at once it is refused.
    const models = vi.fn(async () => []);
    expect((await backendStep(deps({ models }), "w", ["CODEX"])).kind).toBe("choose");
    await backendStep(deps({ models }), "w", ["kiro-cli", "x", "high"]);
    expect(models).toHaveBeenCalledTimes(1);
  });

  it("the backend it already runs is not a switch: nothing to do, and /model and /effort named", async () => {
    expect(await backendStep(deps(), "w", ["claude-code"])).toEqual({ kind: "refuse", noop: true, text: "backend.same|w|claude-code" });
    expect(await backendStep(deps(), "w", ["claude-code", "sonnet", "high"])).toMatchObject({ kind: "refuse", noop: true });
  });

  it("then its models — /model's list — with the default first", async () => {
    expect(await backendStep(deps(), "w", ["codex"])).toEqual({
      kind: "choose", step: "model", args: ["codex"], current: null, text: "backend.model_menu|codex",
      choices: [
        { token: "default", label: "backend.default (backend.default_cli)" },
        { token: "gpt-5.5", label: "GPT-5.5" }, { token: "gpt-5.5-mini", label: "mini — fast" },
      ],
    });
    // No list known: only the default can be chosen, and the menu says why.
    const empty = await backendStep(deps(), "w", ["opencode"]);
    expect(empty).toMatchObject({ kind: "choose", step: "model", text: "backend.model_menu_empty|opencode" });
    expect(empty.kind === "choose" && empty.choices.map(c => c.token)).toEqual(["default"]);
    // The inherited model is named on the default.
    const inherited = await backendStep(deps({ inherited: k => k === "model" ? "gpt-5.5" : undefined }), "w", ["codex"]);
    expect(inherited.kind === "choose" && inherited.choices[0]!.label).toBe("backend.default (backend.default_inherited|gpt-5.5)");
  });

  it("a model it does not offer is refused before anything else, with its choices", async () => {
    expect(await backendStep(deps(), "w", ["codex", "opus"])).toEqual({ kind: "refuse", text: "backend.unknown_model|opus|codex|default, gpt-5.5, gpt-5.5-mini" });
    // Known another way (claude's aliases), it is taken — but never a name the launch line could not carry.
    expect((await backendStep(deps({ modelKnown: () => true }), "w", ["codex", "sonnet"])).kind).toBe("choose");
    expect((await backendStep(deps({ modelKnown: () => true }), "w", ["codex", "a;rm"])).kind).toBe("refuse");
    expect((await backendStep(deps({ modelKnown: () => true }), "w", ["codex", "a$(x)"])).kind).toBe("refuse");
  });

  it("then the NEW backend's effort levels, with the default first", async () => {
    expect(await backendStep(deps(), "w", ["codex", "gpt-5.5"])).toEqual({
      kind: "choose", step: "effort", args: ["codex", "gpt-5.5"], current: null, text: "backend.effort_menu|codex|gpt-5.5",
      choices: [{ token: "default", label: "backend.default (backend.default_cli)" }, { token: "low", label: "low" }, { token: "medium", label: "medium" }, { token: "high", label: "high" }],
    });
    // Levels of the backend switched TO, not of the one it runs.
    const levels = vi.fn((b: string) => b === "codex" ? ["high"] : ["low"]);
    const step = await backendStep(deps({ effortLevels: levels }), "w", ["codex", "default"]);
    expect(step.kind === "choose" && step.choices.map(c => c.token)).toEqual(["default", "high"]);
  });

  it("a backend with no effort setting skips that step, and refuses an effort given anyway", async () => {
    const step = await backendStep(deps({ models: async () => [{ id: "p/m", label: "m" }] }), "w", ["opencode", "p/m"]);
    expect(step).toMatchObject({ kind: "confirm", args: ["opencode", "p/m"], plan: { backend: "opencode", model: "p/m", effort: null } });
    expect(await backendStep(deps(), "w", ["opencode", "default", "high"])).toEqual({ kind: "refuse", text: "backend.no_effort|opencode" });
  });

  it("an effort that backend does not have is refused with its levels", async () => {
    expect(await backendStep(deps(), "w", ["codex", "gpt-5.5", "max"])).toEqual({ kind: "refuse", text: "backend.unknown_effort|max|codex|default, low, medium, high" });
  });

  it("the confirmation: the plan, a restart, a fresh session and the turn — every time", async () => {
    const step = await backendStep(deps(), "w", ["codex", "gpt-5.5", "HIGH"]);
    expect(step).toEqual({
      kind: "confirm", args: ["codex", "gpt-5.5", "high"], from: "claude-code",
      plan: { backend: "codex", model: "gpt-5.5", effort: "high" },
      text: [
        "backend.confirm_head|w|claude-code · opus|codex", "backend.confirm_model|gpt-5.5", "backend.confirm_effort|high", "",
        "backend.confirm_restart|w", "backend.confirm_fresh|codex", "backend.confirm_turn",
      ].join("\n"),
    });
    // The default: null in the plan, written out in the arguments a menu passes on.
    expect(await backendStep(deps(), "w", ["codex", "default", "default"])).toMatchObject({ args: ["codex", "default", "default"], plan: { model: null, effort: null } });
  });

  it("busy: the turn it is in is interrupted, said as such; not running: nothing restarts now", async () => {
    const busy = await backendStep(deps({ state: () => ({ running: true, busy: true, status: "running" }) }), "w", ["codex", "default", "default"]);
    expect(busy.kind === "confirm" && busy.text.split("\n").slice(-3)).toEqual(["backend.confirm_restart|w", "backend.confirm_fresh|codex", "backend.confirm_busy|w"]);
    const paused = await backendStep(deps({ state: () => ({ running: false, busy: false, status: "paused" }) }), "w", ["codex", "default", "default"]);
    expect(paused.kind === "confirm" && paused.text.split("\n").slice(-1)).toEqual(["backend.confirm_not_running|w|state.paused|codex"]);
  });

  it("S-1613: every text for an agent that isn't running names its state in the person's language, never the raw word", () => {
    const previous = getLocale(); setLocale("zh-TW");
    try {
      for (const [status, word] of [["paused", "已暫停"], ["stopped", "已停止"], ["crashed", "已當機"]] as const) for (const goesOn of ["", "_goes_on"]) {
        const asked = t(`backend.confirm_not_running${goesOn}`, "w", t(`state.${status}`), "codex"), saved = t(`backend.switched_not_running${goesOn}`, "w", "codex", "m", "—", t(`state.${status}`));
        expect(asked).toContain(`w 目前${word}，所以現在不會重新啟動`); expect(saved).toContain(`它目前${word}，所以沒有重新啟動。`);
        expect(asked + saved).not.toMatch(/paused|stopped|crashed|state\./);
      }
    } finally { setLocale(previous); }
  });

  it("S-1613: back on the CLI it never really left, it goes on with its conversation, and says so", async () => {
    const goesOn = (_i: string, b: string) => b === "codex", args = ["codex", "default", "default"];
    const runs = await backendStep(deps({ goesOn }), "w", args), stopped = await backendStep(deps({ goesOn, state: () => ({ running: false, busy: false, status: "stopped" }) }), "w", args);
    expect(runs.kind === "confirm" && runs.text.split("\n").slice(-3)).toEqual(["backend.confirm_restart|w", "backend.confirm_goes_on|w", "backend.confirm_turn"]);
    expect(stopped.kind === "confirm" && stopped.text.split("\n").slice(-1)).toEqual(["backend.confirm_not_running_goes_on|w|state.stopped|codex"]);
    const fresh = await backendStep(deps({ goesOn: () => false }), "w", args);
    expect(fresh.kind === "confirm" && fresh.text.split("\n").slice(-3)).toEqual(["backend.confirm_restart|w", "backend.confirm_fresh|codex", "backend.confirm_turn"]);
  });

  it("an inherited model that does not look like the new backend's is warned about, as /model warns", async () => {
    const step = await backendStep(deps({ inherited: k => k === "model" ? "opus" : undefined, modelCompatible: (_b, m) => m !== "opus" }), "w", ["codex", "default", "default"]);
    expect(step.kind === "confirm" && step.text).toContain("model.pattern_warning|opus|codex");
  });

  it("more than backend, model and effort is the usage", async () => {
    expect(await backendStep(deps(), "w", ["codex", "a", "b", "c"])).toEqual({ kind: "refuse", text: "backend.usage" });
  });

  it("planDisplay names the defaults and says when there is no effort", () => {
    expect(planDisplay(deps({ inherited: k => k === "effort" ? "high" : undefined }), { backend: "codex", model: null, effort: null }))
      .toEqual({ model: "backend.default_cli", effort: "backend.default_inherited|high" });
    expect(planDisplay(deps(), { backend: "opencode", model: "p/m", effort: null })).toEqual({ model: "p/m", effort: "—" });
  });
});

// ── The fleet: one write, one relaunch, through update_instance_config ───────

const agendHome = process.env.AGEND_HOME as string;
let dataDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(agendHome, "backend-1806-"));
  rmSync(join(agendHome, "cli-env"), { recursive: true, force: true });
  mkdirSync(join(agendHome, "cli-env"), { recursive: true });
  writeFileSync(join(agendHome, "cli-env", "codex.json"),
    JSON.stringify({ backend: "codex", models: [{ id: "gpt-5.5", label: "GPT-5.5" }], probedAt: Date.now() }));
});
afterEach(() => { vi.restoreAllMocks(); rmSync(dataDir, { recursive: true, force: true }); });

const INSTALLED = new Set(["claude-code", "codex", "kiro-cli", "opencode", "opencode2"]);

function fleet(instance: Record<string, unknown> = {}, opts: { status?: string; busy?: boolean } = {}) {
  const fm = new FleetManager(dataDir);
  const any = fm as any;
  mkdirSync(join(dataDir, "w"), { recursive: true });                // its working directory, as a real instance's
  fm.fleetConfig = {
    channel: { type: "telegram", group_id: "chat", access: { mode: "locked", allowed_users: ["admin"] } },
    defaults: {},
    instances: { worker: { working_directory: join(dataDir, "w"), backend: "claude-code", model: "opus", effort: "max", topic_id: "chan", ...instance } },
  } as any;
  const saves: unknown[] = [];
  any.saveFleetConfig = vi.fn(() => { saves.push(structuredClone(fm.fleetConfig!.instances.worker)); });
  any.restartSingleInstance = vi.fn(async () => {});
  any.getInstanceStatus = vi.fn(() => opts.status ?? "running");
  any.getInstanceIdle = vi.fn(() => !opts.busy);
  // #2072: the published snapshot, as the probes would leave it — and probes that never run a CLI.
  any.backendAvailabilityRows = vi.fn(() => KNOWN_BACKENDS.filter(b => b !== "mock").map(backend => ({ backend, state: INSTALLED.has(backend) ? "usable" : "not_installed",
    path: INSTALLED.has(backend) ? `/bin/${backend}` : null, version: null, auth: "unknown", minVersion: null, checkedAt: 1 })));
  any.availabilityProbes = { resolve: async () => undefined, version: async () => null, auth: async () => "unknown", signature: async () => null };
  any.probeBackendBounded = vi.fn(async () => { throw new Error("no live probe in this test"); });
  // As readEffortMetadata answers, without reading a real ~/.codex: codex is given none here.
  any.backendEffortLevels = vi.fn((_i: string, b: string) => b === "codex" || b === "opencode" ? [] : ["low", "medium", "high", "xhigh", "max"]);
  const promptUser = vi.fn().mockImplementation(async () => `menu-${promptUser.mock.calls.length}`);
  const sendText = vi.fn().mockResolvedValue({ messageId: "sent" });
  const editMessage = vi.fn().mockResolvedValue(undefined);
  const editMessageRemoveButtons = vi.fn().mockResolvedValue(undefined);
  const adapter = { id: "telegram", type: "telegram", promptUser, sendText, editMessage, editMessageRemoveButtons } as any;
  fm.adapter = adapter;
  fm.adapters.set("telegram", adapter);
  fm.adapters.set("discord", { ...adapter, id: "discord", type: "discord" });
  return { fm, any, saves, adapter, promptUser, sendText, editMessage, editMessageRemoveButtons, worker: () => fm.fleetConfig!.instances.worker as any };
}

/** Click the button labelled `label` on the newest Telegram menu. */
async function click(f: ReturnType<typeof fleet>, label: string): Promise<void> {
  const call = f.promptUser.mock.calls.at(-1)!;
  const button = (call[2] as Array<{ id: string; label: string }>).find(b => b.label === label || b.label.startsWith(`${label} `));
  expect(button, `a "${label}" button on "${call[1]}"`).toBeTruthy();
  expect(await f.any.handleBackendSelection({ callbackData: button!.id, userId: "admin", chatId: "chat", threadId: "topic", messageId: `menu-${f.promptUser.mock.calls.length}` }, "telegram")).toBe(true);
}
const settle = () => new Promise(r => setTimeout(r, 0));

function classicRoom(adapterId: "telegram" | "discord" = "telegram") {
  const f = fleet(), name = "classic-example-room", key = `room-id#${adapterId}`, path = join(dataDir, "classicBot.yaml");
  const document: { defaults: Record<string, unknown>; channels: Record<string, Record<string, unknown>> } = { defaults: { backend: "claude-code", admin_users: ["admin"] }, channels: {
    [key]: { instanceName: name, channelId: "room-id", adapterId, name: "Example room", backend: "claude-code", model: "sonnet", restricted_mode: true,
      backend_options: { "claude-code": { credential_profile: "claude-work" }, codex: { credential_profile: "codex-work" } } },
    "other-id#telegram": { instanceName: "classic-other-room", channelId: "other-id", adapterId: "telegram", name: "Other room", backend: "claude-code" },
  } };
  writeFileSync(path, `# Preserve this note\n${yaml.dump(document)}`);
  const profile = join(dataDir, "credential-profiles", "codex", "codex-work"); mkdirSync(profile, { recursive: true });
  writeFileSync(join(profile, "auth.json"), JSON.stringify({ OPENAI_API_KEY: "fixture-key" }));
  const rooms = new ClassicChannelManager(dataDir, f.fm.logger); rooms.reloadFromDisk(); f.fm.classicChannels = rooms;
  f.any.getInstanceAdapterId = vi.fn((instance: string) => instance === name ? adapterId : "telegram");
  const restart = vi.fn(async () => { rooms.reloadFromDisk(); });
  const restore = vi.fn(async () => "restarted" as const);
  f.any.beginClassicSettingsRestart = vi.fn(() => ({ restart, restore, close: vi.fn() }));
  f.any.ensureModelCatalog = vi.fn(async () => {});
  f.any.modelCatalogFor = vi.fn((backend: string) => backend === "codex" ? [{ id: "gpt-5.5", label: "GPT-5.5" }] : []);
  f.any.backendEffortLevels = vi.fn((_name: string, backend: string) => backend === "codex" ? ["low", "high"] : []);
  const run = (args = "", confirm?: string) => f.fm.webCommand({ instance: name, command: "backend", args, ...(confirm ? { confirm } : {}) }, { publicLink: false });
  const read = () => yaml.load(readFileSync(path, "utf8")) as typeof document;
  return { ...f, name, key, path, rooms, document, restart, restore, run, read };
}

describe("ClassicBot /backend (M-3382)", () => {
  it.each(["en", "zh-TW"] as const)("uses the shared web picker and preserves room accounts through the confirmed write in %s", async locale => {
    const previous = getLocale(); setLocale(locale);
    try {
      const f = classicRoom();
      expect((await f.run()).body.choices?.step).toBe("backend");
      expect((await f.run("codex")).body.choices?.step).toBe("model");
      expect((await f.run("codex gpt-5.5")).body.choices?.step).toBe("effort");
      const confirm = (await f.run("codex gpt-5.5 high")).body.confirm!;
      expect(confirm.message).toContain(t("classic.restricted_backend_notice"));
      expect(f.read()).toEqual(f.document); expect(f.restart).not.toHaveBeenCalled();
      expect((await f.run("codex gpt-5.5 high", confirm.token)).body.text).toBe(t("backend.switched", f.name, "codex", "gpt-5.5", "high"));
      expect(f.read().channels[f.key]).toMatchObject({ backend: "codex", model: "gpt-5.5", effort: "high", backend_options: f.document.channels[f.key]!.backend_options });
      expect(f.read().channels["other-id#telegram"]).toEqual(f.document.channels["other-id#telegram"]);
      expect(readFileSync(f.path, "utf8")).toContain("# Preserve this note");
      expect(f.restart).toHaveBeenCalledOnce(); expect(f.any.saveFleetConfig).not.toHaveBeenCalled(); expect(f.any.restartSingleInstance).not.toHaveBeenCalled();
      expect(f.fm.resolveInstanceEffort(f.name).effort).toBe("high");
    } finally { setLocale(previous); }
  });

  it.each([["telegram", "en"], ["telegram", "zh-TW"], ["discord", "en"], ["discord", "zh-TW"]] as const)(
    "uses the same staged choices and disclosure on %s in %s", async (platform, locale) => {
      const previous = getLocale(); setLocale(locale);
      try {
        const f = classicRoom(platform), menus: Array<{ text: string; choices: Array<{ id: string; label: string }> }> = [];
        const record = async (text: string, choices: Array<{ id: string; label: string }>) => { menus.push({ text, choices }); return `native-menu-${menus.length}`; };
        const respond = vi.fn(async (_text: string) => "native-reply");
        f.adapter.promptUser = vi.fn(async (_chat: string, text: string, choices: Array<{ id: string; label: string }>) => record(text, choices));
        const start = async (userId: string) => platform === "discord"
          ? f.any.handleBackendSlash({ command: "backend", channelId: "room-id", channelName: "Example room", userId,
            respond, respondChoices: record, respondButtons: record, retireButtons: vi.fn(async () => {}) }, platform)
          : f.fm.runBackendCommand(f.name, "/backend", userId, "room-id", f.adapter, "room-id", undefined, platform);
        await start("reader");
        expect(menus).toHaveLength(0); expect(f.restart).not.toHaveBeenCalled();
        expect(platform === "discord" ? respond.mock.calls.at(-1)![0] : f.sendText.mock.calls.at(-1)![1]).toBe(t("permission.denied"));
        await start("admin");
        const pick = async (label: string, userId = "admin") => {
          const choice = menus.at(-1)!.choices.find(item => item.label === label || item.label.startsWith(`${label} `));
          expect(choice).toBeTruthy();
          await f.any.handleBackendSelection({ callbackData: choice!.id, userId, chatId: "room-id", messageId: `native-menu-${menus.length}` }, platform);
        };
        await pick("codex"); await pick("GPT-5.5"); await pick("high");
        expect(menus).toHaveLength(4); expect(menus.at(-1)!.text).toContain(t("classic.restricted_backend_notice"));
        expect(f.read()).toEqual(f.document); expect(f.restart).not.toHaveBeenCalled();
        await pick(t("backend.confirm_button"), "reader");
        expect(f.restart).not.toHaveBeenCalled();
        await pick(t("backend.confirm_button"));
        await vi.waitFor(() => expect(f.restart).toHaveBeenCalledOnce());
        expect(f.read().channels[f.key]).toMatchObject({ backend: "codex", model: "gpt-5.5", effort: "high", backend_options: f.document.channels[f.key]!.backend_options });
        expect(f.any.saveFleetConfig).not.toHaveBeenCalled(); expect(f.any.restartSingleInstance).not.toHaveBeenCalled();
      } finally { setLocale(previous); }
    });

  it("refuses a guest before offering any room choices", async () => {
    const f = classicRoom(), before = readFileSync(f.path, "utf8");
    const result = await f.fm.webCommand({ instance: f.name, command: "backend", args: "codex gpt-5.5 high" }, { publicLink: false, guest: true });
    expect(result.status).toBe(403); expect(result.body.confirm).toBeUndefined();
    expect(readFileSync(f.path, "utf8")).toBe(before); expect(f.restart).not.toHaveBeenCalled();
  });

  it("does not write after admin access is revoked while confirmation is retired", async () => {
    const f = classicRoom(), before = readFileSync(f.path, "utf8"), admin = f.any.isModelAdmin.bind(f.fm); let allowed = true;
    f.any.isModelAdmin = vi.fn((...args: unknown[]) => allowed && admin(...args));
    await f.fm.runBackendCommand(f.name, "/backend codex gpt-5.5 high", "admin", "room-id", f.adapter, "room-id", undefined, "telegram");
    const button = (f.promptUser.mock.calls.at(-1)![2] as Array<{ id: string; label: string }>).find(choice => choice.label === t("backend.confirm_button"))!;
    f.editMessageRemoveButtons.mockImplementationOnce(async () => { allowed = false; });
    await f.any.handleBackendSelection({ callbackData: button.id, userId: "admin", chatId: "room-id", messageId: "menu-1" }, "telegram");
    await vi.waitFor(() => expect(f.editMessage).toHaveBeenCalled());
    expect(f.editMessage.mock.calls.at(-1)![2]).toBe(t("menu.click_stale"));
    expect(readFileSync(f.path, "utf8")).toBe(before); expect(f.restart).not.toHaveBeenCalled();
  });

  it("refuses a confirmation after an unread edit and retains that edit", async () => {
    const f = classicRoom(), args = "codex gpt-5.5 high", ask = (await f.run(args)).body.confirm!;
    const next = f.read(); next.channels[f.key]!.description = "A newer owner edit"; writeFileSync(f.path, yaml.dump(next));
    const retained = readFileSync(f.path, "utf8");
    expect((await f.run(args, ask.token)).status).toBe(409);
    expect(readFileSync(f.path, "utf8")).toBe(retained); expect(f.restart).not.toHaveBeenCalled();
  });

  it("refuses a confirmation after the room registry entry is replaced without a disk change", async () => {
    const f = classicRoom(), args = "codex gpt-5.5 high", ask = (await f.run(args)).body.confirm!;
    f.rooms.reloadFromDisk();
    expect((await f.run(args, ask.token)).status).toBe(409);
    expect(f.read()).toEqual(f.document); expect(f.restart).not.toHaveBeenCalled();
  });

  it("refuses a confirmation when inherited settings change without a room edit", async () => {
    const f = classicRoom(), args = "codex default default", ask = (await f.run(args)).body.confirm!;
    f.fm.fleetConfig!.defaults!.model = "a-new-default";
    expect((await f.run(args, ask.token)).status).toBe(409);
    expect(f.read()).toEqual(f.document); expect(f.restart).not.toHaveBeenCalled();
  });

  it("never applies an undisclosed restriction enabled after confirmation was offered", async () => {
    const f = classicRoom(), legacy = f.read(); legacy.channels[f.key]!.restricted_mode = false; writeFileSync(f.path, yaml.dump(legacy)); f.rooms.reloadFromDisk();
    const args = "codex gpt-5.5 high", ask = (await f.run(args)).body.confirm!;
    expect(ask.message).not.toContain(t("classic.restricted_backend_notice"));
    const changed = f.read(); changed.channels[f.key]!.restricted_mode = true; writeFileSync(f.path, yaml.dump(changed));
    expect((await f.run(args, ask.token)).status).toBe(409); expect(f.restart).not.toHaveBeenCalled();
  });

  it("retires a room menu when its disk config changes during model discovery", async () => {
    const f = classicRoom(); let release!: () => void, entered!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; }), ready = new Promise<void>(resolve => { entered = resolve; });
    f.any.modelCatalogFor.mockImplementation(async () => { entered(); await held; return [{ id: "gpt-5.5", label: "GPT-5.5" }]; });
    const pending = f.run("codex gpt-5.5 high");
    try { await ready; const next = f.read(); next.channels[f.key]!.description = "Changed during discovery"; writeFileSync(f.path, yaml.dump(next)); release();
      expect((await pending).body.confirm).toBeUndefined(); expect(f.restart).not.toHaveBeenCalled();
    } finally { release(); await pending; }
  });

  it("refuses ambiguous Fleet and Classic names instead of switching the Fleet entry", async () => {
    const f = classicRoom(); f.fm.fleetConfig!.instances[f.name] = { ...f.worker() };
    expect((await f.run()).body.choices).toBeUndefined(); expect(f.restart).not.toHaveBeenCalled(); expect(f.saves).toEqual([]);
  });

  it("keeps a stopped room stopped and consumes a confirmation only once", async () => {
    const f = classicRoom(); f.any.getInstanceStatus.mockReturnValue("stopped");
    const start = vi.spyOn(f.fm, "startInstance").mockResolvedValue(undefined), args = "codex gpt-5.5 high", ask = (await f.run(args)).body.confirm!;
    expect((await f.run(args, ask.token)).body.text).toBe(t("backend.switched_not_running", f.name, "codex", "gpt-5.5", "high", "stopped"));
    expect((await f.run(args, ask.token)).status).toBe(409); expect(f.restart).toHaveBeenCalledOnce(); expect(start).not.toHaveBeenCalled();
  });

  it("refuses a signed-out target account with no write, restart or fallback to another account", async () => {
    const f = classicRoom(), args = "codex gpt-5.5 high", ask = (await f.run(args)).body.confirm!, before = readFileSync(f.path, "utf8");
    rmSync(join(dataDir, "credential-profiles", "codex", "codex-work", "auth.json"));
    expect((await f.run(args, ask.token)).body.text).toContain("codex-work");
    expect(readFileSync(f.path, "utf8")).toBe(before); expect(f.restart).not.toHaveBeenCalled();
  });

  it("restores the exact file and owned runtime after a failed restart", async () => {
    const f = classicRoom(), args = "codex gpt-5.5 high", ask = (await f.run(args)).body.confirm!, before = readFileSync(f.path, "utf8");
    f.restart.mockRejectedValue(new Error("fixture restart failure"));
    expect((await f.run(args, ask.token)).body.text).toContain("backend choice was put back");
    expect(readFileSync(f.path, "utf8")).toBe(before); expect(f.restore).toHaveBeenCalledOnce();
  });

  it("retains a newer conflicting backend edit and does not compensate over it", async () => {
    const f = classicRoom(), args = "codex gpt-5.5 high", ask = (await f.run(args)).body.confirm!;
    f.restart.mockImplementation(async () => { const next = f.read(); next.channels[f.key]!.backend = "opencode"; writeFileSync(f.path, yaml.dump(next)); throw new Error("fixture restart failure"); });
    expect((await f.run(args, ask.token)).body.text).toContain("newer change is kept");
    expect(f.read().channels[f.key]!.backend).toBe("opencode"); expect(f.restore).not.toHaveBeenCalled();
  });

  it("clears old model and effort overrides for the defaults without changing account mappings", async () => {
    const f = classicRoom(), args = "codex default default", ask = (await f.run(args)).body.confirm!;
    await f.run(args, ask.token);
    const room = f.read().channels[f.key]!;
    expect(room.model).toBeUndefined(); expect(room.effort).toBeUndefined(); expect(room.backend_options).toEqual(f.document.channels[f.key]!.backend_options);
  });
});

describe("the Telegram flow", () => {
  it("backend → model → effort → confirm: one write of all three, one fresh relaunch, after the last click only", async () => {
    const f = fleet();
    await f.fm.runBackendCommand("worker", "/backend", "admin", "chan", f.adapter, "chat", "topic", "telegram");
    // #2072: every backend, never a removed or test-only one; one this host cannot run says why.
    const na = t("backend.reason_not_installed");
    expect((f.promptUser.mock.calls[0][2] as Array<{ label: string }>).map(b => b.label))
      .toEqual(["✓ claude-code", "codex", "opencode", "opencode2", "kiro-cli", `antigravity — ${na}`, `grok — ${na}`, `muse — ${na}`]);
    await click(f, "codex");
    await click(f, "GPT-5.5");
    expect(f.any.saveFleetConfig).not.toHaveBeenCalled();
    expect(f.any.restartSingleInstance).not.toHaveBeenCalled();
    // codex has no effort levels in this test: the confirmation follows the model.
    const confirmText = f.promptUser.mock.calls.at(-1)![1] as string;
    expect(confirmText).toContain(t("backend.confirm_fresh", "codex"));
    expect(confirmText).toContain(t("backend.confirm_restart", "worker"));
    expect(f.any.saveFleetConfig).not.toHaveBeenCalled();
    await click(f, t("backend.confirm_button"));
    await vi.waitFor(() => expect(f.editMessage).toHaveBeenCalled());
    expect(f.saves).toEqual([expect.objectContaining({ backend: "codex", model: "gpt-5.5" })]);
    expect(f.saves[0]).not.toHaveProperty("effort");
    expect(f.any.restartSingleInstance).toHaveBeenCalledTimes(1);
    expect(f.any.restartSingleInstance).toHaveBeenCalledWith("worker", { freshStart: true });
    expect(f.editMessage.mock.calls.at(-1)![2]).toBe(t("backend.switched", "worker", "codex", "gpt-5.5", "—"));
  });

  it("with an effort step (kiro-cli): the chosen level is written in the same write", async () => {
    const f = fleet();
    writeFileSync(join(agendHome, "cli-env", "kiro-cli.json"), JSON.stringify({ backend: "kiro-cli", models: [{ id: "claude-sonnet-4.5", label: "Sonnet" }], probedAt: Date.now() }));
    await f.fm.runBackendCommand("worker", "/backend kiro-cli", "admin", "chan", f.adapter, "chat", "topic", "telegram");
    await click(f, "Sonnet");
    expect(f.promptUser.mock.calls.at(-1)![1]).toBe(t("backend.effort_menu", "kiro-cli", "claude-sonnet-4.5"));
    await click(f, "high");
    await click(f, t("backend.confirm_button"));
    await vi.waitFor(() => expect(f.any.restartSingleInstance).toHaveBeenCalledTimes(1));
    expect(f.saves).toEqual([expect.objectContaining({ backend: "kiro-cli", model: "claude-sonnet-4.5", effort: "high" })]);
  });

  it("Cancel changes nothing; so does a click on an older step", async () => {
    const f = fleet();
    await f.fm.runBackendCommand("worker", "/backend codex gpt-5.5", "admin", "chan", f.adapter, "chat", "topic", "telegram");
    await click(f, t("backend.cancel_button"));
    expect(f.editMessageRemoveButtons.mock.calls.at(-1)![2]).toBe(t("backend.cancelled"));
    const consumed = f.promptUser.mock.calls[0][2][0].id;
    await f.any.handleBackendSelection({ callbackData: consumed, userId: "admin", chatId: "chat", threadId: "topic", messageId: "menu-1" }, "telegram");
    await settle();
    expect(f.any.saveFleetConfig).not.toHaveBeenCalled();
    expect(f.any.restartSingleInstance).not.toHaveBeenCalled();
    expect(f.worker()).toMatchObject({ backend: "claude-code", model: "opus", effort: "max" });
  });

  it("another user's click — or a non-admin's — is refused, and the menu stays", async () => {
    const f = fleet();
    await f.fm.runBackendCommand("worker", "/backend", "admin", "chan", f.adapter, "chat", "topic", "telegram");
    const ack = vi.fn();
    const id = f.promptUser.mock.calls[0][2][1].id;
    await f.any.handleBackendSelection({ callbackData: id, userId: "stranger", chatId: "chat", threadId: "topic", messageId: "menu-1", ack }, "telegram");
    expect(ack).toHaveBeenCalledWith(t("menu.only_opener"));
    expect(f.promptUser).toHaveBeenCalledTimes(1);
    await f.any.handleBackendSelection({ callbackData: id, userId: "admin", chatId: "chat", threadId: "topic", messageId: "menu-1" }, "telegram");
    expect(f.promptUser).toHaveBeenCalledTimes(2);
  });

  it("the direct form goes to the confirmation, and still waits for it", async () => {
    const f = fleet();
    await f.fm.runBackendCommand("worker", "/backend@bot codex gpt-5.5", "admin", "chan", f.adapter, "chat", "topic", "telegram");
    expect(f.promptUser).toHaveBeenCalledTimes(1);
    expect((f.promptUser.mock.calls[0][2] as Array<{ label: string }>).map(b => b.label)).toEqual([t("backend.confirm_button"), t("backend.cancel_button")]);
    expect(f.any.saveFleetConfig).not.toHaveBeenCalled();
  });

  it("invalid input is refused with the choices, before anything is written", async () => {
    const f = fleet();
    for (const [text, reply] of [
      ["/backend antigravity", t("backend.unusable", "antigravity", t("backend.reason_not_installed"))],
      ["/backend codex gpt-9", t("backend.unknown_model", "gpt-9", "codex", "default, gpt-5.5")],
      ["/backend opencode default high", t("backend.no_effort", "opencode")],
      ["/backend claude-code sonnet", t("backend.same", "worker", "claude-code")],
    ] as const) {
      await f.fm.runBackendCommand("worker", text, "admin", "chan", f.adapter, "chat", "topic", "telegram");
      expect(f.sendText.mock.calls.at(-1)![1], text).toBe(reply);
    }
    expect(f.promptUser).not.toHaveBeenCalled();
    expect(f.any.saveFleetConfig).not.toHaveBeenCalled();
    expect(f.any.restartSingleInstance).not.toHaveBeenCalled();
  });

  it("into claude-code: the model the instance has now belongs to the backend it leaves, and is not taken as known", async () => {
    const f = fleet({ backend: "codex", model: "gpt-5.5" });
    await f.fm.runBackendCommand("worker", "/backend claude-code gpt-5.5", "admin", "chan", f.adapter, "chat", "topic", "telegram");
    expect(f.sendText.mock.calls.at(-1)![1]).toContain(t("backend.unknown_model", "gpt-5.5", "claude-code", "default").slice(0, 40));
    expect(f.promptUser).not.toHaveBeenCalled();
    // claude's own aliases are known without a list.
    await f.fm.runBackendCommand("worker", "/backend claude-code sonnet", "admin", "chan", f.adapter, "chat", "topic", "telegram");
    expect(f.promptUser).toHaveBeenCalledTimes(1);
  });

  it("an unregistered target is refused without opening a menu", async () => {
    const f = fleet();
    await f.fm.runBackendCommand("room-agent", "/backend codex", "admin", "chan", f.adapter, "chat", undefined, "telegram");
    expect(f.sendText.mock.calls.at(-1)![1]).toBe(t("classic.no_agent"));
    expect(f.promptUser).not.toHaveBeenCalled();
  });
});

describe("applying it: update_instance_config's write, whole or not at all", () => {
  it("the credential-profile login gate's refusal is shown as it is, and backend, model and effort stay as they were", async () => {
    // kiro-cli under a profile nobody has logged into (its store would be under the scratch data dir).
    const f = fleet({ backend_options: { "kiro-cli": { credential_profile: "personal" } } });
    const reply = await f.fm.applyBackendSwitch("worker", ["kiro-cli", "default", "default"], "claude-code", () => true);
    expect(reply).toContain(t("backend.refused", "worker", "").trim().split("\n")[0]!);
    expect(reply).toContain('credential profile "personal" has no kiro-cli login yet');
    expect(reply).toContain("kiro-cli login");
    expect(f.worker()).toMatchObject({ backend: "claude-code", model: "opus", effort: "max" });
    expect(f.any.saveFleetConfig).not.toHaveBeenCalled();
    expect(f.any.restartSingleInstance).not.toHaveBeenCalled();
  });

  it("a save that fails leaves the instance as it was, and nothing restarts", async () => {
    const f = fleet();
    f.any.saveFleetConfig = vi.fn(() => { throw new Error("disk full"); });
    const reply = await f.fm.applyBackendSwitch("worker", ["codex", "gpt-5.5"], "claude-code", () => true);
    expect(reply).toBe(t("backend.refused", "worker", "Failed to save config: disk full"));
    expect(f.worker()).toMatchObject({ backend: "claude-code", model: "opus", effort: "max" });
    expect(f.any.restartSingleInstance).not.toHaveBeenCalled();
  });

  it("judged again when applied: a backend that moved meanwhile, or input that is no longer valid, writes nothing", async () => {
    const f = fleet();
    f.worker().backend = "opencode";
    expect(await f.fm.applyBackendSwitch("worker", ["codex", "gpt-5.5"], "claude-code", () => true)).toBe(t("backend.changed", "worker", "claude-code"));
    f.worker().backend = "claude-code";
    f.any.backendAvailabilityRows = vi.fn(() => [{ backend: "claude-code", state: "usable" }, { backend: "codex", state: "not_installed" }]);
    expect(await f.fm.applyBackendSwitch("worker", ["codex", "gpt-5.5"], "claude-code", () => true)).toBe(t("backend.unusable", "codex", t("backend.reason_not_installed")));
    expect(f.any.saveFleetConfig).not.toHaveBeenCalled();
  });

  it("default: the inherited value, as loading fleet.yaml would give it", async () => {
    const f = fleet();
    (f.fm.fleetConfig!.defaults as any).effort = "high";
    await f.fm.applyBackendSwitch("worker", ["kiro-cli", "default", "default"], "claude-code", () => true);
    expect(f.saves).toHaveLength(1);
    expect(f.saves[0]).not.toHaveProperty("model");
    expect(f.saves[0]).toMatchObject({ backend: "kiro-cli", effort: "high" });
  });

  it("S-1613: the answer after a change back says that the conversation goes on, running or not", async () => {
    const f = fleet(); f.any.lifecycle.wentOn = () => true;
    expect(await f.fm.applyBackendSwitch("worker", ["codex", "gpt-5.5"], "claude-code", () => true)).toBe(t("backend.switched_goes_on", "worker", "codex", "gpt-5.5", "—"));
    f.any.lifecycle.wentOn = () => false;                                // expected to, but the CLI came up in a new one
    f.worker().backend = "claude-code"; f.any.backendGoesOn = () => true;
    expect(await f.fm.applyBackendSwitch("worker", ["codex", "gpt-5.5"], "claude-code", () => true)).toBe(t("backend.switched", "worker", "codex", "gpt-5.5", "—"));
    const s = fleet({}, { status: "stopped" }); s.any.backendGoesOn = () => true;
    expect(await s.fm.applyBackendSwitch("worker", ["codex", "gpt-5.5"], "claude-code", () => true)).toBe(t("backend.switched_not_running_goes_on", "worker", "codex", "gpt-5.5", "—", "stopped"));
  });

  it("M-6000: a CLI that ended right after its start is a failed restart, said once, and never \"now runs\"", async () => {
    const f = fleet(); f.any.restartSingleInstance = vi.fn(async () => { throw new Error("CLI failed to start: it ended right after it started"); });
    const said = await f.fm.applyBackendSwitch("worker", ["codex", "gpt-5.5"], "claude-code", () => true);
    expect(said).toBe(t("backend.restart_failed", "worker", "codex", "CLI failed to start: it ended right after it started"));
    expect(said.match(/restart failed/g)).toHaveLength(1); expect(said).not.toContain("backend_options");
  });

  it("a stopped instance is saved and not started", async () => {
    const f = fleet({}, { status: "stopped" });
    const reply = await f.fm.applyBackendSwitch("worker", ["codex", "gpt-5.5"], "claude-code", () => true);
    expect(reply).toBe(t("backend.switched_not_running", "worker", "codex", "gpt-5.5", "—", "stopped"));
    expect(f.any.saveFleetConfig).toHaveBeenCalledTimes(1);
    expect(f.any.restartSingleInstance).not.toHaveBeenCalled();
  });
});

describe("Discord", () => {
  function slash(f: ReturnType<typeof fleet>, options: Record<string, string> = {}) {
    const respond = vi.fn().mockResolvedValue("reply");
    const respondChoices = vi.fn().mockResolvedValue("reply");
    const respondButtons = vi.fn().mockResolvedValue("reply");
    const retireButtons = vi.fn().mockResolvedValue(undefined);
    f.any.isModelAdmin = vi.fn((user: string) => user === "admin");
    f.any.resolveSlashTarget = vi.fn(() => "worker");
    f.any.menuClickStillCurrent = vi.fn(() => true);
    const data = { command: "backend", channelId: "chan", channelName: "c", userId: "admin", options, respond, respondChoices, respondButtons, retireButtons };
    return { data, respond, respondChoices, respondButtons, retireButtons };
  }

  it("a non-admin is refused as /model refuses", async () => {
    const f = fleet();
    const s = slash(f);
    await f.any.handleBackendSlash({ ...s.data, userId: "guest" }, "discord");
    expect(s.respond).toHaveBeenCalledWith(t("permission.denied"));
    expect(s.respondChoices).not.toHaveBeenCalled();
  });

  it("menus as a select, the confirmation as two buttons; the buttons go when it is answered", async () => {
    const f = fleet();
    const s = slash(f);
    await f.any.handleBackendSlash(s.data, "discord");
    const pick = async (from: ReturnType<typeof vi.fn>, label: string) => {
      const buttons = from.mock.calls.at(-1)![1] as Array<{ id: string; label: string }>;
      const id = buttons.find(b => b.label === label || b.label.startsWith(`${label} `))!.id;
      await f.any.handleBackendSelection({ callbackData: id, userId: "admin", chatId: "chan", messageId: "reply" }, "discord");
    };
    await pick(s.respondChoices, "codex");
    await pick(s.respondChoices, "GPT-5.5");
    expect(s.respondButtons).toHaveBeenCalledTimes(1);
    expect(s.respondButtons.mock.calls[0][0]).toContain(t("backend.confirm_fresh", "codex"));
    await pick(s.respondButtons, t("backend.confirm_button"));
    expect(s.retireButtons).toHaveBeenCalledWith(t("backend.switching", "worker", "codex"));
    await vi.waitFor(() => expect(s.respond).toHaveBeenCalledWith(t("backend.switched", "worker", "codex", "gpt-5.5", "—")));
    expect(f.any.restartSingleInstance).toHaveBeenCalledTimes(1);
  });

  it("options give the direct form; one given without the one before it is the usage", async () => {
    const f = fleet();
    const s = slash(f, { backend: "codex", model: "gpt-5.5" });
    await f.any.handleBackendSlash(s.data, "discord");
    expect(s.respondButtons).toHaveBeenCalledTimes(1);
    const s2 = slash(f, { model: "gpt-5.5" });
    await f.any.handleBackendSlash(s2.data, "discord");
    expect(s2.respond).toHaveBeenCalledWith(t("backend.usage"));
  });
});

describe("the web chat", () => {
  it("one call per step, each choice carrying the arguments so far; the last asks to confirm; the token switches once", async () => {
    const f = fleet();
    const run = (args: string, confirm?: string) => f.fm.webCommand({ instance: "worker", command: "backend", args, ...(confirm ? { confirm } : {}) }, { publicLink: true });
    const first = await run("");
    const na = t("backend.reason_not_installed");
    expect(first.body.choices).toMatchObject({ current: "claude-code", options: [{ id: "claude-code" }, { id: "codex" }, { id: "opencode" }, { id: "opencode2" }, { id: "kiro-cli" },
      { id: "antigravity", disabled: na }, { id: "grok", disabled: na }, { id: "muse", disabled: na }] });
    expect(first.body.choices!.options.slice(0, 5).every((o: { disabled?: string }) => !o.disabled)).toBe(true);
    expect(first.body.choices!.prompt).toBe(t("backend.menu", "claude-code · opus"));
    const second = await run("codex");
    expect(second.body.choices!.options.map(o => o.id)).toEqual(["codex default", "codex gpt-5.5"]);
    const third = await run("codex gpt-5.5");
    expect(third.body.confirm!.message).toContain(t("backend.confirm_fresh", "codex"));
    expect(f.any.saveFleetConfig).not.toHaveBeenCalled();
    // A token answers only the arguments it was asked for.
    expect((await run("codex default", third.body.confirm!.token)).status).toBe(409);
    const again = await run("codex gpt-5.5");
    const done = await run("codex gpt-5.5", again.body.confirm!.token);
    expect(done).toEqual({ status: 200, body: { text: t("backend.switched", "worker", "codex", "gpt-5.5", "—") } });
    expect(f.any.restartSingleInstance).toHaveBeenCalledTimes(1);
    expect((await run("codex gpt-5.5", again.body.confirm!.token)).status).toBe(409);
    expect(f.any.restartSingleInstance).toHaveBeenCalledTimes(1);
  });

  it("#2233: a not-signed-in choice offers Sign in on the dashboard itself; where it offers none, the reason still never says /login, which the web chat does not have (M-5222)", async () => {
    const f = fleet();
    f.any.backendAvailabilityRows = vi.fn(() => [{ backend: "claude-code", state: "usable" }, { backend: "codex", state: "not_signed_in" }, { backend: "antigravity", state: "not_signed_in" }]);
    const codex = async (publicLink: boolean) => (await f.fm.webCommand({ instance: "worker", command: "backend", args: "" }, { publicLink })).body.choices!.options.find((o: { id: string }) => o.id === "codex");
    expect(await codex(false)).toEqual({ id: "codex", label: `codex — ${t("backend.reason_not_signed_in_web")}`, disabled: t("backend.reason_not_signed_in_web"), signIn: "codex" });
    expect(await codex(true)).toEqual({ id: "codex", label: `codex — ${t("backend.reason_not_signed_in_web")}`, disabled: t("backend.reason_not_signed_in_web") });
    const agy = (await f.fm.webCommand({ instance: "worker", command: "backend", args: "" }, { publicLink: false })).body.choices!.options.find((o: { id: string }) => o.id === "antigravity");
    expect(agy, "no Sign in button in this menu for agy").toEqual({ id: "antigravity", label: `antigravity — ${t("backend.reason_not_signed_in_web")}`, disabled: t("backend.reason_not_signed_in_web") });
    expect(t("backend.reason_not_signed_in_web")).not.toContain("/login");
  });

  it("refusals are errors; the backend it runs is a word, not an error", async () => {
    const f = fleet();
    expect((await f.fm.webCommand({ instance: "worker", command: "backend", args: "codex nope" }, { publicLink: false })).status).toBe(400);
    expect(await f.fm.webCommand({ instance: "worker", command: "backend", args: "claude-code" }, { publicLink: false }))
      .toEqual({ status: 200, body: { text: t("backend.same", "worker", "claude-code") } });
  });

  it("the web reads the cached list, and discovers an empty one once, bounded — a probe that fails still leaves the default-only step", async () => {
    const f = fleet();
    rmSync(join(agendHome, "cli-env", "codex.json"));
    const r = await f.fm.webCommand({ instance: "worker", command: "backend", args: "codex" }, { publicLink: false });
    expect(r.body.choices!.options.map(o => o.id)).toEqual(["codex default"]);
    expect(f.any.probeBackendBounded).toHaveBeenCalledTimes(1);
    expect(f.any.probeBackendBounded).toHaveBeenCalledWith("codex", { profile: null });
    // the attempt found nothing: the next step does not try again at once
    await f.fm.webCommand({ instance: "worker", command: "backend", args: "codex" }, { publicLink: false });
    expect(f.any.probeBackendBounded).toHaveBeenCalledTimes(1);
  });
  it("a cached list is read without any probe", async () => {
    const f = fleet();
    await f.fm.webCommand({ instance: "worker", command: "backend", args: "codex" }, { publicLink: false });
    expect(f.any.probeBackendBounded).not.toHaveBeenCalled();
  });

  it("runWebCommand: /backend is allowed where /model is, the public link included", async () => {
    const base = {
      scope: () => "fleet" as const, t: (k: string) => k,
      backendStep: vi.fn(async () => ({ text: "ok" })), backendConfirm: vi.fn(async () => ({ status: 200, text: "done" })),
    } as any;
    expect((await runWebCommand(base, { instance: "w", command: "backend" }, { publicLink: true })).status).toBe(200);
    expect((await runWebCommand(base, { instance: "w", command: "backend", args: "x", confirm: "t" }, { publicLink: true })).body).toEqual({ text: "done" });
    expect(base.backendConfirm).toHaveBeenCalledWith("w", "x", "t");
    expect((await runWebCommand({ ...base, scope: () => "none" }, { instance: "w", command: "backend" }, { publicLink: false })).status).toBe(403);
  });
});

describe("the MCP tool", () => {
  // M-3694 (S-263): an effort is now settable through update_instance_config, but only alone (applyEffort, as /effort)
  // or with a backend switch — never folded into another write; clearing a model stays /backend's, in-process.
  it("an agent's update_instance_config can't clear a model, nor fold an effort into another write", async () => {
    const { outboundHandlers } = await import("../src/outbound-handlers.js");
    const f = fleet();
    const call = (config: unknown) => new Promise<{ result: unknown; error?: string }>(resolve => {
      void outboundHandlers.get("update_instance_config")!(f.fm as never, { name: "worker", config } as never, (result, error) => resolve({ result, error }), {} as never);
    });
    expect((await call({ model: null })).error).toBeTruthy();
    expect((await call({ effort: "low", display_name: "W" })).error).toBe("Set effort in its own update_instance_config call (or together with a backend switch).");
    expect(f.worker()).toMatchObject({ model: "opus", effort: "max" });
    expect(f.worker()).not.toHaveProperty("display_name", "W");
  });
});

// ── #1807 review (Prism r1) ──────────────────────────────────────────────────

describe("M-2731 refreshed backend flow", () => {
  it("uses the refreshed chosen backend through model→effort→final confirm and one write", async () => {
    const f = fleet(); f.any.runBackendProbeWorker = vi.fn(async () => ({ models: [{ id: "new-model", label: "New model" }] }));
    f.any.backendEffortLevels = vi.fn(() => ["low", "high"]);
    const command = (args: string, extra = {}) => f.fm.webCommand({ instance: "worker", command: "backend", args, ...extra }, { publicLink: false });
    const refreshed = await command("codex", { action: "refresh" });
    expect(refreshed.body.choices!.options.some(o => o.id === "codex new-model")).toBe(true); expect(f.saves).toEqual([]);
    const effort = await command("codex new-model"); expect(effort.body.choices!.step).toBe("effort");
    expect(effort.body.choices!.options.map(o => o.id)).toContain("codex new-model high"); expect(f.saves).toEqual([]);
    const ask = await command("codex new-model high"); expect(ask.body.confirm!.message).toContain(t("backend.confirm_fresh", "codex")); expect(f.saves).toEqual([]);
    await command("codex new-model high", { confirm: ask.body.confirm!.token });
    expect(f.saves).toHaveLength(1); expect(f.worker()).toMatchObject({ backend: "codex", model: "new-model", effort: "high" });
  });
});

describe("review r1: effort levels are the model's that will run (codex's differ per model)", () => {
  function codexHome(configured: string) {
    const home = mkdtempSync(join(dataDir, "codex-home-"));
    const model = (slug: string, efforts: string[]) => ({ slug, supported_reasoning_levels: efforts.map(effort => ({ effort })) });
    writeFileSync(join(home, "models_cache.json"), JSON.stringify({ models: [
      model("gpt-5.5", ["low", "medium", "high", "xhigh"]), model("gpt-5.6-luna", ["low", "medium", "high", "xhigh", "max"]),
    ] }));
    writeFileSync(join(home, "config.toml"), `model = "${configured}"\n`);
    vi.stubEnv("CODEX_HOME", home);
  }
  const levelsFor = async (f: ReturnType<typeof fleet>, args: string[]) => {
    delete f.any.backendEffortLevels;                                // the real per-model read, under the scratch CODEX_HOME
    const step = await backendStep(f.any.backendCommandDeps("worker", { live: false }), "worker", args);
    return step.kind === "choose" ? step.choices.map(c => c.token) : step;
  };
  afterEach(() => vi.unstubAllEnvs());

  it("the chosen model's, not the one in config.toml", async () => {
    writeFileSync(join(agendHome, "cli-env", "codex.json"), JSON.stringify({ backend: "codex", models: [{ id: "gpt-5.5", label: "a" }, { id: "gpt-5.6-luna", label: "b" }], probedAt: Date.now() }));
    codexHome("gpt-5.5");
    expect(await levelsFor(fleet(), ["codex", "gpt-5.6-luna"])).toEqual(["default", "low", "medium", "high", "xhigh", "max"]);
    codexHome("gpt-5.6-luna");
    expect(await levelsFor(fleet(), ["codex", "gpt-5.5"])).toEqual(["default", "low", "medium", "high", "xhigh"]);
    // …and judged the same way when typed: max is no level of gpt-5.5.
    expect(await levelsFor(fleet(), ["codex", "gpt-5.5", "max"])).toMatchObject({ kind: "refuse" });
    // Control: the default model is config.toml's.
    expect(await levelsFor(fleet(), ["codex", "default"])).toEqual(["default", "low", "medium", "high", "xhigh", "max"]);
  });
});

describe("review r1: the switch is fenced to the instance and backend it was confirmed for", () => {
  it("two switches confirmed together: one is written, the other refused", async () => {
    const f = fleet();
    writeFileSync(join(agendHome, "cli-env", "opencode.json"), JSON.stringify({ backend: "opencode", models: [{ id: "p/m", label: "m" }], probedAt: Date.now() }));
    const replies = await Promise.all([
      f.fm.applyBackendSwitch("worker", ["codex", "gpt-5.5"], "claude-code", () => true),
      f.fm.applyBackendSwitch("worker", ["opencode", "default"], "claude-code", () => true),
    ]);
    expect(replies.filter(r => r === t("backend.changed", "worker", "claude-code"))).toHaveLength(1);
    expect(f.saves).toHaveLength(1);
    expect(f.any.restartSingleInstance).toHaveBeenCalledTimes(1);
  });

  it("a backend changed while the model list was being read: nothing written", async () => {
    const f = fleet();
    let release!: () => void;
    const held = new Promise<void>(r => { release = r; });
    const real = f.any.backendModelOptions.bind(f.fm);
    f.any.backendModelOptions = vi.fn(async (b: string, o: unknown) => { await held; return real(b, o); });
    const pending = f.fm.applyBackendSwitch("worker", ["codex", "gpt-5.5"], "claude-code", () => true);
    await settle();
    f.worker().backend = "opencode";
    release();
    expect(await pending).toBe(t("backend.changed", "worker", "claude-code"));
    expect(f.any.saveFleetConfig).not.toHaveBeenCalled();
  });

  it("the web: a token asked for a stopped instance that was deleted and created again is refused; the same instance is not", async () => {
    const f = fleet({}, { status: "stopped" });
    const ask = async () => (await f.fm.webCommand({ instance: "worker", command: "backend", args: "codex gpt-5.5" }, { publicLink: false })).body.confirm!.token;
    const confirm = (token: string) => f.fm.webCommand({ instance: "worker", command: "backend", args: "codex gpt-5.5", confirm: token }, { publicLink: false });
    const stale = await ask();
    const instances = f.fm.fleetConfig!.instances as any;
    const old = instances.worker;
    delete instances.worker;
    instances.worker = { ...old, working_directory: join(dataDir, "elsewhere") };      // the same name, another instance
    expect((await confirm(stale)).status).toBe(409);
    expect(f.any.saveFleetConfig).not.toHaveBeenCalled();
    // Control: asked and confirmed for the instance as it is — saved once, and a stopped one is not started.
    expect(await confirm(await ask())).toEqual({ status: 200, body: { text: t("backend.switched_not_running", "worker", "codex", "gpt-5.5", "—", "stopped") } });
    expect(f.any.saveFleetConfig).toHaveBeenCalledTimes(1);
    expect(f.any.restartSingleInstance).not.toHaveBeenCalled();
  });

  it("a menu step clicked after the instance was replaced is stale", async () => {
    const f = fleet();
    await f.fm.runBackendCommand("worker", "/backend", "admin", "chan", f.adapter, "chat", "topic", "telegram");
    const instances = f.fm.fleetConfig!.instances as any;
    instances.worker = { ...instances.worker };
    await click(f, "codex");
    expect(f.editMessageRemoveButtons.mock.calls.at(-1)![2]).toBe(t("menu.click_stale"));
    expect(f.promptUser).toHaveBeenCalledTimes(1);
  });
});

describe("review r1: a credential profile is a login of one backend", () => {
  it("the same profile name under the new backend is checked: refused while that backend has no login there", async () => {
    const f = fleet({ backend_options: { "claude-code": { credential_profile: "personal" }, "kiro-cli": { credential_profile: "personal" } } });
    const reply = await f.fm.applyBackendSwitch("worker", ["kiro-cli", "default", "default"], "claude-code", () => true);
    expect(reply).toContain('credential profile "personal" has no kiro-cli login yet');
    expect(f.worker()).toMatchObject({ backend: "claude-code", model: "opus", effort: "max" });
    expect(f.any.saveFleetConfig).not.toHaveBeenCalled();
  });

  it("control: the shared login (no profile for the new backend) is not gated", async () => {
    const f = fleet({ backend_options: { "claude-code": { credential_profile: "personal" } } });
    const reply = await f.fm.applyBackendSwitch("worker", ["kiro-cli", "default", "default"], "claude-code", () => true);
    expect(reply).toBe(t("backend.switched", "worker", "kiro-cli", t("backend.default_cli"), t("backend.default_cli")));
    expect(f.any.saveFleetConfig).toHaveBeenCalledTimes(1);
  });
});

describe("review r1: a listed model is selectable, whatever its name looks like on its backend", () => {
  const AGY = [{ id: "Gemini 3.5 Flash (High)", label: "Gemini 3.5 Flash (High)" }, { id: "gemini-3.6-flash-high", label: "flash" }];
  beforeEach(() => writeFileSync(join(agendHome, "cli-env", "antigravity.json"), JSON.stringify({ backend: "antigravity", models: AGY, probedAt: Date.now() })));

  const withAgy = () => { const f = fleet(); f.any.backendAvailabilityRows = vi.fn(() => KNOWN_BACKENDS.filter(b => b !== "mock").map(backend => ({ backend, state: "usable" }))); return f; };

  it("Telegram: antigravity's display-name model goes on to the effort step", async () => {
    const f = withAgy();
    await f.fm.runBackendCommand("worker", "/backend antigravity", "admin", "chan", f.adapter, "chat", "topic", "telegram");
    await click(f, "Gemini 3.5 Flash (High)");
    expect(f.promptUser.mock.calls.at(-1)![1]).toBe(t("backend.effort_menu", "antigravity", "Gemini 3.5 Flash (High)"));
  });

  it("the web: the choice keeps the name whole, and the next call is the effort step, not the usage", async () => {
    const f = withAgy();
    const step = await f.fm.webCommand({ instance: "worker", command: "backend", args: "antigravity" }, { publicLink: false });
    const id = step.body.choices!.options.find(o => o.label === "Gemini 3.5 Flash (High)")!.id;
    expect(id).toBe('antigravity "Gemini 3.5 Flash (High)"');
    const next = await f.fm.webCommand({ instance: "worker", command: "backend", args: id }, { publicLink: false });
    expect(next.body.choices!.prompt).toBe(t("backend.effort_menu", "antigravity", "Gemini 3.5 Flash (High)"));
    expect(next.body.choices!.options[1]!.id).toBe('antigravity "Gemini 3.5 Flash (High)" low');
  });

  it("controls: the slug still works; a name its launch line cannot carry is refused, listed or not", async () => {
    const d = deps({ availability: () => ["claude-code", "codex", "antigravity"].map(backend => ({ backend, state: "usable" as const })), models: async b => b === "antigravity" ? [...AGY, { id: 'bad"q', label: "q" }] : [{ id: "gpt 5", label: "spaced" }] });
    expect((await backendStep(d, "w", ["antigravity", "gemini-3.6-flash-high"])).kind).toBe("confirm");
    expect((await backendStep(d, "w", ["antigravity", "Gemini 3.5 Flash (High)"])).kind).toBe("confirm");
    expect((await backendStep(d, "w", ["antigravity", 'bad"q'])).kind).toBe("refuse");
    expect((await backendStep(d, "w", ["antigravity", "x\ny"])).kind).toBe("refuse");
    expect((await backendStep(d, "w", ["codex", "gpt 5"])).kind).toBe("refuse");                  // codex's builder runs validateModel
  });
});

// ── #1811 landed: the effort step offers only what the new CLI's launch will pass ──────────────────────────

describe("the effort step relies on the launch gate (#1811)", () => {
  afterEach(() => { vi.unstubAllEnvs(); resetCliHelpCache(); });
  /** A fake `claude` first on PATH, printing this help (a generated fixture, never the real CLI). */
  const fakeClaude = (help: string) => {
    const bin = mkdtempSync(join(dataDir, "bin-"));
    const path = join(bin, "claude");
    writeFileSync(path, `#!/bin/sh\ncat <<'AGEND_HELP_EOF'\n${help}\nAGEND_HELP_EOF\n`);
    chmodSync(path, 0o755);
    registerExecutableFixture(path);
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
    resetCliHelpCache();
  };
  const onCodex = () => { const f = fleet({ backend: "codex", model: "gpt-5.5" }); delete f.any.backendEffortLevels; return f; };
  const step = (f: ReturnType<typeof fleet>, args: string[]) => backendStep(f.any.backendCommandDeps("worker", { live: false }), "worker", args);

  it("claude whose help lists --effort and its levels: those levels", async () => {
    fakeClaude("  --effort <level>    Effort level for the current session\n                      (low, medium, high, xhigh, max)\n");
    const s = await step(onCodex(), ["claude-code", "sonnet"]);
    expect(s.kind === "choose" && s.choices.map(c => c.token)).toEqual(["default", "low", "medium", "high", "xhigh", "max"]);
  });

  it("a claude without --effort: no effort step, the confirmation says so, and a typed effort is refused", async () => {
    fakeClaude("  --model <model>   Model\n");
    const f = onCodex();
    const s = await step(f, ["claude-code", "sonnet"]);
    expect(s.kind).toBe("confirm");
    expect(s.kind === "confirm" && s.text).toContain(t("backend.confirm_no_effort", "claude-code"));
    expect(await step(f, ["claude-code", "sonnet", "high"])).toEqual({ kind: "refuse", text: t("backend.no_effort", "claude-code") });
  });

  it("codex whose model a project config could change: no effort step (the launch would not pass one)", async () => {
    const f = fleet();
    delete f.any.backendEffortLevels;
    const home = mkdtempSync(join(dataDir, "codex-home-"));
    writeFileSync(join(home, "models_cache.json"), JSON.stringify({ models: [{ slug: "gpt-5.5", supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }] }] }));
    writeFileSync(join(home, "config.toml"), `model = "gpt-5.5"\n`);
    vi.stubEnv("CODEX_HOME", home);
    const work = join(dataDir, "w");
    mkdirSync(join(work, ".git"), { recursive: true });
    expect(((await step(f, ["codex", "default"])) as any).choices.map((c: { token: string }) => c.token)).toEqual(["default", "low", "high"]);
    mkdirSync(join(work, ".codex"), { recursive: true });
    writeFileSync(join(work, ".codex", "config.toml"), `model = "gpt-6"\n`);
    expect((await step(f, ["codex", "default"])).kind).toBe("confirm");
    // A model chosen here is given on the command line: proven again.
    expect(((await step(f, ["codex", "gpt-5.5"])) as any).choices.map((c: { token: string }) => c.token)).toEqual(["default", "low", "high"]);
  });
});

describe("review r2: with the default model, codex's levels are those of the model its NEXT launch runs", () => {
  afterEach(() => vi.unstubAllEnvs());
  const CATALOG = JSON.stringify({ models: [
    { slug: "gpt-5.6-luna", supported_reasoning_levels: ["low", "medium", "high", "xhigh", "max"].map(effort => ({ effort })) },
    { slug: "gpt-5.5", supported_reasoning_levels: ["low", "medium", "high", "xhigh"].map(effort => ({ effort })) },
  ] });
  /** The shared codex config, and (optionally) the instance's codex home as an earlier launch's real writeConfig left it. */
  async function setup(opts: { earlier?: string; shared: string; defaults?: Record<string, unknown> }) {
    const { CodexBackend } = await import("../src/backend/codex.js");
    const shared = mkdtempSync(join(dataDir, "codex-shared-"));
    writeFileSync(join(shared, "models_cache.json"), CATALOG);
    vi.stubEnv("CODEX_HOME", shared);
    writeFileSync(join(agendHome, "cli-env", "codex.json"), JSON.stringify({ backend: "codex", probedAt: Date.now(),
      models: [{ id: "gpt-5.5", label: "GPT-5.5" }, { id: "gpt-5.6-luna", label: "Luna" }] }));
    const f = fleet({ backend: "claude-code", model: "opus" });
    Object.assign(f.fm.fleetConfig!.defaults, opts.defaults ?? {});
    delete f.any.backendEffortLevels;
    const instanceDir = f.any.getInstanceDir("worker");
    mkdirSync(instanceDir, { recursive: true });
    const work = join(dataDir, "w");
    mkdirSync(join(work, ".git"), { recursive: true });
    const launchConfig = { workingDirectory: work, instanceDir, instanceName: "worker", mcpServers: {} };
    if (opts.earlier) {
      writeFileSync(join(shared, "config.toml"), `model = "${opts.earlier}"\n`);
      new CodexBackend(instanceDir).writeConfig(launchConfig as never);            // the earlier codex launch
    }
    writeFileSync(join(shared, "config.toml"), `model = "${opts.shared}"\n`);
    const levels = async (model = "default") => {
      const s = await backendStep(f.any.backendCommandDeps("worker", { live: false }), "worker", ["codex", model]);
      return s.kind === "choose" ? s.choices.map(c => c.token) : [];
    };
    /** The real next launch: writeConfig, then buildCommand — does it pass max? */
    const nextLaunchPassesMax = (model?: string) => {
      const b = new CodexBackend(instanceDir);
      b.writeConfig(launchConfig as never);
      (b as any).planResume = () => ({ mode: "fresh", reason: "none" });
      return b.buildCommand({ ...launchConfig, effort: "max", ...(model ? { model } : {}) } as never).includes(`model_reasoning_effort="max"`);
    };
    return { f, levels, nextLaunchPassesMax };
  }

  it("an earlier launch's luna, the shared config now gpt-5.5: no max offered, none accepted — the next launch would drop it", async () => {
    const s = await setup({ earlier: "gpt-5.6-luna", shared: "gpt-5.5" });
    expect(await s.levels()).not.toContain("max");
    expect(await s.f.fm.applyBackendSwitch("worker", ["codex", "default", "max"], "claude-code", () => true))
      .toBe(t("backend.unknown_effort", "max", "codex", "default, low, medium, high, xhigh"));
    expect(s.f.any.saveFleetConfig).not.toHaveBeenCalled();
    expect(s.nextLaunchPassesMax()).toBe(false);
  });

  it("the inverse: an earlier gpt-5.5, the shared config now luna — max is offered, and the next launch passes it", async () => {
    const s = await setup({ earlier: "gpt-5.5", shared: "gpt-5.6-luna" });
    expect(await s.levels()).toContain("max");
    expect(s.nextLaunchPassesMax()).toBe(true);
  });

  it("controls: no earlier codex home; both the same; a chosen model; an inherited model outranks both files", async () => {
    expect(await (await setup({ shared: "gpt-5.6-luna" })).levels()).toContain("max");
    const same = await setup({ earlier: "gpt-5.5", shared: "gpt-5.5" });
    expect(await same.levels()).not.toContain("max");
    expect(same.nextLaunchPassesMax()).toBe(false);
    const chosen = await setup({ earlier: "gpt-5.5", shared: "gpt-5.5" });
    expect(await chosen.levels("gpt-5.6-luna")).toContain("max");
    expect(chosen.nextLaunchPassesMax("gpt-5.6-luna")).toBe(true);
    const inherited = await setup({ earlier: "gpt-5.6-luna", shared: "gpt-5.6-luna", defaults: { model: "gpt-5.5" } });
    expect(await inherited.levels()).not.toContain("max");
  });
});

describe("#2078 review: an instance on a credential profile is judged by that profile's login", () => {
  it("default login signed out, the instance's profile signed in: offered and switchable; a signed-out profile is left to the profile gate", async () => {
    const { credentialProfileStoreHome } = await import("../src/backend/credential-profile.js");
    const f = fleet({ backend_options: { codex: { credential_profile: "work" } } });
    f.any.backendAvailabilityRows = vi.fn(() => [{ backend: "claude-code", state: "usable", path: "/bin/claude" }, { backend: "codex", state: "not_signed_in", path: "/bin/codex", auth: "invalid" }]);
    const store = credentialProfileStoreHome(f.fm.dataDir, "codex", "work");
    mkdirSync(store, { recursive: true });
    writeFileSync(join(store, "auth.json"), JSON.stringify({ tokens: { access_token: "c".repeat(32) } }));
    const rows = f.fm.backendAvailabilityFor("worker");
    expect(rows.find((r: any) => r.backend === "codex")).toMatchObject({ state: "usable", auth: "valid" });
    const step = await backendStep(f.any.backendCommandDeps("worker", { live: false }), "worker", ["codex"]);
    expect(step.kind).toBe("choose");
    rmSync(join(store, "auth.json"));
    // No claim from the default login; update_instance_config's profile gate refuses it with the profile's own command.
    expect(f.fm.backendAvailabilityFor("worker").find((r: any) => r.backend === "codex")!.state).toBe("unknown");
  });
});
