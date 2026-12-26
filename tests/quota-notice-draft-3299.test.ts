import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
// @ts-expect-error browser module (served as is)
import { cliLabel } from "../src/ui/cli-picker.js";

// Run the actual component and useDraft with controllable hook lifetimes. Remount
// models leaving Settings, ctx.reload(), then returning with the retained edits.
function mount(ctx: any, locale = "en") {
  const slots: any[] = []; let cursor = 0, effects: Array<() => void> = [];
  const html = (strings: TemplateStringsArray, ...values: any[]) => ({ strings: [...strings], values });
  const hook = (build: () => any) => { const i = cursor++; if (!(i in slots)) slots[i] = build(); return i; };
  const useMemo = (build: () => any, deps: any[]) => { const i = cursor++, prev = slots[i]; if (!prev || deps.some((v, n) => v !== prev.deps[n])) slots[i] = { value: build(), deps }; return slots[i].value; };
  const useState = (init: any) => { const i = hook(() => typeof init === "function" ? init() : init); return [slots[i], (v: any) => { slots[i] = typeof v === "function" ? v(slots[i]) : v; }]; };
  const useEffect = (fn: () => void, deps: any[]) => { const i = cursor++, prev = slots[i]; if (!prev || deps.some((v, n) => v !== prev[n])) effects.push(fn); slots[i] = deps; };
  const source = (file: string) => readFileSync(new URL(`../src/ui/${file}`, import.meta.url), "utf8").replace(/^import .*;\n/gm, "").replace(/export /g, "");
  const vm = { ctx, html, useMemo, useState, useEffect, lang: () => locale, cliLabel, sameValue: (a: any, b: any) => JSON.stringify(a) === JSON.stringify(b), result: null as any };
  const renderCode = source("settings-draft.js") + "\n" + source("settings-quota-notice.js") + "\nresult = QuotaNoticeSettings({ctx});";
  // Each render has the same hooks but new lexical bindings, as a component call.
  const render = () => { cursor = 0; effects = []; runInNewContext("{\n" + renderCode + "\n}", vm); effects.forEach(fn => fn()); };
  const control = (id: string): any => {
    const search = (node: any): any => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) return node.map(search).find(Boolean);
      if (!node.strings) return;
      const markup = node.strings.map((s: string, i: number) => s + (i < node.values.length ? `__slot${i}__` : "")).join("");
      const tag = [...markup.matchAll(/<[^>]+>/g)].map(m => m[0]).find(t => {
        if (t.includes(`id="${id}"`)) return true;
        const m = t.match(/\bid=__slot(\d+)__/);
        return !!m && node.values[Number(m[1])] === id;
      });
      if (tag) {
        const attr = (name: string) => { const n = tag.match(new RegExp(`${name}=__slot(\\d+)__`)); return n ? node.values[Number(n[1])] : undefined; };
        return { value: attr("value"), checked: attr("checked"), edit: attr("onInput") || attr("onChange") };
      }
      return node.values.map(search).find(Boolean);
    }; return search(vm.result);
  };
  const checkedPeriods = () => ["session", "hourly", "daily", "weekly", "monthly"].filter(p => !!control(`qn-period-${p}`)?.checked);
  render();
  const flatten = (node: any): string => node == null ? "" : Array.isArray(node) ? node.map(flatten).join("") : typeof node !== "object" ? String(node) : node.strings ? node.strings.map((s: string, i: number) => s + flatten(node.values[i])).join("") : "";
  const options = (id: string): string[] => {
    const text = flatten(vm.result); const at = text.indexOf(`id="${id}"`); const end = text.indexOf("</select>", at);
    return [...text.slice(at, end).matchAll(/<option value=[^>]*>([^<]*)<\/option>/g)].map((m) => m[1]!);
  };
  return {
    options,
    summary: () => flatten(vm.result).match(/data-quota-effective>([^<]+)</)?.[1],
    after: () => flatten(vm.result).match(/data-quota-after>([^<]+)</)?.[1],
    value: (id: string) => control(id)?.value,
    checked: (id: string) => !!control(id)?.checked,
    checkedPeriods,
    has: (id: string) => !!control(id),
    edit: (id: string, value: string) => { control(id).edit({ target: { value } }); render(); },
    toggle: (id: string, checked: boolean) => { control(id).edit({ target: { checked } }); render(); },
  };
}
function fixture() {
  const staged = new Map();
  const ctx: any = { schema: { impacts: { "instance.quota_notice": "now" } }, drafts: new Map(),
    fleet: { defaults: { quota_notice: { thresholds: [10], periods: ["weekly"] } }, instances: { worker: { backend: "codex" }, retired: {} } },
    classic: { channels: {} }, stage: (key: string, value: any) => staged.set(key, value), unstage: (key: string) => staged.delete(key) };
  return { ctx, staged };
}
describe("quota notice field drafts across Settings reload", () => {
  it("keeps only edited fields, overlays new and refreshed rules, and ignores removed agents", () => {
    const { ctx, staged } = fixture(); const first = mount(ctx);
    first.edit("qn-thresholds", "25");
    first.edit("qn-scope", "agent:worker"); first.edit("qn-thresholds-mode", "custom"); first.edit("qn-thresholds", "5");
    first.edit("qn-scope", "agent:retired"); first.edit("qn-enabled", "off");
    delete ctx.fleet.instances.retired;
    ctx.fleet.instances.newAgent = { quota_notice: { enabled: false } };
    ctx.fleet.instances.worker.quota_notice = { enabled: false, periods: ["daily"] };
    ctx.fleet.defaults.quota_notice.periods = ["monthly"];
    // The panel discards staged requests on reload; the surviving draft rebuilds them.
    staged.clear();
    const next = mount(ctx);
    expect(next.value("qn-thresholds-mode")).toBe("custom");
    expect(next.value("qn-thresholds")).toBe("25");
    expect(next.value("qn-periods-mode")).toBe("custom");
    expect(next.checkedPeriods()).toEqual(["monthly"]);
    expect(staged.get("quota:defaults").request.body.quota_notice).toMatchObject({ thresholds: [25], periods: ["monthly"] });
    expect(staged.has("quota:agent:newAgent")).toBe(false);
    expect(staged.has("quota:agent:retired")).toBe(false);
    expect(Object.keys(ctx.drafts.get("quota-notices")).some(key => key.includes("retired"))).toBe(false);
    next.edit("qn-scope", "agent:newAgent"); expect(next.value("qn-enabled")).toBe("off");
    next.edit("qn-scope", "agent:worker"); expect(next.value("qn-thresholds")).toBe("5"); expect(next.value("qn-enabled")).toBe("off"); expect(next.checkedPeriods()).toEqual(["daily"]);
    expect(staged.get("quota:agent:worker").request.body.quota_notice).toEqual({ enabled: false, thresholds: [5], periods: ["daily"] });
  });
  it("never stages deletion of an untouched refreshed worker rule", () => {
    const { ctx, staged } = fixture(); const first = mount(ctx); first.edit("qn-thresholds", "25");
    ctx.fleet.instances.worker.quota_notice = { enabled: false }; staged.clear();
    const next = mount(ctx); next.edit("qn-scope", "agent:worker");
    expect(next.value("qn-enabled")).toBe("off"); expect(staged.has("quota:agent:worker")).toBe(false);
  });
});

 describe("quota notice summary locale", () => {
  it("translates all zh-TW periods and colon without translating stored input", () => {
    const { ctx, staged } = fixture(); const view = mount(ctx, "zh-TW");
    expect(view.summary()).toBe("目前生效：開啟 · 10% · 每週 · General");
    for (const p of ["session", "hourly", "daily", "monthly"]) view.toggle(`qn-period-${p}`, true);
    expect(view.after()).toBe("儲存後：開啟 · 10% · 工作階段, 每小時, 每日, 每週, 每月 · General");
    expect(staged.get("quota:defaults").request.body.quota_notice.periods).toEqual(["session", "hourly", "daily", "weekly", "monthly"]);
    view.edit("qn-periods-mode", "off");
    expect(view.after()).toBe("儲存後：開啟 · 10% · — · General");
    expect(staged.get("quota:defaults").request.body.quota_notice.periods).toEqual([]);
    expect(view.summary()).toBe("目前生效：開啟 · 10% · 每週 · General");
  });
  it("keeps the English summary unchanged", () => {
    const { ctx } = fixture(); const view = mount(ctx);
    expect(view.summary()).toBe("In effect: On · 10% · weekly · General");
    for (const p of ["session", "hourly", "daily", "monthly"]) view.toggle(`qn-period-${p}`, true);
    expect(view.after()).toBe("After saving: On · 10% · session, hourly, daily, weekly, monthly · General");
  });
});

// M-4053 (Ridge #4): an unsaved threshold was labelled "In effect", and Discard put the old one back.
describe("quota notice: In effect is what is saved, a draft is After saving", () => {
  it("keeps the saved rule In effect while editing and previews the draft apart", () => {
    const { ctx } = fixture(); const view = mount(ctx);
    expect(view.after()).toBeUndefined();
    view.edit("qn-thresholds", "35");
    expect(view.summary()).toBe("In effect: On · 10% · weekly · General");
    expect(view.after()).toBe("After saving: On · 35% · weekly · General");
  });
  it("drops the preview when the edit is put back to what is saved, and while it is invalid", () => {
    const { ctx } = fixture(); const view = mount(ctx);
    view.edit("qn-thresholds", "35"); view.edit("qn-thresholds", "10");
    expect(view.after()).toBeUndefined();
    view.edit("qn-thresholds", "150");
    expect(view.summary()).toBe("In effect: On · 10% · weekly · General");
    expect(view.after()).toBeUndefined();
  });
  it("shows the built-in default In effect for an inherited rule, and the new rule after a save", () => {
    const { ctx } = fixture(); delete ctx.fleet.defaults.quota_notice;
    const view = mount(ctx);
    expect(view.summary()).toBe("In effect: On · 10% · weekly · General");
    view.edit("qn-scope", "agent:worker"); view.edit("qn-enabled", "off");
    expect(view.summary()).toBe("In effect: On · 10% · weekly · General");
    expect(view.after()).toBe("After saving: Off · 10% · weekly · General");
    // Save went through: the panel drops the drafts and shows the section again on what it reads back.
    ctx.fleet.instances.worker.quota_notice = { enabled: false }; ctx.drafts.clear();
    const saved = mount(ctx); saved.edit("qn-scope", "agent:worker");
    expect(saved.summary()).toBe("In effect: Off · 10% · weekly · General");
    expect(saved.after()).toBeUndefined();
  });
  it("a recipient-only edit shows the saved and the after-saving recipient; discarding it drops the preview (#4688 review)", () => {
    const { ctx, staged } = fixture(); const view = mount(ctx);
    view.edit("qn-target", "worker");
    expect(staged.has("quota:defaults")).toBe(true);
    expect(view.summary()).toBe("In effect: On · 10% · weekly · General");
    expect(view.after()).toBe("After saving: On · 10% · weekly · worker");
    ctx.drafts.clear();
    const again = mount(ctx);
    expect([again.summary(), again.after(), again.value("qn-target")]).toEqual(["In effect: On · 10% · weekly · General", undefined, "general"]);
  });
  it("two agents with one display name: a recipient-only change between them is shown, with each id (#4688 review)", () => {
    const { ctx, staged } = fixture();
    ctx.fleet.instances = { a1: { display_name: "Support" }, a2: { display_name: "Support" }, solo: { display_name: "Solo" } };
    ctx.fleet.defaults.quota_notice.target = "a1";
    const view = mount(ctx);
    expect(view.summary()).toBe("In effect: On · 10% · weekly · Support (a1)");
    view.edit("qn-target", "a2");
    expect(staged.get("quota:defaults").request.body.quota_notice.target).toBe("a2");
    expect(view.after()).toBe("After saving: On · 10% · weekly · Support (a2)");
    expect(view.options("qn-target")).toEqual(["General", "Support (a1)", "Support (a2)", "Solo"]);
    expect(view.options("qn-scope").filter((o) => o.startsWith("Backend · "))).toEqual(["Claude Code", "Codex", "Kiro", "Grok", "Antigravity", "Muse"].map((n) => `Backend · ${n}`));   // M-5220
    view.edit("qn-target", "a1");
    expect(view.after()).toBeUndefined();
    view.edit("qn-target", "a2"); ctx.drafts.clear();
    const again = mount(ctx);
    expect([again.summary(), again.after(), again.value("qn-target")]).toEqual(["In effect: On · 10% · weekly · Support (a1)", undefined, "a1"]);
  });
  it("discard (drafts dropped, section shown again) leaves the saved rule and no preview", () => {
    const { ctx } = fixture(); const view = mount(ctx); view.edit("qn-thresholds", "35");
    ctx.drafts.clear();
    const again = mount(ctx);
    expect(again.summary()).toBe("In effect: On · 10% · weekly · General");
    expect(again.after()).toBeUndefined();
    expect(again.value("qn-thresholds")).toBe("10");
  });
});
