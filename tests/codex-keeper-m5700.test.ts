import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { codexProcessHeld, reserveCodexProcess } from "../src/codex-holders.js";
import { detachedProcessExited } from "../src/fleet-stop-budget.js";
import { watchChild } from "../src/signin-keepalive.js";

vi.mock("../src/fleet-stop-budget.js", async importOriginal => ({
  ...await importOriginal<typeof import("../src/fleet-stop-budget.js")>(), detachedProcessExited: vi.fn(),
}));

let root: string;
const pid = 345678;
let alive: boolean, group: boolean;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "keeper-"));
  vi.useFakeTimers();
  alive = true;
  group = false;
  vi.mocked(detachedProcessExited).mockReturnValue(false);
  vi.spyOn(process, "kill").mockImplementation((id, signal) => {
    if (signal !== 0 || (Math.abs(id) !== pid && Math.abs(id) !== process.pid)) throw Error("unexpected probe");
    if (id > 0 ? alive : group) return true;
    throw Object.assign(Error("gone"), { code: "ESRCH" });
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

it("only retires a pending app-server reservation after owner death and refuses a late launch", () => {
  const old = reserveCodexProcess(root, "work", true, "app-server");
  expect(codexProcessHeld(root, "work", true)).toBe(true);
  vi.advanceTimersByTime(30_001);
  expect(codexProcessHeld(root, "work", true)).toBe(true);
  alive = false;
  expect(codexProcessHeld(root, "work", true)).toBe(false);
  alive = true;
  const next = reserveCodexProcess(root, "work", true, pid);
  expect(() => old.started(pid)).toThrow();
  old.exited();
  expect(() => reserveCodexProcess(root, "work")).toThrow("already in use");
  next.exited();
  expect(codexProcessHeld(root, "work", true)).toBe(false);
});

it("a missed exit leaves a live keeper fenced regardless of age, then a zombie unblocks admission", () => {
  reserveCodexProcess(root, "work", true, pid);
  vi.advanceTimersByTime(3_600_000);
  expect(() => reserveCodexProcess(root, "work", true)).toThrow("already in use");
  expect(() => reserveCodexProcess(root, "work")).toThrow("already in use");
  vi.mocked(detachedProcessExited).mockReturnValue(true);
  group = true;
  expect(codexProcessHeld(root, "work", true)).toBe(true);
  group = false;
  reserveCodexProcess(root, "work").exited();
  expect(codexProcessHeld(root, "work", true)).toBe(false);
});

it("does not age out legacy unproven reservations or change agent retirement", () => {
  const old = reserveCodexProcess(root, "work", true);
  vi.advanceTimersByTime(3_600_000);
  expect(codexProcessHeld(root, "work", true)).toBe(true);
  old.exited();
  const agent = reserveCodexProcess(root, "work");
  agent.started(pid);
  vi.mocked(detachedProcessExited).mockReturnValue(true);
  expect(codexProcessHeld(root, "work")).toBe(true);
});

it("keeps a failed pipe fenced until a missing exit is independently confirmed", async () => {
  const child = Object.assign(new EventEmitter(), { pid });
  const done = vi.fn();
  const wait = watchChild(child as unknown as Parameters<typeof watchChild>[0], true).exited.then(done);
  child.emit("error", Error("pipe"));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(done).not.toHaveBeenCalled();
  alive = false;
  await vi.advanceTimersByTimeAsync(1000);
  await wait;
  expect(done).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["exit", "close", "error"])("clears the keeper watcher on %s", async event => {
  const child = Object.assign(new EventEmitter(), { pid: event === "error" ? undefined : pid });
  const wait = watchChild(child as unknown as Parameters<typeof watchChild>[0], true).exited;
  child.emit(event, 0);
  expect(await wait).toBe(event === "error" ? null : 0);
  expect(vi.getTimerCount()).toBe(0);
});

it("hands a pending owner to the child and retains it on an uncertain process check", () => {
  const keeper = reserveCodexProcess(root, "work", true, "app-server");
  keeper.started(pid);
  vi.mocked(process.kill).mockImplementation(id => {
    throw Object.assign(Error("unavailable"), { code: id === pid ? "EPERM" : "ESRCH" });
  });
  expect(codexProcessHeld(root, "work", true)).toBe(true);
  keeper.exited();
  expect(codexProcessHeld(root, "work", true)).toBe(false);
});
