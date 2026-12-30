/**
 * M-4305: General's instance-lifecycle skill teaches Windows Runtime creation. The facts it states must stay the
 * code's: every field the Windows request accepts, the defaults, the pane/backend limits, the refusals it quotes and
 * the private-folder setting's labels.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NativeInstanceCreateArgs, parseNativeInstanceCreate } from "../src/native-instance-input.js";
import { GENERAL_SKILL_NAMES } from "../src/general-role.js";

const read = (file: string) => readFileSync(join(process.cwd(), file), "utf8");
const SKILL = read("src/general-knowledge/skills/instance-lifecycle/SKILL.md");
const section = SKILL.slice(SKILL.indexOf("## Create a Windows Runtime agent"));
const WINDOWS = section.slice(0, section.indexOf("\n## ", 4) === -1 ? undefined : section.indexOf("\n## ", 4));

describe("instance-lifecycle: Windows Runtime agents (M-4305)", () => {
  it("is a General skill and stays under the 128 KiB cap", () => {
    expect(GENERAL_SKILL_NAMES).toContain("instance-lifecycle");
    expect(Buffer.byteLength(SKILL)).toBeLessThan(128 * 1024);
    expect(WINDOWS.length).toBeGreaterThan(500);
  });

  it("names every field the Windows request accepts, and only those", () => {
    const schema = NativeInstanceCreateArgs as unknown as { shape?: object; _def: { schema?: { shape: object } } };
    const keys = Object.keys(schema.shape ?? schema._def.schema!.shape);
    expect(keys.length).toBe(13);
    for (const key of keys) expect(WINDOWS).toContain(`\`${key}\``);
    expect(() => parseNativeInstanceCreate({ runtime: "windows", topic_name: "a", branch: "x" })).toThrow();
  });

  it("states the code's defaults: codex, exec, read-only", () => {
    const parsed = parseNativeInstanceCreate({ runtime: "windows", topic_name: "a" }).input;
    expect(parsed.backend).toBe("codex");
    expect(parsed.sandbox).toBe("read-only");
    expect(parsed.native_adapter).toBeUndefined();
    expect(WINDOWS).toMatch(/default is `codex`/);
    expect(WINDOWS).toMatch(/`exec` \(default/);
    expect(WINDOWS).toMatch(/`read-only` \(default\)/);
  });

  it("states the limits the parser enforces", () => {
    expect(() => parseNativeInstanceCreate({ runtime: "windows", topic_name: "a", backend: "grok", native_adapter: "pane" })).toThrow(/Codex and Claude Code only/);
    expect(() => parseNativeInstanceCreate({ runtime: "windows", topic_name: "a", channel_id: "tg" })).toThrow(/Only persistent panes/);
    expect(() => parseNativeInstanceCreate({ runtime: "windows", topic_name: "a", backend: "claude-code", credentialProfile: "work" })).toThrow(/paired Runtime computer/);
    expect(WINDOWS).toMatch(/Persistent sessions take Codex and Claude Code only/);
    expect(WINDOWS).toMatch(/`channel_id` works only with `pane`/);
    expect(WINDOWS).toMatch(/needs `machineId`/);
  });

  it("quotes refusals and labels the code really has", () => {
    const handlers = read("src/outbound-handlers.ts");
    const locale = read("src/locale.ts");
    const runtimes = read("src/ui/panel-runtimes.js");
    const agentRuntime = read("src/ui/agent-runtime.js");
    expect(read("src/windows-cli.ts")).toContain("The AgEnD computer's Windows CLIs are turned off");
    expect(read("src/fleet-manager.ts")).toContain("Remote runtime is not enabled");
    expect(read("src/fleet-manager.ts")).toContain("Invalid Windows agent request");
    expect(read("src/native-instance-registry.ts")).toMatch(/tool_set is set by General, or by a person in Settings on the host/);
    expect(locale).toMatch(/Codex's Windows sandbox, can change the folder/);
    for (const label of ["Use a private folder for persistent terminal sessions", "持續執行的終端工作階段改用私人資料夾"]) {
      expect(runtimes).toContain(label);
      expect(WINDOWS).toContain(label);
    }
    expect(agentRuntime).toContain("Run once per message (default)");
    expect(agentRuntime).toContain("Persistent terminal session (alpha)");
  });

  it("tells General to ask where it runs, and to state the choice", () => {
    expect(WINDOWS).toMatch(/\*\*Ask where it runs\.\*\*/);
    expect(WINDOWS).toMatch(/`windows_cli` or `remote_runtime` is on/);
    expect(WINDOWS).toMatch(/\*\*State the choice\.\*\*/);
    // Prism #5042: report the returned state (a repeat answers applied/applying/failed, not pending).
    const handlers = read("src/outbound-handlers.ts");
    expect(handlers).toMatch(/view\.state === "applied" \|\| view\.state === "applying"/);
    for (const state of ["`pending`", "`applied`", "`applying`", "`failed`"]) expect(WINDOWS).toContain(state);
    // Prism #5042: never swap WSL or exec in for an explicit Windows request without asking.
    expect(WINDOWS).not.toMatch(/Otherwise, create the agent in WSL/);
    expect(WINDOWS).toMatch(/ask before you create anything else in its place/);
    // The private-folder button is rendered for the AgEnD computer only.
    expect(read("src/ui/panel-runtimes.js")).toMatch(/\$\{local \? html`<\$\{LocalPaneFolder\}/);
    expect(WINDOWS).toMatch(/The button is for the AgEnD computer only/);
  });
});
