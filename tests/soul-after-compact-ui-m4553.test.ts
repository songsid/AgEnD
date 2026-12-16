/**
 * M-4553 (#5301): the agent's "Read soul.md after a compaction" switch — saved with the agent form (off unless true,
 * written only when changed), its note where AgEnD can't see the AI tool's own compactions, and the suggestion for
 * General and the task board's leader (while it is off; a suggestion only).
 */
import { afterEach, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
// @ts-expect-error — a JS module of the app, with no types
import { agentForm, agentPatch } from "../src/ui/settings-model.js";

const mounted: AppPage[] = [];
afterEach(async () => { for (const pg of mounted.splice(0)) { await pg.unmount(); pg.restore(); } });
async function load(language: string) {
  const pg = page({ url: "http://127.0.0.1:19280/settings/agents", storage: { agend_tour_done: "1" } }); mounted.push(pg);
  const i18n = await import("/assets/app-i18n.js"); i18n.setLang(language, { store: false });
  return { pg, mod: await import("/ui/js/agent-soul-reminder.js") };
}

describe("saved with the agent form", () => {
  it("off unless true; written only when it changes", () => {
    const inst: any = { working_directory: "/w" };
    const form: any = agentForm(inst, {}, "lead");
    expect(form.reread_soul_after_compact).toBe(false);
    expect(agentPatch(form, inst, {}, null, null)).toEqual({});
    expect(agentPatch({ ...form, reread_soul_after_compact: true }, inst, {}, null, null)).toEqual({ reread_soul_after_compact: true });
    const on: any = { working_directory: "/w", reread_soul_after_compact: true };
    expect(agentPatch({ ...agentForm(on, {}, "lead"), reread_soul_after_compact: false }, on, {}, null, null)).toEqual({ reread_soul_after_compact: false });
  });
});

describe("the page and the Fleet agree (Carbon Review / Prism #5313)", () => {
  it("what the agent form shows is what the Fleet acts on: unset (even with a default) is off; the agent's own true / false", async () => {
    const { loadFleetConfigSource } = await import("../src/config.js");
    const raw = { defaults: { reread_soul_after_compact: true }, instances: { plain: { working_directory: "/w" }, on: { working_directory: "/w", reread_soul_after_compact: true }, off: { working_directory: "/w", reread_soul_after_compact: false } } };
    const cfg = loadFleetConfigSource(JSON.stringify(raw));
    for (const name of ["plain", "on", "off"]) {
      const shown = agentForm((raw.instances as any)[name], raw.defaults, name).reread_soul_after_compact;
      expect(shown, name).toBe(cfg.instances[name]?.reread_soul_after_compact === true);
    }
  });
});

describe("the field", () => {
  it("the switch saves through set(); Claude Code shows no 'can't see' note, another AI tool does", async () => {
    const { pg, mod } = await load("en");
    const calls: unknown[] = [];
    const set = (k: string) => (v: unknown) => calls.push([k, v]);
    await pg.mount(h(mod.SoulReminderField, { f: { reread_soul_after_compact: false }, set, backend: "claude-code" })); await settle(5);
    const box = pg.root.querySelector("#ag-soul-reminder") as any;
    expect(box.checked).toBe(false);
    expect(pg.root.textContent).toContain("Read soul.md after a compaction");
    expect(pg.root.querySelector("[data-soul-not-seen]")).toBeNull();
    box.checked = true; fire(box, "change"); await settle(5);
    expect(calls).toEqual([["reread_soul_after_compact", true]]);
    await pg.unmount();
    await pg.mount(h(mod.SoulReminderField, { f: {}, set, backend: "grok" })); await settle(5);
    expect(pg.root.querySelector("[data-soul-not-seen]")?.textContent).toContain("only after a /compact sent from AgEnD");
  });
  it("the suggestion: for General and the board's leader, while off; never for others (zh-TW)", async () => {
    const { pg, mod } = await load("zh-TW");
    // Carbon Review #5313: where the raw fleet config keeps the board's leader (defaults.task_board.leader).
    const fleet = { defaults: { task_board: { leader: " lead " } } };
    expect([mod.soulReminderSuggested(fleet, "lead", false), mod.soulReminderSuggested(fleet, "general", true), mod.soulReminderSuggested(fleet, "worker", false)])
      .toEqual([true, true, false]);
    expect(mod.soulReminderSuggested({ task_board: { leader: "lead" } }, "lead", false)).toBe(false);   // not a place the config has
    expect(mod.soulReminderSuggested({}, "lead", false)).toBe(false);
    await pg.mount(h(mod.SoulReminderField, { f: {}, set: () => () => {}, backend: "claude-code", suggested: true })); await settle(5);
    expect(pg.root.querySelector("[data-soul-suggested]")?.textContent).toBe("建議這個 Agent 開啟：常有人跟它長時間對話。");
    expect(pg.root.textContent).toContain("壓縮對話後讀 soul.md");
    await pg.unmount();
    await pg.mount(h(mod.SoulReminderField, { f: { reread_soul_after_compact: true }, set: () => () => {}, backend: "claude-code", suggested: true })); await settle(5);
    expect(pg.root.querySelector("[data-soul-suggested]")).toBeNull();
  });
  it("the page reads the registry's capability, as the fleet does (cli-caps.js ← host.transcriptCompactions)", async () => {
    const { mod } = await load("en");
    const { compactionVisible } = await import("../src/soul-after-compact.js");
    const { CLI_IDS } = await import("../src/cli-registry.js");
    for (const id of CLI_IDS) expect(mod.compactionSeen(id), id).toBe(compactionVisible(id));
    expect(CLI_IDS.filter((id: string) => compactionVisible(id)).sort()).toEqual(["claude-code", "codex"]);
  });
});
