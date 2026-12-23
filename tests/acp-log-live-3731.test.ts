/**
 * #3731 (PR D): ACP live Log / chat activity feed, admin-only thinking and permission options, sub-topic child live feed,
 * no-terminal Log wording, and "unverified version" never entering Needs you (only below-floor refusals do).
 */
import { EventEmitter } from "node:events";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { installDom } from "./helpers/mini-dom.js";
import { AcpStepStore } from "../src/adapters/acp/steps.js";
import { LogService, type LiveSteps } from "../src/log-service.js";
import type { LogStep } from "../src/log-steps.js";
import { bindAdapter } from "../src/adapters/registry.js";
import { handleWebRequest } from "../src/web-api.js";
import { bindGuestRequest } from "../src/web-guest-access.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { deriveNeedsYou } from "../src/needs-you.js";
import { tmuxCapabilities } from "../src/adapters/tmux-adapter.js";

const dirs: string[] = [];
const tmpDir = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d; };

let logp: any, appStore: any;
let stepAnswer: unknown = {};
const mounted: AppPage[] = [];

async function fakeFetch(url: string) {
  const body = url.startsWith("/ui/steps") ? stepAnswer : {};
  return { ok: true, status: 200, json: async () => structuredClone(body), text: async () => JSON.stringify(body) };
}
beforeAll(async () => {
  // @ts-expect-error — a JS module of the app, with no types
  await import("../src/ui/chat-render.js");
  const base = installDom({ storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fakeFetch;
  logp = await import("/ui/js/panel-log.js");
  ({ appStore } = await import("/assets/app-store.js"));
  base.restore();
});
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); vi.unstubAllEnvs(); });

const text = (el: any) => (el ? el.textContent.replace(/\s+/g, " ").trim() : null);
const row = (o: Record<string, unknown> = {}) => ({ name: "agy", status: "stopped", backend: "opencode", model: "m", context_pct: 0, tags: [], execution_state: "idle", ...o });
async function logApp(instances: unknown[]) {
  const pg = page({ url: "http://127.0.0.1:19280/ui/log/agy", storage: { agend_tour_done: "1" } });
  mounted.push(pg);
  (globalThis as any).fetch = fakeFetch;
  const { startRouter } = await import("/assets/app-nav.js");
  const { applyStatus } = await import("/assets/app-store.js");
  const { Shell } = await import("/assets/app-shell.js");
  startRouter(pg.window);
  applyStatus({ instances });
  appStore.set({ streamOn: () => () => {} });
  const stub = (n: string) => [n, { Component: () => h("div", {}, n) }] as const;
  await pg.mount(h(Shell, { panels: new Map<string, unknown>([["log", { load: async () => logp.LogPanel }], stub("chat"), stub("view"), stub("details"), stub("fleet"), stub("settings"), stub("needs")]), onNewInstance() {} }));
  await settle(8);
  return pg;
}

describe("the page", () => {
  const UNSUPPORTED = { enabled: true, instance: "agy", backend: "opencode", supported: false, reason: "unsupported", steps: [], events: [], before: null, after: null, ev: 0 };
  it("an agent with a pane keeps the sentence that points at the View", async () => {
    stepAnswer = UNSUPPORTED;
    const pg = await logApp([row({ cli_adapter: "tmux", pane_view: true })]);
    expect(text(pg.root.querySelector(".p-log .log-why"))).toContain("opencode has no transcript AgEnD can read, so this Log shows fleet events only. View shows its screen.");
  });
  it("an agent without a pane (ACP) is not sent to the View", async () => {
    stepAnswer = UNSUPPORTED;
    const pg = await logApp([row({ cli_adapter: "acp", pane_view: false })]);
    const why = text(pg.root.querySelector(".p-log .log-why"));
    expect(why).toContain("opencode has no transcript AgEnD can read, so this Log shows fleet events only.");
    expect(why).not.toMatch(/View/);
  });
});

describe("the server, for an ACP agent that is not running", () => {
  async function fleet(instances: Record<string, unknown>, defaults: Record<string, unknown> = {}, web: Record<string, unknown> = { log_tab: true }) {
    const dir = tmpDir("agend-3731-log-");
    vi.stubEnv("AGEND_HOME", dir);
    const { FleetManager } = await import("../src/fleet-manager.js");
    const fm = new FleetManager(dir) as any;
    clearInterval(fm.sessionPruneTimer);
    fm.fleetConfig = { defaults, instances, web };
    return fm;
  }
  it("says it is not running, never 'unsupported' and never a stale transcript", async () => {
    const fm = await fleet({ g: { working_directory: "/w/g", backend: "grok", cli_adapter: "acp" }, a: { working_directory: "/w/a", backend: "antigravity", cli_adapter: "acp" } });
    expect(fm.logSource("g")).toEqual({ backend: "grok", path: null, format: null, reason: "not_running" });
    expect(fm.logSource("a")).toEqual({ backend: "antigravity", path: null, format: null, reason: "not_running" });
    expect(await fm.logSteps("g", {})).toMatchObject({ enabled: true, supported: false, reason: "not_running", steps: [] });
  }, 30_000);
  it("also when the mode comes from the defaults", async () => {
    const fm = await fleet({ g: { working_directory: "/w/g", backend: "grok" } }, { cli_adapter: "acp" });
    expect(fm.logSource("g").reason).toBe("not_running");
  });
  it("a terminal grok instance is read as before", async () => {
    const fm = await fleet({ g: { working_directory: "/w/g", backend: "grok" } });
    expect(fm.logSource("g")).toMatchObject({ backend: "grok", format: "grok", reason: "no_transcript" });
  });

  function callSteps(fm: any, query: string, opts: { admin?: boolean; guest?: boolean; gateway?: boolean } = {}) {
    const token = "t".repeat(48);
    const headers: Record<string, string> = { host: "127.0.0.1:19280" };
    if (opts.gateway) headers["cookie"] = "__Host-agend_session=gw-sess-1";
    else headers["x-agend-token"] = token;
    const req = Object.assign(new EventEmitter(), { method: "GET", url: `/ui/steps?${query}`, headers, socket: { remoteAddress: "127.0.0.1", destroy() {} } }) as any;
    if (opts.guest) bindGuestRequest(req, { sessionId: "g1", accountId: "u1", adapterId: "tg", name: "Guest", instances: new Set(["g", "g-sub1"]), chat: true } as any);
    if (opts.gateway) bindGatewayRequest(req, { exposureId: "exp-1", surface: "public_link", isCurrent: () => true } as any);
    let status = 0, body = "";
    const done = new Promise<void>(resolve => {
      const res = Object.assign(new EventEmitter(), {
        headersSent: false, destroyed: false, setHeader() {}, getHeader() { return undefined; },
        writeHead(c: number) { status = c; this.headersSent = true; },
        end(t = "") { body = String(t); resolve(); }, write() { return true; },
      });
      const ctx = {
        webToken: token,
        webSessions: { authenticate: (c: string) => c === "gw-sess-1" ? { id: "s1", surface: "public_link", exposureId: "exp-1", role: "admin" } : null },
        fleetConfig: fm.fleetConfig,
        logger: { info() {}, debug() {}, error() {}, warn() {} },
        logSteps: (n: string, q: any) => fm.logSteps(n, q),
        logStepsAsAdmin: (n: string, q: any) => fm.logStepsAsAdmin(n, q),
      };
      handleWebRequest(req, res as never, new URL(`/ui/steps?${query}`, "http://127.0.0.1:19280"), ctx as never);
    });
    return done.then(() => ({ status, json: JSON.parse(body || "null") }));
  }

  it("live ACP feed serves thinking and permission options to a local admin only; guests and non-admins never see thinking or options; sub-topic children share the same feed", async () => {
    const fm = await fleet(
      {
        g: { working_directory: "/w/g", backend: "grok", cli_adapter: "acp", tool_progress: "standard" },
        "g-sub1": { working_directory: "/w/g", backend: "grok", cli_adapter: "acp", tool_progress: "standard", sub_topic: { parent: "g", title: "Sub", state: "active", created_at: "2026-12-23T00:00:00Z" } },
      },
      {},
      { log_tab: true, log_thinking: true },
    );
    const wireRunner = (name: string) => {
      const store = new AcpStepStore(tmpDir(`agend-3731-steps-${name}-`));
      store.beginTurn("1", "check status");
      store.apply({ kind: "thought", text: "Private chain of thought" });
      store.apply({ kind: "tool", id: "c1", title: "ls", toolKind: "execute", status: "completed", rawInput: { command: "ls" }, rawOutput: "ok" });
      store.apply({ kind: "permission", requestId: "r1", tool: { title: "bash", rawInput: { command: "rm -rf build" } }, options: [{ id: "allow", name: "Allow", kind: "allow_once" }, { id: "deny", name: "Deny", kind: "reject_once" }] });
      const runner = Object.assign(new EventEmitter(), {
        liveSteps: { key: "12345-67890", snapshot: (a: any, o: any) => store.snapshot(a, o), subscribe: (l: any) => store.onChange(l) },
      });
      bindAdapter({ id: "acp", runner, capabilities: { ...tmuxCapabilities("grok"), paneView: false, liveThought: true } } as never);
      fm.lifecycle.daemons.set(name, runner);
    };
    wireRunner("g");
    wireRunner("g-sub1");

    // 1. Local admin gets thinking + tool + permission options (with live key accepted)
    const adminRes = await callSteps(fm, "instance=g&thinking=1&key=12345-67890", { admin: true });
    expect(adminRes.status).toBe(200);
    expect(adminRes.json.supported).toBe(true);
    expect(adminRes.json.steps.some((s: any) => s.kind === "thinking" && s.body === "Private chain of thought")).toBe(true);
    const adminPerm = adminRes.json.steps.find((s: any) => s.kind === "permission");
    expect(adminPerm?.options?.length).toBeGreaterThan(0);

    // 2. Non-admin (guest): chat=1 refused 403; Log tab never leaks thinking or permission options
    const guestChat = await callSteps(fm, "instance=g&chat=1&thinking=1", { guest: true });
    expect(guestChat.status).toBe(403);
    const nonAdminLog = await callSteps(fm, "instance=g&thinking=1", { guest: true });
    expect(nonAdminLog.status).toBe(200);
    expect(nonAdminLog.json.steps.some((s: any) => s.kind === "thinking")).toBe(false);
    const nonAdminPerm = nonAdminLog.json.steps.find((s: any) => s.kind === "permission");
    expect(nonAdminPerm).toBeDefined();
    expect(nonAdminPerm.options).toBeUndefined();

    // 3. Public-link (gateway) admin: permission options are stripped (POST /ui/permission refuses gateway requests)
    const gwRes = await callSteps(fm, "instance=g&thinking=1", { admin: true, gateway: true });
    expect(gwRes.status).toBe(200);
    const gwPerm = gwRes.json.steps.find((s: any) => s.kind === "permission");
    expect(gwPerm?.options).toBeUndefined();

    // 3b. Both guest and public-link permission rows render read-only in PermissionCard (no buttons, no "Waiting for you")
    const { PermissionCard } = await import("/ui/js/adapter-mode.js");
    for (const [label, step] of [["guest", nonAdminPerm], ["public-link", gwPerm]] as const) {
      const pg = page({ url: "http://127.0.0.1:19280/ui/log/g", storage: { agend_tour_done: "1" } });
      try {
        const posted: string[] = [];
        await pg.mount(h(PermissionCard, { step, instance: "g", fetcher: async (u: string) => { posted.push(u); return { ok: false, status: 403, json: async () => ({}) }; } }));
        await settle(4);
        expect(pg.root.querySelector(".perm-actions"), label).toBeNull();
        expect(pg.root.querySelectorAll("button"), label).toHaveLength(0);
        expect(pg.root.querySelector(".perm-waiting"), label).toBeNull();
        expect(text(pg.root.querySelector(".perm-waiting-readonly")), label).toBe("Waiting for a fleet admin");
        expect(posted, label).toEqual([]);
      } finally {
        await pg.unmount();
        pg.restore();
      }
    }

    // 4. Sub-topic ACP child uses the exact same live feed in its own sub-chat
    const subRes = await callSteps(fm, "instance=g-sub1&chat=1&thinking=1", { admin: true });
    expect(subRes.status).toBe(200);
    expect(subRes.json.steps.some((s: any) => s.kind === "thinking" && s.body === "Private chain of thought")).toBe(true);
    expect(subRes.json.steps.some((s: any) => s.kind === "tool")).toBe(true);
  }, 30_000);
});

describe("unverified ACP CLI version vs Needs you (§3.2, must-fix 4)", () => {
  it("a running ACP agent on an unverified CLI version produces zero Needs you items; only a start refusal enters Needs you", async () => {
    const dir = tmpDir("agend-3731-ny-");
    vi.stubEnv("AGEND_HOME", dir);
    const { FleetManager } = await import("../src/fleet-manager.js");
    const fm = new FleetManager(dir) as any;
    clearInterval(fm.sessionPruneTimer);
    fm.fleetConfig = { defaults: {}, instances: { "grok-acp": { working_directory: dir, backend: "grok", cli_adapter: "acp" } } };
    fm.classicChannels = { getAll: () => [], getChannelIdByInstance: () => undefined, getBackendByInstance: () => "claude-code", getModel: () => undefined };
    const runner = Object.assign(new EventEmitter(), {
      getProcessStatus: () => "running",
      getInteractionSnapshot: () => ({ state: "idle", kind: null, owner: null, episode: null }),
    });
    bindAdapter({
      id: "acp", runner, capabilities: { ...tmuxCapabilities("grok"), paneView: false },
      agentVersion: "1.9.0", unverifiedBehaviours: () => ["ownTool", "cancelAfterLoad"], health: () => ({ process: "running" }),
    } as never);
    fm.lifecycle.daemons.set("grok-acp", runner);
    vi.spyOn(fm, "getInstanceStatus").mockReturnValue("running");
    // Status frame carries the unverified badge info...
    const statusRow = (fm.getUiStatus() as { instances: Array<Record<string, unknown>> }).instances.find(i => i.name === "grok-acp");
    expect(statusRow).toMatchObject({ acp_cli_version: "1.9.0", acp_unverified: ["ownTool", "cancelAfterLoad"] });
    // ...while Needs you has ZERO items for this running unverified agent
    const runningNeeds = deriveNeedsYou({ prompts: [], instances: [{ name: "grok-acp", state: "running" }], deliveries: [], ownerOf: () => undefined });
    expect(runningNeeds).toEqual([]);
    // Conversely, a refused start / missing CLI enters Needs you
    const refusedNeeds = deriveNeedsYou({
      prompts: [],
      instances: [{ name: "grok-acp", backendMissing: { backend: "grok", binary: "grok", since: 1_000, fix: "upgrade grok to 1.0.77+" } }],
      deliveries: [],
      ownerOf: () => undefined,
    });
    expect(refusedNeeds).toHaveLength(1);
    expect(refusedNeeds[0]).toMatchObject({ instance: "grok-acp", reason: "backend_missing" });
  }, 30_000);
});

describe("LogService live feed reliability (watch rebind & overflow reset)", () => {
  it("watchLive rebinds to a replacement live store when live.key changes within the lease and preserves both log and chat leases", async () => {
    vi.useFakeTimers();
    try {
      let now = 10_000;
      const ticks: Array<{ event: string; data: unknown }> = [];
      const mkLive = (key: string) => {
        const listeners = new Set<() => void>();
        let unsubscribed = 0;
        const live: LiveSteps = {
          key,
          snapshot: () => ({ steps: [], rev: 1, older: false }),
          subscribe: (l) => { listeners.add(l); return () => { listeners.delete(l); unsubscribed++; }; },
        };
        return { live, fire: () => { for (const l of [...listeners]) l(); }, count: () => listeners.size, unsubscribed: () => unsubscribed };
      };
      const storeA = mkLive("100-1");
      const storeB = mkLive("200-2");
      let current = storeA.live;
      let progress: "off" | "standard" = "standard";
      const svc = new LogService({
        enabled: () => true,
        known: () => true,
        toolProgress: () => progress,
        source: () => ({ backend: "grok", path: null, format: null, live: current }),
        events: () => [],
        emit: (event, data) => { ticks.push({ event, data }); },
        now: () => now,
      });

      // Acquire BOTH log lease (at t=10s -> expires 55s) and chat lease (at t=15s -> expires 60s) on storeA.
      await svc.steps("g", { watch: true, key: "100-1" });
      now = 15_000;
      await svc.steps("g", { chat: true, watch: true, key: "100-1" });
      expect(storeA.count()).toBe(1);

      // Agent restarts within 45s lease -> new live storeB (key 200-2). Only chat renews at t=20s.
      now = 20_000;
      current = storeB.live;
      const res = await svc.steps("g", { chat: true, watch: true, key: "100-1", after: 1 });
      expect(res).toMatchObject({ key: "200-2", reset: true });
      expect(storeA.count()).toBe(0);
      expect(storeA.unsubscribed()).toBe(1);
      expect(storeB.count()).toBe(1);

      // Events on the old storeA must emit nothing; events on the replacement storeB emit steps_tick.
      storeA.fire();
      await vi.advanceTimersByTimeAsync(250);
      expect(ticks).toHaveLength(0);
      storeB.fire();
      await vi.advanceTimersByTimeAsync(250);
      expect(ticks).toEqual([{ event: "steps_tick", data: { instance: "g" } }]);

      // Even after the chat lease is released (tool_progress -> off), the preserved log lease (until t=55s) keeps storeB subscribed.
      now = 30_000;
      progress = "off";
      await svc.steps("g", { chat: true, watch: true, key: "200-2" });
      expect(storeB.count()).toBe(1);
      storeB.fire();
      await vi.advanceTimersByTimeAsync(250);
      expect(ticks).toHaveLength(2);

      svc.unwatchAll(true);
      expect(storeB.count()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("incremental poll that overflows fitBytes (>512 KiB) returns a bounded reset snapshot instead of advancing after past dropped updates", async () => {
    // Tool step 1 starts running at rev 1, completes (done) at rev 2, then 45 large steps (~675 KiB total) arrive by rev 47.
    const bigBody = "x".repeat(15_000);
    const doneStep: LogStep = { id: "t-1", turn: "1", ts: 1000, kind: "tool", cat: "run", tool: "bash", subject: "npm test", status: "done", body: "ok" };
    const burstSteps: LogStep[] = Array.from({ length: 45 }, (_, i) => ({
      id: `t-burst-${i + 2}`, turn: "1", ts: 1010 + i, kind: "tool", cat: "run", tool: "bash", subject: `step-${i + 2}`, status: "done", body: bigBody,
    }));
    const allSteps: LogStep[] = [doneStep, ...burstSteps];
    const snapshotCalls: Array<number | undefined> = [];
    const live: LiveSteps = {
      key: "300-1",
      snapshot: (after) => {
        snapshotCalls.push(after);
        if (after === undefined) return { steps: allSteps, rev: 47, older: false };
        // Incremental delta since rev 1 contains the completed step 1 + the 45 large steps (>512 KiB).
        return { steps: allSteps, rev: 47, older: false };
      },
      subscribe: () => () => {},
    };
    const svc = new LogService({
      enabled: () => true,
      known: () => true,
      source: () => ({ backend: "grok", path: null, format: null, live }),
      events: () => [],
      emit: () => {},
    });

    const ans = await svc.steps("g", { key: "300-1", after: 1 }) as any;
    expect(ans.supported).toBe(true);
    // Must flag reset: true AND overflow: true so the page replaces steps without wiping Fleet events or claiming a new conversation.
    expect(ans.reset).toBe(true);
    expect(ans.overflow).toBe(true);
    expect(ans.after).toBe(47);
    expect(ans.steps.length).toBeGreaterThan(0);
    expect(ans.steps.length).toBeLessThan(allSteps.length);
    // Verify a full snapshot (after === undefined) was fetched on overflow.
    expect(snapshotCalls).toContain(1);
    expect(snapshotCalls.filter(a => a === undefined).length).toBeGreaterThanOrEqual(2); // 1 for stale rev probe, 1 for bounded reset snapshot
  });

  it("Log page replaces steps on overflow while keeping existing Fleet events, merging event deltas, and suppressing the new-conversation notice (control: key change still shows it)", async () => {
    const tickHandlers: Array<(d: any) => void> = [];
    const answers: unknown[] = [
      // Initial open: 1 running tool + 1 Fleet event (id: 5)
      {
        enabled: true, instance: "agy", backend: "grok", supported: true, key: "300-1",
        steps: [{ id: "t-old", turn: "1", ts: 1000, kind: "tool", cat: "run", tool: "bash", subject: "old-running-cmd", status: "running" }],
        events: [{ id: 5, ts: 1005, type: "crash_respawn", detail: "earlier respawn" }],
        before: null, after: 1, ev: 5,
      },
      // Pull 1: same-key overflow with events: [] (because ev=5 was sent and no new event arrived)
      {
        enabled: true, instance: "agy", backend: "grok", supported: true, key: "300-1",
        steps: [{ id: "t-snap1", turn: "1", ts: 2000, kind: "tool", cat: "run", tool: "bash", subject: "bounded-snapshot-1", status: "done" }],
        events: [],
        before: null, after: 47, ev: 5, reset: true, overflow: true,
      },
      // Pull 2: same-key overflow WITH a new Fleet event delta (id: 6)
      {
        enabled: true, instance: "agy", backend: "grok", supported: true, key: "300-1",
        steps: [{ id: "t-snap2", turn: "1", ts: 3000, kind: "tool", cat: "run", tool: "bash", subject: "bounded-snapshot-2", status: "done" }],
        events: [{ id: 6, ts: 3005, type: "mcp_recovered", detail: "delta event" }],
        before: null, after: 60, ev: 6, reset: true, overflow: true,
      },
      // Pull 3 (control): genuine new conversation with new key (reset: true, no overflow)
      {
        enabled: true, instance: "agy", backend: "grok", supported: true, key: "400-2",
        steps: [{ id: "t-fresh", turn: "1", ts: 4000, kind: "tool", cat: "run", tool: "bash", subject: "fresh-cmd", status: "done" }],
        events: [],
        before: null, after: 1, ev: 6, reset: true,
      },
    ];
    let idx = 0;
    const pg = page({ url: "http://127.0.0.1:19280/ui/log/agy", storage: { agend_tour_done: "1" } });
    mounted.push(pg);
    (globalThis as any).fetch = async (url: string) => {
      const body = url.startsWith("/ui/steps") ? (answers[Math.min(idx++, answers.length - 1)] ?? {}) : {};
      return { ok: true, status: 200, json: async () => structuredClone(body), text: async () => JSON.stringify(body) };
    };
    const { startRouter } = await import("/assets/app-nav.js");
    const { applyStatus } = await import("/assets/app-store.js");
    const { Shell } = await import("/assets/app-shell.js");
    startRouter(pg.window);
    applyStatus({ instances: [row({ cli_adapter: "acp", pane_view: false, backend: "grok", status: "running" })] });
    appStore.set({
      streamOn: (ev: string, fn: (d: any) => void) => {
        if (ev === "steps_tick") tickHandlers.push(fn);
        return () => {};
      },
    });
    const stub = (n: string) => [n, { Component: () => h("div", {}, n) }] as const;
    await pg.mount(h(Shell, { panels: new Map<string, unknown>([["log", { load: async () => logp.LogPanel }], stub("chat"), stub("view"), stub("details"), stub("fleet"), stub("settings"), stub("needs")]), onNewInstance() {} }));
    await settle(10);

    const logText = () => text(pg.root.querySelector(".p-log")) ?? "";
    expect(logText()).toContain("old-running-cmd");
    expect(logText()).toContain("earlier respawn");
    expect(pg.root.querySelector(".log-notice")).toBeNull();

    // Trigger Pull 1 (same-key overflow, events: [])
    for (const fn of tickHandlers) fn({ instance: "agy" });
    await settle(10);
    expect(logText()).not.toContain("old-running-cmd");
    expect(logText()).toContain("bounded-snapshot-1");
    expect(logText()).toContain("earlier respawn");
    expect(pg.root.querySelector(".log-notice")).toBeNull();

    // Trigger Pull 2 (same-key overflow with new Fleet event delta id: 6)
    for (const fn of tickHandlers) fn({ instance: "agy" });
    await settle(10);
    expect(logText()).not.toContain("bounded-snapshot-1");
    expect(logText()).toContain("bounded-snapshot-2");
    expect(logText()).toContain("earlier respawn");
    expect(logText()).toContain("delta event");
    expect(pg.root.querySelector(".log-notice")).toBeNull();

    // Trigger Pull 3 (control: real new conversation with new key -> notice MUST show)
    for (const fn of tickHandlers) fn({ instance: "agy" });
    await settle(10);
    expect(logText()).toContain("fresh-cmd");
    expect(text(pg.root.querySelector(".log-notice"))).toContain("A new conversation began: showing it from its latest steps.");
  });
});
