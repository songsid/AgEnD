import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, expect, it, vi } from "vitest";
import { AutoPauseController, Daemon, writeLastInboundAt } from "../src/daemon.js";
import type { Logger } from "../src/logger.js";
import type { InstanceConfig } from "../src/types.js";

const hour = 3_600_000;
const start = Date.UTC(2026, 0, 1);
const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it.each([0, 1, 600])("pauses an open child at 2h and wakes on delivery despite a %i minute setting", async minutes => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start + hour);
  const dir = mkdtempSync(join(tmpdir(), "sub-idle-"));
  dirs.push(dir);
  const config = {
    working_directory: dir, parent: "dev", auto_pause_after: minutes,
    sub_topic: { started_at: new Date(start - hour).toISOString(), state: "open", title: "Plan", folder: "folder", started_by: "Ann" },
    restart_policy: { max_retries: 1, backoff: "linear", reset_after: 0 },
    context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 }, log_level: "error",
  } as InstanceConfig;
  writeLastInboundAt(dir, start);
  const daemon = new Daemon("dev-sub1", config, dir, true, undefined, undefined, pino({ level: "silent" }) as Logger);
  const clock: AutoPauseController = (daemon as any).autoPauseController;
  expect(clock.observe("idle")).toBe(false);
  daemon.applyConfigUpdate({ auto_pause_after: minutes === 0 ? 1 : 0 });
  vi.setSystemTime(start + 2 * hour - 1);
  expect(clock.observe("idle")).toBe(false);
  vi.setSystemTime(start + 2 * hour);
  expect(clock.observe("working")).toBe(false);
  expect(clock.observe("idle")).toBe(true);
  clock.markPaused();
  expect(config.sub_topic!.state).toBe("open");
  const wake = vi.fn(async () => {});
  await clock.wakeOnDeliver(wake);
  expect(wake).toHaveBeenCalledOnce();
  expect(clock.isPaused).toBe(false);
  expect(clock.observe("idle")).toBe(false);
  expect(clock.observe("idle", start + 4 * hour)).toBe(true);
});
