// #4559 (Prism R1): update_fleet_defaults {task_board_on} against a real FleetManager save and fleet.yaml.
// - An agent's own `dashboard.task_board: false` survives a fleet-wide off/on round trip (the save's redundant-leaf
//   slimming used to delete it while it equalled the default), and the note names it.
// - A save that fails leaves the live defaults (switch and leader) as they were.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, it, vi } from "vitest";
import yaml from "js-yaml";
import { FleetManager } from "../src/fleet-manager.js";
import { outboundHandlers } from "../src/outbound-handlers.js";

const roots: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "task-board-roundtrip-")); roots.push(root);
  const path = join(root, "fleet.yaml");
  writeFileSync(path, "defaults:\n  backend: claude-code\ninstances:\n  general: { working_directory: /tmp/g, general_topic: true }\n  dev-a: { working_directory: /tmp/a }\n  quiet:\n    working_directory: /tmp/q\n    dashboard: { task_board: false }\n");
  const fm = new FleetManager(root); fm.loadConfig(path);
  const call = (defaults: Record<string, unknown>) => new Promise<{ result: any; error?: string }>(resolve => {
    void outboundHandlers.get("update_fleet_defaults")!(fm as never, { defaults } as never, (result, error) => resolve({ result, error }), { instanceName: "general" } as never);
  });
  return { fm, path, call, saved: () => yaml.load(readFileSync(path, "utf8")) as any };
}

it("an agent's own off survives a fleet-wide off/on round trip, in fleet.yaml and in the note", async () => {
  const f = fixture();
  expect((await f.call({ task_board_on: false })).error).toBeUndefined();
  expect(f.saved().defaults.dashboard).toEqual({ task_board: false });
  expect(f.saved().instances.quiet.dashboard).toEqual({ task_board: false });
  const on = await f.call({ task_board_on: true });
  expect(on.result.notes).toEqual(["These keep it off by their own setting: quiet.", "Each agent's tool menu shows the change from its next start; the board itself follows at once."]);
  const saved = f.saved();
  expect(saved.defaults.dashboard).toBeUndefined();
  expect(saved.instances.quiet.dashboard).toEqual({ task_board: false });
  expect(saved.instances["dev-a"].dashboard).toBeUndefined();
  expect((f.fm as any).fleetConfig.instances.quiet.dashboard?.task_board).toBe(false);
  expect((f.fm as any).fleetConfig.instances["dev-a"].dashboard?.task_board).not.toBe(false);
});

it("a save that fails leaves the live switch and leader as they were", async () => {
  const f = fixture();
  const before = structuredClone((f.fm as any).fleetConfig.defaults), file = readFileSync(f.path, "utf8");
  vi.spyOn(f.fm, "saveFleetConfig").mockImplementation(() => { throw new Error("refused before commit"); });
  const r = await f.call({ task_board_on: false, task_board_leader: "dev-a" });
  expect(r.error).toBe("Failed to save config: refused before commit");
  expect((f.fm as any).fleetConfig.defaults).toEqual(before);
  expect(readFileSync(f.path, "utf8")).toBe(file);
});
