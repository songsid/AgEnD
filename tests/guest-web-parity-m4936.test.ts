/**
 * M-4936: Guest web parity & drift fixes (D1–D10) + read-only CLI, model, effort and context %.
 * - guestStatus() projects ONLY backend, model, effort and context_pct (never cost, tags, teams, credential_profile, etc.)
 *   and sanitizes state === "awaiting_input" (D3).
 * - Server still refuses guest model / effort / backend / compact / clear changes (403) and admin settings routes.
 * - Read-only UI rendering in guest sidebar, chat header, phone badge, and QuickActions guard.
 * - Drift fixes D1–D10 verified end-to-end in mini-DOM and real server handlers.
 */
import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { guestRouteDecision, guestStatus } from "../src/web-guest-access.js";
import { runWebCommand, type WebCommandDeps } from "../src/web-commands.js";
import { handleWebRequest } from "../src/web-api.js";
import { WebSessionStore, tokenEpoch } from "../src/web-session.js";
import { fire } from "./helpers/mini-dom.js";
import { settle, type AppPage } from "./helpers/app-harness.js";

const TOKEN = "d".repeat(48);
const mounted: AppPage[] = [];
const realFetch = (globalThis as { fetch?: unknown }).fetch;

afterEach(async () => {
  for (const p of mounted.splice(0)) {
    await p.unmount();
    p.restore();
  }
  (globalThis as { fetch?: unknown }).fetch = realFetch;
  vi.resetModules();
});

describe("M-4936 server projection, enforcement and D3/D9", () => {
  it("guestStatus exposes ONLY backend, model, effort and context_pct and strips all other sensitive/fleet fields", () => {
    const raw = {
      instances: [
        {
          name: "alpha",
          display_name: "Alpha",
          status: "running",
          state: "working",
          execution_state: "working",
          backend: "claude-code",
          model: "claude-opus-5-5",
          effort: "high",
          context_pct: 64.4,
          // Must ALL stay stripped:
          cost: 12.34,
          tags: ["core"],
          teams: ["dev"],
          reports_to: "leader",
          description: "internal role",
          role: "lead",
          credential_profile: "Han",
          credential_profile_unknown: true,
          model_source: "instance",
          effort_source: "instance",
          effort_observed: "high",
          effort_supported: true,
          context_window: 200000,
          quota_paused: true,
          interaction: { kind: "prompt", text: "secret" },
          interaction_summary: "secret",
          parent: "root",
          sub_topic: { title: "priv", state: "open" },
          compact: { state: "running" },
        },
        {
          name: "bad-types",
          status: "running",
          backend: "   ",
          model: "",
          effort: 123,
          context_pct: Number.NaN,
        },
        {
          name: "null-fields",
          status: "running",
          backend: null,
          model: null,
          effort: null,
          context_pct: null,
        },
        {
          name: "out-of-scope",
          status: "running",
          backend: "codex",
          model: "gpt-6.3",
          effort: "low",
          context_pct: 10,
        },
      ],
      uptime: 99,
      host_memory: { level: "high" },
    };

    const res = guestStatus(raw, new Set(["alpha", "bad-types", "null-fields"])) as { instances: Record<string, unknown>[] };
    expect(res).toEqual({
      instances: [
        {
          name: "alpha",
          display_name: "Alpha",
          status: "running",
          state: "working",
          execution_state: "working",
          backend: "claude-code",
          model: "claude-opus-5-5",
          effort: "high",
          context_pct: 64.4,
        },
        { name: "bad-types", status: "running" },
        { name: "null-fields", status: "running" },
      ],
    });
    const alpha = res.instances[0]!;
    for (const forbidden of [
      "cost", "tags", "teams", "reports_to", "description", "role",
      "credential_profile", "credential_profile_unknown", "model_source",
      "effort_source", "effort_observed", "effort_supported", "context_window",
      "quota_paused", "interaction", "interaction_summary", "parent", "sub_topic", "compact",
    ]) {
      expect(Object.prototype.hasOwnProperty.call(alpha, forbidden), forbidden).toBe(false);
    }
  });

  it("D3: guestStatus maps state='awaiting_input' to execution_state (or 'idle' when absent)", () => {
    const res = guestStatus({
      instances: [
        { name: "a", status: "running", state: "awaiting_input", execution_state: "working" },
        { name: "b", status: "running", state: "awaiting_input" },
        { name: "c", status: "running", state: "idle", execution_state: "idle" },
      ],
    }, new Set(["a", "b", "c"])) as { instances: Record<string, unknown>[] };
    expect(res.instances.map((i) => [i.name, i.state])).toEqual([
      ["a", "working"],
      ["b", "idle"],
      ["c", "idle"],
    ]);
  });

  it("server refuses guest model, effort, backend, compact and clear changes (403) and admin settings routes", async () => {
    const applyModel = vi.fn(async () => "ok");
    const modelChoices = vi.fn(() => null);
    const modelAction = vi.fn(async () => ({ text: "ok" }));
    const applyEffort = vi.fn(async () => "ok");
    const effortChoices = vi.fn(() => null);
    const backendStep = vi.fn(async () => ({ text: "ok" }));
    const backendConfirm = vi.fn(async () => ({ status: 200, text: "ok" }));
    const compact = vi.fn(async () => ({ sent: true as const, text: "ok", watch: null }));
    const clearAsk = vi.fn(() => ({ token: "t", message: "m" }));
    const deps: WebCommandDeps = {
      scope: () => "fleet",
      platform: () => "discord",
      report: async () => ({ text: "", report: { title: "", columns: [], rows: [], notes: [] } }),
      ctx: async () => "ok",
      compact,
      applyModel,
      modelChoices,
      modelAction,
      applyEffort,
      effortChoices,
      backendStep,
      backendConfirm,
      cancel: () => true,
      steer: () => "ok",
      btw: () => "ok",
      pauseWake: async () => "ok",
      save: async () => "ok",
      clearAsk,
      clearConfirm: async () => ({ status: 200, text: "ok" }),
      t: (k, ...a) => `${k}:${a.join(",")}`,
    };
    for (const [command, args] of [
      ["model", "opus"],
      ["model", ""],
      ["effort", "low"],
      ["backend", "codex"],
      ["compact", ""],
      ["clear", ""],
    ] as const) {
      const r = await runWebCommand(deps, { instance: "alpha", command, args }, { publicLink: false, guest: true });
      expect(r.status, `guest /${command}`).toBe(403);
    }
    const rAction = await runWebCommand(deps, { instance: "alpha", command: "model", action: "refresh" }, { publicLink: false, guest: true });
    expect(rAction.status).toBe(403);
    expect(applyModel).not.toHaveBeenCalled();
    expect(modelChoices).not.toHaveBeenCalled();
    expect(modelAction).not.toHaveBeenCalled();
    expect(applyEffort).not.toHaveBeenCalled();
    expect(effortChoices).not.toHaveBeenCalled();
    expect(backendStep).not.toHaveBeenCalled();
    expect(backendConfirm).not.toHaveBeenCalled();
    expect(compact).not.toHaveBeenCalled();
    expect(clearAsk).not.toHaveBeenCalled();

    expect(guestRouteDecision("POST", new URL("http://localhost/api/settings/apply"), new Set(["alpha"])).kind).toBe("deny");
    expect(guestRouteDecision("PATCH", new URL("http://localhost/ui/instances/alpha"), new Set(["alpha"])).kind).toBe("deny");
    expect(guestRouteDecision("POST", new URL("http://localhost/ui/instances/alpha/restart"), new Set(["alpha"])).kind).toBe("deny");
  });

  it("D9: guestBodyAttrs emits data-guest-chat='0' only for guest sessions when web.guests.chat === false", () => {
    const shellTag = (tier: "admin" | "guest", chat?: boolean) => {
      const sessions = new WebSessionStore();
      const sid = sessions.create({
        tier,
        surface: "local",
        label: tier,
        tokenEpoch: tokenEpoch(TOKEN),
        ...(tier === "guest" ? { owner: { adapterId: "dc", userId: "111" } } : {}),
      }).sessionId;
      const req = Object.assign(new EventEmitter(), {
        method: "GET",
        url: "/ui",
        headers: { host: "127.0.0.1:19280", cookie: `agend_session=${sid}` },
        destroy: vi.fn(),
      });
      let body = "";
      const res = { destroyed: false, headersSent: false, setHeader: () => {}, writeHead: () => {}, end: (t = "") => { body = String(t); }, destroy: vi.fn() };
      const ctx = {
        webToken: TOKEN,
        webSessions: sessions,
        fleetConfig: { web: chat === undefined ? {} : { guests: { enabled: true, chat } } },
        guestBadge: () => ({ name: "Alice", platform: "discord" }),
      };
      expect(handleWebRequest(req as never, res as never, new URL("http://127.0.0.1:19280/ui"), ctx as never)).toBe(true);
      return /<body[^>]*>/.exec(body)![0];
    };

    expect(shellTag("guest", false)).toContain('data-guest-chat="0"');
    expect(shellTag("guest", true)).not.toContain("data-guest-chat");
    expect(shellTag("guest", undefined)).not.toContain("data-guest-chat");
    expect(shellTag("admin", false)).not.toContain("data-guest-chat");
  });
});

describe("M-4936 guest sidebar & shell drift fixes (D1, D2, D3, D4, D5, D6, D10)", () => {
  async function mountShell(opts: {
    guest: boolean;
    instances: Record<string, unknown>[];
    storage?: Record<string, string>;
    url?: string;
  }) {
    vi.resetModules();
    const harness = await import("./helpers/app-harness.js");
    const pg = harness.page({
      url: opts.url ?? "http://127.0.0.1:19280/ui/chat/alpha",
      storage: { agend_tour_done: "1", ...(opts.storage ?? {}) },
    });
    mounted.push(pg);
    pg.document.documentElement.setAttribute("data-prefs", JSON.stringify({ rev: 1, values: {} }));
    if (opts.guest) {
      pg.document.body.setAttribute("data-tier", "guest");
      pg.document.body.setAttribute("data-guest-name", "Alice");
      pg.document.body.setAttribute("data-guest-platform", "discord");
    }
    (pg.window as any).AgendAuth = { canWrite: async () => !opts.guest, sessionEnded: () => false, onSessionEnd: () => () => {} };
    (globalThis as { fetch?: unknown }).fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });
    const { setLang } = await import("/assets/app-i18n.js" as string);
    setLang("en");
    const { startRouter } = await import("/assets/app-nav.js" as string);
    const { applyStatus, appStore } = await import("/assets/app-store.js" as string);
    const { Shell, PanelHeader, setNewInstanceOpener } = await import("/assets/app-shell.js" as string);
    const navMod = await import("/assets/instance-nav.js" as string);
    setNewInstanceOpener(() => {});
    appStore.set({ viewOnly: false });
    startRouter(pg.window);
    applyStatus({ instances: opts.instances });
    const Panel = () => harness.h("div", { class: "panel p-test" }, harness.h(PanelHeader, { title: "Test" }));
    await pg.mount(harness.h(Shell, { panels: new Map<string, unknown>([["chat", { Component: Panel }]]), onNewInstance: () => {} }));
    await settle(4);
    return { pg, navMod };
  }

  it("D1 & D2 (compact): sidebar shows real CLI & context % when present, omits fake Unknown/Unavailable when absent", async () => {
    const { pg, navMod } = await mountShell({
      guest: true,
      storage: { agend_sidebar_density: "compact" },
      instances: [
        { name: "alpha", display_name: "Alpha", status: "running", backend: "claude-code", model: "claude-opus-5-5", effort: "high", context_pct: 42 },
        { name: "bare", display_name: "Bare", status: "running" },
      ],
    });
    const alphaRow = pg.root.querySelector('[data-agent-row="alpha"]');
    const bareRow = pg.root.querySelector('[data-agent-row="bare"]');

    // Real values shown on alpha in compact layout
    expect(alphaRow.querySelector(".inst-cli")).not.toBeNull();
    expect(alphaRow.querySelector(".inst-ctx")?.textContent).toBe("42%");
    const alphaTip = alphaRow.querySelector("a.inst").getAttribute("title");
    expect(alphaTip).toContain("Backend: Claude Code");
    expect(alphaTip).toContain("Model: claude-opus-5-5");
    expect(alphaTip).toContain("Context: 42%");
    expect(alphaTip).toContain("Effort: high");

    // D1: bare row (no backend) renders no .inst-cli and no "Backend: Unknown" sr-only text
    expect(bareRow.querySelector(".inst-cli")).toBeNull();
    expect(bareRow.textContent).not.toContain("Backend: Unknown");

    // D2: bare tooltip omits absent Backend/Model/Context lines
    const bareTip = bareRow.querySelector("a.inst").getAttribute("title");
    expect(bareTip).not.toContain("Backend:");
    expect(bareTip).not.toContain("Model:");
    expect(bareTip).not.toContain("Context:");

    // Admin compatibility: explicit context_pct: null still prints Context: Unavailable
    expect(navMod.instanceTooltip({ name: "adm", status: "running", backend: "codex", model: "gpt-6.3", context_pct: null })).toContain("Context: Unavailable");
    // S-482: a Windows agent that runs once per message has no open CLI to report a share; a persistent one, and a share that is known, read as before.
    const windows = { name: "win", status: "running", backend: "claude-code", runtime: "windows", context_pct: null };
    expect(navMod.instanceTooltip(windows)).toContain("Context: not shown, because this agent runs once per message");
    expect(navMod.instanceTooltip({ ...windows, native_adapter: "pane" })).toContain("Context: Unavailable");
    expect(navMod.instanceTooltip({ ...windows, context_pct: 12 })).toContain("Context: 12%");
  });

  it("D1 (detailed): sidebar shows .av-cli & context % when backend present, omits .av-cli when backend absent", async () => {
    const { pg, navMod } = await mountShell({
      guest: true,
      instances: [
        { name: "alpha", display_name: "Alpha", status: "running", backend: "claude-code", context_pct: 42 },
        { name: "bare", display_name: "Bare", status: "running" },
      ],
    });
    navMod.setSidebarDensity("detailed");
    await settle(4);
    const alphaRow = pg.root.querySelector('[data-agent-row="alpha"]');
    const bareRow = pg.root.querySelector('[data-agent-row="bare"]');
    expect(alphaRow.querySelector(".av-cli")).not.toBeNull();
    expect(alphaRow.querySelector(".v-meta")?.textContent).toBe("42%");
    expect(bareRow.querySelector(".av-cli")).toBeNull();
    expect(bareRow.textContent).not.toContain("Backend: Unknown");
  });

  it("D3: guest filter menu omits 'Needs you' and ignores a stale saved status:['needs'] filter", async () => {
    const { pg } = await mountShell({
      guest: true,
      instances: [
        { name: "alpha", status: "running", backend: "claude-code" },
        { name: "beta", status: "running", backend: "codex" },
      ],
      storage: { agend_instance_filter: JSON.stringify({ q: "", status: ["needs"], cli: [] }) },
    });
    // Both agents remain visible (stale "needs" did not filter them out)
    const names = [...pg.root.querySelectorAll("#sidebar .inst-name")].map((e: any) => e.textContent.trim());
    expect(names).toEqual(["alpha", "beta"]);

    // Open the filter menu and verify "Needs you" is absent while Working/Idle remain
    const filterBtn = pg.root.querySelector("#sidebar .nav-filter-btn");
    expect(filterBtn).not.toBeNull();
    fire(filterBtn, "click");
    await settle(3);
    const chipTexts = [...pg.root.querySelectorAll(".nav-filter-menu label")].map((e: any) => e.textContent.trim());
    expect(chipTexts).not.toContain("Needs you");
    expect(chipTexts).toContain("working");
    expect(chipTexts).toContain("idle");
  });

  it("D4: guest omits single redundant 'Other' group header (even if collapsed in storage)", async () => {
    const { pg } = await mountShell({
      guest: true,
      instances: [
        { name: "alpha", status: "running", backend: "claude-code" },
        { name: "beta", status: "running", backend: "codex" },
      ],
      storage: { agend_instance_collapsed: JSON.stringify(["Other"]) },
    });
    expect(pg.root.querySelectorAll("#sidebar .v-group-head").length).toBe(0);
    expect([...pg.root.querySelectorAll("#sidebar .inst-name")].map((e: any) => e.textContent.trim())).toEqual(["alpha", "beta"]);
  });

  it("D4: guest keeps 'Other' group header when Favorites exist alongside it", async () => {
    const { pg } = await mountShell({
      guest: true,
      instances: [
        { name: "alpha", status: "running", backend: "claude-code" },
        { name: "beta", status: "running", backend: "codex" },
      ],
      storage: { agend_favorites: JSON.stringify(["alpha"]) },
    });
    const heads = [...pg.root.querySelectorAll("#sidebar .v-group-head")].map((e: any) => e.textContent.trim());
    expect(heads.length).toBe(2);
    expect(heads[0]).toContain("Favorites");
    expect(heads[1]).toContain("Other");
  });

  it("D5, D6 & D10: guest sidebar has dual collapse icons, Theme/Language prefs popover, and .shell.guest.in-agent", async () => {
    const { pg } = await mountShell({
      guest: true,
      instances: [{ name: "alpha", status: "running", backend: "claude-code" }],
    });
    // D5: dual collapse icons (.ic-sidebar + .ic-close)
    const collapseBtn = pg.root.querySelector("#sidebar .side-collapse");
    expect(collapseBtn?.querySelector(".ic-sidebar")).not.toBeNull();
    expect(collapseBtn?.querySelector(".ic-close")).not.toBeNull();

    // D6: PrefsPopover in .side-foot with ONLY theme and language selects
    const prefsPop = pg.root.querySelector("#sidebar .side-foot .prefs-pop");
    expect(prefsPop).not.toBeNull();
    expect(prefsPop.querySelector("#pref-theme")).not.toBeNull();
    expect(prefsPop.querySelector("#pref-lang")).not.toBeNull();
    expect(prefsPop.querySelector("#pref-names")).toBeNull();
    expect(prefsPop.querySelector("#pref-density")).toBeNull();
    expect(prefsPop.querySelector(".pop")?.getAttribute("data-trust")).toBe("popover");
    // Preserve #2101 trust invariant on guest-chip
    expect(pg.root.querySelector("#sidebar .guest-chip")?.getAttribute("data-trust")).toBeNull();

    // D10: .in-agent applied on .shell.guest when chat is open
    expect(pg.root.querySelector(".shell.guest.in-agent")).not.toBeNull();
  });
});

describe("M-4936 guest chat header, QuickActions guard, and D9 read-only composer", () => {
  async function mountChat(opts: {
    guest: boolean;
    readOnly?: boolean;
    width?: number;
    inst?: Record<string, unknown>;
    exec?: Record<string, string>;
  }) {
    vi.resetModules();
    // @ts-expect-error — JS app module
    await import("../src/ui/chat-render.js");
    const harness = await import("./helpers/app-harness.js");
    const width = opts.width ?? 1280;
    const mm = (q: string) => {
      const m = /max-width:\s*(\d+)px/.exec(q);
      return { matches: m ? width <= Number(m[1]) : false, addEventListener() {}, removeEventListener() {} };
    };
    const pg = harness.page({
      url: "http://127.0.0.1:19280/ui/chat/alpha",
      storage: { agend_tour_done: "1" },
    });
    mounted.push(pg);
    (globalThis as any).matchMedia = mm;
    (pg.window as any).matchMedia = mm;
    (globalThis as { fetch?: unknown }).fetch = async (url: string) => ({
      ok: true,
      status: 200,
      json: async () => (String(url).startsWith("/ui/history") ? { messages: [] } : {}),
      text: async () => "{}",
    });
    if (opts.guest) pg.document.body.setAttribute("data-tier", "guest");
    if (opts.readOnly) pg.document.body.setAttribute("data-guest-chat", "0");

    const { setLang } = await import("/assets/app-i18n.js" as string);
    setLang("en");
    const { startRouter } = await import("/assets/app-nav.js" as string);
    const { applyStatus, appStore } = await import("/assets/app-store.js" as string);
    const { Shell } = await import("/assets/app-shell.js" as string);
    const chat = await import("/ui/js/panel-chat.js" as string);
    chat.boot({ stream: { on() {} }, boot: null, deps: { fetch: (globalThis as any).fetch } });

    const inst = {
      name: "alpha",
      display_name: "Alpha",
      status: "running",
      backend: "claude-code",
      model: "claude-opus-5-5",
      effort: "high",
      context_pct: 85,
      ...(opts.inst ?? {}),
    };
    startRouter(pg.window);
    applyStatus({ instances: [inst] });
    if (opts.exec) appStore.set({ exec: opts.exec });

    await pg.mount(harness.h(Shell, {
      panels: new Map<string, any>([["chat", { load: async () => chat.ChatPanel }]]),
      onNewInstance: () => {},
    }));
    await settle(8);
    return pg;
  }

  it("desktop guest chat header shows read-only CLI, model, effort and context % with NO buttons or ▾, and QuickActions stays hidden at 85%", async () => {
    const pg = await mountChat({ guest: true, width: 1280 });
    const head = pg.root.querySelector(".p-chat > .panel-head");
    expect(head.querySelector(".chat-cli")?.textContent.replace(/\s+/g, " ").trim()).toContain("Claude Code · claude-opus-5-5");
    expect(head.querySelector(".chat-effort-readonly")?.textContent.trim()).toBe("high");
    expect(head.querySelector(".chat-ctx-readonly")?.textContent.trim()).toBe("85%");
    // No pickers, no ▾, no clickable hd-chip buttons
    expect(head.querySelectorAll("button.hd-chip").length).toBe(0);
    expect(head.querySelectorAll(".chat-model-entry").length).toBe(0);
    expect(head.textContent).not.toContain("▾");
    // QuickActions (Compact / Clear) MUST NOT render for guests even at 85%
    expect(pg.root.querySelector(".quick-actions")).toBeNull();
    // Normal guest (chat enabled) still has the composer
    expect(pg.root.querySelector(".composer-box")).not.toBeNull();
  });

  it("control: admin desktop chat keeps clickable pickers and renders QuickActions at 85%", async () => {
    const pg = await mountChat({ guest: false, width: 1280 });
    const head = pg.root.querySelector(".p-chat > .panel-head");
    expect(head.querySelectorAll("button.hd-chip").length).toBeGreaterThanOrEqual(3);
    expect(pg.root.querySelector(".quick-actions")).not.toBeNull();
  });

  it("D9: read-only guest (data-guest-chat='0') replaces composer with read-only notice and hides drop overlay & Stop", async () => {
    const pg = await mountChat({ guest: true, readOnly: true, width: 1280, exec: { alpha: "working" } });
    expect(pg.root.querySelector(".composer-box")).toBeNull();
    expect(pg.root.querySelector("textarea")).toBeNull();
    expect(pg.root.querySelector(".drop-overlay")).toBeNull();
    expect(pg.root.querySelector(".btn-stop")).toBeNull();
    const notice = pg.root.querySelector(".guest-readonly-notice");
    expect(notice?.textContent).toContain("You can read this chat. Sending messages is turned off for your access.");
  });
});

describe("M-4936 D7 (Trusted guest View transcript) & D8 (Guest Usage refresh hidden)", () => {
  it("D7: panel-view copies backend onto guest roster so scrolling up on Claude Code fetches ?transcript=1", async () => {
    vi.resetModules();
    const harness = await import("./helpers/app-harness.js");
    const pg = harness.page({ url: "http://127.0.0.1:19280/ui/view/alpha", storage: { agend_tour_done: "1" } });
    mounted.push(pg);
    pg.document.body.setAttribute("data-tier", "guest");
    pg.document.body.setAttribute("data-guest-level", "trusted");

    const urls: string[] = [];
    (globalThis as { fetch?: unknown }).fetch = async (url: string) => {
      urls.push(String(url));
      if (String(url).includes("transcript=1")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "Content-Type": "application/json" }),
          json: async () => ({ view_history: 1, supported: true, items: [], hasMore: false }),
          text: async () => "{}",
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ "X-Pane-Cols": "80", "X-Pane-Rows": "24" }),
        json: async () => ({}),
        text: async () => "hello\n".repeat(40),
      };
    };

    (globalThis as any).getComputedStyle = () => ({ fontFamily: "monospace", fontSize: "14px" });
    const { applyStatus } = await import("/assets/app-store.js" as string);
    const { ViewPanel } = await import("/assets/panel-view.js" as string);
    applyStatus({ instances: [{ name: "alpha", display_name: "Alpha", status: "running", backend: "claude-code" }] });

    await pg.mount(harness.h(ViewPanel, { route: { panel: "view", instance: "alpha" } }));
    await settle(6);

    const earlierBtn = pg.root.querySelector(".v-term-earlier") as any;
    expect(earlierBtn).not.toBeNull();
    fire(earlierBtn, "click");
    await vi.waitFor(() => {
      expect(urls.some((u) => u.includes("/api/pane/alpha") && u.includes("transcript=1"))).toBe(true);
    }, { timeout: 3000 });
  });

  const mountUsage = async (guest: boolean) => {
    vi.resetModules();
    const harness = await import("./helpers/app-harness.js");
    const pg = harness.page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
    mounted.push(pg);
    if (guest) pg.document.body.setAttribute("data-tier", "guest");
    (globalThis as { fetch?: unknown }).fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        providers: [{ id: "claude-code", backend: "claude-code", name: "Claude Code", metrics: [{ label: "5-hour", pct: 20 }] }],
        updatedAt: Date.now(),
      }),
    });
    const { setLang } = await import("/assets/app-i18n.js" as string);
    setLang("en");
    const { UsageDialog } = await import("/assets/usage-dialog.js" as string);
    await pg.mount(harness.h(UsageDialog, { onClose: () => {} }));
    await settle(6);
    return pg;
  };

  it("D8: UsageDialog hides footer Refresh button on guest page", async () => {
    const guestPg = await mountUsage(true);
    const guestBtns = [...guestPg.root.querySelectorAll(".u-foot button")].map((b: any) => b.textContent.trim());
    expect(guestBtns).not.toContain("Refresh");
  });

  it("D8 (control): UsageDialog keeps footer Refresh button on admin page", async () => {
    const adminPg = await mountUsage(false);
    const adminBtns = [...adminPg.root.querySelectorAll(".u-foot button")].map((b: any) => b.textContent.trim());
    expect(adminBtns).toContain("Refresh");
  });
});
