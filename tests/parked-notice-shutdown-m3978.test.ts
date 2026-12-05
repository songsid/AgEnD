import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { releaseProcessFleetLock } from "../src/fleet-lock.js";
import { HubContactWindows } from "../src/hub-contact-windows.js";
import { OrderedAtomicFileWriter } from "../src/atomic-write-async.js";

vi.mock("../src/fleet-lock.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/fleet-lock.js")>(),
  releaseProcessFleetLock: vi.fn(),
}));

it("an unconfirmed notice drain is logged while later teardown still runs", async () => {
  const root = mkdtempSync(join(tmpdir(), "agend-notice-shutdown-"));
  try {
    // Empty, unstarted manager; process-lock release and instance lifecycle are inert boundaries.
    const fm = new FleetManager(root) as any;
    fm.stopInstancesInBatches = vi.fn(async () => {});
    fm.retirePendingNoncePrompts = vi.fn(async () => {});
    fm.logger = { warn: vi.fn(), debug: vi.fn(), info: vi.fn(), error: vi.fn() };
    fm.parkedNoticesStore = { dispose: vi.fn(async () => { throw Error("drain timed out"); }) };
    const archived = vi.fn(), flushed = vi.fn();
    fm.topicArchiver = { stop: archived };
    fm.webSessions = { flush: flushed };
    await expect(fm.doStopAll()).resolves.toBeUndefined();
    expect(fm.logger.warn).toHaveBeenCalledWith({ err: expect.any(Error) }, expect.stringContaining("continuing fleet teardown"));
    expect(archived).toHaveBeenCalledOnce(); expect(flushed).toHaveBeenCalledOnce();
    expect(releaseProcessFleetLock).toHaveBeenCalled();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it("same-process restart replaces a notice writer only after its real drain, never during teardown", async () => {
  const root = mkdtempSync(join(tmpdir(), "agend-notice-reuse-"));
  let release!: () => void, entered!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { entered = resolve; });
  try {
    const fm = new FleetManager(root) as any;
    const previous = fm.parkedNotices;
    previous.deps.post = async () => ({ adapterId: "fixture", chatId: "chat", messageId: "1" });
    previous.writes = new OrderedAtomicFileWriter(previous.deps.file, { sync: async file => {
      if ((await file.stat()).isFile()) { entered(); await blocked; } await file.sync();
    } });
    const showing = previous.show("agent", "topic", "held"); await started;
    const closing = previous.dispose();
    expect(fm.parkedNotices).toBe(previous); expect(previous.retired()).toBe(false);
    release(); await Promise.all([showing, closing]);
    expect(previous.retired()).toBe(true);
    fm.shuttingDown = true;
    fm.showParkedNotice("late", "late", null); fm.resolveParkedNotice("late");
    expect(fm.parkedNoticesStore).toBe(previous);
    fm.shuttingDown = false;
    const replacement = fm.parkedNotices;
    expect(replacement).not.toBe(previous);
    const deleted = vi.fn(async () => {});
    replacement.deps.adapterFor = () => ({ deleteMessage: deleted });
    await replacement.sweep(); // The new owner reads and retires the prior owner's completed snapshot.
    expect(deleted).toHaveBeenCalledWith("chat", "1", undefined);
    await replacement.dispose();
  } finally { release?.(); rmSync(root, { recursive: true, force: true }); }
});

it("owned daemon stop can retire its final notice before the writer and adapters close", async () => {
  const root = mkdtempSync(join(tmpdir(), "agend-notice-final-"));
  try {
    const order: string[] = [], fm = new FleetManager(root) as any;
    fm.retirePendingNoncePrompts = vi.fn(async () => {});
    fm.parkedNoticesStore = { resolve: vi.fn(async () => { order.push("resolve"); }),
      dispose: vi.fn(async () => { order.push("dispose"); }) };
    fm.stopInstancesInBatches = vi.fn(async () => { fm.resolveParkedNotice("agent"); });
    await fm.doStopAll();
    expect(order).toEqual(["resolve", "dispose"]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});


it("Fleet teardown waits for its pending durable Hub contact window", async () => {
  const root = mkdtempSync(join(tmpdir(), "agend-contact-shutdown-"));
  let release!: () => void, entered!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const syncing = new Promise<void>(resolve => { entered = resolve; });
  let stopping: Promise<void> | undefined, begin: Promise<() => boolean> | undefined;
  try {
    const fm = new FleetManager(root) as any, file = join(root, "hub-contact-windows.json");
    const windows = new HubContactWindows(file, () => 0, async fd => { entered(); await blocked; await fd.sync(); });
    const drain = vi.spyOn(windows, "drain");
    fm.hubContactWindows = windows;
    fm.retirePendingNoncePrompts = vi.fn(async () => {});
    fm.stopInstancesInBatches = vi.fn(async () => {});
    const flush = vi.fn();
    fm.webSessions = { flush };
    begin = windows.begin("agent", "hub-pending");
    await syncing;
    stopping = fm.doStopAll();
    await vi.waitFor(() => expect(drain).toHaveBeenCalledOnce());
    expect(flush).not.toHaveBeenCalled();
    release();
    await stopping;
    expect(flush).toHaveBeenCalledOnce();
    expect(new HubContactWindows(file, () => 0).restricted("agent")).toBe(true);
  } finally {
    release();
    await Promise.allSettled([begin, stopping]);
    rmSync(root, { recursive: true, force: true });
  }
});
