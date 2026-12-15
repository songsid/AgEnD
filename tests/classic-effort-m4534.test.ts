import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ClassicChannelManager } from "../src/classic-channel-manager.js";
import { FleetManager } from "../src/fleet-manager.js";
import { t } from "../src/locale.js";

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function roomFixture(backend: string, model: string) {
  const dir = mkdtempSync(join(tmpdir(), "classic-effort-"));
  dirs.push(dir);
  const fm = new FleetManager(dir) as any;
  fm.fleetConfig = { defaults: {}, instances: {} };
  const reload = () => new ClassicChannelManager(dir, fm.logger);
  const rooms = reload();
  fm.classicChannels = rooms;
  const room = rooms.register("42", "dc", "room", "Test", "owner", backend);
  room.effort = "low";
  rooms.setModelByInstance("room", model);
  const saved = () => reload().getAll().find(ch => ch.instanceName === "room")?.effort;
  vi.spyOn(fm, "classicWorkspaceDir").mockReturnValue(join(dir, "workspace"));
  const launch = vi.spyOn(fm, "startInstance").mockResolvedValue(undefined);
  const restart = vi.spyOn(fm, "restartSingleInstance").mockImplementation(async () => {
    expect(saved()).toBe("high");
    await fm.startClassicInstance("room", backend, undefined, model);
    expect(fm.resolveInstanceEffort("room").effort).toBe("high");
  });
  return { fm, rooms, saved, restart, launch };
}

describe.each([["codex", "gpt-5"], ["opencode2", "google-ai-plan/gemini-4-neon"]])(
  "ClassicBot /effort on %s", (backend, model) => {
    it("saves the room before restarting and survives a reload", async () => {
      const { fm, saved, restart, launch } = roomFixture(backend, model);
      expect(saved()).toBe("low");
      expect(await fm.applyEffort("room", "high")).toBe(t("effort.restart_success", "room", "high"));
      expect(restart).toHaveBeenCalledTimes(1);
      expect(restart.mock.calls[0][0]).toBe("room");
      expect(launch.mock.calls[0][1]).toMatchObject({ backend, model, effort: "high" });
      expect(saved()).toBe("high");
      expect(fm.fleetConfig.instances).toEqual({});
    });

    it("reports a failed save without restarting or retaining the failed change", async () => {
      const { fm, rooms, saved, restart } = roomFixture(backend, model);
      vi.spyOn(rooms as any, "save").mockImplementation(() => { throw new Error("write failed"); });
      expect(await fm.applyEffort("room", "high")).toBe(t("effort.persist_failed", "room"));
      expect(restart).not.toHaveBeenCalled();
      expect(fm.resolveInstanceEffort("room").effort).toBe("low");
      expect(saved()).toBe("low");
    });
  },
);

it("does not restart a target that neither configuration owns", async () => {
  const { fm, saved, restart } = roomFixture("codex", "gpt-5");
  fm.fleetConfig.defaults.backend = "codex";
  expect(await fm.applyEffort("missing", "high")).toBe(t("effort.persist_failed", "missing"));
  expect(restart).not.toHaveBeenCalled();
  expect(saved()).toBe("low");
});

it("restarts an idle Claude room with the saved effort when the session switch is unconfirmed", async () => {
  const { fm, saved, restart, launch } = roomFixture("claude-code", "sonnet");
  fm.getInstanceExecutionState = () => "idle";
  fm.instanceIpcClients.set("room", {
    connected: true,
    send(message: { type: string; id: string }) {
      expect(message.type).toBe("claude_effort_session");
      queueMicrotask(() => fm.runtimeSwitchWaiters.get(message.id)?.({ outcome: "not_confirmed" }));
      return true;
    },
  });
  const reply = await fm.applyEffort("room", "high");
  expect(reply).toBe(t("effort.codex_restarted", "room", "high", t("cli_switch.unconfirmed", "Claude Code")));
  expect(restart).toHaveBeenCalledTimes(1);
  expect(launch.mock.calls[0][1]).toMatchObject({ backend: "claude-code", effort: "high" });
  expect(saved()).toBe("high");
});
