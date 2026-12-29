import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { GrokBackend } from "../src/backend/grok.js";
import { grokPermission, grokPermissionCard } from "../src/backend/grok-permission.js";
import { LaunchVersion } from "../src/backend/launch-version.js";

const pane = (name: string) => readFileSync(join(import.meta.dirname, "fixtures/grok-1.0.122-audit", name + ".pane.txt"), "utf8");
const ask = pane("subagent");
const palette = pane("palette");
const root = "/tmp/grok-122-audit";
function launch(skipPermissions: boolean, version = "1.0.122") {
  const backend = new GrokBackend(root);
  const probe = vi.spyOn(LaunchVersion.prototype, "launch").mockReturnValue(version);
  try {
    const command = backend.buildCommand({ instanceName: "worker", instanceDir: root, workingDirectory: root, mcpServers: {}, skipPermissions });
    return { backend, command };
  } finally {
    probe.mockRestore();
  }
}
function dialog(backend: GrokBackend, screen: string) {
  return backend.getRuntimeDialogs().find(d => d.isActive ? d.isActive(screen) : d.pattern.test(screen));
}
const held = { keys: [], holdOnly: true, inputBlocked: true, blocksDelivery: true };

describe("Grok 1.0.122 interactive permissions", () => {
  it("selects Ask explicitly for manual launches since the TUI defaults to auto-review", () => {
    for (const version of ["1.0.52", "1.0.116", "1.0.122", "1.0.123"]) {
      const { command } = launch(false, version);
      expect(command).toContain("--no-auto-update --no-leader --permission-mode default");
      expect(command).not.toContain("--always-approve");
    }
    expect(launch(true).command).toContain("--always-approve");
    expect(launch(true).command).not.toContain("--permission-mode");
  });

  it("selects Ask when a manual launch has no version probe result", () => {
    const backend = new GrokBackend(root);
    const config = { instanceName: "worker", instanceDir: root, workingDirectory: root, mcpServers: {} };
    const command = backend.buildCommand({ ...config, skipPermissions: false });
    expect(command).toContain("--permission-mode default");
    expect(command).not.toContain("--always-approve");
    const automatic = backend.buildCommand({ ...config, skipPermissions: true });
    expect(automatic).toContain("--always-approve");
    expect(automatic).not.toContain("--permission-mode");
  });

  it("holds the Ask card for a person with the exact choices, even with a busy row above", () => {
    for (const backend of [launch(false).backend, new GrokBackend(root)]) {
      const d = dialog(backend, ask);
      expect(d).toMatchObject({ ...held, interactionKind: "permission" });
      const card = d!.remoteCard!(ask);
      expect(card).toMatchObject({ humanOnly: true, cursor: 0, noSkip: true });
      if (card?.kind !== "question") throw new Error("Expected the Grok approval choices");
      expect(card.options.map(o => o.title)).toEqual([
        "Yes, start this subagent", "No, reject (type to add feedback)", "Yes, and don't ask again for anything (always-approve mode)",
      ]);
    }
  });

  it("in skip mode only chooses the verified one-time row and moves away from always", () => {
    const { backend } = launch(true);
    expect(dialog(backend, ask)?.keys).toEqual(["Enter"]);
    const always = ask.replace("(●)", "(○)").replace("(○) Yes, and", "(●) Yes, and");
    expect(dialog(backend, always)?.keys).toEqual(["Up"]);
  });

  it.each([
    ["Yes, start this subagent", "Yes, run this subagent"],
    ["Yes, start this subagent", "Yes, proceed"],
    ["Yes, start this subagent", "Yes, allow once"],
    ["Yes, start this subagent", "Yes, save draft"],
    ["Yes, start this subagent", "Yes, send once"],
    ["Permission mode: Ask", "Permission mode: unknown"],
    ["Start subagent", "Send draft"],
    ["(○) No", "(●) No"],
    ["Ctrl+f:show prompt", "Enter:always approve"],
    ["2/3:select", "2/3:unknown"],
  ])("holds an altered card without buttons (%s → %s)", (from, to) => {
    const altered = ask.replace(from, to);
    expect(grokPermission(altered)).toBeNull();
    expect(grokPermissionCard(altered)).toBeNull();
    expect(dialog(launch(true).backend, altered)).toMatchObject(held);
  });

  it("holds the Commands overlay at startup and runtime without selecting a command", () => {
    const { backend } = launch(true);
    expect(palette).toContain("Edit Prompt in External Editor");
    expect(palette).toContain("Always Approve Mode");
    expect(backend.getStartupDialogs().find(d => d.isActive?.(palette))).toMatchObject(held);
    expect(dialog(backend, palette)).toMatchObject(held);
    for (const screen of [ask, palette]) expect(dialog(backend, screen + pane("terminal"))).toBeUndefined();
  });

  it("answers Stop running only after AgEnD's own cancel, never on the waiting frame", () => {
    const { backend } = launch(true);
    expect(dialog(backend, pane("waiting"))).toBeUndefined();
    expect(dialog(backend, pane("auto-review"))).toBeUndefined();
    expect(dialog(backend, pane("stop"))).toMatchObject(held);
    backend.noteCancelSent();
    expect(dialog(backend, pane("stop"))?.keys).toEqual(["1", "Enter"]);
  });
});
