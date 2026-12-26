/** #5946: the test question on the owner's two pages (the Hub's My shared agents, the Fleet's Settings → Hub) and the administrator's switch. */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const A = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee", AT = new Date(2026, 11, 26, 9, 10).getTime();
const COST = "A test uses one short turn of the agent's quota.";
let mod: any, client: any, panel: any, router: any, i18n: any, card: any, p: AppPage | undefined;
beforeAll(async () => { const first = page(); mod = await import("/ui/js/hub-test-question.js"); client = await import("/ui/js/hub-client.js"); panel = await import("/ui/js/panel-hub.js");
  router = await import("/assets/app-nav.js"); i18n = await import("/assets/app-i18n.js"); card = await import("/ui/js/settings-hub.js"); first.restore(); });
afterEach(async () => { vi.useRealTimers(); await p?.unmount(); p?.restore(); p = undefined; client.setHubClient(null); panel.resetHubSession(); i18n.setLang("en", { store: false }); vi.unstubAllGlobals(); });
const until = async (ok: () => unknown) => { for (let i = 0; i < 400 && !ok(); i++) await settle(3); expect(ok(), p!.root.textContent.slice(0, 900)).toBeTruthy(); };
const line = () => p!.root.querySelector("[data-agent-test]") as any, button = () => line()?.querySelector("button") as any;

describe("the words", () => {
  const failed = (reason: string, over = {}) => ({ state: "failed", reason, at: AT, ...over });
  const REASONS = ["policy", "declined", "approval-expired", "stopped", "cannot-answer", "no-answer", "slow", "offline", "not-allowed", "failed"];
  it.each(["en", "zh-TW"])("every reason has its own words and its own next step (%s)", (lang) => {
    i18n.setLang(lang, { store: false });
    const said = REASONS.map(reason => mod.testWords(failed(reason)));
    for (const w of said) for (const text of [w.text, w.next]) { expect(text).toBeTruthy(); expect(text).not.toMatch(/hubTest\./); if (lang === "zh-TW") expect(text).not.toMatch(/[；;]/); }
    expect(new Set(said.map(w => w.text)).size).toBe(REASONS.length); expect(new Set(said.map(w => w.next)).size).toBe(REASONS.length);
  });
  it("a missing policy says the test runs by itself only when it will, and an approval names where to give it", () => {
    expect(mod.testWords(failed("policy", { runs: true })).next).toContain("The test then runs by itself.");
    expect(mod.testWords(failed("policy")).next).toContain("Then test it again.");
    expect(mod.testWords({ state: "approval" }).next).toBe("Let it answer in Needs you."); expect(mod.testWords({ state: "approval" }, true).next).toBe("Let it answer in Needs you on your Fleet.");
    expect(mod.testWords({ state: "answered", at: AT })).toEqual({ text: expect.stringMatching(/^Test answered, Dec 26, 9:10.AM$/) });
    expect(mod.testWords(failed("something-newer")).text).toBe("The test question didn't get through.");
  });
});

describe("the Hub's My shared agents", () => {
  async function open(tests: unknown[], { query = "", reply = { status: 200, body: { test: { state: "testing" } } } as { status: number; body: unknown } } = {}) {
    let n = 0; const sent: string[] = [];
    const routes: Record<string, () => unknown> = { "/hub/v1/session": () => ({ signedIn: true, displayName: "Alex", login: "alex", csrf: "c".repeat(64), hub: { name: "Hub" }, features: ["owner-who-may-ask-v1", "rooms-v1"] }),
      "/hub/v1/rooms": () => ({ rooms: [] }), "/hub/v1/pairings": () => ({ pairings: [] }), "/hub/v1/me/fleets": () => ({ fleets: [] }),
      [`/hub/v1/exposures/${A}/activity`]: () => ({ activity: [] }), [`/hub/v1/exposures/${A}/rooms`]: () => ({ rooms: [] }),
      "/hub/v1/exposures": () => ({ mine: [{ id: A, displayName: "Notes", state: "published", grants: [], revision: 1, test: tests[Math.min(n++, tests.length - 1)] }], askable: [] }) };
    client.setHubClient(client.createHubWebClient({ fetchImpl: async (url: string, init?: any) => {
      const path = url.split("?")[0]!;
      if (path === `/hub/v1/exposures/${A}/test`) { sent.push(init.method); return { ok: reply.status === 200, status: reply.status, json: async () => reply.body, headers: { get: () => null } }; }
      const json = routes[path]?.(); return { ok: !!json, status: json ? 200 : 404, json: async () => json ?? { code: "not-found" }, headers: { get: () => null } };
    } })); panel.resetHubSession();
    p = page({ url: `https://hub.test/ui/hub/exposures${query}`, storage: { agend_tour_done: "1" } }); p.document.body.setAttribute("data-hub", "hub"); router.startRouter(p.window);
    await p.mount(h(panel.HubPanel, { route: { tab: "exposures" }, navKey: "exposures" }));
    await until(() => p!.root.querySelector(query ? "[data-hub-owner-agent] h3" : "[data-hub-shared-agents] .hub-row"));
    return { sent };
  }
  it.each(["", `?agent=${A}`])("shows the result, asks when pressed, and says what became of it (%s)", async (query) => {
    const { sent } = await open([{ state: "none" }, { state: "testing" }], { query });
    expect(line().textContent).toContain("Not tested yet."); expect(line().textContent).toContain(COST); expect(button().getAttribute("aria-label")).toBe("Test Notes");
    expect(button().closest("a"), "the row's link doesn't hold the button").toBeNull();
    fire(button(), "click"); await until(() => line().textContent.includes("Testing…"));
    expect(sent).toEqual(["POST"]); expect(button().disabled).toBe(true);
  });
  it.each([[429, "test-limited", "This agent was tested less than a minute ago."], [409, "test-running", "A test of this agent is already running."], [503, "unavailable", "The test couldn't be started."]])
  ("a refusal says why (%s %s)", async (status, error, words) => {
    await open([{ state: "answered", at: AT }], { reply: { status, body: { code: error } } });
    fire(button(), "click"); await until(() => line().querySelector('[role="alert"]')); expect(line().querySelector('[role="alert"]').textContent).toContain(words); expect(button().disabled).toBe(false);
  });
  it("offers no button to a Fleet that must be updated first, and shows nothing for a Hub without tests", async () => {
    await open([{ state: "update-fleet" }]); expect(line().textContent).toContain("Update the Fleet, then test this agent."); expect(button()).toBeNull();
    await p!.unmount(); p!.restore(); panel.resetHubSession();
    await open([undefined]); expect(line()).toBeNull();
  });
});

it("reads again while a test is on its way, and stops once it has its result", async () => {
  p = page(); vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const reload = vi.fn(async () => {}); let set: any;
  const { useState } = await import("/assets/app-html.js") as any;
  const Host = () => { const [tests, put] = useState([{ state: "testing" }]); set = put; mod.useTestResults(tests, reload); return null; };
  await p.mount(h(Host, {})); await settle(20);
  await vi.advanceTimersByTimeAsync(12_500); expect(reload).toHaveBeenCalledTimes(3);
  set([{ state: "approval" }]); await settle(20); reload.mockClear(); await vi.advanceTimersByTimeAsync(41_000); expect(reload).toHaveBeenCalledTimes(2);
  set([{ state: "none" }]); await settle(20); reload.mockClear(); await vi.advanceTimersByTimeAsync(60_000); expect(reload, "a few times only").toHaveBeenCalledTimes(3);
  set([{ state: "answered", at: AT }, undefined]); await settle(20); reload.mockClear(); await vi.advanceTimersByTimeAsync(60_000); expect(reload).not.toHaveBeenCalled();
});

describe("the Fleet's Settings → Hub", () => {
  async function open(test: unknown, ownerTest?: any) {
    const row = { agent: "notes", display: "Notes", exposureId: A, revision: 2, state: "published", policy: { dataView: "agent", tools: [] }, enforceable: true, choices: { dataViews: [], tools: [] }, pending: null };
    const ownerView = vi.fn(async () => ({ ok: true, state: "ready", value: { exposures: [{ id: A, revision: 2, displayName: "Notes", state: "published", sharingEpoch: 1, grantCount: 1, earliestExpiry: null, quotaVisible: false,
      findable: { on: false, available: true, revision: 0 }, previousList: false, ...(test ? { test } : {}) }], canGrantGroups: false, ownerName: "Grace" } }));
    client.setHubClient({ stub: false, pairing: async () => ({ state: "paired", binding: "b1", hub: { hubId: "h", name: "Team", memberOrigin: "https://hub.test", webOrigin: "https://hub.test", fingerprint: { kind: "hub-key", digest: "a".repeat(64) } } }),
      exposures: async () => [row], setExposed: vi.fn(), subscribe: () => () => {}, ownerManageV1: true, ownerView, ...(ownerTest ? { ownerTest } : {}) });
    p = page({ url: "http://127.0.0.1:19280/settings/hub", storage: { agend_tour_done: "1" } }); p.document.body.setAttribute("data-hub", "member");
    await p.mount(h(card.HubConnectCard, {})); await until(() => p!.root.querySelector(".shared-agent-summary"));
    return { ownerView };
  }
  it("shows the result on the agent's row and tests it from there", async () => {
    const ownerTest = vi.fn(async () => ({ ok: false, error: "limited" })), { ownerView } = await open({ state: "failed", reason: "stopped", at: AT }, ownerTest);
    expect(line().closest(".hub-exposure")).toBeTruthy(); expect(line().textContent).toContain("The agent isn't running"); expect(line().textContent).toContain(COST);
    const reads = ownerView.mock.calls.length; fire(button(), "click"); await until(() => line().querySelector('[role="alert"]'));
    expect(ownerTest).toHaveBeenCalledWith(A); expect(ownerView.mock.calls.length).toBeGreaterThan(reads); expect(line().querySelector('[role="alert"]').textContent).toContain("less than a minute ago");
  });
  it("shows nothing where the Hub has no tests, and no button in a page whose client can't ask", async () => {
    await open(undefined, vi.fn()); expect(line()).toBeNull(); await p!.unmount(); p!.restore();
    await open({ state: "none" }); expect(line().textContent).toContain("Not tested yet."); expect(button()).toBeNull();
  });
});

it("the administrator's switch saves, takes back a change someone else beat it to, and isn't there on an older Hub", async () => {
  let answer: any = { ok: true, automatic: false, revision: 1 };
  const c = { agentTests: vi.fn(async () => ({ ok: true, automatic: true, revision: 0 })), saveAgentTests: vi.fn(async () => answer) };
  p = page(); await p.mount(h(mod.AgentTestsAdmin, { client: c })); await until(() => p!.root.querySelector("input"));
  const box = () => p!.root.querySelector("input") as any; expect(box().checked).toBe(true); expect(p.root.textContent).toContain("Owners can test their own agents at any time, even when this is off.");
  const flip = async (on: boolean) => { box().checked = on; fire(box(), "change"); await settle(20); };
  await flip(false); expect(c.saveAgentTests).toHaveBeenCalledWith({ automatic: false, ifRevision: 0 }); expect(box().checked).toBe(false);
  answer = { ok: false, status: 409, code: "revision-conflict" }; await flip(true); expect(p.root.querySelector('[role="alert"]')!.textContent).toBe("Someone else changed this. The current setting is shown.");
  await p.unmount(); p.restore(); p = page(); await p.mount(h(mod.AgentTestsAdmin, { client: {} })); await settle(20); expect(p.root.querySelector("input")).toBeNull();
});
