import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { RuntimePaneOutputBuffer } from "../src/runtime-pane-output.js";
import { NativePaneOutputLog, NATIVE_OUTPUT_IDLE_MS, NATIVE_OUTPUT_POLL_MS, NATIVE_OUTPUT_SYNC_MS } from "../src/native-pane-output-log.js";
import { RuntimePanePort, type PaneEndpoint } from "../src/runtime-pane-port.js";
import type { RuntimePaneLaunch } from "../src/runtime-pane-protocol.js";

// S-351 (S-342 F11): a native pane's output log reads every 0.5 s only while output flows.
const clean: Array<() => unknown> = [];
afterEach(() => { for (const f of clean.splice(0).reverse()) f(); vi.useRealTimers(); vi.restoreAllMocks(); });

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "agend-native-output-s351-"));
  clean.push(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "output.log"), buffer = new RuntimePaneOutputBuffer(1024);
  const read = vi.fn(async (offset: number) => buffer.read(offset, false));
  const log = new NativePaneOutputLog(path, "a".repeat(64), () => true, read);
  clean.push(() => log.stop());
  return { path, buffer, read, log };
}
const cursorOf = (path: string) => JSON.parse(readFileSync(path + ".native-cursor", "utf8")).offset as number;

it("an idle pane's reads back off from 0.5 s to 5 s, and input brings the fast pace back", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const f = fixture();
  await f.log.start();
  expect(f.read).toHaveBeenCalledTimes(1);
  // Each empty read doubles the wait: 0.5, 1, 2, 4, then 5 s from there on.
  for (const wait of [500, 1_000, 2_000, 4_000, 5_000, 5_000]) {
    const before = f.read.mock.calls.length;
    await vi.advanceTimersByTimeAsync(wait - 1);
    expect(f.read).toHaveBeenCalledTimes(before);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.read).toHaveBeenCalledTimes(before + 1);
  }
  expect(NATIVE_OUTPUT_POLL_MS).toBe(500);
  expect(NATIVE_OUTPUT_IDLE_MS).toBe(5_000);
  // Input was sent: the next read comes 0.5 s later, not 5 s.
  const before = f.read.mock.calls.length;
  f.log.nudge();
  await vi.advanceTimersByTimeAsync(NATIVE_OUTPUT_POLL_MS);
  expect(f.read).toHaveBeenCalledTimes(before + 1);
  await vi.advanceTimersByTimeAsync(999);
  expect(f.read).toHaveBeenCalledTimes(before + 1);
  await vi.advanceTimersByTimeAsync(1);
  expect(f.read).toHaveBeenCalledTimes(before + 2);
});

it("output resets the wait to 0.5 s", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const f = fixture();
  await f.log.start();
  for (const wait of [500, 1_000, 2_000, 4_000]) await vi.advanceTimersByTimeAsync(wait);
  f.buffer.append("answer\r\n");
  const before = f.read.mock.calls.length;
  await vi.advanceTimersByTimeAsync(NATIVE_OUTPUT_IDLE_MS);
  expect(f.read).toHaveBeenCalledTimes(before + 1);
  // The write runs on real file IO: wait for the log to hold it and the next read to be armed.
  await vi.waitFor(() => expect(readFileSync(f.path, "utf8")).toBe("answer\r\n"));
  await vi.waitFor(() => expect((f.log as unknown as { timer?: unknown }).timer).toBeTruthy());
  await vi.advanceTimersByTimeAsync(NATIVE_OUTPUT_POLL_MS);
  expect(f.read).toHaveBeenCalledTimes(before + 2);
});

it("flowing output is synced at most every 5 s, and the cursor never runs ahead of synced bytes", async () => {
  const f = fixture();
  const probe = await open(f.path, "w", 0o600);
  const sync = vi.spyOn(Object.getPrototypeOf(probe), "sync");
  await probe.close();
  rmSync(f.path);
  f.buffer.append("one\r\n");
  await f.log.start();
  // The first output is synced with its cursor (the log and the cursor's temp file).
  expect(sync).toHaveBeenCalledTimes(2);
  expect(cursorOf(f.path)).toBe(5);
  f.log.stop();
  const log = new NativePaneOutputLog(f.path, "a".repeat(64), () => true, f.read);
  clean.push(() => log.stop());
  await log.start();
  const pollNext = () => (log as unknown as { poll(): Promise<boolean> }).poll();
  sync.mockClear();
  f.buffer.append("two\r\n");
  expect(await pollNext()).toBe(true);
  expect(sync).toHaveBeenCalledTimes(2);
  expect(cursorOf(f.path)).toBe(10);
  // More output within 5 s: logged, but neither synced nor counted in the cursor yet.
  f.buffer.append("three\r\n");
  expect(await pollNext()).toBe(true);
  expect(sync).toHaveBeenCalledTimes(2);
  expect(readFileSync(f.path, "utf8")).toBe("one\r\ntwo\r\nthree\r\n");
  expect(cursorOf(f.path)).toBe(10);
  // The first quiet read makes it durable, then moves the cursor.
  expect(await pollNext()).toBe(false);
  expect(sync).toHaveBeenCalledTimes(4);
  expect(cursorOf(f.path)).toBe(17);
  // A quiet read with nothing pending does no IO at all.
  expect(await pollNext()).toBe(false);
  expect(sync).toHaveBeenCalledTimes(4);
  // Once 5 s have passed since the last sync, flowing output is synced again.
  (log as unknown as { syncedAt: number }).syncedAt -= NATIVE_OUTPUT_SYNC_MS;
  f.buffer.append("four\r\n");
  expect(await pollNext()).toBe(true);
  expect(sync).toHaveBeenCalledTimes(6);
  expect(cursorOf(f.path)).toBe(23);
});

it("sending input to a native pane nudges its output log", async () => {
  const root = mkdtempSync(join(tmpdir(), "agend-native-nudge-s351-"));
  clean.push(() => rmSync(root, { recursive: true, force: true }));
  const endpoint: PaneEndpoint = { machineId: randomUUID(), online: () => false, call: async () => { throw Error("offline"); }, subscribe: () => () => {} };
  const launch = { agentId: "agent-s351" } as unknown as RuntimePaneLaunch;
  const port = new RuntimePanePort(endpoint, join(root, "receipt.json"), launch);
  const nudge = vi.fn();
  (port as unknown as { outputLog: unknown }).outputLog = { nudge, stop() {} };
  await port.sendKeys("hello").catch(() => false);
  expect(nudge).toHaveBeenCalledTimes(1);
});
