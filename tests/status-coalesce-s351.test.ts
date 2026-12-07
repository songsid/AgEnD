/**
 * S-351 (S-342 F2) and S-354 (S-344 F4): a status change used to build the whole UI status at once, once per change and
 * again for every /ui/poll. A change now only marks it dirty: one build per short tick goes to every stream, and a poll
 * within ~2 s of a build (and with no change since) is answered from that same build.
 */
import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { handleWebRequest, recentUiStatus, statusChanged, type WebApiContext } from "../src/web-api.js";

const dirs: string[] = [];
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function fleet() {
  const dir = join(tmpdir(), `agend-status-s351-${process.pid}-${Date.now()}-${dirs.length}`);
  mkdirSync(dir, { recursive: true }); dirs.push(dir);
  const fm = new FleetManager(dir);
  let n = 0;
  const build = vi.spyOn(fm, "getUiStatus").mockImplementation(() => ({ instances: [], build: ++n }) as never);
  const frames: string[] = [];
  const client = Object.assign(new EventEmitter(), { write: (s: string) => { frames.push(s); return true; }, writableEnded: false, destroyed: false });
  (fm as unknown as { sseClients: Set<unknown> }).sseClients.add(client);
  const statusFrames = () => frames.filter((f) => f.startsWith("event: status")).map((f) => JSON.parse(f.split("data: ")[1]!).build as number);
  return { fm, build, statusFrames };
}

describe("S-351: one status build per tick under a burst", () => {
  it("fifty status changes in a burst are one build and one frame per stream; the next burst is the next frame", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { fm, build, statusFrames } = fleet();
    for (let i = 0; i < 25; i++) { fm.emitSseEvent("status", { stale: i }); fm.markStatusDirty(); }
    expect(build, "nothing is built while the burst is still coming in").not.toHaveBeenCalled();
    vi.advanceTimersByTime(FleetManager.STATUS_COALESCE_MS - 1);
    expect(build).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(build).toHaveBeenCalledTimes(1);
    expect(statusFrames()).toEqual([1]);
    expect(FleetManager.STATUS_COALESCE_MS).toBeGreaterThanOrEqual(100);
    expect(FleetManager.STATUS_COALESCE_MS).toBeLessThanOrEqual(250);
    // A later change is a new build: a change never reuses the build from before it.
    fm.markStatusDirty(); fm.markStatusDirty();
    vi.advanceTimersByTime(FleetManager.STATUS_COALESCE_MS);
    expect(build).toHaveBeenCalledTimes(2);
    expect(statusFrames()).toEqual([1, 2]);
    // Quiet: no more frames.
    vi.advanceTimersByTime(10_000);
    expect(statusFrames()).toEqual([1, 2]);
  });

  it("the web routes' change notice goes through the same tick (statusChanged), and without a FleetManager still emits", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { fm, build, statusFrames } = fleet();
    for (let i = 0; i < 10; i++) statusChanged(fm as unknown as WebApiContext);
    vi.advanceTimersByTime(FleetManager.STATUS_COALESCE_MS);
    expect([build.mock.calls.length, statusFrames()]).toEqual([1, [1]]);
    const emit = vi.fn(), get = vi.fn(() => ({ fresh: true }));
    statusChanged({ emitSseEvent: emit, getUiStatus: get } as unknown as WebApiContext);
    expect(emit).toHaveBeenCalledWith("status", { fresh: true });
  });
});

describe("S-354: /ui/poll shares the status build", () => {
  const TOKEN = "c".repeat(48);
  function poll(ctx: WebApiContext) {
    const res = Object.assign(new EventEmitter(), { status: 0, body: "", writeHead(status: number) { res.status = status; return res; }, setHeader() {}, write() { return true; }, end(chunk?: unknown) { if (chunk) res.body += String(chunk); return res; } });
    const req = Object.assign(new EventEmitter(), { method: "GET", url: "/ui/poll?after=", headers: { "x-agend-token": TOKEN } });
    expect(handleWebRequest(req as unknown as IncomingMessage, res as unknown as ServerResponse, new URL("/ui/poll?after=", "http://localhost"), ctx)).toBe(true);
    return JSON.parse(res.body).status as { build: number };
  }
  it("polls within 2 s share one build; a change or 2 s makes a new one; the stream's frame is that same build", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let now = 1_000_000;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const { fm, build, statusFrames } = fleet();
    const ctx = new Proxy(fm, { get: (t, k) => k === "webToken" ? TOKEN : k === "logger" ? { info() {}, debug() {}, warn() {}, error() {} } : Reflect.get(t, k, t) }) as unknown as WebApiContext;
    // Ten pages polling at once: one build.
    for (let i = 0; i < 10; i++) expect(poll(ctx).build).toBe(1);
    expect(build).toHaveBeenCalledTimes(1);
    now += FleetManager.STATUS_SHARE_MS - 1;
    expect(poll(ctx).build).toBe(1);
    now += 1;
    expect(poll(ctx).build).toBe(2);
    // A change: the frame is built once, and the polls right after it get that same build.
    fm.markStatusDirty();
    vi.advanceTimersByTime(FleetManager.STATUS_COALESCE_MS);
    expect(statusFrames()).toEqual([3]);
    expect(poll(ctx).build).toBe(3);
    expect(recentUiStatus(ctx)).toEqual({ instances: [], build: 3 });
    expect(build).toHaveBeenCalledTimes(3);
    // A change that has not been sent yet is never answered with the build from before it.
    fm.markStatusDirty();
    expect(poll(ctx).build).toBe(4);
    expect(FleetManager.STATUS_SHARE_MS).toBeLessThanOrEqual(2_000);
  });

  it("#4945 review: a live event (an instance's activity, a message, a prompt) is never answered with the build from before it", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(performance, "now").mockReturnValue(5_000);
    const { fm, build, statusFrames } = fleet();
    expect((fm.sharedUiStatus() as { build: number }).build).toBe(1);
    expect((fm.sharedUiStatus() as { build: number }).build).toBe(1);
    // Working → idle goes out as an `activity` event, not a status change: the next read builds again.
    fm.emitSseEvent("activity", { instance: "w", state: "idle" });
    expect((fm.sharedUiStatus() as { build: number }).build).toBe(2);
    fm.emitSseEvent("prompt", { instance: "w", nonce: "n", text: "Allow?" });
    expect((fm.sharedUiStatus() as { build: number }).build).toBe(3);
    expect((fm.sharedUiStatus() as { build: number }).build).toBe(3);
    // It only drops the shared build: no frame is sent for it (the page applies the event itself).
    vi.advanceTimersByTime(FleetManager.STATUS_COALESCE_MS * 4);
    expect(statusFrames()).toEqual([]);
    expect(build).toHaveBeenCalledTimes(3);
  });
});
