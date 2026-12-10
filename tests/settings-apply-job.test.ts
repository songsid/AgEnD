import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APPLY_FLEET_TARGET,
  APPLY_JOB_DEADLINE_MS,
  APPLY_JOB_RETENTION_MS,
  ApplyJobStore,
  viewOf,
} from "../src/apply-job.js";
import { FleetManager } from "../src/fleet-manager.js";
import type { ApplyJob } from "../src/apply-job.js";
import { handleSettingsRequest, type SettingsApiContext } from "../src/settings-api.js";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { removeScratchDirSync } from "./helpers/fleet-scratch-dir.js";

const dirs: string[] = [];
const fleets: FleetManager[] = [];
const DEAD_PID = 999_999;

/** Re-stamp a job as the work of a process that is no longer here, which is
 * what "left behind by the previous fleet" means on disk. */
function asPreviousProcess(store: ApplyJobStore, id: string): void {
  store.update(id, job => { job.pid = DEAD_PID; });
}

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "agend-apply-job-"));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const fm of fleets.splice(0)) {
    await (fm as unknown as { parkedNoticesStore: { dispose(): Promise<void> } | null }).parkedNoticesStore?.dispose();
  }
  for (const dir of dirs.splice(0)) removeScratchDirSync(dir);   // M-4102: finishStartup leaves a write in flight
  vi.restoreAllMocks();
});

// ── The store ───────────────────────────────────────────────────────────────

describe("apply job store", () => {
  it("survives the process that created it", () => {
    const dir = tempDir();
    const first = new ApplyJobStore(dir);
    const job = first.create("key-abcdefgh", [{ target: "one", kind: "restart" }]);
    first.setTargetStatus(job.id, "one", "running");

    // A separate store on the same data dir is what the replacement process is.
    const replacement = new ApplyJobStore(dir);

    expect(replacement.get(job.id)).toMatchObject({
      id: job.id,
      key: "key-abcdefgh",
      status: "running",
      targets: [{ target: "one", kind: "restart", status: "running" }],
    });
    expect(existsSync(join(dir, "settings-apply-jobs.json"))).toBe(true);
  });

  it("is findable by key from another process before any work has happened", () => {
    const dir = tempDir();
    const creating = new ApplyJobStore(dir);
    const job = creating.create("key-before-any-work", [{ target: "one", kind: "restart" }]);

    // The process dies here — between minting the job and the first transition.
    // The retry lands on the replacement, which must recognise the key.
    const replacement = new ApplyJobStore(dir);

    expect(replacement.findByKey("key-before-any-work")?.id).toBe(job.id);
  });

  it("settles a job the restart finished, and says the restart finished it", () => {
    const dir = tempDir();
    const before = new ApplyJobStore(dir);
    const job = before.create("key-restarted", [
      { target: "one", kind: "restart" },
      { target: "two", kind: "hot" },
    ]);
    before.setTargetStatus(job.id, "one", "running");
    asPreviousProcess(before, job.id);

    const after = new ApplyJobStore(dir);
    const settled = after.settleAfterRestart();

    expect(settled.map(item => item.id)).toEqual([job.id]);
    const reread = after.get(job.id)!;
    expect(reread.status).toBe("done");
    expect(reread.finishedAt).toBeGreaterThan(0);
    for (const row of reread.targets) {
      expect(row.status).toBe("done");
      expect(row.settled_by).toBe("fleet-restart");
    }
    // Persisted, so a second new process agrees.
    expect(new ApplyJobStore(dir).get(job.id)!.status).toBe("done");
  });

  it("leaves this process's own in-flight job alone", () => {
    // The health server answers a little before startup finishes, so an apply
    // can already be running here when the settle pass runs. Declaring it
    // finished by a restart would report someone else's outcome.
    const dir = tempDir();
    const store = new ApplyJobStore(dir);
    const mine = store.create("key-started-here", [{ target: "one", kind: "restart" }]);
    store.setTargetStatus(mine.id, "one", "running");

    expect(store.settleAfterRestart()).toEqual([]);
    expect(store.get(mine.id)!.status).toBe("running");
    expect(store.get(mine.id)!.targets[0]!.settled_by).toBeUndefined();
  });

  it("leaves a job that already finished alone", () => {
    const dir = tempDir();
    const store = new ApplyJobStore(dir);
    const job = store.create("key-finished", [{ target: "one", kind: "hot" }]);
    store.finish(job.id);
    asPreviousProcess(store, job.id);

    expect(new ApplyJobStore(dir).settleAfterRestart()).toEqual([]);
    expect(store.get(job.id)!.targets[0]!.settled_by).toBe("no-change");
  });

  it("returns the same job for a repeated key and a new one for a fresh key", () => {
    const store = new ApplyJobStore(tempDir());
    const first = store.create("key-repeated", []);

    expect(store.findByKey("key-repeated")!.id).toBe(first.id);
    expect(store.findByKey("key-other")).toBeNull();
  });

  it("stops honouring a key once it has aged out", () => {
    let now = 1_000_000;
    const store = new ApplyJobStore(tempDir(), () => now);
    store.create("key-aging", []);

    now += APPLY_JOB_RETENTION_MS + 1;

    expect(store.findByKey("key-aging")).toBeNull();
  });

  it("ignores an unreadable jobs file instead of blocking the apply", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "settings-apply-jobs.json"), "{ not json");

    const store = new ApplyJobStore(dir);

    expect(store.all()).toEqual([]);
    expect(() => store.create("key-recovered", [])).not.toThrow();
  });

  it("says so when the job cannot be written down", () => {
    const dir = tempDir();
    // A file where the data dir should be: every write under it fails ENOTDIR,
    // which is what a full or read-only data dir looks like from here.
    const notADir = join(dir, "blocked");
    writeFileSync(notADir, "");
    const warn = vi.fn();
    const store = new ApplyJobStore(notADir, Date.now, { warn });

    store.create("key-unwritable", []);

    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.anything() }),
      expect.stringContaining("could not be persisted"),
    );
  });

  it("marks a job failed when any target failed", () => {
    const store = new ApplyJobStore(tempDir());
    const job = store.create("key-partial", [
      { target: "one", kind: "restart" },
      { target: "two", kind: "hot" },
    ]);
    store.setTargetStatus(job.id, "one", "failed", "boom");

    store.finish(job.id);

    expect(store.get(job.id)!.status).toBe("failed");
    expect(store.get(job.id)!.targets[1]!.status).toBe("done");
  });
});

describe("apply job deadline", () => {
  it("says how long it has been instead of spinning silently", () => {
    const store = new ApplyJobStore(tempDir());
    const job = store.create("key-slow", [{ target: "one", kind: "restart" }]);

    const inTime = viewOf(job, job.startedAt + 5_000);
    expect(inTime.overdue).toBe(false);
    expect(inTime.message).toBe("");

    const late = viewOf(job, job.startedAt + APPLY_JOB_DEADLINE_MS + 7_000);
    expect(late.overdue).toBe(true);
    expect(late.message).toBe("Still restarting (127s)");
  });

  it("never calls a finished job overdue, however long the page was closed", () => {
    const store = new ApplyJobStore(tempDir());
    const job = store.create("key-done", []);
    store.finish(job.id);

    const view = viewOf(store.get(job.id)!, Date.now() + 10 * APPLY_JOB_DEADLINE_MS);

    expect(view.overdue).toBe(false);
    expect(view.elapsed_ms).toBeLessThan(APPLY_JOB_DEADLINE_MS);
  });
});

// ── The HTTP surface ────────────────────────────────────────────────────────

function request(
  path: string,
  ctx: SettingsApiContext,
  method = "GET",
  opts: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter() as EventEmitter & {
      method: string; headers: Record<string, string>; destroy(): void;
    };
    req.method = method;
    req.headers = opts.headers ?? {};
    req.destroy = () => undefined;
    let status = 0;
    const res = {
      writeHead(code: number) { status = code; },
      end(payload: string) { resolve({ status, body: JSON.parse(payload) as Record<string, unknown> }); },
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

function apiContext(dir: string) {
  const store = new ApplyJobStore(dir);
  const started: string[] = [];
  const ctx = {
    fleetConfig: { defaults: {}, instances: {} },
    configPath: join(dir, "fleet.yaml"),
    dataDir: dir,
    logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
    getRawFleetConfig: () => ({}),
    saveFleetConfig: vi.fn(),
    lifecycle: { isPaused: () => false, pause: vi.fn(), wake: vi.fn() },
    applyJobs: store,
    startSettingsApply: (key: string) => {
      started.push(key);
      const existing = store.findByKey(key);
      if (existing) return { job: existing, reused: true };
      return { job: store.create(key, [{ target: "one", kind: "hot" }]), reused: false };
    },
  } as unknown as SettingsApiContext;
  return { ctx, store, started };
}

describe("POST /api/settings/apply", () => {
  it("validates and carries the explicit shared-default choice, defaulting to no restart", async () => {
    const { ctx } = apiContext(tempDir());
    const start = vi.spyOn(ctx, "startSettingsApply");
    expect((await request("/api/settings/apply", ctx, "POST", {
      body: { idempotency_key: "choice-default-key" },
    })).status).toBe(202);
    expect(start).toHaveBeenLastCalledWith("choice-default-key", "next-start", [], undefined);
    expect((await request("/api/settings/apply", ctx, "POST", {
      body: { idempotency_key: "choice-restart-key", shared_defaults: "restart", shared_defaults_targets: ["one"], shared_defaults_consent: "00000000-0000-4000-8000-000000000001" },
    })).status).toBe(202);
    expect(start).toHaveBeenLastCalledWith("choice-restart-key", "restart", ["one"], "00000000-0000-4000-8000-000000000001");
    expect((await request("/api/settings/apply", ctx, "POST", {
      body: { idempotency_key: "choice-invalid-key", shared_defaults: "anything" },
    })).status).toBe(400);
    expect((await request("/api/settings/apply", ctx, "POST", {
      body: { idempotency_key: "choice-missing-targets", shared_defaults: "restart" },
    })).status).toBe(400);
    expect((await request("/api/settings/apply", ctx, "POST", {
      body: { idempotency_key: "choice-no-write-receipt", shared_defaults: "restart", shared_defaults_targets: ["one"] },
    })).status).toBe(400);
    expect(start).toHaveBeenCalledTimes(2);
  });
  it("clears a previous backend's model on a backend-only default edit", async () => {
    const { ctx } = apiContext(tempDir());
    ctx.fleetConfig!.defaults = { backend: "claude-code", model: "haiku" };
    const res = await request("/api/settings/fleet/defaults", ctx, "PUT", { body: { backend: "codex" } });
    expect(res.status).toBe(200);
    expect(ctx.fleetConfig!.defaults).toEqual({ backend: "codex" });
  });

  it("answers with a job", async () => {
    const { ctx } = apiContext(tempDir());

    const res = await request("/api/settings/apply", ctx, "POST", {
      headers: { "idempotency-key": "key-first-apply" },
    });

    expect(res.status).toBe(202);
    expect(res.body).toMatchObject({ status: "running", key: "key-first-apply" });
    expect(res.body.id).toBeTruthy();
    expect(res.body).toHaveProperty("targets");
  });

  it("returns the original job when the client retries the same key", async () => {
    const dir = tempDir();
    const { ctx, store } = apiContext(dir);

    const first = await request("/api/settings/apply", ctx, "POST", {
      headers: { "idempotency-key": "key-retried-once" },
    });
    const retry = await request("/api/settings/apply", ctx, "POST", {
      headers: { "idempotency-key": "key-retried-once" },
    });

    expect(retry.body.id).toBe(first.body.id);
    expect(retry.status).toBe(200);
    // The point of the key: no second apply was minted behind the retry.
    expect(store.all()).toHaveLength(1);
  });

  it("accepts the key in the body for clients that cannot set headers", async () => {
    const { ctx, store } = apiContext(tempDir());

    const res = await request("/api/settings/apply", ctx, "POST", {
      body: { idempotency_key: "key-from-body" },
    });

    expect(res.status).toBe(202);
    expect(store.all()).toHaveLength(1);
  });

  it("answers 409 with the running job when a reconcile already owns the slot", async () => {
    const dir = tempDir();
    const store = new ApplyJobStore(dir);
    const running = store.create("key-already-running", [{ target: "one", kind: "restart" }]);
    const ctx = {
      fleetConfig: { defaults: {}, instances: {} },
      configPath: join(dir, "fleet.yaml"),
      dataDir: dir,
      logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
      getRawFleetConfig: () => ({}),
      saveFleetConfig: vi.fn(),
      lifecycle: { isPaused: () => false, pause: vi.fn(), wake: vi.fn() },
      applyJobs: store,
      startSettingsApply: () => ({ busy: running }),
    } as unknown as SettingsApiContext;

    const res = await request("/api/settings/apply", ctx, "POST", {
      headers: { "idempotency-key": "key-second-attempt" },
    });

    expect(res.status).toBe(409);
    expect(res.body.running_job_id).toBe(running.id);
  });

  it("refuses to mint a job without a usable key", async () => {
    const { ctx, store } = apiContext(tempDir());

    const missing = await request("/api/settings/apply", ctx, "POST", {});
    const tooShort = await request("/api/settings/apply", ctx, "POST", {
      headers: { "idempotency-key": "short" },
    });

    expect(missing.status).toBe(400);
    expect(tooShort.status).toBe(400);
    expect(store.all()).toEqual([]);
  });
});

describe("GET /api/settings/apply/:jobId", () => {
  it("is the authority, including for a job this process did not start", async () => {
    const dir = tempDir();
    const previousProcess = new ApplyJobStore(dir);
    const job = previousProcess.create("key-earlier-process", [{ target: "one", kind: "restart" }]);
    previousProcess.setTargetStatus(job.id, "one", "running");
    asPreviousProcess(previousProcess, job.id);
    // The replacement process: a fresh store over the same data dir.
    const { ctx } = apiContext(dir);
    (ctx.applyJobs as ApplyJobStore).settleAfterRestart();

    const res = await request(`/api/settings/apply/${job.id}`, ctx);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: job.id, status: "done" });
    expect((res.body.targets as Array<Record<string, unknown>>)[0]).toMatchObject({
      status: "done", settled_by: "fleet-restart",
    });
  });

  it("404s an id it has never seen", async () => {
    const { ctx } = apiContext(tempDir());

    const res = await request("/api/settings/apply/00000000-0000-0000-0000-000000000000", ctx);

    expect(res.status).toBe(404);
  });
});

describe("the settings page tells the truth about a restart it cannot perform", () => {
  // The Settings panel in the app shell renders the Apply's card from the app store (settings-apply.js publishes it).
  let p: AppPage;
  let runner: any, store: any, settings: any, tr: (k: string, ...a: unknown[]) => string;
  const tn = (k: string, ...a: unknown[]) => tr(`settings.${k}`, ...a);
  let answer: { ok: boolean; status: number; body: unknown } = { ok: true, status: 200, body: {} };
  const JOB_ID = "22222222-2222-4222-8222-222222222222";
  const job = (rows: Array<Record<string, unknown>>, status = "done") => ({
    id: JOB_ID, key: "k", status, startedAt: 1, deadlineMs: 120000, pid: 1, elapsed_ms: 1000, overdue: false, message: "",
    targets: rows,
  });

  beforeAll(async () => {
    p = page({ url: "http://127.0.0.1:19280/settings" });
    (globalThis as any).fetch = async (path: string, init: { method?: string } = {}) => {
      if (init.method === "POST" && path === "/api/settings/apply") return { ok: answer.ok, status: answer.status, json: async () => answer.body };
      if (path === `/api/settings/apply/${JOB_ID}`) return { ok: true, status: 200, json: async () => answer.body };
      return { ok: false, status: 404, json: async () => null };
    };
    ({ t: tr } = await import("/assets/app-i18n.js"));
    store = await import("/assets/app-store.js");
    runner = await import("/ui/js/settings-apply.js");
    settings = await import("/ui/js/panel-settings.js");
  });
  afterAll(() => { p.restore(); delete (globalThis as any).fetch; });
  beforeEach(async () => { runner.resetOperation(); await p.unmount(); });
  afterEach(async () => { runner.resetOperation(); await p.unmount(); });

  async function applyAndMount(body: { status: number; body: unknown; ok?: boolean }) {
    answer = { ok: body.ok ?? body.status < 400, status: body.status, body: body.body };
    await p.mount(h(settings.SettingsPanel, { route: { panel: "settings", section: "general" }, navKey: "settings:general|1|en" }));
    runner.startOperation([]);
    await vi.waitFor(() => expect(runner.operationActive()).toBe(false));
    await settle();
    return p.root.querySelector(".s-op") as any;
  }

  it("renders restart-required as its own terminal state, not as success", async () => {
    const card = await applyAndMount({
      status: 202, body: job([{ target: "fleet", kind: "restart", status: "restart-required" }]),
    });

    const row = card.querySelector(".s-step.restart-required") as any;
    expect(row).not.toBeNull();
    expect(row.querySelector(".note").textContent).toBe(tn("applyRestartNeeded"));
    expect(row.className).not.toContain("done");
    expect(card.querySelector("p.note").textContent).toBe(tn("applyRestartHint"));
    expect(card.querySelector("strong").textContent).toBe(tn("applyRestartNeeded"));
    // The panel must not fade away while a restart is still owed: the card is still there, and nothing dismissed it.
    await new Promise(r => setTimeout(r, 50));
    expect(store.appStore.get().settingsOp).not.toBeNull();
    expect(p.root.querySelector(".s-op")).not.toBeNull();
  });

  it("renders pending shared adoption without offering an AgEnD restart", async () => {
    const card = await applyAndMount({ status: 202,
      body: job([{ target: "one", kind: "restart", status: "next-start" }]),
    });
    expect(card.querySelector(".s-step.next-start .note").textContent).toBe(tn("defaultIdentityPending"));
    expect(card.querySelector(".save-row button")).toBeNull();
  });

  it("names the rows the reconcile found nothing to do", async () => {
    const card = await applyAndMount({
      status: 202, body: job([{ target: "one", kind: "hot", status: "done", settled_by: "no-change" }]),
    });

    expect(card.querySelector(".s-step .note").textContent).toBe(tn("applyNoChange"));
  });

  it("tells the user to retry when the fleet is already reloading", async () => {
    const card = await applyAndMount({ status: 409, body: { error: "busy" } });

    expect(card.querySelector("p.note").textContent).toBe(tn("applyBusy"));
    expect(card.querySelector("strong").textContent).toBe(tn("applyPartial"));
  });
});

// ── Real wiring: the rows are the reconcile's own work ──────────────────────

function fleetWithInstance(dir: string, body: string[]): { fm: FleetManager; configPath: string } {
  const configPath = join(dir, "fleet.yaml");
  writeFileSync(configPath, body.join("\n"));
  const fm = new FleetManager(dir);
  fleets.push(fm);
  fm.loadConfig(configPath);
  (fm as unknown as { startupComplete: boolean }).startupComplete = true;
  return { fm, configPath };
}

describe("a Settings apply drives the real reconcile", () => {
  it("reports a hot change as hot and finishes the job", async () => {
    const dir = tempDir();
    const { fm, configPath } = fleetWithInstance(dir, [
      "instances:", "  one:", "    working_directory: /tmp/one", "",
    ]);
    const runtimeConfig = structuredClone(fm.fleetConfig!.instances.one!);
    fm.lifecycle.daemons.set("one", {
      getConfigSnapshot: () => runtimeConfig,
      applyConfigUpdate: vi.fn(),
    } as never);
    const stop = vi.spyOn(fm, "stopInstance").mockResolvedValue({ backgroundWorkEnded: false });
    // Settings persists before it applies; the plan reads what will be loaded.
    writeFileSync(configPath, [
      "instances:", "  one:", "    working_directory: /tmp/one", "    tool_progress: verbose", "",
    ].join("\n"));
    fm.fleetConfig!.instances.one!.tool_progress = "verbose";

    expect(fm.planConfigApply()).toEqual([{ target: "one", kind: "hot" }]);
    const { job } = fm.startSettingsApply("key-hot-change") as { job: ApplyJob };

    expect(job.targets).toEqual([{ target: "one", kind: "hot", status: "pending" }]);
    await vi.waitFor(() => expect(fm.applyJobs.get(job.id)!.status).toBe("done"));
    expect(fm.applyJobs.get(job.id)!.targets[0]).toMatchObject({ target: "one", kind: "hot", status: "done" });
    expect(stop).not.toHaveBeenCalled();
  });

  it("reports a cold change as a restart and stops the instance", async () => {
    const dir = tempDir();
    const { fm, configPath } = fleetWithInstance(dir, [
      "instances:", "  one:", "    working_directory: /tmp/one", "",
    ]);
    const runtimeConfig = structuredClone(fm.fleetConfig!.instances.one!);
    fm.lifecycle.daemons.set("one", { getConfigSnapshot: () => runtimeConfig } as never);
    const stop = vi.spyOn(fm, "stopInstance").mockResolvedValue({ backgroundWorkEnded: false });
    vi.spyOn(fm as unknown as {
      startInstanceUnattended(...args: unknown[]): Promise<void>;
    }, "startInstanceUnattended").mockResolvedValue(undefined);
    const frames: unknown[][] = [];
    vi.spyOn(fm, "emitSseEvent").mockImplementation((event, data) => {
      if (event === "apply_progress") frames.push([event, structuredClone(data)]);
    });
    writeFileSync(configPath, [
      "instances:", "  one:", "    working_directory: /tmp/one", "    backend: codex", "",
    ].join("\n"));
    fm.fleetConfig!.instances.one!.backend = "codex";

    expect(fm.planConfigApply()).toEqual([{ target: "one", kind: "restart" }]);
    const { job } = fm.startSettingsApply("key-cold-change") as { job: ApplyJob };
    await vi.waitFor(() => expect(fm.applyJobs.get(job.id)!.status).toBe("done"));
    expect(stop).toHaveBeenCalledWith("one");
    expect(fm.applyJobs.get(job.id)!.targets[0]!.status).toBe("done");
    // The row has to have been reported in flight. Asserting only the terminal
    // state would pass even if the reconcile never said anything, because
    // finishing a job tidies leftover rows to done.
    const seen = frames.flatMap(([, data]) => (data as { targets: Array<{ target: string; status: string }> }).targets)
      .filter(row => row.target === "one")
      .map(row => row.status);
    expect(seen).toContain("running");
    expect(seen.indexOf("running")).toBeLessThan(seen.lastIndexOf("done"));
  });

  it("pushes apply_progress frames without making them the authority", async () => {
    const dir = tempDir();
    const { fm } = fleetWithInstance(dir, [
      "instances:", "  one:", "    working_directory: /tmp/one", "",
    ]);
    const runtimeConfig = structuredClone(fm.fleetConfig!.instances.one!);
    fm.lifecycle.daemons.set("one", {
      getConfigSnapshot: () => runtimeConfig,
      applyConfigUpdate: vi.fn(),
    } as never);
    const emit = vi.spyOn(fm, "emitSseEvent").mockImplementation(() => {});
    fm.fleetConfig!.instances.one!.tool_progress = "verbose";

    const { job } = fm.startSettingsApply("key-sse-frames") as { job: ApplyJob };
    await vi.waitFor(() => expect(fm.applyJobs.get(job.id)!.status).toBe("done"));

    const frames = emit.mock.calls.filter(([event]) => event === "apply_progress");
    expect(frames.length).toBeGreaterThan(1);
    // The frame is a view of the job, and carries no id of its own to resume from.
    expect(frames[0]![1]).toMatchObject({ id: job.id });
    expect(frames[0]![1]).not.toHaveProperty("event_id");
  });

  it("does not run a second reconcile for a retried key", async () => {
    const dir = tempDir();
    const { fm } = fleetWithInstance(dir, [
      "instances:", "  one:", "    working_directory: /tmp/one", "",
    ]);
    fm.lifecycle.daemons.set("one", {
      getConfigSnapshot: () => structuredClone(fm.fleetConfig!.instances.one!),
      applyConfigUpdate: vi.fn(),
    } as never);
    const reconcile = vi.spyOn(fm as unknown as {
      reconcileInstances(): Promise<void>;
    }, "reconcileInstances").mockResolvedValue(undefined);

    const { job: first } = fm.startSettingsApply("key-double-submit") as { job: ApplyJob };
    const retry = fm.startSettingsApply("key-double-submit") as { job: ApplyJob };

    expect(retry.job.id).toBe(first.id);
    await vi.waitFor(() => expect(fm.applyJobs.get(first.id)!.status).toBe("done"));
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(fm.applyJobs.all()).toHaveLength(1);
  });

  it("plans a fleet row when the fleet-level config moved under a running process", () => {
    const dir = tempDir();
    const { fm, configPath } = fleetWithInstance(dir, [
      "defaults:", "  locale: en", "instances: {}", "",
    ]);
    (fm as unknown as { finishStartup(): void }).finishStartup();

    expect(fm.planConfigApply()).toEqual([]);
    // locale is read once by setLocale() at startup — only a new process adopts it.
    writeFileSync(configPath, ["defaults:", "  locale: zh-TW", "instances: {}", ""].join("\n"));
    fm.fleetConfig!.defaults!.locale = "zh-TW";

    expect(fm.planConfigApply()).toEqual([{ target: APPLY_FLEET_TARGET, kind: "restart" }]);
  });

  it("refuses a second, different apply while one is still running", async () => {
    const dir = tempDir();
    const { fm } = fleetWithInstance(dir, [
      "instances:", "  one:", "    working_directory: /tmp/one", "",
    ]);
    fm.lifecycle.daemons.set("one", {
      getConfigSnapshot: () => structuredClone(fm.fleetConfig!.instances.one!),
      applyConfigUpdate: vi.fn(),
    } as never);
    let release!: () => void;
    const reconcile = vi.spyOn(fm as unknown as {
      reconcileInstances(): Promise<void>;
    }, "reconcileInstances").mockImplementation(() => new Promise(resolve => { release = () => resolve(); }));

    const first = fm.startSettingsApply("key-concurrent-one") as { job: ApplyJob };
    await Promise.resolve();
    const second = fm.startSettingsApply("key-concurrent-two") as { busy: ApplyJob | null };

    // Two reconciles would stop and start the same agent in parallel.
    expect("busy" in second).toBe(true);
    expect(second.busy?.id).toBe(first.job.id);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(fm.applyJobs.all()).toHaveLength(1);

    release();
    await vi.waitFor(() => expect(fm.applyJobs.get(first.job.id)!.status).toBe("done"));
  });

  it("reserves the slot before the work starts, so a request in the gap is refused", () => {
    const dir = tempDir();
    const { fm } = fleetWithInstance(dir, ["instances: {}", ""]);

    const first = fm.startSettingsApply("key-gap-first") as { job: ApplyJob };
    // Synchronously after the first call: the reconcile has not begun yet,
    // because it is deferred to a microtask.
    const second = fm.startSettingsApply("key-gap-second");

    expect("busy" in second).toBe(true);
    expect((second as { busy: ApplyJob | null }).busy?.id).toBe(first.job.id);
  });

  it("coalesces a SIGHUP arriving mid-apply instead of starting a second reconcile", async () => {
    const dir = tempDir();
    const { fm } = fleetWithInstance(dir, ["instances: {}", ""]);
    let running = 0;
    let peak = 0;
    let release!: () => void;
    vi.spyOn(fm as unknown as { reconcileInstances(): Promise<void> }, "reconcileInstances")
      .mockImplementation(() => {
        running++; peak = Math.max(peak, running);
        return new Promise(resolve => { release = () => { running--; resolve(); }; });
      });

    const { job } = fm.startSettingsApply("key-sighup-overlap") as { job: ApplyJob };
    await Promise.resolve();
    (fm as unknown as { handleSighup(): void }).handleSighup();
    (fm as unknown as { handleSighup(): void }).handleSighup();

    expect(peak).toBe(1);
    release();
    await vi.waitFor(() => expect(fm.applyJobs.get(job.id)!.status).toBe("done"));
    // The coalesced signal replays once the slot is free.
    await vi.waitFor(() => expect(peak).toBe(1));
  });

  it("reports a fleet-level change as restart-required, and keeps reporting it", async () => {
    const dir = tempDir();
    const { fm, configPath } = fleetWithInstance(dir, [
      "defaults:", "  locale: en", "instances: {}", "",
    ]);
    (fm as unknown as { finishStartup(): void }).finishStartup();
    writeFileSync(configPath, ["defaults:", "  locale: zh-TW", "instances: {}", ""].join("\n"));
    fm.fleetConfig!.defaults!.locale = "zh-TW";

    const { job } = fm.startSettingsApply("key-fleet-level-one") as { job: ApplyJob };
    await vi.waitFor(() => expect(fm.applyJobs.get(job.id)!.status).toBe("done"));

    const row = fm.applyJobs.get(job.id)!.targets.find(item => item.target === APPLY_FLEET_TARGET)!;
    // Not "done": this process is still running the old fleet-level config.
    expect(row.status).toBe("restart-required");

    // And the debt is not forgotten. A reconcile does not restart the process,
    // so the next apply must say the same thing.
    expect(fm.planConfigApply()).toEqual([{ target: APPLY_FLEET_TARGET, kind: "restart" }]);
    const { job: second } = fm.startSettingsApply("key-fleet-level-two") as { job: ApplyJob };
    await vi.waitFor(() => expect(fm.applyJobs.get(second.id)!.status).toBe("done"));
    expect(fm.applyJobs.get(second.id)!.targets.find(item => item.target === APPLY_FLEET_TARGET)!.status)
      .toBe("restart-required");
  });

  it("forecasts the agents a changed fleet default is about to restart", async () => {
    const dir = tempDir();
    const { fm, configPath } = fleetWithInstance(dir, [
      "defaults:", "  backend: claude-code",
      "instances:",
      "  one:", "    working_directory: /tmp/one",
      "  two:", "    working_directory: /tmp/two", "",
    ]);
    (fm as unknown as { finishStartup(): void }).finishStartup();
    for (const name of ["one", "two"]) {
      const runtime = structuredClone(fm.fleetConfig!.instances[name]!);
      fm.lifecycle.daemons.set(name, {
        getConfigSnapshot: () => runtime,
        applyConfigUpdate: vi.fn(),
      } as never);
    }
    const stop = vi.spyOn(fm, "stopInstance").mockResolvedValue({ backgroundWorkEnded: false });
    vi.spyOn(fm as unknown as {
      startInstanceUnattended(...args: unknown[]): Promise<void>;
    }, "startInstanceUnattended").mockResolvedValue(undefined);
    // What Settings does: write the file, and mutate the in-memory copy. Only
    // the file goes back through defaults expansion, so a forecast built from
    // memory would show the fleet row and none of the agents it takes down.
    writeFileSync(configPath, [
      "defaults:", "  backend: codex",
      "instances:",
      "  one:", "    working_directory: /tmp/one",
      "  two:", "    working_directory: /tmp/two", "",
    ].join("\n"));
    fm.fleetConfig!.defaults!.backend = "codex";

    // The agents absorb a changed backend default by restarting; the process
    // does not need to, so there is no fleet row.
    expect(fm.planConfigApply()).toEqual([
      { target: "one", kind: "restart" },
      { target: "two", kind: "restart" },
    ]);

    const { job } = fm.startSettingsApply("key-defaults-fanout") as { job: ApplyJob };
    await vi.waitFor(() => expect(fm.applyJobs.get(job.id)!.status).toBe("done"));
    expect(stop.mock.calls.map(call => call[0]).sort()).toEqual(["one", "two"]);
  });

  it("does not list unchanged instances after a web public-link save, including ones with no live daemon (M-3165)", async () => {
    // planConfigApply used to treat "no daemon" as restart, so a public-link-only
    // fleet.yaml edit listed every parked / other-team agent as "restart this agent".
    const dir = tempDir();
    const { fm, configPath } = fleetWithInstance(dir, [
      "instances:",
      "  live:", "    working_directory: /tmp/live",
      "  parked:", "    working_directory: /tmp/parked", "",
    ]);
    const liveRuntime = structuredClone(fm.fleetConfig!.instances.live!);
    fm.lifecycle.daemons.set("live", {
      getConfigSnapshot: () => liveRuntime,
      applyConfigUpdate: vi.fn(),
    } as never);
    const start = vi.spyOn(fm as unknown as {
      startInstanceUnattended(...args: unknown[]): Promise<boolean>;
    }, "startInstanceUnattended").mockResolvedValue(false);

    writeFileSync(configPath, [
      "web:",
      "  public_link:",
      "    hostname: hanagend.example.org",
      "    ttl_minutes: 60",
      "    tunnel_token_env: AGEND_CLOUDFLARE_TUNNEL_TOKEN",
      "    auto_open: true",
      "instances:",
      "  live:", "    working_directory: /tmp/live",
      "  parked:", "    working_directory: /tmp/parked", "",
    ].join("\n"));
    fm.fleetConfig!.web = {
      public_link: {
        hostname: "hanagend.example.org", ttl_minutes: 60,
        tunnel_token_env: "AGEND_CLOUDFLARE_TUNNEL_TOKEN", auto_open: true,
      },
    };

    expect(fm.planConfigApply()).toEqual([]);
    const { job } = fm.startSettingsApply("key-public-link-only") as { job: ApplyJob };
    await vi.waitFor(() => expect(fm.applyJobs.get(job.id)!.status).toBe("done"));
    expect(fm.applyJobs.get(job.id)!.targets.map(row => row.target)).toEqual([]);
    expect(start).not.toHaveBeenCalled();
  });

  it("still lists a genuine instance change when that agent has no live daemon (M-3165)", () => {
    const dir = tempDir();
    const { fm, configPath } = fleetWithInstance(dir, [
      "instances:",
      "  parked:", "    working_directory: /tmp/parked",
      "    backend: claude-code", "",
    ]);
    writeFileSync(configPath, [
      "instances:",
      "  parked:", "    working_directory: /tmp/parked",
      "    backend: codex", "",
    ].join("\n"));
    expect(fm.planConfigApply()).toEqual([{ target: "parked", kind: "restart" }]);
  });

  it("forecasts from the file even when the in-memory copy was not touched", async () => {
    // The other half of reading the config the reconcile will load: an edit
    // that reached disk but not memory (a hand edit, a failed in-memory patch)
    // must still be forecast, and a comparison against memory would miss it.
    const dir = tempDir();
    const { fm, configPath } = fleetWithInstance(dir, [
      "defaults:", "  locale: en", "instances: {}", "",
    ]);
    (fm as unknown as { finishStartup(): void }).finishStartup();

    writeFileSync(configPath, ["defaults:", "  locale: zh-TW", "instances: {}", ""].join("\n"));
    // Note: fm.fleetConfig is deliberately NOT updated here.

    expect(fm.planConfigApply()).toEqual([{ target: APPLY_FLEET_TARGET, kind: "restart" }]);
  });

  it("fails the job when the reconcile refuses the new configuration", async () => {
    // The reconcile keeps the running config and notifies; the apply used to
    // mark every row done and tell the user "changes applied".
    const dir = tempDir();
    const { fm, configPath } = fleetWithInstance(dir, [
      "instances:", "  one:", "    working_directory: /tmp/one", "",
    ]);
    fm.lifecycle.daemons.set("one", {
      getConfigSnapshot: () => structuredClone(fm.fleetConfig!.instances.one!),
      applyConfigUpdate: vi.fn(),
    } as never);
    vi.spyOn(fm, "notifyFleetError").mockReturnValue(true);
    // A channel with no type or token env: valid YAML, refused configuration.
    // The instance change rides along so the job has a row to be honest about.
    writeFileSync(configPath, [
      "channel:", "  group_id: '123'",
      "instances:", "  one:", "    working_directory: /tmp/one", "    backend: codex", "",
    ].join("\n"));

    const { job } = fm.startSettingsApply("key-rejected-config") as { job: ApplyJob };
    expect(job.targets).toEqual([{ target: "one", kind: "restart", status: "pending" }]);
    await vi.waitFor(() => expect(fm.applyJobs.get(job.id)!.status).not.toBe("running"));

    const finished = fm.applyJobs.get(job.id)!;
    expect(finished.status).toBe("failed");
    expect(finished.error).toContain("channel.type");
    expect(finished.targets[0]!.status).toBe("failed");
  });

  it("reports a newly added instance as it is started", async () => {
    const dir = tempDir();
    const { fm, configPath } = fleetWithInstance(dir, ["instances: {}", ""]);
    const frames: Array<{ targets: Array<{ target: string; kind: string; status: string }> }> = [];
    vi.spyOn(fm, "emitSseEvent").mockImplementation((event, data) => {
      if (event === "apply_progress") frames.push(structuredClone(data) as never);
    });
    const start = vi.spyOn(fm as unknown as {
      startInstanceUnattended(...args: unknown[]): Promise<void>;
    }, "startInstanceUnattended").mockResolvedValue(undefined);
    writeFileSync(configPath, [
      "instances:", "  fresh:", "    working_directory: /tmp/fresh", "",
    ].join("\n"));
    fm.fleetConfig!.instances.fresh = { working_directory: "/tmp/fresh" } as never;

    expect(fm.planConfigApply()).toEqual([{ target: "fresh", kind: "restart" }]);
    const { job } = fm.startSettingsApply("key-new-instance") as { job: ApplyJob };
    await vi.waitFor(() => expect(fm.applyJobs.get(job.id)!.status).toBe("done"));

    expect(start).toHaveBeenCalled();
    const seen = frames.flatMap(frame => frame.targets).filter(row => row.target === "fresh");
    expect(seen.map(row => row.status)).toContain("running");
    expect(seen.every(row => row.kind === "restart")).toBe(true);
  });

  it("marks a forecast row the reconcile found nothing to do as no-change", async () => {
    const dir = tempDir();
    const { fm } = fleetWithInstance(dir, ["instances: {}", ""]);
    const store = fm.applyJobs;
    const job = store.create("key-overforecast", [{ target: "ghost", kind: "restart" }]);

    store.finish(job.id);

    expect(store.get(job.id)!.targets[0]).toMatchObject({ status: "done", settled_by: "no-change" });
  });

  it("settles a job left running by the process that died, on the next startup", async () => {
    const dir = tempDir();
    const dying = new ApplyJobStore(dir);
    const job = dying.create("key-across-restart", [
      { target: "one", kind: "restart" },
      { target: APPLY_FLEET_TARGET, kind: "restart" },
    ]);
    dying.setTargetStatus(job.id, "one", "running");
    asPreviousProcess(dying, job.id);

    // The replacement fleet process reaching the end of startup.
    const { fm } = fleetWithInstance(dir, ["instances: {}", ""]);
    (fm as unknown as { finishStartup(): void }).finishStartup();

    const settled = fm.applyJobs.get(job.id)!;
    expect(settled.status).toBe("done");
    expect(settled.targets.map(row => row.settled_by)).toEqual(["fleet-restart", "fleet-restart"]);
    // And the on-disk copy agrees, so a later GET from any process does too.
    const onDisk = JSON.parse(readFileSync(join(dir, "settings-apply-jobs.json"), "utf-8")) as {
      jobs: Array<{ id: string; status: string }>;
    };
    expect(onDisk.jobs.find(item => item.id === job.id)!.status).toBe("done");
  });
});

describe("#3390 review N1: a running restart never ages out by the Save it uses", () => {
  /** A Save at t0, done; its restart asked for at `restartAt` (the job runs again, as requestSettingsSelfRestart leaves it). */
  function restarting(at: { now: number }, restartAt: number | null) {
    const store = new ApplyJobStore(tempDir(), () => at.now);
    const save = store.create("key-save-n1", [{ target: APPLY_FLEET_TARGET, kind: "restart" }]);
    store.setTargetStatus(save.id, APPLY_FLEET_TARGET, "restart-required");
    store.finish(save.id);
    at.now += 25 * 60_000;                                            // the restart comes 25 minutes after the Save
    store.update(save.id, job => {
      job.targets.find(r => r.target === APPLY_FLEET_TARGET)!.status = "running";
      job.status = "running"; delete job.finishedAt;
      if (restartAt !== null) job.restartStartedAt = restartAt;
      job.restart_key = "key-restart-n1";
    });
    return { store, save };
  }
  it("another Save while it restarts, 31 minutes after the first: the restarting job stays, and its key still finds it", () => {
    const at = { now: 1_000_000_000 };
    const { store, save } = restarting(at, 1_000_000_000 + 25 * 60_000);
    at.now += 6 * 60_000;
    store.create("key-other-n1", [{ target: "alpha", kind: "hot" }]);  // create() prunes
    expect([!!store.get(save.id), store.findByKey("key-save-n1")?.id, store.findByRestartKey("key-restart-n1")?.id]).toEqual([true, save.id, save.id]);
  });
  it("control: a job with nothing recent (no restart, past retention) still ages out", () => {
    const at = { now: 2_000_000_000 };
    const { store, save } = restarting(at, null);
    at.now += APPLY_JOB_RETENTION_MS;
    store.create("key-other-n1b", [{ target: "alpha", kind: "hot" }]);
    expect(store.get(save.id)).toBeNull();
  });
});

describe("R2 shared-default write receipt", () => {
  it.each([false, true])("HTTP write-to-Apply gap: later save=%s", async laterSave => {
    const dir = tempDir(), path = join(dir, "fleet.yaml");
    writeFileSync(path, "defaults: {backend: claude-code, model: old}\ninstances:\n  one: {working_directory: /tmp/one}\n");
    const fm = new FleetManager(dir); fm.loadConfig(path);
    fleets.push(fm);
    const runtime = structuredClone(fm.fleetConfig!.instances.one);
    fm.lifecycle.daemons.set("one", { getConfigSnapshot: () => runtime } as never);
    const stop = vi.spyOn(fm, "stopInstance").mockResolvedValue({ backgroundWorkEnded: false });
    const start = vi.spyOn(fm as any, "startInstanceUnattended").mockResolvedValue(undefined);
    const ctx = fm as unknown as SettingsApiContext;
    const write = await request("/api/settings/fleet/defaults", ctx, "PUT", { body: { model: "new" } });
    expect(write.status).toBe(200);
    expect(write.body.shared_defaults_consent).toMatch(/^[0-9a-f-]{36}$/);
    if (laterSave) expect((await request("/api/settings/fleet/defaults", ctx, "PUT", { body: { backend: "codex", model: "later" } })).status).toBe(200);
    const applied = await request("/api/settings/apply", ctx, "POST", { body: {
      idempotency_key: `receipt-gap-${laterSave}`, shared_defaults: "restart", shared_defaults_targets: ["one"], shared_defaults_consent: write.body.shared_defaults_consent,
    } });
    expect(applied.status).toBe(202);
    await vi.waitFor(() => expect(fm.applyJobs.get(applied.body.id as string)?.status).toBe("done"));
    if (laterSave) { expect(stop).not.toHaveBeenCalled(); expect(start).not.toHaveBeenCalled(); }
    else { expect(stop).toHaveBeenCalledExactlyOnceWith("one"); expect(start).toHaveBeenCalledTimes(1); }
  });
});

it("reloads reporting lines without stopping or starting any agents", async () => {
  const dir = tempDir(), path = join(dir, "fleet.yaml");
  const yaml = (parent: string) => `instances:
  lead: {working_directory: /tmp/lead}
  worker: {working_directory: /tmp/worker, reports_to: ${parent}}
  other: {working_directory: /tmp/other}
`;
  writeFileSync(path, yaml("lead"));
  const fm = new FleetManager(dir);
  fm.loadConfig(path);
  const runtime = structuredClone(fm.fleetConfig!.instances.worker);
  fm.lifecycle.daemons.set("worker", { getConfigSnapshot: () => runtime } as never);
  const stop = vi.spyOn(fm, "stopInstance").mockResolvedValue({ backgroundWorkEnded: false });
  const start = vi.spyOn(fm as any, "startInstanceUnattended").mockResolvedValue(undefined);
  writeFileSync(path, yaml("other"));
  await (fm as any).reconcileInstances();
  expect(fm.orgChart().instances.worker.reports_to).toBe("other");
  expect(stop).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});
