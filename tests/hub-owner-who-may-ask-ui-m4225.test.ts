/**
 * M-4225: the owner's shared agents on the Hub — the list, one agent's page (who may ask: Allow, Extend, Revoke; Pause and
 * Resume; recent questions) and the old ?agent=…&grant=1 link. Nothing on the Hub shares an agent or stops sharing it.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const ID = "aaaaaaaa-1111-4222-8333-444444444444", GID = "bbbbbbbb-1111-4222-8333-444444444444";
const DAY = 86_400_000;
let client: any, panel: any, router: any, i18n: any, confirm: any;
const mounted: AppPage[] = [];
const until = async (fn: () => unknown) => { for (let n = 0; n < 150 && !fn(); n++) await settle(5); };
beforeAll(async () => {
  const pg = page();
  (globalThis as any).fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  client = await import("/ui/js/hub-client.js");
  panel = await import("/ui/js/panel-hub.js");
  router = await import("/assets/app-nav.js");
  i18n = await import("/assets/app-i18n.js");
  confirm = await import("/assets/ui-confirm.js");
  pg.restore();
});
afterEach(async () => { for (const pg of mounted.splice(0)) { await pg.unmount(); pg.restore(); } client.setHubClient(null); panel.resetHubSession(); i18n.setLang("en", { store: false }); });

const grant = (over: Record<string, unknown> = {}) => ({ id: GID, revision: 3, subjectName: "Reader", subjectLogin: "reader", subject: { kind: "person" }, exposureRevision: 7, expiresAt: Date.now() + 2 * DAY, ...over });
const agent = (over: Record<string, unknown> = {}) => ({ id: ID, displayName: "Worker", revision: 7, state: "published", grants: [grant()], ...over });
function api({ mine = [agent()], features = ["owner-who-may-ask-v1", "sharing-pause-v1"] } = {}) {
  const calls: { path: string; method: string; body: any; csrf: any }[] = [];
  const signed = { signedIn: true, displayName: "Owner", login: "owner", admin: false, csrf: "c".repeat(64), features };
  client.setHubClient(client.createHubWebClient({ fetchImpl: async (path: string, init: any = {}) => {
    const method = init.method || "GET", body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ path, method, body, csrf: init.headers?.["X-AgEnD-Hub-CSRF"] });
    let json: any = {};
    if (path === "/hub/v1/session") json = signed;
    else if (path === "/hub/v1/exposures") json = { mine, askable: [] };
    else if (path === "/hub/v1/me/fleets") json = { fleets: [] };
    else if (path === "/hub/v1/rooms") json = { rooms: [] };
    else if (path === "/hub/v1/pairings") json = { pairings: [] };
    else if (path.endsWith("/activity")) json = { activity: [{ askerName: "Reader", askedAt: Date.now() - 60_000, stage: "answered" }] };
    else if (path.endsWith("/rooms")) json = { rooms: [{ id: "dddddddd-1111-4222-8333-444444444444", name: "Weekly sync", people: 4 }] };
    else if (path === "/hub/v1/grants" || path.endsWith("/extend")) json = { grant: grant() };
    else if (method === "DELETE" || path.endsWith("/sharing")) json = { ok: true };
    return { ok: true, status: 200, json: async () => json, headers: { get: () => null } };
  } }));
  panel.resetHubSession(); return calls;
}
async function mount(path: string) {
  const pg = page({ url: `https://hub.example.test${path}`, storage: { agend_tour_done: "1" } });
  mounted.push(pg); router.startRouter(pg.window);
  await pg.mount(h("div", null, h(panel.HubPanel, { route: { tab: "exposures" } }), h(confirm.ConfirmHost, {}))); await settle(10); return pg;
}
const writes = (calls: any[]) => calls.filter(c => c.method !== "GET").map(c => [c.method, c.path, c.body]);
const button = (pg: AppPage, text: string) => [...(pg.document as any).querySelectorAll("button")].find((b: any) => b.textContent.trim() === text);
async function menuItem(pg: AppPage, item: string) {
  fire(pg.root.querySelector("[data-hub-who-may-ask] [aria-haspopup=menu]"), "click"); await settle(10);
  const it = [...(pg.document as any).querySelectorAll("[role=menuitem]")].find((x: any) => x.textContent.trim() === item);
  expect(it, item).toBeTruthy(); fire(it, "click"); await settle(20);
}

describe("the owner's shared agents on the Hub (M-4225)", () => {
  it("lists the owner's shared agents, each linked to its page, and names the Fleet for sharing itself", async () => {
    api({ mine: [agent(), agent({ id: "cccccccc-1111-4222-8333-444444444444", displayName: "Old personal", kind: "personal" })] });
    const pg = await mount("/ui/hub/exposures");
    await until(() => pg.root.querySelector("[data-hub-shared-agents] a"));
    const links = [...pg.root.querySelectorAll("[data-hub-shared-agents] a")].map((a: any) => [a.getAttribute("href"), a.textContent.includes("Worker")]);
    expect(links).toEqual([[`/ui/hub/exposures?agent=${ID}`, true]]);
    expect(pg.root.textContent).toContain("To share another agent or stop sharing one, open the Fleet that runs it: Settings → Hub.");
    expect(pg.root.textContent).not.toContain("Shared agents are managed in the Fleet");
    expect(button(pg, "Share")).toBeUndefined();
  });
  it("keeps the Fleet pointer alone on a Hub without the feature", async () => {
    api({ features: [] });
    const pg = await mount("/ui/hub/exposures?agent=" + ID);
    await until(() => pg.root.querySelector("[data-hub-owner-pointer]"));
    expect(pg.root.querySelector("[data-hub-shared-agents]")).toBeNull();
    expect(pg.root.querySelector("[data-hub-owner-agent]")).toBeNull();
    expect(pg.root.textContent).toContain("Shared agents are managed in the Fleet that runs them");
  });
  it("the old ?grant=1 link opens Allow, and Allow sends exactly what the form says", async () => {
    const calls = api();
    const pg = await mount(`/ui/hub/exposures?agent=${ID}&grant=1`);
    await until(() => (pg.document as any).querySelector(".hub-grant"));
    expect(writes(calls)).toEqual([]);
    const login = (pg.document as any).querySelector(".hub-grant input"); login.value = "second"; fire(login, "input"); await settle(4);
    const days = (pg.document as any).querySelector(".hub-grant select"); days.value = "30"; fire(days, "change"); await settle(4);
    fire(button(pg, "Allow"), "click"); await settle(20);
    expect(writes(calls)).toEqual([["POST", "/hub/v1/grants", { exposureId: ID, exposureRevision: 7, login: "second", days: 30 }]]);
    expect(calls.find(c => c.method === "POST")!.csrf).toBe("c".repeat(64));
  });
  it("Extend offers only lengths that end later, and Revoke asks first", async () => {
    const calls = api({ mine: [agent({ grants: [grant({ expiresAt: Date.now() + 20 * DAY })] })] });
    const pg = await mount(`/ui/hub/exposures?agent=${ID}`);
    await until(() => pg.root.querySelector("[data-hub-who-may-ask] .hub-row"));
    expect(pg.root.querySelector("[data-hub-recent-questions]")!.textContent).toContain("Answered");
    await menuItem(pg, "Extend…");
    const options = [...(pg.document as any).querySelectorAll("[data-hub-extend] option")].map((o: any) => o.value);
    expect(options).toEqual(["30", "90"]);
    fire(button(pg, "Extend"), "click"); await settle(20);
    expect(writes(calls)).toEqual([["POST", `/hub/v1/grants/${GID}/extend`, { revision: 3, days: 30 }]]);
    const asked: string[] = [];
    (globalThis as any).confirm = (m: string) => { asked.push(m); return false; };
    await menuItem(pg, "Revoke…");
    expect(asked).toEqual([expect.stringContaining("Reader")]);
    expect(writes(calls)).toHaveLength(1);
    (globalThis as any).confirm = (m: string) => { asked.push(m); return true; };
    await menuItem(pg, "Revoke…");
    expect(writes(calls)[1]).toEqual(["DELETE", `/hub/v1/grants/${GID}?revision=3`, undefined]);
  });
  it("hides Extend for an AD group from an owner who isn't a Hub administrator", async () => {
    api({ mine: [agent({ grants: [grant({ subject: { kind: "group" }, subjectLogin: undefined, subjectName: "Ops" })] })] });
    const pg = await mount(`/ui/hub/exposures?agent=${ID}`);
    await until(() => pg.root.querySelector("[data-hub-who-may-ask] .hub-row"));
    fire(pg.root.querySelector("[data-hub-who-may-ask] [aria-haspopup=menu]"), "click"); await settle(10);
    expect([...(pg.document as any).querySelectorAll("[role=menuitem]")].map((x: any) => x.textContent.trim())).toEqual(["Revoke…"]);
  });
  it.each([["published", 0, true], ["paused", 2, false]] as const)("a %s agent: Pause/Resume sends its revision and sharing epoch", async (state, epoch, paused) => {
    const calls = api({ mine: [agent({ state, ...(epoch ? { sharingEpoch: epoch } : {}) })] });
    const pg = await mount(`/ui/hub/exposures?agent=${ID}`);
    await until(() => pg.root.querySelector("[data-hub-sharing-pause] button"));
    fire(pg.root.querySelector("[data-hub-sharing-pause] button"), "click"); await settle(20);
    expect(writes(calls)).toEqual([["POST", `/hub/v1/exposures/${ID}/sharing`, { revision: 7, sharingEpoch: epoch, paused }]]);
    expect(button(pg, "Allow…") === undefined).toBe(state === "paused");
  });
  it.each(["unknown", "personal", "frozen", "withdrawn"])("no Allow, Extend or Pause for a %s agent", async control => {
    const calls = api({ mine: control === "unknown" ? [] : [agent(control === "personal" ? { kind: "personal" } : { state: control })] });
    const pg = await mount(`/ui/hub/exposures?agent=${ID}&grant=1`);
    await until(() => pg.root.querySelector("[data-hub-owner-agent]")); await settle(10);
    expect((pg.document as any).querySelector(".hub-grant")).toBeNull();
    expect(pg.root.querySelector("[data-hub-who-may-ask]")).toBeNull();
    expect(pg.root.querySelector("[data-hub-sharing-pause]")).toBeNull();
    expect(writes(calls)).toEqual([]);
  });
  it("counts and lists only grants for the agent's current revision (Prism #4922)", async () => {
    const old = "eeeeeeee-1111-4222-8333-444444444444";
    api({ mine: [agent({ grants: [grant(), grant({ id: old, subjectName: "Former", subjectLogin: "former", exposureRevision: 6 })] })] });
    const pg = await mount("/ui/hub/exposures");
    await until(() => pg.root.querySelector("[data-hub-shared-agents] a"));
    expect(pg.root.querySelector("[data-hub-shared-agents] a")!.textContent).toContain("1 may ask");
  });
  it("the agent page lists only the current revision's grants (Prism #4922)", async () => {
    api({ mine: [agent({ grants: [grant(), grant({ id: "eeeeeeee-1111-4222-8333-444444444444", subjectName: "Former", subjectLogin: "former", exposureRevision: 6 })] })] });
    const pg = await mount(`/ui/hub/exposures?agent=${ID}`);
    await until(() => pg.root.querySelector("[data-hub-who-may-ask] .hub-row"));
    expect([...pg.root.querySelectorAll("[data-hub-who-may-ask] .hub-row strong")].map((n: any) => n.textContent)).toEqual(["Reader"]);
  });
  it("lists the agent's rooms with no Leave this room (the page's owner actions don't include it)", async () => {
    api({ features: ["owner-who-may-ask-v1", "sharing-pause-v1", "rooms-v1"] });
    const pg = await mount(`/ui/hub/exposures?agent=${ID}`);
    await until(() => pg.root.querySelector(".hub-agent-rooms li"));
    expect(pg.root.querySelector(".hub-agent-rooms")!.textContent).toContain("Weekly sync");
    expect(pg.root.querySelector(".hub-agent-rooms button")).toBeNull();
    expect(pg.root.textContent).not.toContain("Leave this room");
  });
  it("the way back is worded in the language the page is drawn in, not the one the module loaded in", async () => {
    api();
    const pg = await mount(`/ui/hub/exposures?agent=${ID}`);
    await until(() => pg.root.querySelector("[data-hub-owner-agent] .hub-crumb"));
    expect(pg.root.querySelector(".hub-crumb")!.textContent.trim()).toBe("Shared agents");
    await pg.unmount(); i18n.setLang("zh-TW", { store: false }); api();
    await pg.mount(h("div", null, h(panel.HubPanel, { route: { tab: "exposures" } }), h(confirm.ConfirmHost, {})));
    await until(() => pg.root.querySelector("[data-hub-owner-agent] .hub-crumb"));
    expect(pg.root.querySelector(".hub-crumb")!.textContent.trim()).toBe("分享的 Agent");
  });
  it("speaks Traditional Chinese", async () => {
    api(); i18n.setLang("zh-TW", { store: false });
    const pg = await mount("/ui/hub/exposures");
    await until(() => pg.root.querySelector("[data-hub-shared-agents] a"));
    expect(pg.root.textContent).toContain("選一個 Agent，變更誰可以向它提問。");
    expect(pg.root.textContent).toContain("要分享其他 Agent 或停止分享，請開啟執行它的 Fleet：「設定 → Hub」。");
  });
});
