/** S-699: an agent's owner is told that it leaves Hub room questions unanswered: in Needs you on the Fleet, and at that agent on the Hub. */
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { deriveNeedsYou } from "../src/needs-you.js";
import { NeedsYouHub } from "../src/needs-you-hub.js";
import { createMemberReceive } from "../src/hub/compose/member.js";
import { t, setLocale } from "../src/locale.js";

const SINCE = new Date(2026, 11, 22, 9, 10).getTime(), NOW = new Date(2026, 11, 24, 12, 0).getTime(), AGENT = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const EN = "Hasn't answered the last 8 questions from Hub rooms, since", STEP = "Send it a message to see if it responds. This goes away the next time it answers or reacts in a Hub room.";
const items = (hubUnanswered: { agent: string; count: number; since: number }[]) =>
  deriveNeedsYou({ prompts: [], deliveries: [], ownerOf: () => "w", instances: [{ name: "notes", state: "idle" }], hubUnanswered } as never);
let needs: any, client: any, panel: any, router: any, i18n: any, p: AppPage | undefined;
beforeAll(async () => { const first = page(); needs = await import("/assets/app-needs.js"); client = await import("/ui/js/hub-client.js"); panel = await import("/ui/js/panel-hub.js");
  router = await import("/assets/app-nav.js"); i18n = await import("/assets/app-i18n.js"); first.restore(); });
afterEach(async () => { await p?.unmount(); p?.restore(); p = undefined; client.setHubClient(null); panel.resetHubSession(); i18n.setLang("en", { store: false }); setLocale("en"); vi.unstubAllGlobals(); });

describe("the Needs you item", () => {
  it("is one per agent, updated in place as the count grows, and none for an agent this Fleet doesn't have", () => {
    const [one] = items([{ agent: "notes", count: 8, since: SINCE }]);
    expect(one).toMatchObject({ type: "hub", instance: "notes", reason: "hub_unanswered", since: SINCE, hubUnanswered: { count: 8 }, owner: "w" });
    expect(items([{ agent: "notes", count: 9, since: SINCE }]).map(i => i.id)).toEqual([one!.id]);
    expect(items([{ agent: "gone", count: 8, since: SINCE }])).toEqual([]); expect(items([])).toEqual([]);
  });
  it("M-5527: an agent that can take no question has only the item that says so; another agent's stays, and the count is back once it can", () => {
    const quiet = [{ agent: "notes", count: 8, since: SINCE }, { agent: "helper", count: 2, since: SINCE }];
    const see = (hubShareBlocks: { agent: string; why: "acp" | "windows"; since: number }[], hubUnanswered = quiet) => deriveNeedsYou({ prompts: [], deliveries: [], ownerOf: () => "w", instances: [{ name: "notes", state: "idle" }, { name: "helper", state: "idle" }], hubUnanswered, hubShareBlocks } as never);
    const before = see([]); expect(before.map(i => [i.instance, i.reason]).sort()).toEqual([["helper", "hub_unanswered"], ["notes", "hub_unanswered"]]);
    for (const why of ["acp", "windows"] as const)
      expect(see([{ agent: "notes", why, since: NOW }]).map(i => [i.instance, i.reason]).sort()).toEqual([["helper", "hub_unanswered"], ["notes", "hub_share_blocked"]]);
    const after = see([], [{ ...quiet[0]!, count: 9 }, quiet[1]!]).find(i => i.instance === "notes")!; expect(after).toMatchObject({ id: before.find(i => i.instance === "notes")!.id, hubUnanswered: { count: 9 }, since: SINCE });
  });
  it("in the chat's list: the line and the step, both languages, 99+ at most", () => {
    const line = (count: number) => (NeedsYouHub.prototype as any).lineTitle.call({ ctx: { t, now: () => NOW } }, items([{ agent: "notes", count, since: SINCE }])[0]);
    expect(line(8)).toBe(`${EN} 12-22 09:10: ${STEP}`); expect(line(100)).toContain("the last 99+ questions");
    setLocale("zh-TW"); expect(line(8)).toBe("從 12-22 09:10 起，Hub 房間的最近 8 個問題都沒有回答：傳一則訊息給它，看看有沒有回應。它下次在 Hub 房間回答或用表情回應後，這則就會消失。");
  });
  it("on the web: the same words, held by the page's own files", () => {
    p = page(); const item = items([{ agent: "notes", count: 8, since: SINCE }])[0];
    expect(needs.reasonText(item)).toMatch(new RegExp(`^${EN} Dec 22, 9:10.AM$`));
    i18n.setLang("zh-TW", { store: false }); expect(needs.reasonText(item)).toMatch(/^從 12月22日 .*9:10 起，Hub 房間的最近 8 個問題都沒有回答$/);
    for (const file of ["shared/app-i18n.js", "shared/app-needs.js", "panel-needs.js"]) for (const key of ["needs_reason_hub_unanswered:", "needs_hub_unanswered_step:"])
      expect(readFileSync(new URL(`../src/ui/${file}`, import.meta.url), "utf8").split(key), `${file} ${key}`).toHaveLength(3);
  });
});

it("the Fleet turns the Hub's ids into its own agents, drops one it doesn't share, and takes nothing over a dead link", async () => {
  const told = vi.fn(); let current = true;
  const receive = createMemberReceive({ live: () => true, log: () => {}, agentOf: (id: string) => (id === AGENT ? "notes" : undefined), roomUnanswered: told } as never);
  const frame = { v: 1, type: "room.unanswered", requestId: randomUUID(), linkEpoch: 1, payload: { agents: [{ exposureId: AGENT, count: 3, since: SINCE }, { exposureId: randomUUID(), count: 2, since: SINCE }] } };
  await receive(frame as never, { current: () => current } as never); expect(told.mock.calls).toEqual([[[{ agent: "notes", count: 3, since: SINCE }]]]);
  current = false; await receive(frame as never, { current: () => current } as never); expect(told).toHaveBeenCalledOnce();
});

it.each([["", "the list"], [`?agent=${AGENT}`, "the agent's page"]])("My shared agents says it too (%s: %s), and nothing when the agent answers", async (query) => {
  for (const unanswered of [{ count: 8, since: SINCE }, undefined]) {
    const routes: Record<string, unknown> = { "/hub/v1/session": { signedIn: true, displayName: "Alex", login: "alex", csrf: "c".repeat(64), hub: { name: "Hub" }, features: ["owner-who-may-ask-v1", "rooms-v1"] }, "/hub/v1/rooms": { rooms: [] }, "/hub/v1/pairings": { pairings: [] }, "/hub/v1/me/fleets": { fleets: [] },
      [`/hub/v1/exposures/${AGENT}/activity`]: { activity: [] }, [`/hub/v1/exposures/${AGENT}/rooms`]: { rooms: unanswered ? [{ id: "r1", name: "Weekly plan" }] : [] },
      "/hub/v1/exposures": { mine: [{ id: AGENT, displayName: "Notes", state: "published", grants: [], revision: 1, ...(unanswered ? { unanswered } : {}) }], askable: [] } };
    client.setHubClient(client.createHubWebClient({ fetchImpl: async (url: string) => { const json = routes[url.split("?")[0]!]; return { ok: !!json, status: json ? 200 : 404, json: async () => json ?? { code: "not-found" }, headers: { get: () => null } }; } })); panel.resetHubSession();
    p = page({ url: `https://hub.test/ui/hub/exposures${query}`, storage: { agend_tour_done: "1" } }); p.document.body.setAttribute("data-hub", "hub"); router.startRouter(p.window);
    await p.mount(h(panel.HubPanel, { route: { tab: "exposures" }, navKey: "exposures" }));
    const there = () => p!.root.querySelector(query ? "[data-hub-owner-agent]" : "[data-hub-shared-agents] .hub-row");
    for (let i = 0; i < 400 && !there(); i++) await settle(3); expect(there(), p.root.textContent.slice(0, 600)).toBeTruthy();
    const lines = [...p.root.querySelectorAll("[data-hub-silent]")].map((x: any) => x.textContent);
    if (unanswered) { expect(lines).toHaveLength(1); expect(lines[0]).toMatch(new RegExp(`^${EN} Dec 22, 9:10.AM$`)); } else expect(lines).toEqual([]);
    // The page's own list of questions is the one-to-one ones: for an agent in rooms it says so, and doesn't say that nobody asked.
    if (query) { const words = unanswered ? "No one has asked it one-to-one yet. Questions from rooms aren't listed here." : "No one has asked yet.", card = () => p!.root.querySelector("[data-hub-recent-questions]").textContent;
      for (let i = 0; i < 400 && !card().includes(words); i++) await settle(3); expect(card()).toContain(words); }
    // In the list it is the row's own second line, not in the narrow column beside the status; a row without it stays as it was.
    if (!query) { const row = p.root.querySelector("[data-hub-shared-agents] .hub-row"); const line = row.querySelector("[data-hub-silent]"); expect(!!line).toBe(!!unanswered); if (line) expect(line.parentElement.parentElement).toBe(row);
      // By rules that the stylesheet had before: a tab from before the upgrade keeps that one.
      const css = readFileSync(new URL("../src/ui/shared/hub-owner.css", import.meta.url), "utf8"); expect(css).toContain(".hub-fleet-list .hub-rows .s-row.hub-row { flex-wrap: wrap; }"); expect(css).toContain(".hub-fleet-list .s-row.hub-row > .hub-fleet-version { order: 1; flex: 1 1 100%; }");
      if (line) { expect(line.parentElement.matches(".hub-fleet-list .hub-rows .s-row.hub-row > .hub-fleet-version")).toBe(true); expect(line.className, "as small as the summary above it").toBe(row.querySelector(".hub-row-text small").className); } }
    await p.unmount(); p.restore(); p = undefined;
  }
});
