import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createBackend } from "../../src/backend/factory.js";
import { OpenCode2Backend } from "../../src/backend/opencode2.js";
import * as discovery from "../../src/backend/opencode2-probe.js";
import { UnsupportedCliError, type CliBackendConfig } from "../../src/backend/types.js";
import { KNOWN_BACKENDS } from "../../src/config-validator.js";
import { resolveBackendBinary } from "../../src/backend-availability.js";

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "oc2-test-"));
  dirs.push(dir);
  const path = join(dir, "opencode");
  writeFileSync(path, "", { mode: 0o755 });
  vi.spyOn(discovery, "discoverOpenCode2").mockResolvedValue({ path, version: "2.5.1" });
  const config = (name: string): CliBackendConfig => {
    const instanceDir = join(dir, name);
    mkdirSync(instanceDir, { mode: 0o700 });
    return { instanceName: name, workingDirectory: dir, instanceDir, instructions: "fixture",
      model: "local/" + name, mcpServers: { agend: { command: "node", args: ["bridge"], env: { FIXTURE: "local-only" } } } };
  };
  return { dir, path, config };
}

describe("OpenCode 2 host backend", () => {
  it("is selectable separately and only launches a verified binary", async () => {
    const { dir, path, config } = fixture();
    expect(KNOWN_BACKENDS).toContain("opencode2");
    expect(await resolveBackendBinary("opencode2")).toBe(path);
    const backend = createBackend("opencode2", dir) as OpenCode2Backend;
    expect(backend).toBeInstanceOf(OpenCode2Backend);
    vi.mocked(discovery.discoverOpenCode2).mockResolvedValue(null);
    await expect(backend.assertLaunchSupported()).rejects.toThrow(UnsupportedCliError);
    expect(() => backend.buildCommand(config("a"))).toThrow(UnsupportedCliError);
  });

  it("refuses a replacement at the verified path before launch or another config write", async () => {
    const { path, config } = fixture();
    const c = config("one");
    const backend = new OpenCode2Backend(c.instanceDir);
    await backend.assertLaunchSupported();
    backend.writeConfig(c);
    expect(backend.buildCommand(c)).toContain(path);
    renameSync(path, path + ".old");
    writeFileSync(path, "", { mode: 0o755 });
    expect(() => backend.buildCommand(c)).toThrow(UnsupportedCliError);
    expect(() => backend.writeConfig(c)).toThrow(UnsupportedCliError);
  });

  it("isolates settings, connectors and sessions for agents with a common project", async () => {
    const { dir, config } = fixture();
    const project = join(dir, "opencode.json");
    writeFileSync(project, "unchanged");
    const ids = new Set();
    for (const name of ["one", "two"]) {
      const c = { ...config(name), skipPermissions: false };
      const backend = new OpenCode2Backend(c.instanceDir);
      await backend.assertLaunchSupported();
      backend.writeConfig(c);
      const cmd = backend.buildCommand(c);
      expect(cmd).toContain("--standalone --session ses_");
      expect(cmd).not.toContain("--auto");
      expect(cmd).not.toMatch(/--model|--continue|local-only/);
      const content = JSON.parse(cmd.match(/OPENCODE_CONFIG_CONTENT='([^']+)'/)![1]!);
      expect(content.plugins).toEqual([join(c.instanceDir, "opencode2-guard")]);
      const wrapper = join(c.instanceDir, "mcp-wrapper-agend.sh");
      for (const resource of ["external_directory:*", "shell:*"]) {
        for (const action of ["experimental.tool.auto", "experimental.permission.save"]) {
          expect(content.policies).toContainEqual({ action, resource, effect: "deny" });
        }
      }
      expect(content).toMatchObject({ model: "local/" + name, update: "disable", instructions: [join(c.instanceDir, "fleet-instructions.md")],
        mcp: { servers: { agend: { type: "local", command: [wrapper], codemode: false } } } });
      expect(statSync(wrapper).mode & 0o777).toBe(0o700);
      expect(readFileSync(wrapper, "utf8")).toContain("local-only");
      expect(cmd).toContain(backend.getSessionId());
      ids.add(backend.getSessionId());
    }
    expect(ids.size).toBe(2);
    expect(readFileSync(project, "utf8")).toBe("unchanged");
  });

  it.each([undefined, true, false])("guards raw commands in both permission modes (skip=%s)", async (skipPermissions) => {
    const c = { ...fixture().config("one"), skipPermissions };
    const backend = new OpenCode2Backend(c.instanceDir);
    await backend.assertLaunchSupported();
    backend.writeConfig(c);
    const content = JSON.parse(backend.buildCommand(c).match(/OPENCODE_CONFIG_CONTENT='([^']+)'/)![1]!);
    expect(content.plugins).toEqual([join(c.instanceDir, "opencode2-guard")]);
    expect(content.policies).toHaveLength(skipPermissions === false ? 4 : 2);
    const file = join(content.plugins[0], "server.js");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const url = "data:text/javascript;base64," + readFileSync(file).toString("base64");
    const plugin = (await import(/* @vite-ignore */ url)).default;
    type Hook = (event: object) => void;
    const hooks = new Map<string, Hook>();
    const hook = (name: string, fn: Hook) => hooks.set(name, fn);
    await plugin.setup({ tool: { hook }, permission: { hook } });
    expect([...hooks.keys()]).toEqual(skipPermissions === false ? ["execute.before"] : ["execute.before", "evaluate"]);
    const shell = (command: string) => hooks.get("execute.before")!({ tool: "shell", input: { command } });
    expect(() => shell("date && ls -la")).not.toThrow();
    for (const cmd of ['echo "Allow once" && cd $dir', "find . -delete", "cd sub && rm file"]) {
      expect(() => shell(cmd)).toThrow(/safety guard denied/);
    }
    // The native hook receives the whole command even when the pane wraps
    // a flag across columns or cuts off the end of the preview.
    const wrapped = "find . -name " + "x".repeat(102) + " -delete";
    const truncated = "echo " + "x".repeat(512) + " && cd $dir";
    for (const [command, end] of [[wrapped, 119], [truncated, 120]] as const) {
      expect(() => shell(command.slice(0, end))).not.toThrow();
      expect(() => shell(command)).toThrow(/safety guard denied/);
    }
    if (skipPermissions === false) {
      expect(content.permissions).toBeUndefined();
      return;
    }
    for (const action of ["shell", "external_directory", "other"]) {
      if (action !== "other") {
        expect(content.permissions).toContainEqual({ action, resource: "*", effect: "ask" });
        expect(content.policies).toContainEqual({ action: "experimental.permission.save", resource: action + ":*", effect: "deny" });
      }
      for (const effect of ["ask", "deny"]) {
        const event = { action, effect };
        hooks.get("evaluate")!(event);
        expect(event.effect).toBe(effect === "ask" && action !== "other" ? "allow" : effect);
      }
    }
  });

  it.each([false, true])("uses the current session model and only skips Claude skills (skip=%s)", async skipPermissions => {
    const runtime = "Runtime: kind=fleet-topic, backend=opencode2, model=default (this CLI does not report a default).";
    const c = { ...fixture().config("one"), skipPermissions, instructions: "# AgEnD Fleet Context\n" + runtime };
    const backend = new OpenCode2Backend(c.instanceDir);
    await backend.assertLaunchSupported();
    backend.writeConfig(c);
    const cmd = backend.buildCommand(c);
    expect(cmd).toContain("OPENCODE_DISABLE_CLAUDE_CODE_SKILLS=1 ");
    expect(cmd).not.toMatch(/OPENCODE_DISABLE_(?:CLAUDE_CODE|PROJECT_CONFIG)=/);
    const content = JSON.parse(cmd.match(/OPENCODE_CONFIG_CONTENT='([^']+)'/)![1]!);
    const dir = join(c.instanceDir, "opencode2-runtime");
    expect(content.plugins).toEqual([join(c.instanceDir, "opencode2-guard"), dir]);
    const url = "data:text/javascript;base64," + readFileSync(join(dir, "server.js")).toString("base64");
    const plugin = (await import(/* @vite-ignore */ url)).default;
    const hook = vi.fn();
    await plugin.setup({ session: { hook } });
    expect(hook).toHaveBeenCalledWith("context", expect.any(Function));
    const system = [{ text: c.instructions }, { text: "unrelated" }];
    for (const id of ["probe", "other", "invalid\ntext", undefined]) {
      const event = { model: { providerID: "local", id }, system, messages: [{ text: runtime }] };
      hook.mock.calls[0][1](event);
      expect(event.system[0].text).toBe(id === "probe" || id === "other"
        ? "# AgEnD Fleet Context\nRuntime: kind=fleet-topic, backend=opencode2, model=local/" + id + "."
        : c.instructions);
      expect(event.system[1].text).toBe("unrelated");
      expect(event.messages[0].text).toBe(runtime);
      expect(system[0].text).toBe(c.instructions);
    }

    // A resumed session retains its initial fallback and replays newer
    // instructions (including MCP updates) as separate system messages.
    const old = runtime.replace(" (this CLI does not report a default)", "");
    const updated = "    You are an agent. " + runtime;
    const messages = ["system", "user", "assistant", "tool"].map(role => ({
      role, content: [{ type: "text", text: updated }, { type: "text", text: runtime }],
    }));
    const resumed = {
      model: { providerID: "google-ai-plan", id: "gemini-4-hydrogen" },
      system: [{ text: old }], messages,
    };
    hook.mock.calls[0][1](resumed);
    const active = old.replace("default", "google-ai-plan/gemini-4-hydrogen");
    expect(resumed.system[0].text).toBe(active);
    expect(resumed.messages[0].content.map(part => part.text)).toEqual([updated.replace(runtime, active), active]);
    expect(resumed.messages.slice(1)).toEqual(messages.slice(1));
    expect(messages[0].content[0].text).toBe(updated);
    expect(readFileSync(join(c.instanceDir, "fleet-instructions.md"), "utf8")).toBe(c.instructions);
  });

  it.each(["local/new", "default (this CLI does not report a default)"])(
    "refreshes an explicit model saved before launch with %s", async launch => {
      const prefix = "Runtime: kind=fleet-topic, backend=opencode2, model=";
      const c = { ...fixture().config("one"), instructions: prefix + launch + "." };
      const backend = new OpenCode2Backend(c.instanceDir);
      await backend.assertLaunchSupported();
      backend.writeConfig(c);
      const file = join(c.instanceDir, "opencode2-runtime", "server.js");
      const url = "data:text/javascript;base64," + readFileSync(file).toString("base64");
      const hook = vi.fn();
      await (await import(/* @vite-ignore */ url)).default.setup({ session: { hook } });
      const old = prefix + "local/old.";
      const active = prefix + "local/new.";
      const untouched = [old + " Extra text", old.replace("opencode2", "codex"),
        old.replace("fleet-topic", "classic"), prefix + "x".repeat(514) + "."].join("\n");
      const messages = ["system", "user", "assistant", "tool"].map(role =>
        ({ role, content: [{ type: "text", text: "-" + old + "\n+" + c.instructions }] }));
      const event = { model: { providerID: "local", id: "new" }, system: [{ text: old }, { text: untouched }], messages };
      hook.mock.calls[0][1](event);
      expect(event.system).toEqual([{ text: active }, { text: untouched }]);
      expect(event.messages[0].content[0].text).toBe("-" + active + "\n+" + active);
      for (const message of event.messages.slice(1)) expect(message.content[0].text).toBe("-" + old + "\n+" + c.instructions);
    },
  );

  it("uses only an explicit valid instance session and honors manual permissions", async () => {
    const c = fixture().config("one");
    const backend = new OpenCode2Backend(c.instanceDir);
    const file = join(c.instanceDir, "session-id");
    const id = "ses_" + "a".repeat(26);
    writeFileSync(file, id);
    await backend.assertLaunchSupported();
    backend.writeConfig({ ...c, skipPermissions: false });
    const cmd = backend.buildCommand({ ...c, skipPermissions: false });
    expect(cmd).toContain("--session " + id);
    expect(cmd).not.toContain("--auto");
    expect(backend.buildCommand({ ...c, skipResume: true })).not.toContain(id);
    writeFileSync(file, id + " --continue");
    expect(backend.buildCommand(c)).not.toContain(id);
  });

  it.each(["Allow once   Always allow   Reject", "Allow once   Reject"])("holds a live prompt without selecting an option (%s)", choices => {
    const [dialog] = new OpenCode2Backend("/unused").getRuntimeDialogs();
    const pane = "△ Permission required\nRead file\n" + choices + "   ctrl+f fullscreen  ⇆ select  enter confirm";
    expect(dialog!.isActive!(pane)).toBe(true);
    expect(dialog).toMatchObject({ holdOnly: true, keys: [], blocksDelivery: true, inputBlocked: true });
    expect(dialog!.isActive!(pane + "\nshift+tab agents  ctrl+p commands")).toBe(false);
  });

  it("rejects guarded shell requests and leaves ordinary decisions to a person", () => {
    const dialogs = new OpenCode2Backend("/unused").getRuntimeDialogs();
    const active = (body: string) => dialogs.filter(d =>
      d.isActive!("△ Permission required\n ┃  " + body + "\n ┃ Allow once   Reject    ctrl+f fullscreen  ⇆ select  enter confirm"));
    for (const body of ['$ echo "Allow once" && cd $dir', "$ find . -delete", "$ cd $dir", "$ cd test && rm a"]) {
      expect(active(body)).toMatchObject([{ interactionKind: "dangerous_command", keys: ["Escape"], verifyAfterKeys: true }]);
    }
    for (const body of ['$ echo "Allow once"', "$ pwd", "← Access external directory /tmp/outside", "← Access external directory /tmp/$ find . -delete"]) {
      expect(active(body)).toMatchObject([{ interactionKind: "permission", holdOnly: true, keys: [] }]);
    }
  });
  it("holds the 2.5.1 external-directory pane with the final border but ignores old cards", () => {
    const pane = ` ! AUDIT_OK                      +
  ┃
  ┃  Read /tmp/outside/probe.txt for this synthetic test
  ┃
     ⠧ Read /tmp/outside/probe.txt
  ┃
  ┃  △ Permission required
  ┃    ← Access external directory /tmp/outside
  ┃
  ┃  Patterns
  ┃
  ┃  - /tmp/outside/*
  ┃
  ┃
  ┃   Allow once   Reject                                                ctrl+f fullscreen  ⇆ select  enter confirm
  ┃
`;
    const backend = new OpenCode2Backend("/unused");
    const idle = readFileSync(join(__dirname, "../fixtures/opencode2-2.5.1-idle-context.pane.txt"), "utf8");
    const dialogs = backend.getRuntimeDialogs();
    const active = (text: string) => dialogs.filter(d => d.isActive!(text));
    expect(backend.getReadyPattern().test(idle + pane)).toBe(false);
    expect(active(idle + pane)).toMatchObject([{ interactionKind: "permission", blocksDelivery: true }]);
    expect(active(pane + idle)).toEqual([]);
    expect(active(pane)).toMatchObject([{ interactionKind: "permission", keys: [], holdOnly: true,
      blocksDelivery: true, inputBlocked: true }]);
    expect(active(pane + "  ┃  Build · Probe Local")).toEqual([]);
    expect(active(pane + "  shift+tab agents   ctrl+p commands")).toEqual([]);
  });
});

it("recognizes the two interrupt frames, never the pre-spinner frame (2.5.1)", () => {
  // All three synthetic-session captures share the same wrapped text. The
  // logger elided blank rows, so also replay with unused viewport space.
  const { wire, body, frames } = JSON.parse(readFileSync(
    new URL("../fixtures/opencode2-submission-4519.json", import.meta.url), "utf8",
  )) as { wire: string[]; body: string[]; frames: [string, string][] };
  const backend = new OpenCode2Backend(fixture().dir);
  for (const gap of [0, 17]) {
    const rows = [...body.slice(0, -5), ...Array(gap).fill(""), ...body.slice(-5)];
    expect(frames.map(([top, footer]) =>
      backend.confirmsHumanSubmission([top, ...rows, footer].join("\n"), wire.join("\n")),
    )).toEqual([false, true, true]);
  }
});

it("uses only the newest marker and requires a human receipt ID", () => {
  const backend = new OpenCode2Backend(fixture().dir);
  const marker = "[hid:hmsg-11111111-1111-4111-8111-111111111111]";
  const bubble = (id: string, text: string) => ["  ┃", "  ┃  " + id, "  ┃  " + text, "  ┃"];
  const footer = ["  ┃", "  ┃", "  ┃", "  ┃  Build · Probe Local", "  ╹▀▀▀", "   ⬝⬝⬝⬝⬝■■■ esc interrupt  ctrl+p commands"];
  const two = [...bubble(marker, "old"), ...bubble(marker, "new"), ...footer].join("\n");
  expect(backend.confirmsHumanSubmission(two, marker + "\nnew")).toBe(true);
  // Starting at the first marker would combine two bubbles into this exact wire.
  expect(backend.confirmsHumanSubmission(two, [marker, "old", marker, "new"].join("\n"))).toBe(false);
  const invalid = "[hid:quoted]";
  expect(backend.confirmsHumanSubmission([...bubble(invalid, "new"), ...footer].join("\n"), invalid + "\nnew")).toBe(false);
});

describe("OpenCode 2 model variants", () => {
  const model = "google-ai-plan/gemini-4-neon";
  it.each(["low", "medium", "high", "xhigh"])("sets %s for fresh and resumed primary requests", async effort => {
    const c = { ...fixture().config("one"), model, effort };
    const backend = new OpenCode2Backend(c.instanceDir);
    await backend.assertLaunchSupported();
    backend.writeConfig(c);
    const content = JSON.parse(backend.buildCommand(c).match(/OPENCODE_CONFIG_CONTENT='([^']+)'/)![1]!);
    expect(content.model).toEqual({ providerID: "google-ai-plan", model: "gemini-4-neon", variant: effort });
    const dir = join(c.instanceDir, "opencode2-effort");
    expect(content.plugins).toEqual([join(c.instanceDir, "opencode2-guard"), dir]);
    const hook = vi.fn();
    const url = "data:text/javascript;base64," + readFileSync(join(dir, "server.js")).toString("base64");
    await (await import(/* @vite-ignore */ url)).default.setup({ session: { hook } });
    expect(hook).toHaveBeenCalledWith("experimental.model.resolve", expect.any(Function));
    const resolve = hook.mock.calls[0][1];
    const unresolved = { kind: "primary" };
    expect(() => resolve(unresolved)).not.toThrow();
    expect(unresolved).toStrictEqual({ kind: "primary" });
    const ref = Object.freeze({ providerID: "google-ai-plan", id: "gemini-4-neon", variant: "default" });
    const event = { kind: "primary", model: ref };
    resolve(event);
    expect(event.model).toEqual({ ...ref, variant: effort });
    for (const other of [{ kind: "title", model: ref }, { kind: "primary", model: { ...ref, providerID: "google" } },
      { kind: "primary", model: { ...ref, id: "gemini-4-carbon" } }]) {
      const before = other.model;
      resolve(other);
      expect(other.model).toBe(before);
    }
    backend.writeConfig({ ...c, effort: undefined });
    expect(backend.buildCommand(c)).not.toContain("opencode2-effort");
  });
  it.each([[model, undefined], [model, "max"], ["google/gemini-4-neon", "high"], [undefined, "high"]])(
    "leaves %s alone with effort %s", async (id, effort) => {
      const c = { ...fixture().config("one"), model: id, effort };
      const backend = new OpenCode2Backend(c.instanceDir);
      await backend.assertLaunchSupported();
      backend.writeConfig(c);
      const content = JSON.parse(backend.buildCommand(c).match(/OPENCODE_CONFIG_CONTENT='([^']+)'/)![1]!);
      expect(content.model).toBe(id);
      expect(content.plugins).toEqual([join(c.instanceDir, "opencode2-guard")]);
    },
  );
});
