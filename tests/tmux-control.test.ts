import { describe, it, expect, beforeEach, vi } from "vitest";
import { EventEmitter } from "node:events";

// ── Mock node:child_process & node:readline so we never spawn real tmux ──
const spawnMock = vi.fn();
const execFileMock = vi.fn();

vi.mock("node:child_process", () => ({
  spawn: (...args: unknown[]) => spawnMock(...args),
  execFile: (...args: unknown[]) => execFileMock(...args),
}));

vi.mock("node:readline", () => ({
  createInterface: vi.fn(() => ({ on: vi.fn(), close: vi.fn() })),
}));

import { CONTROL_SAFETY_SWEEP_MS, CONTROL_SAFETY_SWEEP_SPREAD_MS, TmuxControlClient } from "../src/tmux-control.js";
import { tmuxBinary } from "../src/tmux-binary.js";

interface FakeProc extends EventEmitter {
  stdout: EventEmitter;
  stdin: { write: ReturnType<typeof vi.fn> };
  killed: boolean;
  kill: () => void;
}

function makeFakeProc(): FakeProc {
  const proc = new EventEmitter() as FakeProc;
  proc.stdout = new EventEmitter();
  proc.stdin = Object.assign(new EventEmitter(), { write: vi.fn() });
  proc.killed = false;
  proc.kill = () => { proc.killed = true; };
  return proc;
}

interface ClientInternals {
  paneToWindow: Map<string, string>;
  lastOutputAt: Map<string, number>;
  registeredWindows: Set<string>;
  connect: () => void;
  parseLine: (line: string) => void;
}

describe("TmuxControlClient reconnect", () => {
  beforeEach(() => {
    spawnMock.mockReset();
    execFileMock.mockReset();
    spawnMock.mockReturnValue(makeFakeProc());
    // Default: execFile returns empty stdout so resolvePanes is a harmless no-op
    execFileMock.mockImplementation((_cmd, _args, _options, cb: (e: Error | null, s: string) => void) => cb(null, ""));
  });

  it("registerWindow tracks the windowId for future reconnects", async () => {
    const client = new TmuxControlClient("s", 100);
    const internal = client as unknown as ClientInternals;

    execFileMock.mockImplementationOnce((_c, _a, _o, cb) => cb(null, "%1"));
    await client.registerWindow("@10");

    expect(internal.registeredWindows.has("@10")).toBe(true);
    expect(internal.paneToWindow.get("%1")).toBe("@10");
  });

  it("unregisterWindow removes from registeredWindows AND pane caches", () => {
    const client = new TmuxControlClient("s", 100);
    const internal = client as unknown as ClientInternals;
    internal.registeredWindows.add("@5");
    internal.paneToWindow.set("%1", "@5");
    internal.lastOutputAt.set("%1", Date.now());

    client.unregisterWindow("@5");

    expect(internal.registeredWindows.has("@5")).toBe(false);
    expect(internal.paneToWindow.has("%1")).toBe(false);
    expect(internal.lastOutputAt.has("%1")).toBe(false);
  });

  it("clears stale paneToWindow / lastOutputAt on reconnect", () => {
    const client = new TmuxControlClient("s", 100);
    const internal = client as unknown as ClientInternals;
    // Simulate state from a prior connection
    internal.paneToWindow.set("%1", "@5");
    internal.lastOutputAt.set("%1", Date.now());
    internal.registeredWindows.add("@5");

    internal.connect();

    expect(internal.paneToWindow.size).toBe(0);
    expect(internal.lastOutputAt.size).toBe(0);
    // Registered windows are preserved so resolvePanes can refresh them
    expect(internal.registeredWindows.has("@5")).toBe(true);
    expect(spawnMock).toHaveBeenCalledWith(
      tmuxBinary(),   // AgEnD's own tmux, by its resolved path (never PATH's "tmux")
      expect.arrayContaining(["-C", "attach", "-f", "ignore-size"]),
      expect.any(Object),
    );
    expect(spawnMock.mock.calls[0][1]).not.toContain("-r");
  });

  it("re-resolves all registered windows after reconnect, with one question (M-5388)", async () => {
    const client = new TmuxControlClient("s", 100);
    const internal = client as unknown as ClientInternals;
    internal.registeredWindows.add("@5");
    internal.registeredWindows.add("@7");

    const seen: string[] = [];
    const proc = makeFakeProc();
    spawnMock.mockReturnValue(proc);
    let number = 1;
    proc.stdin.write.mockImplementation((command: string) => {
      seen.push(command);
      const nonce = command.match(/display-message -p '(agend-read-[^']+)'/)?.[1];
      if (!nonce) return;
      const id = ++number;
      queueMicrotask(() => proc.stdout.emit("data", Buffer.from(
        `%begin 1 ${id} 1\n@5 %50\n@6 %60\n@7 %70\n%end 1 ${id} 1\n%begin 1 ${id + 1} 1\n${nonce}\n%end 1 ${id + 1} 1\n`)));
    });

    internal.connect();
    proc.stdout.emit("data", Buffer.from("%begin 1 1 0\n%end 1 1 0\n"));
    // Allow the fired-and-forget resolvePanes promises to settle
    await new Promise(r => setImmediate(r));

    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("'list-panes' '-s'");
    expect([...internal.paneToWindow]).toEqual([["%50", "@5"], ["%70", "@7"]]);   // @6 is nobody's agent
  });

  it("emits a window-scoped output event from tmux control mode", () => {
    const client = new TmuxControlClient("s", 100);
    const internal = client as unknown as ClientInternals;
    internal.paneToWindow.set("%3", "@7");
    const output = vi.fn();
    client.on("output:@7", output);

    internal.parseLine("%output %3 hello");

    expect(output).toHaveBeenCalledWith(expect.objectContaining({ paneId: "%3", windowId: "@7" }));
    expect(internal.lastOutputAt.get("%3")).toEqual(expect.any(Number));
  });

  it("runs one shared 60s safety sweep and clears it on stop", async () => {
    vi.useFakeTimers();
    try {
      const client = new TmuxControlClient("s", 100);
      const sweep = vi.fn();
      client.on("safety_sweep", sweep);
      client.start();

      // The sweep's slots run within its spread (#1402); a lone listener's slot is the tick right after the sweep.
      await vi.advanceTimersByTimeAsync(CONTROL_SAFETY_SWEEP_MS + CONTROL_SAFETY_SWEEP_SPREAD_MS);
      expect(sweep).toHaveBeenCalledOnce();

      client.stop();
      await vi.advanceTimersByTimeAsync(CONTROL_SAFETY_SWEEP_MS);
      expect(sweep).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
