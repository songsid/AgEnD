import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { APPLY_FLEET_TARGET, ApplyJobStore, viewOf, type ApplyJob } from "../src/apply-job.js";
import { FleetManager } from "../src/fleet-manager.js";
import { handleSettingsRequest, type SettingsApiContext } from "../src/settings-api.js";
import { isPublicWebRoute } from "../src/public-web-gateway.js";
import {
  checkSelfRestartAllowance,
  recordedAttempts,
  recordSelfRestartAttempt,
  SELF_RESTART_MAX_PER_WINDOW,
  SELF_RESTART_MIN_INTERVAL_MS,
  SELF_RESTART_WINDOW_MS,
} from "../src/self-restart-limit.js";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { removeScratchDirSync } from "./helpers/fleet-scratch-dir.js";

const dirs: string[] = [];
const fleets: FleetManager[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "agend-self-restart-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  // finishStartup may queue a notice sweep; retire its async writer before
  // removing the owned scratch home, without starting or stopping a fleet.
  for (const fm of fleets.splice(0)) {
    await (fm as unknown as { parkedNoticesStore: { dispose(): Promise<void> } | null }).parkedNoticesStore?.dispose();
  }
  for (const dir of dirs.splice(0)) removeScratchDirSync(dir);   // M-4102: finishStartup leaves a write in flight
  vi.restoreAllMocks();
});

// ── The rate limit ──────────────────────────────────────────────────────────

describe("self-restart rate limit", () => {
  it("allows the first attempt and refuses the next one for ten minutes", () => {
    const dir = tempDir();
    const t0 = 1_000_000_000;

    expect(checkSelfRestartAllowance(dir, t0).allowed).toBe(true);
    recordSelfRestartAttempt(dir, t0);

    const tooSoon = checkSelfRestartAllowance(dir, t0 + SELF_RESTART_MIN_INTERVAL_MS - 1_000);
    expect(tooSoon).toMatchObject({ allowed: false, reason: "too-soon" });
    expect(tooSoon.retryAfterSeconds).toBe(1);
    expect(checkSelfRestartAllowance(dir, t0 + SELF_RESTART_MIN_INTERVAL_MS).allowed).toBe(true);
  });

  it("caps the hour even when each attempt waits out the interval", () => {
    const dir = tempDir();
    const t0 = 2_000_000_000;
    for (let i = 0; i < SELF_RESTART_MAX_PER_WINDOW; i++) {
      const at = t0 + i * SELF_RESTART_MIN_INTERVAL_MS;
      expect(checkSelfRestartAllowance(dir, at).allowed, `attempt ${i}`).toBe(true);
      recordSelfRestartAttempt(dir, at);
    }
    const fourth = t0 + SELF_RESTART_MAX_PER_WINDOW * SELF_RESTART_MIN_INTERVAL_MS;

    expect(checkSelfRestartAllowance(dir, fourth)).toMatchObject({ allowed: false, reason: "hourly-cap" });
    expect(checkSelfRestartAllowance(dir, t0 + SELF_RESTART_WINDOW_MS + 1).allowed).toBe(true);
  });

  it("counts attempts, not successes", () => {
    // A restart that reliably fails would otherwise be retryable forever, which
    // is the cheapest attack available.
    const dir = tempDir();
    const t0 = 3_000_000_000;
    recordSelfRestartAttempt(dir, t0);

    expect(checkSelfRestartAllowance(dir, t0 + 1_000).allowed).toBe(false);
  });

  it("survives the restart it records, with 0600 permissions", () => {
    const dir = tempDir();
    recordSelfRestartAttempt(dir, 4_000_000_000);

    // A new process reading the same data dir.
    expect(recordedAttempts(dir)).toEqual([4_000_000_000]);
    expect(statSync(join(dir, "self-restart.json")).mode & 0o777).toBe(0o600);
  });

  it("reports failure to record instead of pretending", () => {
    const dir = tempDir();
    const notADir = join(dir, "file");
    writeFileSync(notADir, "");

    expect(recordSelfRestartAttempt(notADir)).toBe(false);
  });

  it("treats a damaged file as spent, not as fresh", () => {
    // A control that disarms itself when its own state is in doubt is not a
    // control. Recovery is deleting the file on the host, which needs the same
    // access as running `agend restart` there.
    const dir = tempDir();

    writeFileSync(join(dir, "self-restart.json"), "{ not json");
    expect(checkSelfRestartAllowance(dir)).toMatchObject({ allowed: false, reason: "unreadable" });

    // A half-written file, which is what an interrupted write leaves behind.
    writeFileSync(join(dir, "self-restart.json"), "");
    expect(checkSelfRestartAllowance(dir).allowed).toBe(false);

    // Valid JSON of the wrong shape.
    writeFileSync(join(dir, "self-restart.json"), JSON.stringify({ attempts: 5 }));
    expect(checkSelfRestartAllowance(dir).allowed).toBe(false);
    writeFileSync(join(dir, "self-restart.json"), JSON.stringify({}));
    expect(checkSelfRestartAllowance(dir).allowed).toBe(false);

    // …and the right shape with junk inside is not trusted either.
    writeFileSync(join(dir, "self-restart.json"), JSON.stringify({ attempts: ["soon"] }));
    expect(checkSelfRestartAllowance(dir).allowed).toBe(false);
  });

  it("still starts fresh when the file has simply never been written", () => {
    expect(checkSelfRestartAllowance(tempDir()).allowed).toBe(true);
  });

  it("is never cleared by anything in the web layer", () => {
    const settings = readFileSync(join(process.cwd(), "src", "settings-api.ts"), "utf8");
    const web = readFileSync(join(process.cwd(), "src", "web-api.ts"), "utf8");

    // A rate limit an attacker can reset is not a rate limit: no web route may
    // name the file, write it, or import anything that does.
    for (const source of [settings, web]) {
      expect(source).not.toContain("self-restart.json");
      expect(source).not.toContain("self-restart-limit");
      expect(source).not.toContain("recordSelfRestartAttempt");
      expect(source).not.toContain("SELF_RESTART_");
    }
  });
});

// ── The FleetManager envelope ───────────────────────────────────────────────

function fleetWith(dir: string, lines: string[]): { fm: FleetManager; configPath: string } {
  const configPath = join(dir, "fleet.yaml");
  writeFileSync(configPath, lines.join("\n"));
  const fm = new FleetManager(dir);
  fleets.push(fm);
  fm.loadConfig(configPath);
  (fm as unknown as { startupComplete: boolean }).startupComplete = true;
  return { fm, configPath };
}

/** A fleet with a pending fleet-level change and a job whose row reflects it. */
async function fleetWithPendingRestart(dir: string) {
  const { fm, configPath } = fleetWith(dir, [
    "channel:", "  type: telegram", "  bot_token_env: TELEGRAM_BOT_TOKEN", "  group_id: '123'", "defaults:", "  locale: en", "instances: {}", "",
  ]);
  (fm as unknown as { finishStartup(): void }).finishStartup();
  const sendText = vi.fn(async () => ({ chatId: "123", messageId: "m1", threadId: undefined }));
  (fm as unknown as { adapter: unknown }).adapter = { id: "telegram", sendText };
  const fullRestart = vi.spyOn(fm, "requestFullRestart").mockResolvedValue(true);
  writeFileSync(configPath, [
    "channel:", "  type: telegram", "  bot_token_env: TELEGRAM_BOT_TOKEN", "  group_id: '123'", "defaults:", "  locale: zh-TW", "instances: {}", "",
  ].join("\n"));
  fm.fleetConfig!.defaults!.locale = "zh-TW";

  const { job } = fm.startSettingsApply("key-pending-fleet-change") as { job: ApplyJob };
  await vi.waitFor(() => expect(fm.applyJobs.get(job.id)!.status).toBe("done"));
  expect(fm.applyJobs.get(job.id)!.targets.find(r => r.target === APPLY_FLEET_TARGET)!.status)
    .toBe("restart-required");
  return { fm, configPath, job, sendText, fullRestart };
}

describe("restarting AgEnD from Settings", () => {
  it("announces it, records the attempt before launching, and consumes the row", async () => {
    const dir = tempDir();
    const { fm, job, sendText, fullRestart } = await fleetWithPendingRestart(dir);
    // The attempt has to be on disk before anything spawns, because the process
    // is about to be replaced.
    let attemptsAtLaunch: number[] = [];
    fullRestart.mockImplementation(async () => {
      attemptsAtLaunch = recordedAttempts(dir);
      return true;
    });

    const result = await fm.requestSettingsSelfRestart(job.id, "key-self-restart-001");

    expect(result).toMatchObject({ ok: true, jobId: job.id });
    expect(sendText).toHaveBeenCalledTimes(1);
    expect(attemptsAtLaunch).toHaveLength(1);
    expect(fullRestart).toHaveBeenCalledWith(expect.anything(), "123", undefined, "m1");
    // Consumed: the row is in flight, so the next process settles it.
    const row = fm.applyJobs.get(job.id)!.targets.find(r => r.target === APPLY_FLEET_TARGET)!;
    expect(row.status).toBe("running");
    expect(fm.applyJobs.get(job.id)!.restart_key).toBe("key-self-restart-001");
    expect(fm.applyJobs.get(job.id)!.deadlineMs).toBe(300_000);
  });

  it("refuses a second restart for the same job", async () => {
    const dir = tempDir();
    const { fm, job, fullRestart } = await fleetWithPendingRestart(dir);
    await fm.requestSettingsSelfRestart(job.id, "key-self-restart-002");

    const second = await fm.requestSettingsSelfRestart(job.id, "key-self-restart-003");

    expect(second).toMatchObject({ ok: false, status: 409 });
    expect(fullRestart).toHaveBeenCalledTimes(1);
  });

  it("returns the original outcome for a retried key instead of restarting twice", async () => {
    const dir = tempDir();
    const { fm, job, fullRestart } = await fleetWithPendingRestart(dir);
    const first = await fm.requestSettingsSelfRestart(job.id, "key-retried-restart");

    const retry = await fm.requestSettingsSelfRestart(job.id, "key-retried-restart");

    expect(retry).toMatchObject({ ok: true, jobId: job.id, reused: true });
    expect(first).toMatchObject({ ok: true });
    expect(fullRestart).toHaveBeenCalledTimes(1);
  });

  it("refuses when the change was reverted, even though the old job still has the row", async () => {
    // The row alone is not enough: a job keeps it for the whole retention
    // window, so apply-then-revert would leave a restartable-looking job.
    const dir = tempDir();
    const { fm, configPath, job, fullRestart } = await fleetWithPendingRestart(dir);
    writeFileSync(configPath, [
      "channel:", "  type: telegram", "  bot_token_env: TELEGRAM_BOT_TOKEN", "  group_id: '123'", "defaults:", "  locale: en", "instances: {}", "",
    ].join("\n"));
    fm.fleetConfig!.defaults!.locale = "en";

    const result = await fm.requestSettingsSelfRestart(job.id, "key-after-revert");

    expect(result).toMatchObject({ ok: false, status: 409 });
    expect((result as { error: string }).error).toContain("no fleet-level change is pending");
    expect(fullRestart).not.toHaveBeenCalled();
  });

  it("refuses for a job that has no fleet row at all", async () => {
    const dir = tempDir();
    const { fm } = await fleetWithPendingRestart(dir);
    const unrelated = fm.applyJobs.create("key-unrelated", [{ target: "one", kind: "hot" }]);

    const result = await fm.requestSettingsSelfRestart(unrelated.id, "key-no-fleet-row");

    expect(result).toMatchObject({ ok: false, status: 409 });
    expect((result as { error: string }).error).toContain("no pending fleet-level change");
  });

  it("refuses while a reconcile is running", async () => {
    const dir = tempDir();
    const { fm, job, fullRestart } = await fleetWithPendingRestart(dir);
    (fm as unknown as { reconcileInFlight: Promise<void> | null }).reconcileInFlight = Promise.resolve();

    const result = await fm.requestSettingsSelfRestart(job.id, "key-during-reconcile");

    expect(result).toMatchObject({ ok: false, status: 409 });
    expect(fullRestart).not.toHaveBeenCalled();
  });

  it("refuses with 429 once the rate limit is spent", async () => {
    const dir = tempDir();
    const { fm, job, fullRestart } = await fleetWithPendingRestart(dir);
    recordSelfRestartAttempt(dir);

    const result = await fm.requestSettingsSelfRestart(job.id, "key-rate-limited");

    expect(result).toMatchObject({ ok: false, status: 429 });
    expect((result as { retryAfterSeconds: number }).retryAfterSeconds).toBeGreaterThan(0);
    expect(fullRestart).not.toHaveBeenCalled();
  });

  it("refuses when the restart cannot be announced", async () => {
    // No untraceable restarts: the same rule as refusing when the progress
    // marker cannot be written.
    const dir = tempDir();
    const { fm, job, fullRestart } = await fleetWithPendingRestart(dir);
    (fm as unknown as { adapter: unknown }).adapter = {
      id: "telegram",
      sendText: vi.fn(async () => { throw new Error("gateway down"); }),
    };

    const result = await fm.requestSettingsSelfRestart(job.id, "key-no-audit");

    expect(result).toMatchObject({ ok: false, status: 409 });
    expect((result as { error: string }).error).toContain("no chat channel is available to announce the restart");
    expect((result as { error: string }).error).not.toContain("computer's owner");
    expect(fullRestart).not.toHaveBeenCalled();
    // The attempt is recorded before the notice is posted, so a failed
    // announcement still costs an attempt — otherwise a data dir that cannot be
    // written turns the announcement into an unlimited channel-spam primitive.
    expect(recordedAttempts(dir)).toHaveLength(1);
  });

  it("refuses on a deployment with no chat channel at all", async () => {
    const dir = tempDir();
    const { fm, job, fullRestart } = await fleetWithPendingRestart(dir);
    (fm as unknown as { adapter: unknown }).adapter = null;

    const result = await fm.requestSettingsSelfRestart(job.id, "key-no-channel");

    expect(result).toMatchObject({ ok: false, status: 409 });
    expect((result as { error: string }).error).toContain("no chat channel is available to announce the restart");
    expect((result as { error: string }).error).not.toContain("computer's owner");
    expect(fullRestart).not.toHaveBeenCalled();
  });

  it("refuses to restart unmetered when the attempt cannot be recorded", async () => {
    const dir = tempDir();
    const { fm, job, fullRestart, sendText } = await fleetWithPendingRestart(dir);
    // A directory that does not exist: reading the (absent) limit file gives
    // ENOENT and so reads as "no attempts yet", while writing it fails. That is
    // the read-only-mount shape, and it reaches the record step rather than
    // being turned away by the unreadable check first.
    (fm as unknown as { dataDir: string }).dataDir = join(dir, "missing", "deeper");

    const result = await fm.requestSettingsSelfRestart(job.id, "key-unrecordable");

    expect(result).toMatchObject({ ok: false, status: 503 });
    expect(fullRestart).not.toHaveBeenCalled();
    // And nothing was announced: a restart that cannot be metered must not
    // repeatedly tell the channel it is restarting.
    expect(sendText).not.toHaveBeenCalled();
  });

  it("refuses with 503 when the rate-limit file itself is damaged", async () => {
    const dir = tempDir();
    const { fm, job, fullRestart, sendText } = await fleetWithPendingRestart(dir);
    writeFileSync(join(dir, "self-restart.json"), "{ half-writ");

    const result = await fm.requestSettingsSelfRestart(job.id, "key-damaged-limit");

    expect(result).toMatchObject({ ok: false, status: 503 });
    expect((result as { error: string }).error).toContain("/restart");
    expect(fullRestart).not.toHaveBeenCalled();
    expect(sendText).not.toHaveBeenCalled();
  });

  it("marks the row failed when the launch itself fails", async () => {
    const dir = tempDir();
    const { fm, job, fullRestart } = await fleetWithPendingRestart(dir);
    fullRestart.mockResolvedValue(false);

    const result = await fm.requestSettingsSelfRestart(job.id, "key-launch-failed");

    expect(result).toMatchObject({ ok: false, status: 409 });
    const row = fm.applyJobs.get(job.id)!.targets.find(r => r.target === APPLY_FLEET_TARGET)!;
    expect(row.status).toBe("failed");
    expect(fm.applyJobs.get(job.id)!.status).toBe("failed");
  });
});

// ── The startup consistency check ───────────────────────────────────────────

describe("#2347: saved changes waiting for a restart", () => {
  it("names the keys and the job a restart can be asked for", async () => {
    const { fm, job } = await fleetWithPendingRestart(tempDir());

    expect(fm.settingsRestartPending()).toEqual({ keys: ["defaults.locale"], job_id: job.id });
  });

  it("offers the newest restartable job, never one whose restart was already asked for", async () => {
    const { fm, job, configPath } = await fleetWithPendingRestart(tempDir());
    writeFileSync(configPath, readFileSync(configPath, "utf-8").replace("instances: {}", "web:\n  port: 4321\ninstances: {}"));
    fm.fleetConfig!.web = { port: 4321 } as never;
    const { job: later } = fm.startSettingsApply("key-second-fleet-change") as { job: ApplyJob };
    await vi.waitFor(() => expect(fm.applyJobs.get(later.id)!.status).toBe("done"));
    fm.applyJobs.get(later.id)!.startedAt = fm.applyJobs.get(job.id)!.startedAt + 1;

    expect(fm.settingsRestartPending()?.job_id).toBe(later.id);
    expect(fm.settingsRestartPending()?.keys).toEqual(expect.arrayContaining(["defaults.locale"]));
    await fm.requestSettingsSelfRestart(later.id, "key-restart-the-later-one");
    // That job's row is in flight now: it is not offered again (the older one is, until this restart lands).
    expect(fm.settingsRestartPending()?.job_id).toBe(job.id);
  });

  it("still says a restart is waiting when no job can carry it (a hand edit)", () => {
    const dir = tempDir();
    const { fm, configPath } = fleetWith(dir, ["defaults:", "  locale: en", "instances: {}", ""]);
    (fm as unknown as { finishStartup(): void }).finishStartup();
    writeFileSync(configPath, ["defaults:", "  locale: zh-TW", "instances: {}", ""].join("\n"));

    expect(fm.settingsRestartPending()).toEqual({ keys: ["defaults.locale"], job_id: null });
  });

  it("is null when nothing is pending, when the change was reverted, and when a restart could not clear it", async () => {
    const dir = tempDir();
    const { fm: clean } = fleetWith(dir, ["defaults:", "  locale: en", "instances: {}", ""]);
    (clean as unknown as { finishStartup(): void }).finishStartup();
    expect(clean.settingsRestartPending()).toBeNull();

    const { fm, configPath } = await fleetWithPendingRestart(tempDir());
    writeFileSync(configPath, readFileSync(configPath, "utf-8").replace("zh-TW", "en"));
    expect(fm.settingsRestartPending()).toBeNull();

    const { fm: mismatched } = await fleetWithPendingRestart(tempDir());
    (mismatched as unknown as { fleetSignatureMismatch: string[] }).fleetSignatureMismatch = ["defaults.locale"];
    expect(mismatched.settingsRestartPending()).toBeNull();
  });
});

describe("startup signature consistency", () => {
  it("is clean when the file and the running config agree", () => {
    const dir = tempDir();
    const { fm } = fleetWith(dir, ["defaults:", "  locale: en", "instances: {}", ""]);
    (fm as unknown as { finishStartup(): void }).finishStartup();

    expect(fm.fleetSignatureMismatchKeys()).toBeNull();
  });

  it("names the disagreeing keys instead of offering a restart that cannot clear them", async () => {
    const dir = tempDir();
    const { fm, configPath } = fleetWith(dir, [
      "channel:", "  type: telegram", "  bot_token_env: TELEGRAM_BOT_TOKEN", "  group_id: '123'", "defaults:", "  locale: en", "instances: {}", "",
    ]);
    // A startup rewrite that leaves memory and disk disagreeing — the shape of
    // slimFleetConfigAtStartup() and the general fixups, which all run before
    // finishStartup().
    writeFileSync(configPath, [
      "channel:", "  type: telegram", "  bot_token_env: TELEGRAM_BOT_TOKEN", "  group_id: '123'", "defaults:", "  locale: zh-TW", "instances: {}", "",
    ].join("\n"));
    (fm as unknown as { finishStartup(): void }).finishStartup();

    expect(fm.fleetSignatureMismatchKeys()).toEqual(["defaults.locale"]);

    // And the self restart is refused, because restarting cannot fix it.
    (fm as unknown as { adapter: unknown }).adapter = {
      id: "telegram", sendText: vi.fn(async () => ({ chatId: "123", messageId: "m1" })),
    };
    const fullRestart = vi.spyOn(fm, "requestFullRestart").mockResolvedValue(true);
    const job = fm.applyJobs.create("key-mismatch", [{ target: APPLY_FLEET_TARGET, kind: "restart" }]);
    fm.applyJobs.setTargetStatus(job.id, APPLY_FLEET_TARGET, "restart-required");

    const result = await fm.requestSettingsSelfRestart(job.id, "key-mismatch-restart");

    expect(result).toMatchObject({ ok: false, status: 409 });
    expect((result as { error: string }).error).toContain("daemon.log");
    expect(fullRestart).not.toHaveBeenCalled();
  });
});

// ── The HTTP surface ────────────────────────────────────────────────────────

function request(
  path: string,
  ctx: SettingsApiContext,
  method = "POST",
  opts: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: Record<string, unknown>; headers: Record<string, string> }> {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter() as EventEmitter & {
      method: string; headers: Record<string, string>; destroy(): void;
    };
    req.method = method;
    req.headers = opts.headers ?? {};
    req.destroy = () => undefined;
    let status = 0;
    const headers: Record<string, string> = {};
    const res = {
      setHeader(name: string, value: string) { headers[name] = value; },
      writeHead(code: number) { status = code; },
      end(payload: string) { resolve({ status, body: JSON.parse(payload) as Record<string, unknown>, headers }); },
    };
    try {
      expect(handleSettingsRequest(req as never, res as never, new URL(`http://localhost${path}`), ctx)).toBe(true);
      queueMicrotask(() => {
        if (opts.body !== undefined) req.emit("data", Buffer.from(JSON.stringify(opts.body)));
        req.emit("end");
      });
    } catch (err) { reject(err); }
  });
}

function apiContext(dir: string, restart: SettingsApiContext["requestSettingsSelfRestart"]) {
  return {
    fleetConfig: { defaults: {}, instances: {} },
    configPath: join(dir, "fleet.yaml"),
    dataDir: dir,
    logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
    getRawFleetConfig: () => ({}),
    saveFleetConfig: vi.fn(),
    lifecycle: { isPaused: () => false, pause: vi.fn(), wake: vi.fn() },
    applyJobs: new ApplyJobStore(dir),
    requestSettingsSelfRestart: restart,
  } as unknown as SettingsApiContext;
}

describe("POST /api/settings/restart-fleet", () => {
  const accept = vi.fn(async (jobId: string) => ({ ok: true as const, jobId }));

  it("needs the literal confirmation, not a truthy value", async () => {
    const dir = tempDir();
    const called = vi.fn(async (jobId: string) => ({ ok: true as const, jobId }));
    const ctx = apiContext(dir, called);

    const truthy = await request("/api/settings/restart-fleet", ctx, "POST", {
      headers: { "idempotency-key": "key-truthy-confirm" },
      body: { job_id: "j1", confirm: true },
    });

    expect(truthy.status).toBe(400);
    expect(called).not.toHaveBeenCalled();
  });

  it("needs a key and a job id", async () => {
    const dir = tempDir();
    const called = vi.fn(async (jobId: string) => ({ ok: true as const, jobId }));
    const ctx = apiContext(dir, called);

    const noKey = await request("/api/settings/restart-fleet", ctx, "POST", {
      body: { job_id: "j1", confirm: "restart-agend" },
    });
    const noJob = await request("/api/settings/restart-fleet", ctx, "POST", {
      headers: { "idempotency-key": "key-missing-job" },
      body: { confirm: "restart-agend" },
    });

    expect(noKey.status).toBe(400);
    expect(noJob.status).toBe(400);
    expect(called).not.toHaveBeenCalled();
  });

  it("accepts a well-formed request", async () => {
    const dir = tempDir();
    const ctx = apiContext(dir, accept);

    const res = await request("/api/settings/restart-fleet", ctx, "POST", {
      headers: { "idempotency-key": "key-well-formed" },
      body: { job_id: "job-1", confirm: "restart-agend" },
    });

    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ job_id: "job-1", restarting: true });
  });

  it("passes a rate-limit refusal through with Retry-After", async () => {
    const dir = tempDir();
    const ctx = apiContext(dir, async () => ({
      ok: false as const, status: 429 as const, error: "too many", retryAfterSeconds: 420,
    }));

    const res = await request("/api/settings/restart-fleet", ctx, "POST", {
      headers: { "idempotency-key": "key-rate-limit-http" },
      body: { job_id: "job-1", confirm: "restart-agend" },
    });

    expect(res.status).toBe(429);
    expect(res.headers["Retry-After"]).toBe("420");
    expect(res.body.retry_after_seconds).toBe(420);
  });
});

describe("GET /api/settings/restart-pending", () => {
  it("answers pending with the keys and job, or pending: false", async () => {
    const dir = tempDir();
    const ctx = apiContext(dir, async (jobId: string) => ({ ok: true as const, jobId }));
    expect((await request("/api/settings/restart-pending", ctx, "GET")).body).toEqual({ pending: false });
    (ctx as unknown as { settingsRestartPending(): unknown }).settingsRestartPending = () => ({ keys: ["web.port"], job_id: "job-1" });

    const res = await request("/api/settings/restart-pending", ctx, "GET");

    expect([res.status, res.body]).toEqual([200, { pending: true, keys: ["web.port"], job_id: "job-1" }]);
  });

  it("is read over the public link too (the page says a restart is waiting), and written by nothing", () => {
    expect([isPublicWebRoute("GET", "/api/settings/restart-pending"), isPublicWebRoute("POST", "/api/settings/restart-pending")])
      .toEqual([true, false]);
  });
});

describe("GET /api/settings/schema", () => {
  it("tells the page when a restart could not clear the fleet row", async () => {
    const dir = tempDir();
    const ctx = apiContext(dir, async (jobId: string) => ({ ok: true as const, jobId }));
    (ctx as unknown as { fleetSignatureMismatchKeys(): string[] }).fleetSignatureMismatchKeys =
      () => ["defaults.locale"];

    const res = await request("/api/settings/schema", ctx, "GET");

    expect(res.body.fleet_signature_mismatch).toEqual(["defaults.locale"]);
  });
});

describe("the settings page keeps the two restarts apart", () => {
  // Ported to the app shell: the Settings panel's restart button (settings-apply.js restartFleet, rendered by the
  // operation card) is the only place a restart is asked for. The page's own confirm() answers it here.
  let p: AppPage;
  let runner: any, settings: any, tr: (k: string, ...a: unknown[]) => string, toastMod: any;
  const tn = (k: string, ...a: unknown[]) => tr(`settings.${k}`, ...a);
  const JOB = "33333333-3333-4333-8333-333333333333";
  const row = { target: "fleet", kind: "restart", status: "restart-required" };
  const job = { id: JOB, key: "k", status: "done", startedAt: 1, deadlineMs: 120000, pid: 1, elapsed_ms: 1000, overdue: false, message: "", targets: [row] };
  let restartAnswer: { ok: boolean; status: number; body: unknown; headers?: Record<string, string> } = { ok: true, status: 202, body: { job_id: JOB, restarting: true } };
  let mismatch = false;                                // the schema's fleet_signature_mismatch for the page under test
  const sent: Array<{ path: string; method: string; headers: Record<string, string>; body: string | undefined }> = [];

  beforeAll(async () => {
    p = page({ url: "http://127.0.0.1:19280/settings" });
    (globalThis as any).fetch = async (path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) => {
      const method = init.method ?? "GET";
      sent.push({ path, method, headers: init.headers ?? {}, body: init.body });
      if (path === "/api/settings/restart-fleet") return { ok: restartAnswer.ok, status: restartAnswer.status, json: async () => restartAnswer.body };
      if (method === "POST" && path === "/api/settings/apply") return { ok: true, status: 202, json: async () => job };
      if (path === `/api/settings/apply/${JOB}`) return { ok: true, status: 200, json: async () => job };
      if (path === "/api/fleet") return { ok: true, status: 200, json: async () => ({ instances: [], version: "2.0.0" }) };
      if (path === "/api/settings/fleet/raw") return { ok: true, status: 200, json: async () => ({ defaults: {}, instances: {} }) };
      if (path === "/api/settings/schema") return { ok: true, status: 200, json: async () => ({ fleet_signature_mismatch: mismatch ? ["defaults.locale"] : undefined }) };
      return { ok: false, status: 404, json: async () => null };
    };
    ({ t: tr } = await import("/assets/app-i18n.js"));
    runner = await import("/ui/js/settings-apply.js");
    settings = await import("/ui/js/panel-settings.js");
    toastMod = await import("/assets/ui-toast.js");
  });
  afterAll(() => { p.restore(); delete (globalThis as any).fetch; });
  beforeEach(async () => {
    sent.length = 0; mismatch = false; restartAnswer = { ok: true, status: 202, body: { job_id: JOB, restarting: true } };
    (globalThis as any).confirm = vi.fn(() => true);
    runner.resetOperation(); await p.unmount();
  });
  afterEach(async () => { runner.resetOperation(); await p.unmount(); });

  async function settingsWithPendingRestart(schemaMismatch = false) {
    mismatch = schemaMismatch;
    await p.mount(h("div", null,
      h(settings.SettingsPanel, { route: { panel: "settings", section: "general" }, navKey: "settings:general|1|en" }),
      h(toastMod.Toasts, null)));
    runner.startOperation([]);
    await vi.waitFor(() => expect(runner.operationActive()).toBe(false));
    await settle();
    return p.root.querySelector(".s-op") as any;
  }
  const restartButton = (card: any) => (card.querySelectorAll("button") as any[]).find(b => b.textContent === tn("restartFleetButton"));

  it("asks for its own confirmation and its own key", async () => {
    const card = await settingsWithPendingRestart();
    restartButton(card).click();
    await settle();

    expect((globalThis as any).confirm).toHaveBeenCalledWith(tn("restartFleetConfirm"));
    const post = sent.find(c => c.path === "/api/settings/restart-fleet")!;
    expect(post.method).toBe("POST");
    expect(post.headers["Idempotency-Key"]).toBeTruthy();
    expect(JSON.parse(post.body!)).toMatchObject({ job_id: JOB, confirm: "restart-agend" });
  });

  it("hides the button when a restart could not clear the row", async () => {
    const card = await settingsWithPendingRestart(true);

    expect(restartButton(card)).toBeUndefined();
    expect(card.querySelector("p.note").textContent).toBe(tn("signatureMismatch", "defaults.locale"));
  });

  it("shows how long to wait when the limit refuses", async () => {
    restartAnswer = { ok: false, status: 429, body: { error: "too soon", retry_after_seconds: 420 } };
    const card = await settingsWithPendingRestart();
    restartButton(card).click();
    await settle();

    // The toast stack is the page's, so an earlier test's toast may still be on screen: the newest one is last.
    const toasts = p.root.querySelectorAll(".toast") as any[];
    expect(toasts.at(-1)!.textContent).toBe(tn("restartFleetRateLimited", "too soon", 7));
  });
});

// ── S-92 (#3326 D1): Restart AgEnD on the notice with no Settings job behind it, and on a web-only fleet ────────────────
describe("S-92: the pending changes' own restart (no Settings job behind it — a hand edit)", () => {
  /** A chat fleet whose fleet.yaml was edited by hand: a restart is pending, and no job carries it. */
  function handEdited(dir: string) {
    const lines = (locale: string) => ["channel:", "  type: telegram", "  bot_token_env: TELEGRAM_BOT_TOKEN", "  group_id: '123'", "defaults:", `  locale: ${locale}`, "instances: {}", ""];
    const { fm, configPath } = fleetWith(dir, lines("en"));
    (fm as unknown as { finishStartup(): void }).finishStartup();
    const sendText = vi.fn(async () => ({ chatId: "123", messageId: "m1", threadId: undefined }));
    (fm as unknown as { adapter: unknown }).adapter = { id: "telegram", sendText };
    const fullRestart = vi.spyOn(fm, "requestFullRestart").mockResolvedValue(true);
    writeFileSync(configPath, lines("zh-TW").join("\n"));
    expect(fm.settingsRestartPending()).toEqual({ keys: ["defaults.locale"], job_id: null });
    return { fm, configPath, sendText, fullRestart };
  }
  it("a job is made to carry it, then the same path as a Save's restart: announced in General, launched, the row consumed", async () => {
    const dir = tempDir();
    const { fm, sendText, fullRestart } = handEdited(dir);
    const result = await fm.requestSettingsSelfRestart(null, "key-s92-handedit-1");
    expect(result).toMatchObject({ ok: true });
    const job = fm.applyJobs.get((result as { jobId: string }).jobId)!;
    expect([job.restart_key, job.targets.find(r => r.target === APPLY_FLEET_TARGET)!.status]).toEqual(["key-s92-handedit-1", "running"]);
    expect([sendText.mock.calls.length, fullRestart.mock.calls.length, recordedAttempts(dir).length]).toEqual([1, 1, 1]);
  });
  it("asked again (a retried key): the same answer; a new key while it runs: refused, and no second job", async () => {
    const dir = tempDir();
    const { fm, fullRestart } = handEdited(dir);
    const first = await fm.requestSettingsSelfRestart(null, "key-s92-handedit-2") as { jobId: string };
    expect(await fm.requestSettingsSelfRestart(null, "key-s92-handedit-2")).toMatchObject({ ok: true, jobId: first.jobId, reused: true });
    const jobs = fm.applyJobs.all().length;
    expect(await fm.requestSettingsSelfRestart(null, "key-s92-handedit-3")).toMatchObject({ ok: false, status: 409, error: "a restart is already running" });
    expect([fm.applyJobs.all().length, fullRestart.mock.calls.length]).toEqual([jobs, 1]);
  });
  it("nothing pending (or the change reverted): refused, and no job is made", async () => {
    const dir = tempDir();
    const { fm, configPath } = handEdited(dir);
    writeFileSync(configPath, ["channel:", "  type: telegram", "  bot_token_env: TELEGRAM_BOT_TOKEN", "  group_id: '123'", "defaults:", "  locale: en", "instances: {}", ""].join("\n"));
    expect(await fm.requestSettingsSelfRestart(null, "key-s92-nothing")).toMatchObject({ ok: false, status: 409 });
    expect(fm.applyJobs.all()).toHaveLength(0);
  });
  it("a Save's job that carries it is used — none is made", async () => {
    const dir = tempDir();
    const { fm, job, fullRestart } = await fleetWithPendingRestart(dir);
    const before = fm.applyJobs.all().length;
    expect(await fm.requestSettingsSelfRestart(null, "key-s92-savejob")).toMatchObject({ ok: true, jobId: job.id });
    expect([fm.applyJobs.all().length, fullRestart.mock.calls.length]).toEqual([before, 1]);
  });
});

describe("S-92: a web-only fleet restarts from Settings, its trace the dashboard's fleet Notice (leader's ruling)", () => {
  function webOnly(dir: string) {
    const { fm, configPath } = fleetWith(dir, ["defaults:", "  locale: en", "instances: {}", ""]);
    (fm as unknown as { finishStartup(): void }).finishStartup();
    writeFileSync(configPath, ["defaults:", "  locale: zh-TW", "instances: {}", ""].join("\n"));
    const any = fm as any;
    const notices: string[] = [];
    const record = vi.spyOn(any, "recordWebNoticeDurable").mockImplementation((_kind: unknown, text: unknown) => { notices.push(String(text)); return true; });
    vi.spyOn(any, "recordWebNotice").mockImplementation((_kind: unknown, text: unknown) => { notices.push(String(text)); return true; });
    const webRestart = vi.spyOn(any, "requestWebFullRestart").mockResolvedValue(true);
    const chatRestart = vi.spyOn(fm, "requestFullRestart");
    return { fm, any, notices, record, webRestart, chatRestart };
  }
  it("announced as a fleet Notice and logged, the attempt recorded first, launched with the web's own target — no chat needed", async () => {
    const dir = tempDir();
    const { fm, record, notices, webRestart, chatRestart } = webOnly(dir);
    let attemptsAtLaunch = -1;
    webRestart.mockImplementation(async () => { attemptsAtLaunch = recordedAttempts(dir).length; return true; });
    const result = await fm.requestSettingsSelfRestart(null, "key-s92-webonly-1");
    expect(result).toMatchObject({ ok: true });
    expect(notices).toEqual(["🔄🔄 AgEnD is restarting — requested from the Settings page."]);
    expect(record.mock.calls[0]).toEqual(["fleet", notices[0], undefined, "info"]);   // S-1502: asked for, so no red icon
    expect([attemptsAtLaunch, webRestart.mock.calls.length, chatRestart.mock.calls.length]).toEqual([1, 1, 0]);
  });
  it("the notice cannot be recorded: refused in plain words (no command), nothing launched, the attempt still spent", async () => {
    const dir = tempDir();
    const { fm, record, webRestart } = webOnly(dir);
    record.mockReturnValue(false);
    const result = await fm.requestSettingsSelfRestart(null, "key-s92-webonly-2") as { ok: false; status: number; error: string };
    expect([result.ok, result.status, result.error]).toEqual([false, 503, "couldn't record the restart; try again"]);
    expect(result.error).not.toMatch(/agend|`/);
    expect([webRestart.mock.calls.length, recordedAttempts(dir).length]).toEqual([0, 1]);
  });
  it("every other guard holds: the rate limit", async () => {
    const dir = tempDir();
    const { fm, webRestart } = webOnly(dir);
    recordSelfRestartAttempt(dir);
    expect(await fm.requestSettingsSelfRestart(null, "key-s92-webonly-3")).toMatchObject({ ok: false, status: 429 });
    expect(webRestart).not.toHaveBeenCalled();
  });
  it("the web's tracked reload: a marker naming the web, and a refusal said as a fleet Notice (never a chat edit)", async () => {
    const dir = tempDir();
    const { fm, any, notices, webRestart } = webOnly(dir);
    webRestart.mockRestore();
    vi.spyOn(any, "waitForFullRestartIdleGrace").mockResolvedValue(undefined);
    any.fullRestartLauncher = vi.fn(async () => { throw new Error("spawn failed"); });
    expect(await any.requestWebFullRestart()).toBe(false);
    expect(notices.at(-1)).toBe("❌ Full process reload could not start; the current fleet is still running. Check the fleet log and retry.");
    expect(existsSync(join(dir, "update-in-progress.json")) && JSON.parse(readFileSync(join(dir, "update-in-progress.json"), "utf8")).progress?.target?.adapterId === "web-settings", "the marker it owned is cleared").toBe(false);
    // …and launched: the helper runs with a marker that names the web.
    let marker: any = null;
    any.fullRestartLauncher = vi.fn(async () => { marker = JSON.parse(readFileSync(join(dir, "update-in-progress.json"), "utf8")); return { completion: new Promise(() => {}) }; });
    expect(await any.requestWebFullRestart()).toBe(true);
    expect([marker?.progress?.operation, marker?.progress?.target?.adapterId]).toEqual(["full-restart", "web-settings"]);
  });
});

describe("S-92: the fleet that comes up from a web-only Settings restart says it is back, as a fleet Notice", () => {
  it("only for a full restart whose marker names the web — never a chat restart, an update, or a plain boot", async () => {
    const dir = tempDir();
    const { fm } = fleetWith(dir, ["defaults:", "  locale: en", "instances: {}", ""]);
    const any = fm as any, notices: string[] = [];
    const record = vi.spyOn(any, "recordWebNotice").mockImplementation((_k: unknown, text: unknown) => { notices.push(String(text)); return true; });
    const at = (operation: string, adapterId: string, surface?: "web") => ({ progress: { operation, stage: "starting", target: { ...(surface ? { surface } : {}), adapterId, chatId: "c", messageId: "m" } } });
    expect(await any.announceWebRestartDone(at("full-restart", "web-settings", "web"))).toBe(true);
    expect(notices).toEqual([expect.stringMatching(/^✅ AgEnD is back — the restart requested from the Settings page is done \(version .+\)\.$/)]);
    expect(record.mock.calls[0]).toEqual(["fleet", notices[0], undefined, undefined, "info"]);   // S-1502
    // #3373 review P3: a chat connection may itself be called "web-settings": known by the surface, never the id.
    for (const other of [at("full-restart", "telegram"), at("full-restart", "web-settings"), at("update", "web-settings", "web"), null]) expect(await any.announceWebRestartDone(other)).toBe(false);
    expect(notices).toHaveLength(1);
  });
});

describe("#3373 review: the web restart's trace is on disk, its job settles, a late helper failure is said", () => {
  function webOnlyReal(dir: string) {
    const { fm, configPath } = fleetWith(dir, ["defaults:", "  locale: en", "instances: {}", ""]);
    (fm as unknown as { finishStartup(): void }).finishStartup();
    writeFileSync(configPath, ["defaults:", "  locale: zh-TW", "instances: {}", ""].join("\n"));
    const any = fm as any;
    vi.spyOn(any, "waitForFullRestartIdleGrace").mockResolvedValue(undefined);
    return { fm, any, configPath };
  }
  const texts = (any: any) => (any.webNoticeStore()?.view().items ?? []).map((n: any) => n.text);
  it("P2: the real notice store cannot write: refused (503, plain words), nothing launched, and no notice kept", async () => {
    const dir = tempDir();
    const { fm, any } = webOnlyReal(dir);
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(dir, "web-notices.json"));                         // a directory where the file goes: every write fails
    any.fullRestartLauncher = vi.fn(async () => ({ completion: new Promise(() => {}) }));
    const result = await fm.requestSettingsSelfRestart(null, "key-3373-p2-disk") as { ok: boolean; status: number; error: string };
    expect([result.ok, result.status, result.error]).toEqual([false, 503, "couldn't record the restart; try again"]);
    expect(any.fullRestartLauncher).not.toHaveBeenCalled();
    expect(texts(any)).not.toContain("🔄🔄 AgEnD is restarting — requested from the Settings page.");
  });
  it("P2: a consumed restart job runs until the next process settles it — then a second restart (no Settings job) is offered again", async () => {
    const dir = tempDir();
    const { fm, any, configPath } = webOnlyReal(dir);
    any.fullRestartLauncher = vi.fn(async () => ({ completion: new Promise(() => {}) }));
    const first = await fm.requestSettingsSelfRestart(null, "key-3373-p2-first") as { ok: true; jobId: string };
    expect(first.ok).toBe(true);
    expect(fm.applyJobs.get(first.jobId)!.status, "its job runs while its restart does").toBe("running");
    expect(await fm.requestSettingsSelfRestart(null, "key-3373-p2-while")).toMatchObject({ ok: false, status: 409, error: "a restart is already running" });
    // The next process: the store read again, the job (another pid's) settled by the restart, the config adopted.
    fm.applyJobs.update(first.jobId, (job: ApplyJob) => { job.pid = process.pid + 1; });
    const reread = new ApplyJobStore(dir);
    reread.settleAfterRestart();
    expect(reread.get(first.jobId)).toMatchObject({ status: "done" });
    any.applyJobStoreCache = reread;
    any.loadConfig(configPath); (fm as unknown as { finishStartup(): void }).finishStartup();
    writeFileSync(configPath, ["defaults:", "  locale: en", "instances: {}", ""].join("\n"));
    writeFileSync(join(dir, "self-restart.json"), JSON.stringify({ attempts: [] }));   // the rate limit's window long past
    rmSync(join(dir, "update-in-progress.json"), { force: true });
    const second = await fm.requestSettingsSelfRestart(null, "key-3373-p2-second");
    expect(second).toMatchObject({ ok: true });
    expect((second as { jobId: string }).jobId).not.toBe(first.jobId);
  });
  it.each([["exits non-zero before the hand-off", { code: 1, signal: null }, true], ["hands off (code 0)", { code: 0, signal: null }, false]])(
    "P2: a helper that %s — a failure is said as a fleet Notice and its job settles failed; a hand-off says nothing", async (_n, result, failed) => {
      const dir = tempDir();
      const { fm, any } = webOnlyReal(dir);
      let finish!: (r: unknown) => void;
      any.fullRestartLauncher = vi.fn(async () => ({ completion: new Promise((r) => { finish = r; }) }));
      const accepted = await fm.requestSettingsSelfRestart(null, "key-3373-p2-late") as { ok: true; jobId: string };
      expect(accepted.ok).toBe(true);
      finish(result); await new Promise((r) => setTimeout(r, 20));
      const failText = "❌ Full process reload could not start; the current fleet is still running. Check the fleet log and retry.";
      expect(texts(any).includes(failText)).toBe(failed);
      expect(fm.applyJobs.get(accepted.jobId)!.status).toBe(failed ? "failed" : "running");
    });
});

describe("#3373 review P3: a restart's time counts from when it was asked, not from the Save it uses", () => {
  it("a Save from twenty minutes ago, restarted now: not 'still restarting', and its time is the restart's", async () => {
    const dir = tempDir();
    const { fm, job } = await fleetWithPendingRestart(dir);
    fm.applyJobs.update(job.id, (j: ApplyJob) => { j.startedAt -= 20 * 60_000; if (j.finishedAt) j.finishedAt -= 20 * 60_000; });
    expect((await fm.requestSettingsSelfRestart(job.id, "key-3373-p3-age")).ok).toBe(true);
    const view = viewOf(fm.applyJobs.get(job.id)!);
    expect([view.status, view.overdue, view.message, view.elapsed_ms < 60_000]).toEqual(["running", false, "", true]);
    // …and past the restart's own deadline it says so, counted from the restart.
    const late = viewOf(fm.applyJobs.get(job.id)!, fm.applyJobs.get(job.id)!.restartStartedAt! + 301_000);
    expect([late.overdue, late.message]).toEqual([true, "Still restarting (301s)"]);
  });
});

describe("S-92: POST /api/settings/restart-fleet with pending: true", () => {
  it("the literal true asks for the pending changes' restart (job null); anything else still needs a job id", async () => {
    const dir = tempDir();
    const called = vi.fn(async (jobId: string | null) => ({ ok: true as const, jobId: jobId ?? "made" }));
    const ctx = apiContext(dir, called as never);
    const ok = await request("/api/settings/restart-fleet", ctx, "POST", { headers: { "idempotency-key": "key-s92-route-1" }, body: { pending: true, confirm: "restart-agend" } });
    expect([ok.status, called.mock.calls[0]?.[0]]).toEqual([202, null]);
    const truthy = await request("/api/settings/restart-fleet", ctx, "POST", { headers: { "idempotency-key": "key-s92-route-2" }, body: { pending: "true", confirm: "restart-agend" } });
    const noConfirm = await request("/api/settings/restart-fleet", ctx, "POST", { headers: { "idempotency-key": "key-s92-route-3" }, body: { pending: true } });
    expect([truthy.status, noConfirm.status, called.mock.calls.length]).toEqual([400, 400, 1]);
  });
});
