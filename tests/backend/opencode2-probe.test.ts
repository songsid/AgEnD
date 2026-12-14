import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { discoverOpenCode2, openCode2Busy, openCode2Ready } from "../../src/backend/opencode2-probe.js";
import { PaneStateMachine } from "../../src/daemon.js";

function probe(table: Record<string, string>) {
  return { probe: vi.fn(async (name: string, _options?: { fresh?: boolean }) =>
    ({ known: true as const, path: table[name] ?? null })) };
}

function versions(table: Record<string, string>) {
  return vi.fn(async (path: string) => table[path] ?? null);
}

describe("OpenCode 2 host discovery", () => {
  const native = "/home/test/.opencode/bin/opencode";
  const home = "/home/test";
  it("prefers the separate npm alias and rechecks the selected binary before launch", async () => {
    const paths = probe({ opencode2: "/npm/opencode2", opencode: "/bin/opencode" });
    const version = versions({ "/npm/opencode2": "2.5.1", [native]: "2.4.0" });
    expect(await discoverOpenCode2({ home, paths, version, fresh: true })).toEqual({ path: "/npm/opencode2", version: "2.5.1" });
    expect(paths.probe).toHaveBeenCalledWith("opencode2", { fresh: true });
    expect(version).toHaveBeenCalledWith("/npm/opencode2");
  });

  it("skips a stale alias and finds the installer even with 1.x on PATH", async ({ onTestFinished }) => {
    const home = mkdtempSync(join(tmpdir(), "oc2-native-"));
    onTestFinished(() => rmSync(home, { recursive: true, force: true }));
    const native = join(home, ".opencode/bin/opencode");
    mkdirSync(join(home, ".opencode/bin"), { recursive: true });
    writeFileSync(native, "fixture", { mode: 0o755 });
    const paths = probe({ opencode2: "/stale", opencode: "/bin/opencode" });
    const version = versions({ "/stale": "1.19.6", [native]: "2.5.1" });
    expect((await discoverOpenCode2({ home, paths, version }))?.path).toBe(native);
  });

  it("checks the shared name once and rejects a wrong major or unrelated output", async () => {
    const paths = probe({ opencode: native, opencode2: "./untrusted" });
    for (const output of ["1.19.6", "opencode v1.19.6", "opencode v3.0.0", "other v2.5.1", ""]) {
      const version = versions({ [native]: output });
      expect(await discoverOpenCode2({ home, paths, version })).toBeNull();
      expect(version).toHaveBeenCalledTimes(1);
      expect(version.mock.calls[0][0]).toBe(native);
    }
    expect((await discoverOpenCode2({ home, paths: probe({ opencode: "/bin/opencode" }),
      version: versions({ "/bin/opencode": "2.5.1" }) }))?.path).toBe("/bin/opencode");
  });
});

// M-4507, 120×40 tmux captures of @opencode/cli 2.5.1. Blank rows and
// horizontal padding shortened. The second Escape state comes from its TUI.
describe("OpenCode 2 settled panes", () => {
  const keys = "shift+tab agents  ctrl+p commands";
  const busy = "⬝⬝⬝⬝⬝⬝⬝⬝ esc interrupt    " + keys;
  const idle = "/tmp/work    " + keys;
  const usage = "/tmp/work:master   30.3K (3%)  ctrl+p commands";
  it.each([
    [usage, true],
    [usage.replace("30.3K (3%)", "987 (0%)"), true],
    [usage.replace("30.3K (3%)", "1.2M (100%) · $1.23"), true],
    ["esc interrupt  " + usage, false],
    ["esc again to interrupt  " + usage, false],
    [usage + "\n" + busy, false],
    ['┃ Ask anything… "Fix a TODO in the codebase"\n┃ Build · Probe Local\n' + idle + "\n    2.5.1\n", true],
    ["AUDIT_OK\nBuild · Probe · 3.5s\n" + idle, true],
    [busy + "\n\n", false],
    [busy.replace("esc interrupt", "esc again to interrupt"), false],
    [busy + "\n" + idle, true],
    [idle + "\n" + busy, false],
  ] as const)("recognizes the current footer in %s", (pane, ready) => {
    expect(openCode2Ready.test(pane)).toBe(ready);
    expect(openCode2Busy.test(pane)).toBe(!ready);
    const machine = new PaneStateMachine(openCode2Ready, 300_000, 0, openCode2Busy);
    machine.observe(pane, 0);
    expect(machine.observe(pane, 10_000, { settled: true }).state).toBe(ready ? "idle" : "working");
  });
  it("does not accept quoted shortcuts or a stale footer above a dialog", () => {
    for (const pane of ["Ask anything", "ctrl+p commands", "3% ctrl+p commands", usage + "\n△ Permission required", idle + "\nPermission required"]) {
      expect(openCode2Ready.test(pane)).toBe(false);
    }
  });
});
