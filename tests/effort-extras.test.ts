import { describe, expect, it, vi, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";
import { TopicCommands, statuslineEffort } from "../src/topic-commands.js";
import { TOOLS } from "../src/channel/mcp-tools.js";
import { TOOL_PROFILES as TOOL_SETS } from "../src/tool-permissions.js";
import { outboundHandlers } from "../src/outbound-handlers.js";

const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "agend-effort-extras-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("/status shows effort", () => {
  it("renders a per-instance effort column", async () => {
    const commands = new TopicCommands({
      fleetConfig: { defaults: {}, instances: { alpha: { backend: "claude-code" }, beta: { backend: "opencode" } } },
      dataDir: tmp(),
      getInstanceStatus: () => "running",
      getInstanceExecutionState: () => "idle",
      instanceIpcClients: new Map(),
      getAdapterStates: () => new Map(),
      classicChannels: null,
      costGuard: null,
      resolveInstanceEffort: (n: string) =>
        n === "alpha" ? { effort: "xhigh", source: "instance" } : { effort: null, source: "unset" },
    } as never);

    const text = await commands.getStatusText();
    expect(text).toContain("| Instance | Backend | Profile | Model | Ctx | Effort |");
    // No modelDisplayForInstance stub here: Model falls back to "default".
    expect(text).toMatch(/\| alpha \| claude-code \| - \| default \| - \| xhigh \|/);
    // "-" rather than blank: an empty cell reads as missing data, not "unset".
    expect(text).toMatch(/\| beta \| opencode \| - \| default \| - \| - \|/);
  });
});

describe("/model reply carries the current effort", () => {
  function makeFleet(backend: string, effort?: string) {
    const fm = new FleetManager(tmp());
    (fm as unknown as { fleetConfig: unknown }).fleetConfig = {
      defaults: { backend },
      instances: { alpha: { working_directory: "/tmp", ...(effort ? { effort } : {}) } },
    };
    (fm as unknown as { saveFleetConfig(): void }).saveFleetConfig = () => {};
    (fm as unknown as { restartSingleInstance(n: string): Promise<void> }).restartSingleInstance = async () => {};
    return fm;
  }

  it("appends the configured effort after a switch", async () => {
    const fm = makeFleet("kiro-cli", "high"); // restart strategy → no IPC needed
    const reply = await fm.applyModel("alpha", "sonnet");
    expect(reply).toContain("Current effort: high");
  });

  it("says (CLI default) when nothing is configured", async () => {
    const fm = makeFleet("kiro-cli");
    expect(await fm.applyModel("alpha", "sonnet")).toContain("Current effort: (CLI default)");
  });

  it("adds nothing for a backend with no effort setting", async () => {
    const fm = makeFleet("opencode");
    expect(await fm.applyModel("alpha", "some-model")).not.toContain("Current effort");
  });
});

describe("M-4466: the effort level Claude Code's statusline reports", () => {
  it("reads effort.level as a short lowercase word; anything else is none", () => {
    expect([{ effort: { level: "high" } }, { effort: { level: " XHigh " } }, { effort: { level: "max" } }].map(statuslineEffort)).toEqual(["high", "xhigh", "max"]);
    expect([undefined, null, {}, { effort: "high" }, { effort: { level: 3 } }, { effort: { level: "" } }, { effort: { level: "high; rm" } },
      { effort: { level: "a".repeat(17) } }, { effort: { level: "<b>high</b>" } }].map(statuslineEffort)).toEqual(Array(9).fill(null));
  });
});

describe("get_effort MCP tool", () => {
  it("is defined and available to ordinary instances", () => {
    expect(TOOLS.find(t => t.name === "get_effort")).toBeDefined();
    expect(TOOL_SETS.standard).toContain("get_effort");
    expect(TOOL_SETS.general).toContain("get_effort");
    expect(TOOL_SETS.minimal).not.toContain("get_effort");
  });

  it("reports level, levels and the change strategy", async () => {
    const fm = new FleetManager(tmp());
    (fm as unknown as { fleetConfig: unknown }).fleetConfig = {
      defaults: { backend: "kiro-cli" },
      instances: { alpha: { working_directory: "/tmp", effort: "xhigh" } },
    };
    const handler = outboundHandlers.get("get_effort")!;
    const respond = vi.fn();
    await handler(fm as never, {}, respond, { instanceName: "alpha" } as never);

    expect(respond).toHaveBeenCalledWith(expect.objectContaining({
      instance: "alpha",
      backend: "kiro-cli",
      effort: "xhigh",
      source: "instance",
      available_levels: ["low", "medium", "high", "xhigh", "max"],
      // kiro reads effort only at launch — the agent needs to know a change
      // costs it a respawn before it changes its own mid-task.
      change_strategy: "restart",
    }));
  });

  it("M-4466: none set, it also says the level the CLI reports in use (observed_effort); a set effort or no report: null", async () => {
    const dir = tmp();
    const fm = new FleetManager(dir);
    (fm as unknown as { fleetConfig: unknown }).fleetConfig = {
      defaults: { backend: "claude-code" },
      instances: { alpha: { working_directory: "/tmp" }, beta: { working_directory: "/tmp", effort: "low" }, gamma: { working_directory: "/tmp" } },
    };
    for (const name of ["alpha", "beta"]) {
      mkdirSync(join(dir, "instances", name), { recursive: true });
      writeFileSync(join(dir, "instances", name, "statusline.json"), JSON.stringify({ effort: { level: name === "alpha" ? "high" : "low" } }));
    }
    const ask = async (name: string) => { const respond = vi.fn(); await outboundHandlers.get("get_effort")!(fm as never, {}, respond, { instanceName: name } as never); return respond.mock.calls[0]![0]; };
    expect(await ask("alpha")).toEqual(expect.objectContaining({ effort: null, source: "unset", observed_effort: "high" }));
    expect(await ask("beta")).toEqual(expect.objectContaining({ effort: "low", source: "instance", observed_effort: null }));
    expect(await ask("gamma")).toEqual(expect.objectContaining({ effort: null, source: "unset", observed_effort: null }));
  });

  it("reports unsupported cleanly rather than an empty-looking success", async () => {
    const fm = new FleetManager(tmp());
    (fm as unknown as { fleetConfig: unknown }).fleetConfig = {
      defaults: { backend: "opencode" }, instances: { alpha: { working_directory: "/tmp" } },
    };
    const respond = vi.fn();
    await outboundHandlers.get("get_effort")!(fm as never, {}, respond, { instanceName: "alpha" } as never);

    expect(respond).toHaveBeenCalledWith(expect.objectContaining({
      effort: null, source: "unsupported", available_levels: [], change_strategy: "unsupported",
    }));
  });
});
import { installKiroCompatibilityFixture } from "./helpers/kiro-process-stub.js";
installKiroCompatibilityFixture();
