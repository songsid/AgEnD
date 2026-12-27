/**
 * M-5731 (the user, 12-27): a row of the agent list is its colour chip, its name and ONE thing after it, chosen in the
 * View menu (nav.rowItem): what matters now (the default: needs you, else unread, else the last reply), the last reply,
 * the context used, the CLI, the model, or nothing. What a row leaves out stays in its tooltip and its description.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const NOW = Date.parse("2026-12-27T08:00:00.000Z");
const ago = (mins: number) => new Date(NOW - mins * 60_000).toISOString();
const realFetch = globalThis.fetch;
let pg: AppPage | null = null, rev = 1, picked = false;
afterEach(async () => {
  const nav = await import("/assets/instance-nav.js");
  // A choice is saved 400 ms later, and the preferences outlive a test: put it back and let that save go out first.
  if (picked) { nav.setRowItem("auto"); await new Promise((done) => setTimeout(done, 450)); await settle(2); picked = false; }
  nav.rowItemStore.set({ value: "auto" }); nav.listIconsStore.set({ avatar: true, compact: false });
  (await import("/assets/app-i18n.js")).setLang("en", { store: false });
  await pg?.unmount(); pg?.restore(); pg = null;
  globalThis.fetch = realFetch; vi.useRealTimers();
});

const AGENTS = [
  { name: "asks", backend: "codex", model: "gpt-5.5", status: "running", state: "awaiting_input", interaction_summary: "Permission prompt", context_pct: 12, last_reply: ago(4) },
  { name: "host", backend: "claude-code", model: "claude-opus-5-6", status: "running", context_pct: 88, last_reply: ago(20), last_agent_turn: ago(10) },
  { name: "topic", parent: "host", sub_topic: { title: "Plan", state: "open" }, backend: "claude-code", status: "running", last_reply: ago(5) },
  { name: "quiet", backend: "grok", status: "running" },
];

async function list(values: Record<string, unknown> = {}, density = "compact", lang = "en") {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  rev += 1000;
  const host: Record<string, unknown> = { ...values }, writes: Array<Record<string, unknown>> = [];
  pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  pg.document.documentElement.setAttribute("data-prefs", JSON.stringify({ rev, values: host }));
  globalThis.fetch = (async (_url: string, init: any = {}) => {
    if (init.method === "POST") { const { set } = JSON.parse(init.body); writes.push(set); for (const [k, v] of Object.entries(set)) { if (v === null) delete host[k]; else host[k] = v; } rev++; }
    return { ok: true, status: 200, json: async () => ({ values: { ...host }, rev }) };
  }) as any;
  const prefs = await import("/assets/app-prefs.js"), nav = await import("/assets/instance-nav.js");
  await prefs.refresh(); nav.loadNavPrefs();
  nav.sidebarDensityStore.set({ value: density, layout: "desk" });
  (await import("/assets/app-i18n.js")).setLang(lang, { store: false });
  (await import("/assets/app-store.js")).applyStatus({ instances: AGENTS });
  await pg.mount(h(nav.InstanceNav, { route: { panel: "chat", instance: "quiet" }, items: AGENTS, loaded: true, awaiting: { asks: "Permission prompt" } }));
  await settle(4);
  const row = (n: string) => pg!.root.querySelector(`[data-agent-row="${n}"] a.inst`) as any;
  const item = (n: string) => { const kids = [...(row(n).querySelector(".inst-line > .inst-item")?.children ?? [])] as any[]; return kids.length ? kids[0].className.split(" ")[0] : null; };
  const pick = async (value: string) => {
    if (!pg!.root.querySelector(".nav-sort-menu")) { fire(pg!.root.querySelector(".nav-sort-btn")!, "click"); await settle(2); }
    const r = ([...pg!.root.querySelectorAll(".nav-row-shows input")] as any[]).find((i) => i.value === value);
    picked = true; r.checked = true; fire(r, "change"); await settle(3);
  };
  return { nav, prefs, host, writes, row, item, pick };
}

describe("M-5731: a row shows one thing after the name", () => {
  it("what matters now: needs you, else unread, else the last reply; nothing for an agent that never answered", async () => {
    const { item, row } = await list();
    expect(["asks", "topic", "host", "quiet"].map(item)).toEqual(["badge-await", "inst-unread", "inst-when", null]);
    expect(row("topic").querySelector(".inst-name.has-unread")).not.toBeNull();
    expect(row("asks").querySelector(".badge-await").getAttribute("title")).toBe("Permission prompt");
  });

  it("the View menu switches every row at once, and saves the choice; the default is saved as no choice", async () => {
    const { item, row, pick, writes, prefs } = await list();
    const names = ["asks", "topic", "host", "quiet"];
    await pick("reply"); expect(names.map(item)).toEqual(["inst-when", "inst-when", "inst-when", null]);
    await pick("context"); expect(names.map(item)).toEqual(["inst-ctx", null, "inst-ctx", null]);
    expect(row("host").querySelector(".inst-ctx").textContent).toBe("88%");
    await pick("cli"); expect(names.map(item)).toEqual(["inst-cli", "inst-cli", "inst-cli", "inst-cli"]);
    await pick("model"); expect(names.map(item)).toEqual(["inst-model", null, "inst-model", null]);
    await pick("none"); expect(names.map(item)).toEqual([null, null, null, null]);
    expect(prefs.prefInForce("nav.rowItem")).toEqual({ value: "none" });
    await vi.waitFor(() => expect(writes.at(-1)).toEqual({ "nav.rowItem": "none" }));
    await pick("auto"); await vi.waitFor(() => expect(writes.at(-1)).toEqual({ "nav.rowItem": null }));
    expect(names.map(item)).toEqual(["badge-await", "inst-unread", "inst-when", null]);
  });

  it("whatever is chosen, the state stays on the chip and the rest in the description and the tooltip", async () => {
    const { row, pick } = await list();
    await pick("none");
    expect(row("asks").querySelector(".av > .av-dot")).not.toBeNull();
    const described = pg!.root.querySelector(`[id="${row("asks").getAttribute("aria-describedby")}"]`)!.textContent;
    expect(described).toBe("needs you · 4 min ago · Context: 12%");
    expect(row("host").getAttribute("title")).toContain("Context: 88%");
    await pick("model");
    const desc = (n: string) => pg!.root.querySelector(`[id="${row(n).getAttribute("aria-describedby")}"]`)!.textContent;
    expect([desc("host"), desc("quiet")]).toEqual(["10 min ago · Context: 88% · Model: claude-opus-5-6", "No info"]);
    expect(row("topic").getAttribute("aria-label")).toContain("Unread");
  });

  // Prism on #6054: on hover or focus the ⋯ lies over the item, so nothing may be told by the item alone.
  it.each(["compact", "detailed"])("%s: the row's own tooltip says why it waits and each kind of activity with its time, whatever is chosen", async (density) => {
    const { row, pick } = await list({}, density);
    const lines = (n: string) => row(n).getAttribute("title").split("\n");
    for (const chosen of ["auto", "reply", "none"]) {
      await pick(chosen);
      expect(lines("asks"), chosen).toContain("needs you · Permission prompt");
      const both = lines("host").filter((l: string) => /^Last /.test(l));
      expect(both.map((l: string) => l.split(":")[0]), chosen).toEqual(["Last turn another agent started (send_to_instance, a task, a report, a broadcast)", "Last reply to a person"]);
      for (const l of both) expect(l, chosen).toMatch(/: .*\d/);
      expect(row("quiet").getAttribute("title"), chosen).not.toMatch(/needs you|Last /);
    }
  });

  it("the covered item stays in the accessibility tree: see-through on hover and focus, never hidden", async () => {
    const css = (await import("node:fs")).readFileSync("src/ui/shared/app.css", "utf8");
    expect(css).toContain(":has(> .inst-row-menu) .inst-item { opacity: 0; }");
    expect(css).not.toMatch(/\.inst-item \{[^}]*visibility: hidden/);
  });

  it("Detailed: the name has its own line, the item ends the second; needs-you stays there when another item is chosen", async () => {
    const { row, pick } = await list({}, "detailed");
    const second = (n: string) => [...(row(n).querySelector(".inst-line2")?.children ?? [])].map((c: any) => c.className);
    for (const n of ["asks", "host"]) expect([...row(n).querySelector(".inst-line").children].map((c: any) => c.className)).toEqual(["inst-name"]);
    expect([second("asks"), second("host"), second("quiet")]).toEqual([["inst-alt", "inst-item"], ["inst-alt", "inst-item"], []]);
    expect(row("asks").querySelectorAll(".inst-item > .badge-await").length).toBe(1);
    await pick("context");
    expect([second("asks"), row("asks").querySelectorAll(".badge-await").length]).toEqual([["badge-await", "inst-item"], 1]);
  });

  it("a Claude model is named as the chat names it; any other as it is; the whole name is its tooltip", async () => {
    const { nav, row, pick } = await list();
    const { shortModelName } = await import("/ui/js/panel-chat.js" as string);
    for (const m of ["claude-opus-5-6", "claude-sonnet-6-20270101", "claude-opus-5-5-20261201", "claude-haiku-5", "Opus 5.5 (claude-opus-5-5)", "gpt-5.5", "claude-sonnet-5-5[1m]", ""]) expect(nav.rowModelName(m), m).toBe(shortModelName(m));
    await pick("model");
    expect([row("host"), row("asks")].map((r) => [r.querySelector(".inst-model").textContent, r.querySelector(".inst-model").getAttribute("title")])).toEqual([["Opus 5.6", "claude-opus-5-6"], ["gpt-5.5", "gpt-5.5"]]);
  });

  it("a choice from another device is followed; an unknown one reads as the default", async () => {
    const { nav, prefs, host, item } = await list({ "nav.rowItem": "context" });
    expect([nav.rowItemStore.get().value, item("host")]).toEqual(["context", "inst-ctx"]);
    host["nav.rowItem"] = "model"; rev++; await prefs.refresh(); await settle(3);
    expect(item("host")).toBe("inst-model");
    host["nav.rowItem"] = "later-version"; rev++; await prefs.refresh(); await settle(3);
    expect(nav.rowItemStore.get().value).toBe("auto");
  });

  it("the compact list's CLI icon: never touched, none; saved on, beside the item and never twice; saved off, none", async () => {
    const { prefs, host, row, pick } = await list();
    const icons = () => row("host").querySelectorAll(".inst-cli").length;
    expect(icons()).toBe(0);
    host["nav.compactCli"] = true; rev++; await prefs.refresh(); await settle(3);
    expect(icons()).toBe(1);
    await pick("cli"); expect(icons()).toBe(1);
    await pick("auto");
    host["nav.compactCli"] = false; rev++; await prefs.refresh(); await settle(3);
    expect(icons()).toBe(0);
  });

  it("the menu leaves part of the list in sight: a bit over half the room, at least 240 px, never more than there is", async () => {
    const { nav } = await list();
    expect([900, 540, 400, 240, 150, -8].map(nav.viewMenuHeight)).toEqual([495, 297, 240, 240, 150, 0]);
  });

  it("the menu says it in both languages", async () => {
    const words = async (lang: string) => {
      await list({}, "compact", lang);
      fire(pg!.root.querySelector(".nav-sort-btn")!, "click"); await settle(2);
      return [pg!.root.querySelector(".nav-sort-btn")!.textContent, pg!.root.querySelector(".nav-row-shows legend")!.textContent, ...pg!.root.querySelectorAll(".nav-row-shows label").map((l: any) => l.textContent)];
    };
    expect(await words("en")).toEqual(["View", "Each row shows", "What matters nowNeeds you, unread, then the last reply", "Last reply", "Context used", "CLI", "Model", "Nothing"]);
    await pg!.unmount(); pg!.restore();
    expect(await words("zh-TW")).toEqual(["檢視", "每列顯示", "目前最重要的等你回應、未讀，然後是上次回覆", "上次回覆", "上下文用量", "CLI", "模型", "不顯示"]);
  });
});
