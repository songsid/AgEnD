/**
 * M-4148: on Needs you, a Hub item that names no agent (a held Hub side: hub_unavailable on the server side,
 * hub_member_unavailable for this Fleet's connection) was grouped with the unassigned task-board cards, under
 * "Task board (nobody assigned)" / 「任務看板（沒有負責人）」. It is its own "Hub" group now. Task-board cards keep theirs, and
 * a Hub item about an agent stays in that agent's group.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";

const NOW = Date.now();
const HOLD = { id: "hub-hold:member:hub-member-pairing:1", type: "hub", instance: "", reason: "hub_member_unavailable", detail: "This Fleet's connection to the Hub is missing or invalid.", since: NOW - 60_000 };
const SERVER = { id: "hub-hold:server:hub-incomplete:2", type: "hub", instance: "", reason: "hub_unavailable", detail: "not every part yet", since: NOW - 50_000 };
const CARD = { id: "task:t1:blocked:1", type: "task", instance: "", reason: "task_blocked", detail: "M-1 Something to do", since: NOW - 40_000,
  card: { code: "M-1", version: 1, title: "Something to do" } };
const AGENT_HUB = { id: "hub-policy:desk:h1", type: "hub", instance: "desk", reason: "hub_policy_setup", detail: "", since: NOW - 30_000 };

describe("M-4148: Hub items have their own group on Needs you", () => {
  let p: AppPage, N: any, app: any, i18n: any;
  beforeAll(async () => {
    p = page({ url: "http://127.0.0.1:19280/ui/needs", storage: { agend_tour_done: "1" } });
    (globalThis as any).fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });
    app = await import("/assets/app-store.js"); app.appStore.set({ proposals: [] });
    i18n = await import("/assets/app-i18n.js");
    N = await import("/ui/js/panel-needs.js");
  });
  afterAll(() => { p.restore(); delete (globalThis as any).fetch; });
  beforeEach(async () => { await p.unmount(); i18n.setLang("en", { store: false }); });

  it("groupNeeds: agent-less Hub items are one group, apart from the agent-less task-board cards; an agent's Hub item stays with the agent", () => {
    const groups = N.groupNeeds([HOLD, CARD, SERVER, AGENT_HUB]);
    expect(groups.map((g: any) => [g.instance, g.items.map((i: any) => i.id)])).toEqual([
      ["", [HOLD.id, SERVER.id]],
      ["", [CARD.id]],
      ["desk", [AGENT_HUB.id]],
    ]);
  });

  it.each([["en", "Hub", "Task board (nobody assigned)"], ["zh-TW", "Hub", "任務看板（沒有負責人）"]])("%s: the page heads the Hub items 'Hub' and the cards with the task board", async (lang, hub, board) => {
    i18n.setLang(lang, { store: false });
    app.appStore.set({ ready: true, needsLoaded: true, needs: [{ ...HOLD }, { ...CARD }, { ...SERVER }], instances: [] });
    await p.mount(h(N.NeedsPanel, { route: { panel: "needs" }, navKey: `needs:|1|${lang}` })); await settle(4);
    const sections = p.root.querySelectorAll("section.n-group").map((s: any) => ({
      head: s.querySelector(".n-group-head")?.textContent?.trim(), text: s.textContent as string }));
    const hubSection = sections.find((s: any) => s.text.includes(HOLD.detail))!;
    expect(hubSection.head).toBe(hub);
    expect(hubSection.text).toContain(SERVER.detail);
    expect(hubSection.text).not.toContain("M-1");
    const boardSection = sections.find((s: any) => s.head === board)!;
    expect(boardSection).toBeTruthy();
    expect(boardSection.text).not.toContain(HOLD.detail);
    expect(sections.filter((s: any) => s.head === board)).toHaveLength(1);
  });

  it("only Hub items on the page: just the Hub group, no task-board heading", async () => {
    app.appStore.set({ ready: true, needsLoaded: true, needs: [{ ...HOLD }], instances: [] });
    await p.mount(h(N.NeedsPanel, { route: { panel: "needs" }, navKey: "needs:|1|en" })); await settle(4);
    const heads = p.root.querySelectorAll("section.n-group .n-group-head").map((e: any) => e.textContent.trim());
    expect(heads).toEqual(["Hub"]);
  });
});
