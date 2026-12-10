/**
 * M-4329: the agent page's "Reports to" picker (Settings → agent → Advanced): which agents it offers, what it saves,
 * and General as a root — the fleet's own rules (reporting-lines.ts), so a save is never one the fleet refuses.
 */
import { afterEach, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { reportingLines } from "../src/reporting-lines.js";
// @ts-expect-error — a JS module of the app, with no types
import { agentForm, agentPatch, reportsToOf } from "../src/ui/settings-model.js";

const mounted: AppPage[] = [];
afterEach(async () => { for (const pg of mounted.splice(0)) { await pg.unmount(); pg.restore(); } });
async function load(language: string) {
  const pg = page({ url: "http://127.0.0.1:19280/settings/agents", storage: { agend_tour_done: "1" } }); mounted.push(pg);
  const i18n = await import("/assets/app-i18n.js"); i18n.setLang(language, { store: false });
  const field = await import("/ui/js/reports-to-field.js");
  const dialogs = await import("/ui/js/settings-dialogs.js");
  return { pg, field, dialogs };
}
// lead ← ops ← intern; qa top-level; general is General.
const INSTANCES: Record<string, any> = {
  general: { working_directory: "/g", general_topic: true },
  lead: { working_directory: "/l", display_name: "Lead" },
  ops: { working_directory: "/o", reports_to: "lead" },
  intern: { working_directory: "/i", reports_to: "ops" },
  qa: { working_directory: "/q" },
};
const isGeneral = (n: string) => INSTANCES[n]?.general_topic === true || n === "general";

describe("the choices", () => {
  it("are every other agent except those already under this one; the fleet accepts each of them", async () => {
    const { field } = await load("en");
    expect(field.reportsToChoices(INSTANCES, "lead")).toEqual(["general", "qa"]);   // ops and intern are under lead
    expect(field.reportsToChoices(INSTANCES, "ops")).toEqual(["general", "lead", "qa"]);
    expect(field.reportsToChoices(INSTANCES, "qa")).toEqual(["general", "intern", "lead", "ops"]);
    for (const name of ["lead", "ops", "intern", "qa"]) for (const parent of field.reportsToChoices(INSTANCES, name)) {
      const problems: string[] = [];
      const next = { ...INSTANCES, [name]: { ...INSTANCES[name], reports_to: parent } };
      reportingLines(next, isGeneral, (path, message) => problems.push(`${path}: ${message}`));
      expect(problems, `${name} → ${parent}`).toEqual([]);
    }
  });
  it("leave out a descendant, which the fleet would refuse as a cycle", async () => {
    const { field } = await load("en");
    const problems: string[] = [];
    reportingLines({ ...INSTANCES, lead: { ...INSTANCES.lead, reports_to: "intern" } }, isGeneral, (path, message) => problems.push(`${path}: ${message}`));
    expect(problems.join("\n")).toMatch(/cycle/);
    expect(field.reportsToChoices(INSTANCES, "lead")).not.toContain("intern");
  });
  it("survive a hand-edited loop without hanging", async () => {
    const { field } = await load("en");
    expect(field.reportsToChoices({ a: { reports_to: "b" }, b: { reports_to: "a" }, c: {} }, "c")).toEqual(["a", "b"]);
  });
  it("General: the box ticked, or the agent called general unless its box was unticked", async () => {
    const { field } = await load("en");
    expect(field.isGeneralForm("x", true, {})).toBe(true);
    expect(field.isGeneralForm("general", false, {})).toBe(true);
    expect(field.isGeneralForm("general", false, { general_topic: false })).toBe(false);
    expect(field.isGeneralForm("x", false, {})).toBe(false);
    // #5078 review: a saved true unticked in the draft is saved as false, so the agent stops being General.
    expect(field.isGeneralForm("general", false, { general_topic: true })).toBe(false);
    expect(field.isGeneralForm("general", true, { general_topic: true })).toBe(true);
  });
});

describe("the save", () => {
  it("writes reports_to only when it changed; None removes it; ticking General clears it in the same write", () => {
    const ops = INSTANCES.ops, qa = INSTANCES.qa;
    expect(reportsToOf(ops)).toBe("lead");
    expect(reportsToOf(qa)).toBe(null);
    const fo: any = agentForm(ops, {}, "ops"), fq: any = agentForm(qa, {}, "qa");
    expect(fo.reports_to).toBe("lead");
    expect(fq.reports_to).toBe("");
    expect(agentPatch(fo, ops, {}, null, null)).toEqual({});
    expect(agentPatch(fq, qa, {}, null, null)).toEqual({});
    expect(agentPatch({ ...fq, reports_to: "lead" }, qa, {}, null, null)).toEqual({ reports_to: "lead" });
    expect(agentPatch({ ...fo, reports_to: "qa" }, ops, {}, null, null)).toEqual({ reports_to: "qa" });
    expect(agentPatch({ ...fo, reports_to: "" }, ops, {}, null, null)).toEqual({ reports_to: null });
    expect(agentPatch({ ...fo, general_topic: true }, ops, {}, null, null)).toEqual({ general_topic: true, reports_to: null });
    expect(agentPatch({ ...fq, general_topic: true }, qa, {}, null, null)).toEqual({ general_topic: true });
    // A form kept from before this field (no reports_to key) writes nothing for it.
    const { reports_to: _dropped, ...old } = fo;
    expect(agentPatch(old, ops, {}, null, null)).toEqual({});
  });
  it("unticking a saved General box and choosing a parent saves both in one write, which the fleet accepts", () => {
    const inst = { working_directory: "/g", general_topic: true };
    const form: any = agentForm(inst, {}, "general");
    const patch = agentPatch({ ...form, general_topic: false, reports_to: "lead" }, inst, {}, null, null);
    expect(patch).toEqual({ general_topic: false, reports_to: "lead" });
    const problems: string[] = [];
    const next: Record<string, any> = { ...INSTANCES, general: { ...inst, ...patch } };
    reportingLines(next, (n) => next[n]?.general_topic === true || (n === "general" && next[n]?.general_topic !== false), (path, message) => problems.push(`${path}: ${message}`));
    expect(problems).toEqual([]);
  });
  it("a saved parent this fleet no longer has is kept as it is unless a person picks another", () => {
    const inst = { working_directory: "/x", reports_to: "gone" };
    const form: any = agentForm(inst, {}, "x");
    expect(agentPatch(form, inst, {}, null, null)).toEqual({});
  });
});

describe("the picker in the Advanced drawer", () => {
  const label = (text: string) => text;
  const mount = async (language: string, name: string, f: Record<string, unknown>, sets: Array<[string, unknown]>) => {
    const { pg, dialogs } = await load(language);
    const m = { f, name, inst: INSTANCES[name] ?? {}, ctx: { fleet: { instances: INSTANCES } }, set: (key: string) => (v: unknown) => sets.push([key, v]) };
    await pg.mount(h(dialogs.ReportsToCard, { m, id: "ag-reports-to", label }));
    return pg.root.querySelector("#ag-reports-to") as any;
  };
  it.each(["en", "zh-TW"])("offers None and the allowed agents by their names, and saves the choice (%s)", async (language) => {
    const sets: Array<[string, unknown]> = [];
    const select = await mount(language, "ops", { reports_to: "lead", general_topic: false }, sets);
    const options = [...select.querySelectorAll("option")].map((o: any) => [o.value, o.textContent]);
    expect(options).toEqual([["", language === "en" ? "No one (top level)" : "無（最上層）"], ["general", "general"], ["lead", "Lead"], ["qa", "qa"]]);
    expect(select.value).toBe("lead");
    expect(select.disabled).toBeFalsy();
    const text = select.closest("section").textContent;
    expect(text).toContain(language === "en" ? "Org chart" : "組織圖");
    expect(text).not.toContain("reportsTo.");
    select.value = "qa"; fire(select, "change"); await settle();
    expect(sets).toEqual([["reports_to", "qa"]]);
  });
  it("is off for General, with the note", async () => {
    const select = await mount("en", "general", { reports_to: "", general_topic: true }, []);
    expect(select.disabled).toBe(true);
    expect(select.value).toBe("");
    expect(select.closest("section").textContent).toContain("General is always at the top of the org chart.");
  });
  it("turns on for an agent called general once its saved General box is unticked (#5078 review)", async () => {
    const sets: Array<[string, unknown]> = [];
    const select = await mount("en", "general", { reports_to: "", general_topic: false }, sets);
    expect(select.disabled).toBeFalsy();
    expect(select.closest("section").textContent).not.toContain("General is always at the top");
    select.value = "lead"; fire(select, "change"); await settle();
    expect(sets).toEqual([["reports_to", "lead"]]);
  });
  it("shows a saved parent this fleet no longer has, so opening the page changes nothing", async () => {
    const select = await mount("en", "qa", { reports_to: "gone", general_topic: false }, []);
    expect(select.value).toBe("gone");
    expect([...select.querySelectorAll("option")].map((o: any) => o.textContent)).toContain("gone (not in this Fleet)");
  });
  it("zh-TW words: translated, no semicolons", async () => {
    await load("zh-TW");
    const i18n = await import("/assets/app-i18n.js");
    for (const key of ["card", "label", "none", "tip", "generalNote", "unknown"]) {
      const text = i18n.t(`reportsTo.${key}`, "x");
      expect(text).toMatch(/[一-鿿]/); expect(text).not.toContain("；"); expect(text).not.toContain("您");
    }
  });
});
