import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WebSocket } from "ws";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as children from "../src/child-process.js";
import { linuxServiceWorker } from "../src/linux-runtime-connection.js";
import type { LinuxPolicy } from "../src/linux-runtime-readiness.js";

// Node's timers/promises bypass the fake clock. Route only retry sleeps
// through the same clock as the watchdog in this suite.
vi.mock("node:timers/promises", async importOriginal => ({
  ...await importOriginal<typeof import("node:timers/promises")>(),
  setTimeout: (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms)),
}));

class Link extends EventEmitter {
  OPEN = 1;
  readyState = this.OPEN;
  bufferedAmount = 0;
  send = vi.fn();
  terminate = vi.fn(() => this.close(1006));
  close(code: number) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit("close", code);
  }
}

describe.skipIf(process.platform !== "linux")("Linux worker connection events", () => {
  let home: string, policy: LinuxPolicy;
  let links: Link[], result: Promise<string> | undefined;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "linux-link-"));
    vi.stubEnv("HOME", home);
    vi.stubEnv("AGEND_HOME", home);
    policy = { machineId: randomUUID(), home, accounts: [], roots: [] };
    links = [];
    result = undefined;
  });
  function start() {
    const worker = linuxServiceWorker({
      read: () => ({ origin: "https://example.invalid", credential: "a".repeat(64), policy }),
      disconnect: vi.fn(),
    }, () => {
      const link = new Link();
      links.push(link);
      return link as unknown as WebSocket;
    });
    result = worker.run(home, "native").then(() => "stopped", (e: Error) => e.message);
    return links[0];
  }
  afterEach(async () => {
    links.at(-1)?.close(1008);
    if (vi.isFakeTimers()) {
      await vi.advanceTimersByTimeAsync(30_000);
      links.at(-1)?.close(1008);
      vi.useRealTimers();
    }
    await result;
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it.each([0, 1000])("reports root only for uid 0 (uid %i)", uid => {
    const link = start();
    const getuid = vi.spyOn(process, "getuid").mockReturnValue(uid);
    try { link.emit("open"); } finally { getuid.mockRestore(); }
    expect(JSON.parse(link.send.mock.calls[0][0]).root).toBe(uid === 0 ? true : undefined);
  });

  it("refreshes on ping, drops after 45 silent seconds and backs off repeated drops", async () => {
    vi.useFakeTimers();
    const first = start();
    first.emit("open");
    expect(first.send).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(15_000);
    first.emit("ping");
    await vi.advanceTimersByTimeAsync(44_999);
    expect(first.terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(first.terminate).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(999);
    expect(links).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(links).toHaveLength(2);
    links[1].close(1006);
    await vi.advanceTimersByTimeAsync(1999);
    expect(links).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(links).toHaveLength(3);
    links[2].close(1008);
    expect(await result).toBe("unavailable");
  });

  it("stops permanently when the socket is no longer open at attach", async () => {
    vi.useFakeTimers();
    const link = start();
    link.readyState = 2;
    link.emit("open");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(link.terminate).toHaveBeenCalled();
    expect(links).toHaveLength(1);
    expect(await result).toBe("unavailable");
  });

  it("ignores a late open while the stopped socket is still closing", async () => {
    const previous = new Set(process.listeners("SIGTERM"));
    const link = start();
    link.terminate.mockImplementation(() => {});
    // Invoke only the listener that this service installed, never signal the test process.
    const stop = process.listeners("SIGTERM").find(listener => !previous.has(listener));
    expect(stop).toBeDefined();
    stop!("SIGTERM");
    link.emit("open");
    expect(link.send).not.toHaveBeenCalled();
    link.close(1006);
    expect(await result).toBe("stopped");
  });

  it("disconnect aborts the in-flight status executable before its timeout", async () => {
    const executable = join(home, "fixture-only");
    writeFileSync(executable, "#!" + process.execPath + "\nsetTimeout(() => {}, 10000);", { mode: 0o700 });
    policy.accounts.push({ backend: "codex", name: "fixture", executable, profile: home });
    const probe = vi.spyOn(children, "execFile");
    const link = start();
    link.emit("open");
    const header = { v: 1, machineId: policy.machineId, generation: 1 };
    for (const frame of [{ type: "welcome" }, { type: "turn.sync", pending: [] }])
      link.emit("message", Buffer.from(JSON.stringify({ ...header, ...frame })), false);
    expect(probe).toHaveBeenCalledOnce();
    const child = probe.mock.results[0].value as import("node:child_process").ChildProcess;
    const closed = new Promise<void>(resolve => child.once("close", () => resolve()));
    try {
      expect(child.killed).toBe(false);
      link.close(1008);
      expect(child.killed).toBe(true);
      expect(await result).toBe("unavailable");
    } finally {
      if (!child.killed) child.kill("SIGKILL");
      await closed;
    }
  });
});
