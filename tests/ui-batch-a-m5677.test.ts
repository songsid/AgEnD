import { afterEach, describe, expect, it, vi } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";

const text = (el: any) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

let active: AppPage | null = null;
const realFetch = (globalThis as { fetch?: unknown }).fetch;
const realConfirm = (globalThis as { confirm?: unknown }).confirm;

afterEach(async () => {
  if (active) {
    const i18n = await import("/assets/app-i18n.js") as any;
    i18n.setLang("en", { store: false });
    await active.unmount();
    active.restore();
    active = null;
  }
  (globalThis as { fetch?: unknown }).fetch = realFetch;
  (globalThis as { confirm?: unknown }).confirm = realConfirm;
});

describe("M-5677 UI/UX batch A (items 28.1, 24.3, 13.2, 15.2, 26.3, 14.3, 14.2)", () => {
  it.each(["en", "zh-TW"] as const)("28.1 Fleet → Cache shows Calculating… during initial scan with 0 analysed (%s)", async (lang) => {
    active = page({ url: "http://127.0.0.1:19280/ui/fleet/cache" });
    const i18n = await import("/assets/app-i18n.js") as any;
    i18n.setLang(lang, { store: false });
    const { CacheReport } = await import("/ui/js/fleet-cache.js") as any;

    const initialReport = {
      window: "7d", from: 0, to: 1, pricesChecked: "2026-10-09", priceSources: [],
      scanning: { active: true, caughtUp: false, pendingBytes: 0, pendingFiles: 0 },
      fleet: { expiryCost: 0, saving: 0, recommended: 0, analysed: 0, priced: true },
      instances: [{ name: "a1", backend: "claude-code", status: "no_data" }],
    };
    await active.mount(h(CacheReport, { report: initialReport, win: "7d", setWin: () => {}, refresh: () => {} }));
    await settle(4);
    const want = lang === "en" ? "Calculating…" : "計算中…";
    const vals = active.root.querySelectorAll(".ch-fleet .ch-metric dd").map(text);
    expect(vals).toEqual([want, want, want]);

    await active.unmount();
    const doneReport = { ...initialReport, scanning: { active: false, caughtUp: true, pendingBytes: 0, pendingFiles: 0 } };
    await active.mount(h(CacheReport, { report: doneReport, win: "7d", setWin: () => {}, refresh: () => {} }));
    await settle(4);
    const doneVals = active.root.querySelectorAll(".ch-fleet .ch-metric dd").map(text);
    expect(doneVals).toEqual(["$0", "$0", lang === "en" ? "0 of 0" : "0 個中的 0 個"]);
  });

  it.each(["en", "zh-TW"] as const)("24.3 Fleet → Tasks puts unchecked warning and View checklist beside Confirm done (%s)", async (lang) => {
    active = page({ url: "http://127.0.0.1:19280/ui/fleet/tasks" });
    const i18n = await import("/assets/app-i18n.js") as any;
    i18n.setLang(lang, { store: false });
    const { AskCard } = await import("/ui/js/fleet-task-command.js") as any;

    const opened: string[] = [];
    const card = {
      id: "M-9", status: "review", priority: "normal", title: "Verify cache wrap", assignee: "dev",
      result: "Done", acceptance: [{ text: "Check mobile", done: false }],
    };
    await active.mount(h(AskCard, {
      card, files: [], writable: true, busy: false,
      onReply: async () => true, onConfirm: async () => {}, onSendBack: async () => {},
      onPeek: () => {}, onDetails: (id: string) => opened.push(id),
    }));
    await settle(4);

    const foot = active.root.querySelector(".cmd-ask-foot");
    expect(text(foot.querySelector(".cmd-ask-gap"))).toBe(lang === "en" ? "1 item unchecked" : "尚有 1 項未勾選");
    const openBtn = foot.querySelector(".cmd-ask-check-open");
    expect(text(openBtn)).toBe(lang === "en" ? "View checklist" : "查看清單");
    expect(active.root.querySelector(".cmd-ask-body .cmd-ask-gap")).toBeNull();
    openBtn.click();
    expect(opened).toEqual(["M-9"]);

    await active.unmount();
    await active.mount(h(AskCard, {
      card: { ...card, acceptance: [{ text: "A", done: false }, { text: "B", done: false }] },
      files: [], writable: true, busy: false,
      onReply: async () => true, onConfirm: async () => {}, onSendBack: async () => {},
      onPeek: () => {}, onDetails: () => {},
    }));
    await settle(4);
    expect(text(active.root.querySelector(".cmd-ask-foot .cmd-ask-gap"))).toBe(lang === "en" ? "2 items unchecked" : "尚有 2 項未勾選");
  });

  it.each(["en", "zh-TW"] as const)("13.2 Settings → Agents moves Stop into More menu with consequence hint; keeps Pause and Start inline (%s)", async (lang) => {
    active = page({ url: "http://127.0.0.1:19280/settings/agents" });
    const i18n = await import("/assets/app-i18n.js") as any;
    i18n.setLang(lang, { store: false });
    const stops: string[] = [];
    (globalThis as { fetch?: unknown }).fetch = async (url: string, init: any = {}) => {
      const p = new URL(url, "http://127.0.0.1:19280").pathname;
      let body: any = {};
      if (p === "/api/settings/schema") body = { provider_secrets: false, impacts: {}, order: ["now", "instance", "fleet"] };
      else if (p === "/api/settings/fleet/raw") body = {
        defaults: { backend: "claude-code", model: "sonnet" },
        instances: {
          "run-a": { backend: "claude-code" },
          "stop-b": { backend: "claude-code" },
        },
        teams: {},
        channels: [],
      };
      else if (p === "/api/fleet") body = {
        version: "2.5.0-beta.13",
        instances: [
          { name: "run-a", status: "running", backend: "claude-code" },
          { name: "stop-b", status: "stopped", backend: "claude-code" },
        ],
      };
      else if (p === "/api/settings/classic") body = { defaults: {}, channels: {} };
      else if (["/api/settings/connections", "/api/profiles", "/api/settings/pending"].includes(p)) body = [];
      else if (p === "/ui/backend-login") body = { targets: [], login: null };
      else if (p === "/stop/run-a" && init.method === "POST") { stops.push(p); body = { ok: true }; }
      return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
    };
    const { SettingsPanel } = await import("/ui/js/panel-settings.js") as any;
    const nav = await import("/assets/app-nav.js") as any;
    nav.startRouter(active.window);
    await active.mount(h(SettingsPanel, { route: { panel: "settings", section: "agents" }, navKey: `settings:agents|${lang}` }));
    await settle(10);

    const rows = active.root.querySelectorAll(".s-agent-row");
    const runRow = rows.find((r: any) => text(r.querySelector(".s-name")) === "run-a");
    const stopRow = rows.find((r: any) => text(r.querySelector(".s-name")) === "stop-b");
    const inlineRunLabels = runRow.querySelectorAll(".s-actions > button").map(text);
    expect(inlineRunLabels).toContain(lang === "en" ? "Pause" : "暫停");
    expect(inlineRunLabels).not.toContain(lang === "en" ? "Stop" : "停止");
    const inlineStopLabels = stopRow.querySelectorAll(".s-actions > button").map(text);
    expect(inlineStopLabels).toContain(lang === "en" ? "Start" : "啟動");

    runRow.querySelector(".s-agent-menu button[aria-haspopup='menu']").click();
    await settle(4);
    const stopItem = runRow.querySelector(".s-agent-stop");
    expect(stopItem).toBeTruthy();
    expect(text(stopItem)).toContain(lang === "en" ? "Stop agent" : "停止 Agent");
    expect(text(stopItem.querySelector(".menu-item-hint"))).toBe(
      lang === "en" ? "Ends the running process; won't reply until started again." : "結束執行中的程序，重新啟動前不會回覆。",
    );
    expect(runRow.querySelector(".s-agent-menu [role='separator']")).toBeTruthy();
    const C = await import("/assets/ui-confirm.js") as any;
    (globalThis as { confirm?: unknown }).confirm = undefined;
    stopItem.click();
    await settle(4);
    expect(stops).toEqual([]);
    const q = C.confirmStore.get().queue[0];
    expect(q?.message).toBe(lang === "en" ? "Stop run-a? This interrupts any work in progress." : "要停止 run-a 嗎？進行中的工作會中斷。");
    C.answerConfirm(q.id, true);
    await settle(6);
    expect(stops).toEqual(["/stop/run-a"]);
  });

  it("15.2 Settings → AI accounts puts Disconnect separated at the end of the More menu", async () => {
    active = page({ url: "http://127.0.0.1:19280/settings/accounts" });
    (globalThis as { fetch?: unknown }).fetch = async (url: string) => {
      const p = new URL(url, "http://127.0.0.1:19280").pathname;
      if (p === "/ui/accounts") {
        return {
          ok: true, status: 200,
          json: async () => ({
            clis: [{
              backend: "claude-code", profiles: true, fleetDefault: null,
              rows: [{
                backend: "claude-code", profile: null, state: "usable", signIn: true,
                scope: { kind: "host" }, identity: { email: "ex***@example.com" },
                usedBy: { agents: ["dev"], classic: [], fleetDefault: true }, usageGroups: [],
              }],
            }],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };
    const A = await import("/ui/js/accounts-view.js") as any;
    const S = await import("/ui/js/backend-signin.js") as any;
    A.accountsStore.set({ loaded: false, failed: false, view: null });
    S.signInStore.set({ loaded: false, login: null, targets: [], structured: null });
    await active.mount(h(A.AccountsView, { instances: { dev: {} }, stageAgent: () => {}, stageDefault: () => {}, onViewUsage: () => {} }));
    await settle(8);

    const row = active.root.querySelector('.s-account-row[data-account="default"]');
    const inlineButtons = row.querySelectorAll(".s-actions > button").map(text);
    expect(inlineButtons).toEqual(["Reconnect", "Move agents here", "View usage"]);
    expect(row.querySelector(".s-account-signout")).toBeNull();
    row.querySelector(".s-account-menu button[aria-haspopup='menu']").click();
    await settle(4);
    const items = row.querySelectorAll(".s-account-menu [role='menuitem']");
    expect(items.map((el: any) => el.className)).toEqual([
      expect.stringContaining("s-account-switch"),
      expect.stringContaining("s-account-signout"),
    ]);
    expect(items[1].className).toContain("danger");
    expect(row.querySelector(".s-account-menu [role='separator']")).toBeTruthy();
  });

  it.each(["en", "zh-TW"] as const)("26.3 Fleet → Teams moves Delete into More menu and shows team name in confirmation (%s)", async (lang) => {
    active = page({ url: "http://127.0.0.1:19280/ui/fleet/teams" });
    const i18n = await import("/assets/app-i18n.js") as any;
    i18n.setLang(lang, { store: false });
    const deletes: string[] = [];
    (globalThis as { fetch?: unknown }).fetch = async (url: string, init: any = {}) => {
      const p = new URL(url, "http://127.0.0.1:19280").pathname;
      if (init.method === "DELETE") { deletes.push(p); return { ok: true, status: 200, json: async () => ({ ok: true }) }; }
      return { ok: true, status: 200, json: async () => ({ teams: { "core-team": { members: ["alpha"] } } }) };
    };
    const { FleetPanel } = await import("/ui/js/panel-fleet.js") as any;
    const C = await import("/assets/ui-confirm.js") as any;
    (globalThis as { confirm?: unknown }).confirm = undefined;
    await active.mount(h(FleetPanel, { route: { panel: "fleet", tab: "teams" }, navKey: `fleet:teams|${lang}` }));
    await settle(6);

    const row = active.root.querySelector(".rows .row-item");
    expect(row.querySelector("button.danger")).toBeNull();
    row.querySelector(".team-menu button[aria-haspopup='menu']").click();
    await settle(4);
    const delItem = row.querySelector(".team-delete.danger");
    expect(delItem).toBeTruthy();
    delItem.click();
    await settle(4);
    const q = C.confirmStore.get().queue[0];
    expect(q?.message).toBe(lang === "en" ? "Delete team “core-team”?" : "確定刪除團隊「core-team」嗎？");
    C.answerConfirm(q.id, true);
    await settle(6);
    expect(deletes).toEqual(["/ui/teams/core-team"]);
  });

  it.each(["en", "zh-TW"] as const)("14.3 RuntimeUpdateNotice offers Check again first and puts reinstall inside Troubleshooting when unknown (%s)", async (lang) => {
    active = page({ url: "http://127.0.0.1:19280/settings/runtimes" });
    const i18n = await import("/assets/app-i18n.js") as any;
    i18n.setLang(lang, { store: false });
    const { RuntimeUpdateNotice } = await import("/ui/js/runtime-update-status.js") as any;

    const onRefresh = vi.fn();
    const onRepair = vi.fn();
    const machine = {
      id: "m1", name: "Example-PC", status: "online", bootId: "b1", generation: 1,
      runtimeInfo: { version: "2.4.0", capabilities: ["exec"] }, updateReport: null,
    };
    await active.mount(h(RuntimeUpdateNotice, { machine, onRepair, onRefresh, refreshing: false }));
    await settle(4);

    const recheck = active.root.querySelector(".runtime-update-recheck");
    expect(text(recheck)).toBe(lang === "en" ? "Check again" : "重新檢查");
    recheck.click();
    expect(onRefresh).toHaveBeenCalledTimes(1);

    const details = active.root.querySelector("details.runtime-update-troubleshoot");
    expect(details).toBeTruthy();
    expect(details.open).toBe(false);
    expect(text(details.querySelector("summary"))).toBe(lang === "en" ? "Troubleshooting" : "疑難排解");
    expect(text(details.querySelector(".note"))).toContain(lang === "en" ? "older Runtime" : "舊版 Runtime");
    const repairBtn = details.querySelector(".runtime-update-repair");
    expect(text(repairBtn)).toBe(lang === "en" ? "Show reinstall command" : "顯示重新安裝指令");
    repairBtn.click();
    expect(onRepair).toHaveBeenCalledTimes(1);
  });

  it.each(["en", "zh-TW"] as const)("14.2 Settings → Runtimes tags env-locked switch and tucks technical steps in collapsed disclosure (%s)", async (lang) => {
    active = page({ url: "http://127.0.0.1:19280/settings/runtimes" });
    const i18n = await import("/assets/app-i18n.js") as any;
    i18n.setLang(lang, { store: false });
    (globalThis as { fetch?: unknown }).fetch = async (url: string) => {
      const p = new URL(url, "http://127.0.0.1:19280").pathname;
      if (p === "/api/settings/runtimes") {
        return {
          ok: true, status: 200,
          json: async () => ({
            switches: {
              windows_cli: { on: false, configured: false, environment: "off" },
              remote_runtime: { on: false, configured: false, environment: null },
            },
            max_agents_per_machine: { value: 4, min: 1, max: 16, default: 4 },
            local_origin: "http://127.0.0.1:19280",
          }),
        };
      }
      if (p === "/ui/runtimes") return { ok: true, status: 200, json: async () => ({ enabled: true, machines: [], linuxMachines: [] }) };
      return { ok: true, status: 200, json: async () => ({}) };
    };
    const { RuntimesPanel } = await import("/ui/js/panel-runtimes.js") as any;
    const catalog = await import("/ui/js/runtime-catalog.js") as any;
    catalog.forgetRuntimeCatalog();
    await active.mount(h(RuntimesPanel, { navKey: `runtimes-env|${lang}` }));
    await settle(10);

    const sw = active.root.querySelector('[data-switch="windows_cli"]');
    expect(sw.querySelector("input").disabled).toBe(true);
    expect(text(sw.querySelector(".runtime-switch-env-tag"))).toBe(lang === "en" ? "Controlled by environment" : "由環境設定控制");
    const details = sw.querySelector("details.runtime-switch-env-details");
    expect(details).toBeTruthy();
    expect(details.open).toBe(false);
    expect(text(details.querySelector("summary"))).toBe(lang === "en" ? "How to change" : "如何變更");
    expect(text(details.querySelector(".runtime-switch-env"))).toContain("AGEND_WINDOWS_CLI=0");
  });
});
