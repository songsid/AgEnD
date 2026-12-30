/**
 * S-341: the "Only AgEnD connectors" switch in an agent's Tools & modes card (in S-340's slot), as rendered, and the
 * launch check's status it shows: from /api/fleet `connectors_only`, said in the person's language. No Fleet, CLI or pane.
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { connectorsOnlyLive, connectorsOnlyStatus, writeConnectorsOnlyStatus } from "../src/agend-connectors-only.js";
// @ts-expect-error — a JS module of the app, with no types
import { agentForm, agentPatch, onlyAgendConnectorsOf } from "../src/ui/settings-model.js";

const mounted: AppPage[] = [];
afterEach(async () => { for (const pg of mounted.splice(0)) { await pg.unmount(); pg.restore(); } });

async function load(language: string) {
  const pg = page({ url: "http://127.0.0.1:19280/settings/agents", storage: { agend_tour_done: "1" } }); mounted.push(pg);
  const i18n = await import("/assets/app-i18n.js"); i18n.setLang(language, { store: false });
  const row = await import("/ui/js/agent-connectors-row.js");
  const only = await import("/ui/js/agent-connectors-only.js");
  return { pg, row, only };
}
const FLEET = { defaults: {}, mcp_servers: { wiki: { type: "stdio", display_name: "Wiki", command: "x" } } };

describe("the status lines under the switch", () => {
  it("say what the last launch found, once it was checked, and that a change applies at the restart", async () => {
    const { only } = await load("en");
    const lines = (on: boolean, saved: boolean, live: unknown, _backend?: string) => only.connectorsOnlyLines({ on, saved, live });
    expect(lines(false, false, null)).toEqual([]);
    expect(lines(true, false, null)).toEqual(["Applies when this agent restarts."]);
    expect(lines(false, true, { state: "active" })).toEqual(["Applies when this agent restarts."]);
    expect(lines(false, false, { state: "active" })).toEqual(["Applies when this agent restarts."]);   // off, still running with it on
    expect(lines(true, true, null)).toEqual(["AgEnD checks it when this agent next starts."]);
    expect(lines(true, true, null, "grok")).toEqual(["AgEnD checks it when this agent next starts."]);   // no list of CLIs here (Fable F1)
    expect(lines(true, true, { state: "unsupported" }, "grok")).toEqual(["Not applied: this AI tool loads its own MCP servers too."]);
    expect(lines(true, true, { state: "active", left_out: ["git", "wiki"] })).toEqual([
      "Checked at the last launch: this agent loads only AgEnD connectors.", "Left out at the last launch: git, wiki."]);
    expect(lines(true, true, { state: "partly", still_loads: ["fs"], left_out: [] })).toEqual(["Partly applied. These still load because AgEnD can't switch them off: fs."]);
    expect(lines(true, true, { state: "not-verified", left_out: [] })).toEqual(["Not verified: AgEnD couldn't read the AI tool's server list at the last launch."]);
    expect(lines(true, true, { state: "not-applied", code: "managed_mcp" }, "claude-code")[0]).toMatch(/^Not applied: the AgEnD computer has a managed MCP setup/);
    expect(lines(true, true, { state: "not-applied", code: "kiro_resume" }, "kiro-cli")[0]).toMatch(/^Not applied: this resumed conversation keeps its saved Kiro agent/);
    expect(lines(true, true, { state: "not-applied", code: "kiro_shared", left_out: ["x"] }, "kiro-cli")).toEqual(["Not applied: this kiro-cli launch uses the shared MCP file, so its own servers load too."]);
    expect(lines(true, true, { state: "not-applied", code: "other" }, "kiro-cli")).toEqual(["Not applied at the last launch."]);
    expect(lines(true, true, { state: "unsupported" }, "codex")).toEqual(["Not applied: this AI tool loads its own MCP servers too."]);
  });
});

describe("the switch in the Tools & modes card", () => {
  it.each(["en", "zh-TW"])("sits in S-340's slot with the all-or-nothing hint and saves as only_agend_connectors (%s)", async (language) => {
    const { pg, row } = await load(language);
    const sets: Array<[string, unknown]> = [];
    const live = { backend: "codex", connectors_only: { state: "active", still_loads: [], left_out: ["git"], checked_at: "2026-12-08T00:00:00Z" } };
    await pg.mount(h(row.AgentConnectorsRow, { fleet: FLEET, inst: { only_agend_connectors: true }, live,
      f: { only_agend_connectors: true, mcp_servers_in_hub_answers: false }, set: (key: string) => (v: unknown) => sets.push([key, v]) }));
    const slot = pg.root.querySelector("[data-slot=only-agend-connectors]") as any;
    const box = slot.querySelector("input[type=checkbox]") as any;
    expect(box.checked).toBe(true);
    const text = slot.textContent;
    expect(text).toContain(language === "en" ? "Only AgEnD connectors" : "只用 AgEnD 連接器");
    expect(text).toContain(row.ONLY_HINT());
    expect(text).toContain(language === "en" ? "Checked at the last launch: this agent loads only AgEnD connectors." : "上次啟動時已檢查：這個 Agent 只載入 AgEnD 連接器。");
    expect(text).toContain(language === "en" ? "Left out at the last launch: git." : "上次啟動時未載入：git。");
    expect(text).not.toContain("agentConnectorsOnly.");
    if (language === "zh-TW") { expect(text).not.toContain("您"); expect(text).not.toContain("；"); }
    box.checked = false; fire(box, "change"); await settle();
    expect(sets).toEqual([["only_agend_connectors", false]]);
  });

  it("every zh-TW status line is translated, with no semicolons", async () => {
    const { only } = await load("zh-TW");
    const all = [null, { state: "active", left_out: ["a"] }, { state: "partly", still_loads: ["a"] }, { state: "not-verified" },
      { state: "not-applied", code: "managed_mcp" }, { state: "not-applied", code: "kiro_shared" }, { state: "not-applied", code: "kiro_resume" },
      { state: "not-applied" }, { state: "unsupported" }].flatMap(live => only.connectorsOnlyLines({ on: true, saved: true, live }));
    all.push(...only.connectorsOnlyLines({ on: true, saved: false, live: null }));
    for (const line of all) { expect(line).toMatch(/[一-鿿]/); expect(line).not.toContain("；"); expect(line).not.toContain("agentConnectorsOnly."); }
  });
});

describe("the form: the agent's own value, else the Fleet default's; written only when changed", () => {
  it("C23: an existing agent is off, a new fleet's default is on, and a toggle writes the agent's own key", () => {
    expect(onlyAgendConnectorsOf({}, {})).toBe(false);
    expect(onlyAgendConnectorsOf({}, { only_agend_connectors: true })).toBe(true);
    expect(onlyAgendConnectorsOf({ only_agend_connectors: false }, { only_agend_connectors: true })).toBe(false);
    const inst = { working_directory: "/w" };
    const form: any = agentForm(inst, {}, "alpha");
    expect(form.only_agend_connectors).toBe(false);
    expect(agentPatch(form, inst, {}, null, null)).toEqual({});
    expect(agentPatch({ ...form, only_agend_connectors: true }, inst, {}, null, null)).toEqual({ only_agend_connectors: true });
    const on = { working_directory: "/w", only_agend_connectors: true };
    expect(agentPatch({ ...agentForm(on, {}, "alpha"), only_agend_connectors: false }, on, {}, null, null)).toEqual({ only_agend_connectors: false });
  });
});

describe("/api/fleet connectors_only: the state, names and reason code, never the English sentence", () => {
  it("reads the last launch's record; none before a check", () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-s341-ui-"));
    try {
      expect(connectorsOnlyLive(dir)).toBeNull();
      writeConnectorsOnlyStatus(dir, connectorsOnlyStatus("claude-code", "not-applied", { code: "managed_mcp", detail: "x." }, new Date("2026-12-08T00:00:00Z")));
      expect(connectorsOnlyLive(dir)).toEqual({ state: "not-applied", still_loads: [], left_out: [], code: "managed_mcp", checked_at: "2026-12-08T00:00:00.000Z" });
      writeConnectorsOnlyStatus(dir, connectorsOnlyStatus("codex", "partly", { stillLoads: ["fs"], leftOut: ["wiki"] }, new Date("2026-12-08T00:00:00Z")));
      expect(connectorsOnlyLive(dir)).toEqual({ state: "partly", still_loads: ["fs"], left_out: ["wiki"], checked_at: "2026-12-08T00:00:00.000Z" });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
