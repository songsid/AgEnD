/**
 * M-4327: a Windows agent's own pages agree with its Chat. Its status frame says what it has (capabilities: no terminal,
 * no usage — fleet-manager's native-pane row); Chat honoured that, while Log, Details and View drew the page switch and
 * the Usage button with no record, which meant "everything": a View tab that shifted Log's place, a dead Usage button,
 * and a View that opened a blank terminal. Their titles and the chat's working line also used the raw instance name
 * where Chat shows the display name. The real Shell, router, store and panels in the mini DOM; fetch is a fake.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { installDom } from "./helpers/mini-dom.js";

const mounted: AppPage[] = [];
let calls: string[] = [];
const WIN = "windows-5fae20e7-d399-466a-9f5e-699d6a95a08e";
const live = (name: string, o: Record<string, unknown> = {}) => ({ name, status: "running", backend: "claude-code", model: "opus", context_pct: 10, tags: [], execution_state: "idle", ...o });
const windowsAgent = (o: Record<string, unknown> = {}) => live(WIN, { runtime: "windows", native_adapter: "pane", display_name: "win-codex-cu", backend: "codex", context_pct: null,
  capabilities: { chat: true, settings: true, pause: true, cancel: true, teams: true, schedules: true, delegation: true, mcp: true,
    commands: true, effort: false, log: true, details: true, channels: false, terminal: false, attachments: false, usage: false, send_while_busy: true }, ...o });
const INSTANCES = () => [live("web-dev"), windowsAgent()];

async function fakeFetch(url: string, init: { method?: string } = {}) {
  const m = init.method || "GET";
  calls.push(`${m} ${url}`);
  const body: unknown = url === "/api/profiles"
    ? [{ instance_name: "web-dev", status: "running", backend: "claude-code", tags: [] },
      { instance_name: WIN, display_name: "win-codex-cu", status: "running", backend: "codex", tags: [], capabilities: { terminal: false, usage: false } }]
    : m === "POST" ? { ok: true } : {};
  return { ok: true, status: 200, json: async () => structuredClone(body), text: async () => JSON.stringify(body) };
}

let chat: any, details: any, log: any, view: any;
beforeAll(async () => {
  // @ts-expect-error — a JS module of the app, with no types
  await import("../src/ui/chat-render.js");
  // @ts-expect-error — a JS module of the app, with no types
  await import("../src/ui/preview.js");
  const base = installDom({ storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fakeFetch;
  // @ts-expect-error — a JS module of the app, with no types
  chat = await import("../src/ui/panel-chat.js");
  // @ts-expect-error — a JS module of the app, with no types
  details = await import("../src/ui/panel-details.js");
  // @ts-expect-error — a JS module of the app, with no types
  log = await import("../src/ui/panel-log.js");
  // @ts-expect-error — a JS module of the app, with no types
  view = await import("../src/ui/shared/panel-view.js");
  chat.boot({ stream: { on() {} }, boot: null, deps: { fetch: () => new Promise(() => {}) } });
  base.restore();
});
afterEach(async () => {
  for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
  (await import("/assets/app-store.js")).appStore.set({ viewOnly: false });
  calls = [];
});

const PANELS = () => new Map<string, unknown>([
  ["chat", { load: async () => chat.ChatPanel }], ["details", { load: async () => details.DetailsPanel }], ["log", { load: async () => log.LogPanel }],
  ["view", { load: async () => view.ViewPanel }], ["fleet", { Component: () => h("div", { class: "stub-fleet" }, "fleet") }],
  ["settings", { Component: () => h("div", { class: "stub-settings" }, "settings") }], ["needs", { Component: () => h("div", { class: "stub-needs" }, "needs") }],
]);
async function app(path: string, instances: unknown[] = INSTANCES(), opts: { viewOnly?: boolean; guest?: "chat" | "trusted" } = {}) {
  const pg = page({ url: `http://127.0.0.1:19280${path}`, storage: { agend_tour_done: "1" } });
  if (opts.guest) {
    pg.document.body.setAttribute("data-tier", "guest"); pg.document.body.setAttribute("data-guest-name", "Alice"); pg.document.body.setAttribute("data-guest-platform", "discord");
    if (opts.guest === "trusted") pg.document.body.setAttribute("data-guest-level", "trusted");
  }
  mounted.push(pg);
  (globalThis as any).fetch = fakeFetch;
  const { startRouter } = await import("/assets/app-nav.js");
  const { applyStatus } = await import("/assets/app-store.js");
  const { Shell } = await import("/assets/app-shell.js");
  startRouter(pg.window);
  applyStatus({ instances, usage_offered: true });
  if (opts.viewOnly) (await import("/assets/app-store.js")).appStore.set({ viewOnly: true });
  await pg.mount(h(Shell, { panels: PANELS(), onNewInstance() {} }));
  await settle(8);
  return pg;
}
const route = async () => (await import("/assets/app-nav.js")).navStore.get().route;
const sw = (pg: AppPage) => pg.root.querySelectorAll(".inst-switch a.seg-item").map((a: any) => a.textContent);
const title = (pg: AppPage) => pg.root.querySelector(".panel h1, .panel .ph-title, .panel header h1")?.textContent?.trim();
const usageButtons = (pg: AppPage) => pg.root.querySelectorAll(".panel .hd-usage").length;

describe("M-4327: a Windows agent's Log, Details and View follow what its status frame says it has", () => {
  it("Log: the switch is Chat's (no View), there is no Usage, and the title is the display name", async () => {
    const pg = await app(`/ui/log/${WIN}`);
    expect(sw(pg)).toEqual(["Chat", "Log", "Settings"]);
    expect(usageButtons(pg)).toBe(0);
    expect(pg.root.querySelector(".p-log")?.textContent).toContain("win-codex-cu");
    expect(pg.root.querySelector(".p-log header")?.textContent ?? pg.root.querySelector(".p-log")?.textContent).not.toContain(WIN);
  });

  it("Details: the same switch, no Usage, and the display name as its title", async () => {
    const pg = await app(`/ui/fleet/agent/${WIN}`);
    expect(sw(pg)).toEqual(["Chat", "Log", "Settings"]);
    expect(usageButtons(pg)).toBe(0);
    expect(pg.document.title).toContain("win-codex-cu");
    expect(pg.document.title).not.toContain(WIN);
  });

  it("View: an agent with no terminal goes to its Chat, and no terminal is opened", async () => {
    await app(`/view/${WIN}`);
    await settle(8);
    expect((await route()).panel).toBe("chat");
    expect((await route()).instance).toBe(WIN);
    expect(calls.some(c => c.includes("/pane") || c.includes("/terminal") || c.includes("/ui/view/"))).toBe(false);
  });

  it("View, roster first: before the status frame lists the agent, View's roster alone keeps the terminal shut", async () => {
    await app(`/view/${WIN}`, [live("web-dev")]);
    await settle(8);
    expect((await route()).panel).toBe("chat");
    expect(calls.some(c => c.includes("/pane") || c.includes("/terminal") || c.includes("/ui/view/"))).toBe(false);
  });

  it("View's anonymous reader (no status frame, no Chat) stays in View and is told the agent has no terminal", async () => {
    const pg = await app(`/view/${WIN}`, [], { viewOnly: true });
    await settle(8);
    expect((await route()).panel).toBe("view");
    const body = pg.root.querySelector(".p-view")?.textContent ?? "";
    expect(body).toContain("This agent runs on Windows");
    expect(body).toContain("A Windows agent has no terminal to show here.");
    expect(calls.some(c => c.includes("/pane") || c.includes("/terminal") || c.includes("/ui/view/"))).toBe(false);
  });

  it("control: View's anonymous reader still gets a Linux agent's terminal view", async () => {
    const pg = await app("/view/web-dev", [], { viewOnly: true });
    await settle(8);
    expect((await route()).panel).toBe("view");
    expect(pg.root.querySelector(".p-view")?.textContent ?? "").not.toContain("This agent runs on Windows");
  });

  // Prism r2: a guest's page reads only its projected status frame (guestStatus), never /api/profiles.
  const guestFrame = async () => (await import("../src/web-guest-access.js")).guestStatus({ instances: INSTANCES() }, new Set(["web-dev", WIN])).instances;

  it("the guest projection passes a Windows agent's terminal and usage booleans, and nothing else of its runtime", async () => {
    const rows = Object.fromEntries((await guestFrame()).map(r => [r.name as string, r]));
    expect(rows[WIN].capabilities).toEqual({ terminal: false, usage: false });
    expect(rows[WIN].runtime).toBeUndefined();
    expect(rows["web-dev"].capabilities).toBeUndefined();
  });

  it("a trusted guest's View of a Windows agent goes to its chat, never a terminal", async () => {
    await app(`/view/${WIN}`, await guestFrame(), { guest: "trusted" });
    await settle(8);
    expect((await route()).panel).toBe("chat");
    expect(calls.some(c => c.includes("/pane") || c.includes("/terminal") || c.includes("/ui/view/"))).toBe(false);
  });

  it("control: a trusted guest's View of a Linux agent stays in View", async () => {
    const pg = await app("/view/web-dev", await guestFrame(), { guest: "trusted" });
    await settle(8);
    expect((await route()).panel).toBe("view");
    expect(pg.root.querySelector(".p-view")?.textContent ?? "").not.toContain("This agent runs on Windows");
  });

  it("a Chat-level guest keeps its own View answer (Trusted access needed), for a Windows agent too", async () => {
    const pg = await app(`/view/${WIN}`, await guestFrame(), { guest: "chat" });
    await settle(8);
    expect((await route()).panel).toBe("view");
    const body = pg.root.querySelector(".p-view .panel-body")?.textContent ?? "";
    expect(body).toContain("Watching needs Trusted access");
    expect(body).not.toContain("This agent runs on Windows");
    expect(calls.some(c => c.includes("/pane") || c.includes("/terminal") || c.includes("/ui/view/"))).toBe(false);
  });

  it("Chat: the switch and its header agree with the other pages", async () => {
    const pg = await app(`/ui/chat/${WIN}`);
    expect(sw(pg)).toEqual(["Chat", "Log", "Settings"]);
    expect(usageButtons(pg)).toBe(0);
  });

  it("Chat's working line names the agent as its header does", async () => {
    const pg = await app(`/ui/chat/${WIN}`, [live("web-dev"), windowsAgent({ execution_state: "working", state: "working" })]);
    const bar = pg.root.querySelector(".work-bar")?.textContent ?? "";
    expect(bar).toContain("win-codex-cu");
    expect(bar).not.toContain(WIN);
  });

  it("control: a Linux agent keeps View and Usage on its Log page", async () => {
    const pg = await app("/ui/log/web-dev");
    expect(sw(pg)).toEqual(["Chat", "View", "Log", "Settings"]);
    expect(usageButtons(pg)).toBe(1);
  });
});
