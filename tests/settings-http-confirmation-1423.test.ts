import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsConfirmationStore } from "../src/settings-confirmation.js";
import { SettingsHttpConfirmation } from "../src/settings-http-confirmation.js";
import { SettingsBaselines } from "../src/settings-baseline.js";
import { handleSettingsRequest, type SettingsApiContext } from "../src/settings-api.js";
import { prepareSettingsEffect } from "../src/settings-effect.js";
import { noteSettingsWrite } from "../src/settings-transaction.js";
import { bindGatewayRequest } from "../src/web-request-context.js";

const roots: string[] = [], stores: SettingsConfirmationStore[] = [];
afterEach(() => { for (const store of stores.splice(0)) store.close(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
function harness(options: { localAdmin?: boolean; source?: "web_session" | "public_link"; namedLink?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "agend-test-confirm-")); roots.push(root);
  const path = join(root, "fleet.yaml");
  const config: any = { defaults: {}, instances: {}, channels: [{ id: "dc", type: "discord", mode: "topic", bot_token_env: "DISCORD_TOKEN", group_id: "100",
    access: { mode: "locked", allowed_users: ["1"] } }] };
  writeFileSync(path, yaml.dump(config));
  let alive = true, session = "session-a", revision = 0;
  let afterDispatch: (() => void) | undefined;
  const save = vi.fn(() => { noteSettingsWrite(path, yaml.load(readFileSync(path, "utf8")), config); writeFileSync(path, yaml.dump(config)); revision++; });
  const ctx = { fleetConfig: config, dataDir: root, configPath: path, logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    getRawFleetConfig: () => config, saveFleetConfig: save, lifecycle: { isPaused: () => false, pause: vi.fn(), wake: vi.fn() } } as unknown as SettingsApiContext;
  const store = new SettingsConfirmationStore({ audit: vi.fn() }); stores.push(store);
  const baselines = new SettingsBaselines({ dataDir: root, configPath: () => path, config: () => config, current: () => revision });
  const gate = new SettingsHttpConfirmation(store, {
    principal: req => req.headers.cookie ? { id: session, label: "browser", source: options.source ?? "web_session", current: () => alive, localAdmin: () => options.localAdmin === true } : null,
    baseline: () => baselines.read(), snapshot: () => baselines.snapshot(),
  });
  async function request(method: string, target: string, body?: unknown, cookie = true, key = "same-request-key") {
    return new Promise<{ status: number; body: any }>((resolve, reject) => {
      const req = new EventEmitter() as any;
      req.method = method; req.url = target; req.headers = { "idempotency-key": key, ...(cookie ? { cookie: "opaque" } : {}) };
      if (options.namedLink !== undefined) {
        bindGatewayRequest(req, { surface: "gateway", exposureId: "e".repeat(32), expectedOrigin: "https://link.example", isCurrent: () => true, named: options.namedLink });
      }
      req.destroy = () => undefined;
      let status = 0;
      const res = { headersSent: false, destroyed: false, writeHead(code: number) { status = code; this.headersSent = true; }, setHeader: vi.fn(),
        end(text: string) { resolve({ status, body: JSON.parse(text) }); } } as any;
      const next = (r: any, s: any, u: URL) => { const accepted = handleSettingsRequest(r, s, u, ctx); afterDispatch?.(); return accepted; };
      try { expect(gate.handle(req, res, new URL(target, "http://localhost"), next) || next(req, res, new URL(target, "http://localhost"))).toBe(true);
        queueMicrotask(() => { if (body !== undefined) req.emit("data", Buffer.from(JSON.stringify(body))); req.emit("end"); }); }
      catch (err) { reject(err); }
    });
  }
  return { root, config, save, store, gate, ctx, request, afterDispatch: (hook: () => void) => { afterDispatch = hook; }, stop: () => { alive = false; }, foreign: () => { session = "foreign"; }, path };
}
const actor = () => ({ label: "F", current: () => true });
const candidate = (h: ReturnType<typeof harness>) => [{ ...h.config.channels[0], access: { mode: "locked", allowed_users: ["2"] } }];
describe("#1423 actual Settings handler behind confirmation", () => {
  it("invalidates a pending settings confirmation when the monitoring sidecar changes", async () => {
    const h = harness();
    const first = await h.request("PUT", "/api/settings/fleet/channels", candidate(h));
    expect(first.status).toBe(202);
    writeFileSync(join(h.root, "host-monitoring-settings.json"), JSON.stringify({ version: 1, wsl_drive: "E" }));
    expect((await h.store.decide(first.body.pending_change.id, "confirm", actor())).state).toBe("stale");
    expect(h.save).not.toHaveBeenCalled();
  });

  it("projects display metadata through real proposal and GET while preserving the exact canonical summary", async () => {
    const h = harness(), proposed = candidate(h), effect = prepareSettingsEffect("PUT", "/api/settings/fleet/channels", proposed, { config: h.config, classic: {} });
    const first = await h.request("PUT", "/api/settings/fleet/channels", proposed);
    expect(first.status).toBe(202); expect(first.body.pending_change.summary).toEqual(effect.diff!.summary);
    expect(first.body.pending_change.summary_i18n).toEqual(effect.diff!.summary_i18n);
    expect(first.body.pending_change.summary_i18n.some((line: unknown) => line !== null)).toBe(true);
    const read = await h.request("GET", `/api/settings/pending/${first.body.pending_change.id}`);
    expect(read.body.summary_i18n).toEqual(first.body.pending_change.summary_i18n); expect(h.save).not.toHaveBeenCalled();
  });
  it("does not write a sensitive access edit until its actual confirmed replay, exactly once", async () => {
    const h = harness(); const response = await h.request("PUT", "/api/settings/fleet/channels", candidate(h));
    expect(response.status).toBe(202); expect(h.save).not.toHaveBeenCalled(); expect(h.config.channels[0].access.allowed_users).toEqual(["1"]);
    const id = response.body.pending_change.id;
    const outcome = await h.store.decide(id, "confirm", actor());
    expect(outcome.state).toBe("applied"); expect(outcome.outcome?.result).toMatchObject({ ok: true });
    expect(h.config.channels[0].access.allowed_users).toEqual(["2"]); expect(h.save).toHaveBeenCalledOnce();
    await expect(h.store.decide(id, "confirm", actor())).rejects.toThrow("confirmation_not_pending");
  });
  it("requires a browser session for sensitive writes, while a model-only edit remains immediate", async () => {
    const h = harness();
    expect((await h.request("PUT", "/api/settings/fleet/channels", candidate(h), false)).status).toBe(401);
    expect(h.save).not.toHaveBeenCalled();
    const response = await h.request("PUT", "/api/settings/fleet/defaults", { model: "new" }, false);
    expect(response.status).toBe(200); expect(h.config.defaults.model).toBe("new"); expect(h.save).toHaveBeenCalledOnce();
  });
  const fleetWrittenDefaults = {
    deployed_by: "replacement",
    door_operation: "door-marker",
    agent_nonce: "a".repeat(32),
    created_by: "replacement",
    creator_nonce: "b".repeat(32),
  };
  const defaultsPath = "/api/settings/fleet/defaults";

  it.each(Object.entries(fleetWrittenDefaults))("applies an ordinary defaults edit while dropping %s", async (key, value) => {
    const h = harness();
    const response = await h.request("PUT", defaultsPath, { model: "new", [key]: value });
    expect(response.status).toBe(200);
    expect(h.save).toHaveBeenCalledOnce();
    expect(h.config.defaults).toEqual({ model: "new" });
    expect(yaml.load(readFileSync(h.path, "utf8"))).toMatchObject({ defaults: { model: "new" } });
    expect(readFileSync(h.path, "utf8")).not.toContain(key);
  });

  it("keeps a sensitive defaults edit held and strips Fleet-written keys from the card and confirmed save", async () => {
    const h = harness();
    const ordinary = { skipPermissions: true, model: "new" };
    const effect = prepareSettingsEffect("PUT", defaultsPath, ordinary, { config: h.config, classic: {} });
    const response = await h.request("PUT", defaultsPath, { ...ordinary, ...fleetWrittenDefaults });
    expect(response.status).toBe(202);
    const { id, summary } = response.body.pending_change;
    expect(summary).toEqual(effect.diff!.summary);
    expect(h.save).not.toHaveBeenCalled();
    expect(h.config.defaults).toEqual({});

    const confirmed = await h.store.decide(id, "confirm", actor());
    expect(confirmed.state).toBe("applied");
    expect(h.save).toHaveBeenCalledOnce();
    expect(h.config.defaults).toEqual(ordinary);
    expect((yaml.load(readFileSync(h.path, "utf8")) as { defaults: unknown }).defaults).toEqual(ordinary);
  });

  it("rejects non-admin, revoked session and a changed actual baseline without writing", async () => {
    const h = harness(), first = await h.request("PUT", "/api/settings/fleet/channels", candidate(h));
    await expect(h.store.decide(first.body.pending_change.id, "confirm", { label: "not F", current: () => false })).rejects.toThrow("admin_required");
    h.config.defaults.model = "newer"; h.save(); const writes = h.save.mock.calls.length;
    expect((await h.store.decide(first.body.pending_change.id, "confirm", actor())).state).toBe("stale"); expect(h.save.mock.calls.length).toBe(writes);
    const second = await h.request("PUT", "/api/settings/fleet/channels", candidate(h), true, "another-key"); h.stop();
    expect((await h.store.decide(second.body.pending_change.id, "confirm", actor())).state).toBe("stale"); expect(h.save.mock.calls.length).toBe(writes);
  });
  it("returns the same pending on a retry and does not reveal another session's pending", async () => {
    const h = harness(), proposed = candidate(h);
    const first = await h.request("PUT", "/api/settings/fleet/channels", proposed);
    const again = await h.request("PUT", "/api/settings/fleet/channels", proposed);
    expect(again.body.pending_change.id).toBe(first.body.pending_change.id);
    expect((await h.request("GET", "/api/settings/pending")).body).toHaveLength(1);
    expect((await h.request("PUT", "/api/settings/fleet/channels", h.config.channels)).status).toBe(409);
    h.foreign(); expect((await h.request("GET", `/api/settings/pending/${first.body.pending_change.id}`)).status).toBe(404);
    expect((await h.request("DELETE", `/api/settings/pending/${first.body.pending_change.id}`)).status).toBe(404);
    expect(h.save).not.toHaveBeenCalled();
  });
  it("withdraws without running the handler and never returns secret material in the view", async () => {
    const h = harness(); const response = await h.request("PUT", "/api/settings/fleet/channels", candidate(h));
    const id = response.body.pending_change.id;
    expect((await h.request("DELETE", `/api/settings/pending/${id}`)).body.state).toBe("rejected");
    await expect(h.store.decide(id, "confirm", actor())).rejects.toThrow(); expect(h.save).not.toHaveBeenCalled();
  });
});

it("an immediate full replacement is fenced if an approved ACL changes before handler admission", async () => {
  const h = harness(), body = [{ ...h.config.channels[0], name: "display edit" }];
  h.afterDispatch(() => { h.config.channels[0].access.allowed_users = ["newly-approved"]; h.save(); });
  const response = await h.request("PUT", "/api/settings/fleet/channels", body);
  expect(response.status).toBeGreaterThanOrEqual(400); expect(h.config.channels[0].access.allowed_users).toEqual(["newly-approved"]); expect(h.save).toHaveBeenCalledOnce();
});
it("unsupported instance nulls cannot hide a credential/permission change in projection", async () => {
  const h = harness(); h.config.defaults.skipPermissions = false; h.config.instances.worker = { working_directory: h.ctx.dataDir }; h.save();
  const response = await h.request("PATCH", "/api/settings/fleet/instances/worker", { skipPermissions: null });
  expect(response.status).toBe(400); expect(h.config.instances.worker).not.toHaveProperty("skipPermissions"); expect(h.save).toHaveBeenCalledOnce();
});


it("the real HTTP gate rejects inherited Classic targets without mutating their process prototypes", async () => {
  const h = harness(), nativeAssign = Object.assign, targets: unknown[] = [];
  const guard = vi.spyOn(Object, "assign").mockImplementation(((target: any, ...sources: any[]) => {
    if (target === Object.prototype || target === Object || target === Object.prototype.toString) {
      targets.push(target); return target; // Catch a mutant without actually polluting the process.
    }
    return nativeAssign(target, ...sources);
  }) as typeof Object.assign);
  try {
    for (const name of ["__proto__", "constructor", "toString"]) {
      const response = await h.request("PATCH", `/api/settings/classic/channels/${name}`, { model: "projection-must-stay-pure" }, true, `target-${name}`);
      expect(response.status).toBe(404);
    }
    expect(targets).toEqual([]); expect(h.save).not.toHaveBeenCalled(); expect(h.store.list("session-a")).toEqual([]);
  } finally { guard.mockRestore(); }
});
it("an own Classic channel remains writable and an inherited instance name becomes an explicit pending creation", async () => {
  const h = harness(), classicPath = join(h.ctx.dataDir, "classicBot.yaml");
  writeFileSync(classicPath, yaml.dump({ channels: { "-100:10": { model: "old" } } }));
  expect((await h.request("PATCH", "/api/settings/classic/channels/-100:10", { model: "new" })).status).toBe(200);
  expect((yaml.load(readFileSync(classicPath, "utf8")) as any).channels["-100:10"].model).toBe("new");
  const pending = await h.request("POST", "/api/settings/fleet/instances", { name: "constructor", working_directory: h.ctx.dataDir }, true, "own-instance");
  expect(pending.status).toBe(202); expect(Object.hasOwn(h.config.instances, "constructor")).toBe(false);
  expect((await h.store.decide(pending.body.pending_change.id, "confirm", actor())).state).toBe("applied");
  expect(Object.hasOwn(h.config.instances, "constructor")).toBe(true);
  expect(h.config.instances.constructor).toEqual({ working_directory: h.ctx.dataDir });
  expect(Object.getPrototypeOf(h.config.instances)).toBe(Object.prototype);
});


it("a Classic projection preserves an own __proto__ request field as visible data, never an inherited effect", () => {
  const h = harness(), classic = { channels: { "-100:10": { model: "old" } } };
  const body = JSON.parse('{"__proto__":{"token":"SECRET-PROJECTION-SENTINEL"}}');
  const effect = prepareSettingsEffect("PATCH", "/api/settings/classic/channels/-100:10", body, { config: h.config, classic });
  expect(effect.diff).not.toBeNull(); expect(effect.diff!.summary.join("\n")).toContain("fingerprint");
  expect(JSON.stringify(effect.diff)).not.toContain("SECRET-PROJECTION-SENTINEL");
  expect(classic.channels["-100:10"]).toEqual({ model: "old" });
  expect(Object.getPrototypeOf(classic.channels["-100:10"])).toBe(Object.prototype);
});

it("holds the private pane folder selection for the local admin and presents an authorized restart step", async () => {
  const h = harness({ localAdmin: true });
  h.ctx.selectLocalPaneRoot = vi.fn<NonNullable<SettingsApiContext["selectLocalPaneRoot"]>>(async (current, execution) => {
    expect(current()).toBe(true);
    execution.complete();
    return { state: "restart-required" };
  });
  const path = "/api/settings/local-pane-root";
  const pending = await h.request("POST", path, {});
  expect(pending.status).toBe(202);
  expect(h.ctx.selectLocalPaneRoot).not.toHaveBeenCalled();
  const confirmed = await h.store.decide(pending.body.pending_change.id, "confirm", actor());
  expect(confirmed.outcome).toMatchObject({
    reason_code: "local_pane_restart_required",
    result: { local_pane_root: "restart-required" },
  });
  expect(h.ctx.selectLocalPaneRoot).toHaveBeenCalledOnce();
});

it("refuses a linked session that isn't a verified administrator's, and a caller-selected path", async () => {
  const linked = harness({ localAdmin: true, source: "public_link", namedLink: true });
  const local = harness({ localAdmin: true });
  const path = "/api/settings/local-pane-root";
  expect((await linked.request("POST", path, {})).status).toBe(403);
  expect((await local.request("POST", path, { path: "C:\\arbitrary" })).status).toBe(400);
});

it.each([false, true])("withholds the private-folder button status from an unverified administrator on a linked dashboard (named=%s)", async namedLink => {
  const local = harness({ localAdmin: true });
  const linked = harness({ localAdmin: true, source: "public_link", namedLink });
  local.ctx.localPaneRootStatus = () => null;
  linked.ctx.localPaneRootStatus = vi.fn(() => null);
  const path = "/api/settings/local-pane-root";
  expect(await local.request("GET", path)).toEqual({ status: 200, body: { state: null } });
  expect(await linked.request("GET", path)).toEqual({ status: 403, body: { error: "verified_admin_required" } });
  expect(linked.ctx.localPaneRootStatus).not.toHaveBeenCalled();
});

it("leaves the local private-folder action available after a confirmed switch is held", async () => {
  const h = harness({ localAdmin: true });
  h.ctx.localPaneRootStatus = () => null;
  h.ctx.selectLocalPaneRoot = vi.fn<NonNullable<SettingsApiContext["selectLocalPaneRoot"]>>()
    .mockRejectedValueOnce(Error("local_pane_legacy_busy"))
    .mockImplementationOnce(async (current, execution) => {
      expect(current()).toBe(true);
      execution.complete();
      return { state: "private" };
    });
  const path = "/api/settings/local-pane-root";
  const first = await h.request("POST", path, {});
  expect(first.status).toBe(202);
  const held = await h.store.decide(first.body.pending_change.id, "confirm", actor());
  expect(held.outcome?.reason_code).toBe("local_pane_legacy_busy");
  expect(await h.request("GET", path)).toMatchObject({ status: 200, body: { state: null } });
  const retry = await h.request("POST", path, {}, true, "private-folder-retry");
  expect(retry.status).toBe(202);
  const completed = await h.store.decide(retry.body.pending_change.id, "confirm", actor());
  expect(completed.outcome?.result).toMatchObject({ local_pane_root: "private" });
  expect(h.ctx.selectLocalPaneRoot).toHaveBeenCalledTimes(2);
});
