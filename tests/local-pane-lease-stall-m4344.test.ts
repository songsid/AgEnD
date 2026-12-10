/**
 * M-4344: the fleet's main thread was blocked for 18 s (a filesystem stall). The local Windows relay's lease timer fired
 * late, found its own lease lapsed and stopped the relay for good. A live Windows pane then read "exit-unconfirmed" until
 * a person stopped its process by hand, and its output log stopped. Now a relay still attached renews after the lapse:
 *  - the host side (which went offline at the lapse and fenced what was in flight) comes back on the new lease;
 *  - the endpoint's epoch moves, so work that began before the lapse is never current after it;
 *  - observation hears the lapse and the renewal (it resets its fences, as on any reconnect);
 *  - a switch turned off or a lost relay process still stops it, and nothing ever signals a Windows process.
 * And the output log tries a read the relay could not answer again, instead of stopping.
 */
import { afterEach, expect, it, vi } from "vitest";
import { PassThrough } from "node:stream";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalPaneEndpoint } from "../src/local-pane-endpoint.js";
import { serveLocalPaneRelay } from "../src/runtime-pane-stdio.js";
import type { PaneLinkOptions, RuntimePaneLink } from "../src/runtime-pane-link.js";
import { RuntimePaneOutputBuffer } from "../src/runtime-pane-output.js";
import { NativePaneOutputLog, NATIVE_OUTPUT_IDLE_MS } from "../src/native-pane-output-log.js";

const stops: Array<() => unknown> = [];
afterEach(() => { for (const f of stops.splice(0).reverse()) f(); vi.useRealTimers(); vi.restoreAllMocks(); });

/** A real relay host (serveLocalPaneRelay) on the other end of the endpoint's stdio; only the Windows link is a stand-in. */
async function fixture() {
  const input = new PassThrough(), output = new PassThrough();
  const child = Object.assign(new EventEmitter(), { stdin: input, stdout: output, stderr: new PassThrough(), kill: vi.fn(), exitCode: null as number | null, signalCode: null });
  const hostBootId = randomUUID(), request = vi.fn<RuntimePaneLink["request"]>(async () => ({ hostBootId, panes: [] })), stop = vi.fn(async () => {});
  let settings!: PaneLinkOptions, allowed = true;
  const detach = serveLocalPaneRelay(input, output, async options => { settings = options;
    return { hostBootId, request, stop, connectionChanged: vi.fn(), requestContextSupported: () => false } as never; });
  stops.push(detach);
  const mcp = vi.fn(async () => ({ tools: [] }));
  const endpoint = await LocalPaneEndpoint.open({ scope: "a".repeat(64), admit: () => { if (!allowed) throw Error("off"); }, maxAgents: () => 4,
    version: () => "Codex 0.165.0", launch: async () => child as never, mcp });
  stops.push(() => { endpoint.stop(); child.emit("close", 0); });
  const events: string[] = [];
  endpoint.subscribe(event => { if (event.type === "machine") events.push(endpoint.online() ? "online" : "offline"); });
  return { endpoint, any: endpoint as any, settings, child, request, stop, mcp, events, setAllowed: (value: boolean) => { allowed = value; } };
}
/** The fleet's main loop blocked past the 15 s lease: its interval does not run; the relay host's does. */
async function stall(f: Awaited<ReturnType<typeof fixture>>, ms = 18_000) {
  clearInterval(f.any.interval);
  await vi.advanceTimersByTimeAsync(ms);
}
/** The main loop runs again: its interval's first (late) tick. */
function lateTick(f: Awaited<ReturnType<typeof fixture>>) {
  f.any.lease();
}

it("a lapsed lease on a relay still attached renews: host and endpoint online again, a new epoch, nothing stopped or signalled", async () => {
  vi.useFakeTimers();
  const f = await fixture();
  const before = f.endpoint.epoch();
  expect(before).not.toBeNull();
  await stall(f);
  expect(f.endpoint.online()).toBe(false);                  // lapsed: nothing is current during the gap
  expect(f.settings.online()).toBe(false);                  // the relay host fenced itself too
  lateTick(f);
  expect(f.endpoint.online()).toBe(true);
  const after = f.endpoint.epoch();
  expect(after).not.toBeNull(); expect(after).not.toBe(before);
  await vi.waitFor(() => expect(f.settings.online()).toBe(true));
  expect(f.events).toEqual(["offline", "online"]);          // observation resets its fences, as on a reconnect
  await expect(f.endpoint.call({ action: "list" })).resolves.toHaveProperty("panes", []);
  expect(f.stop).not.toHaveBeenCalled();                    // the host's link to Windows was never stopped
  expect(f.child.kill).not.toHaveBeenCalled();
  expect(f.child.stdin.writableEnded).toBe(false);
});

it("an MCP call relayed before the lapse is not current after the renewal", async () => {
  vi.useFakeTimers();
  const f = await fixture();
  let seen!: () => boolean, answer!: (value: unknown) => void;
  f.mcp.mockImplementationOnce(((_body: unknown, current: () => boolean) => { seen = current; return new Promise(resolve => { answer = resolve; }); }) as never);
  const body = { op: "pane-mcp" as const, owner: { hostBootId: randomUUID(), paneId: randomUUID(), launchId: randomUUID(), agentId: randomUUID(), instance: "native" },
    helperId: randomUUID(), method: "tools/list" as const, params: {} };
  const pending = f.settings.mcp!(body, () => true).catch(() => "refused");
  await vi.waitFor(() => expect(f.mcp).toHaveBeenCalledOnce());
  expect(seen()).toBe(true);
  await stall(f); lateTick(f);
  expect(f.endpoint.online()).toBe(true);
  expect(seen()).toBe(false);                                // fenced by the lease epoch, though the relay is online again
  answer({ tools: [] });
  await vi.advanceTimersByTimeAsync(0);
  void pending;
});

it("a host request begun before the lapse stays fenced even when the relay's own expiry never ran before the renewal", async () => {
  vi.useFakeTimers();
  const f = await fixture();
  let seen!: () => boolean;
  f.request.mockImplementationOnce(((_request: unknown, current: () => boolean) => { seen = current; return new Promise(() => {}); }) as never);
  void f.endpoint.call({ action: "list" }).catch(() => undefined);
  await vi.waitFor(() => expect(f.request).toHaveBeenCalledOnce());
  expect(seen()).toBe(true);
  // Only the fleet's side lapsed: no timer ran anywhere, so the relay never saw its own lease expire.
  f.any.lastLease = performance.now() - 16_000;
  expect(f.settings.online()).toBe(true);
  lateTick(f);
  await vi.waitFor(() => expect(f.settings.online()).toBe(true));
  await vi.advanceTimersByTimeAsync(0);
  expect(seen()).toBe(false);                                // retired by the renewal itself
  expect(f.stop).not.toHaveBeenCalled();
});

it("a switch turned off during the lapse, or a relay process gone, still stops it (and signals nothing)", async () => {
  vi.useFakeTimers();
  const off = await fixture();
  await stall(off); off.setAllowed(false); lateTick(off);
  expect(off.endpoint.online()).toBe(false); expect(off.any.stopped).toBe(true);
  expect(off.child.kill).not.toHaveBeenCalled();
  const gone = await fixture();
  await stall(gone); gone.child.exitCode = 1; lateTick(gone);
  expect(gone.any.stopped).toBe(true); expect(gone.endpoint.online()).toBe(false);
  expect(gone.child.kill).not.toHaveBeenCalled();
});

it("a lease that never lapsed is unchanged: same epoch, no events", async () => {
  vi.useFakeTimers();
  const f = await fixture();
  const before = f.endpoint.epoch();
  await vi.advanceTimersByTimeAsync(30_000);               // the interval keeps it fresh
  expect(f.endpoint.epoch()).toBe(before);
  expect(f.events).toEqual([]);
});

it("the output log tries a read the relay could not answer again, instead of stopping for good", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const root = mkdtempSync(join(tmpdir(), "agend-m4344-log-"));
  stops.push(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "output.log"), buffer = new RuntimePaneOutputBuffer(1024);
  const read = vi.fn(async (offset: number) => buffer.read(offset, false));
  const log = new NativePaneOutputLog(path, "a".repeat(64), () => true, read);
  stops.push(() => log.stop());
  await log.start();
  read.mockRejectedValueOnce(Error("Local pane operation unconfirmed; inspect its owned receipt"));
  await vi.advanceTimersByTimeAsync(500);                    // that read fails
  buffer.append("after the stall\r\n");
  await vi.advanceTimersByTimeAsync(NATIVE_OUTPUT_IDLE_MS);  // tried again at the idle pace
  await vi.waitFor(() => expect(readFileSync(path, "utf8")).toContain("after the stall"));
});

it("an invalid batch still stops the output log", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const root = mkdtempSync(join(tmpdir(), "agend-m4344-log-"));
  stops.push(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "output.log"), buffer = new RuntimePaneOutputBuffer(1024);
  const read = vi.fn(async (offset: number) => buffer.read(offset, false));
  const log = new NativePaneOutputLog(path, "a".repeat(64), () => true, read);
  stops.push(() => log.stop());
  await log.start();
  read.mockResolvedValueOnce({ next: -5, data: "", gap: false } as never);
  await vi.advanceTimersByTimeAsync(500);
  const calls = read.mock.calls.length;
  await vi.advanceTimersByTimeAsync(NATIVE_OUTPUT_IDLE_MS * 3);
  expect(read.mock.calls.length).toBe(calls);
});
