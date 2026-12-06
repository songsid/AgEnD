import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
let p: AppPage | undefined, client: any, panel: any, router: any;
const ROOM = "11111111-2222-4333-8444-555555555555", AGENT = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const signed = { signedIn: true, displayName: "Alex", login: "alex", admin: true, csrf: "c".repeat(64), hub: { name: "Team Hub" } };
const room = { id: ROOM, exposureId: AGENT, grantId: "g", state: "active", exposureName: "Guide", ownerName: "Olivia", exposureState: "published", features: [] };
type Reply = [number, any];
function held() { let release!: (r: Reply) => void; const promise = new Promise<Reply>(r => { release = r; }); return { promise, release }; }
const until = async (fn: () => unknown) => { for (let i = 0; i < 100 && !fn(); i++) await settle(3); expect(fn()).toBeTruthy(); };
beforeAll(async () => {
  const initial = page();
  client = await import("/ui/js/hub-client.js"); panel = await import("/ui/js/panel-hub.js"); router = await import("/assets/app-nav.js");
  initial.restore();
});
afterEach(async () => { if (p) { await p.unmount(); p.restore(); p = undefined; } client.setHubClient(null); panel.resetHubSession(); vi.unstubAllGlobals(); });
function api(overrides: Record<string, () => Reply | Promise<Reply>>) {
  const routes: Record<string, () => Reply | Promise<Reply>> = {
    "/hub/v1/session": () => [200, signed], "/hub/v1/rooms": () => [200, { rooms: [room] }],
    "/hub/v1/exposures": () => [200, { mine: [{ id: AGENT, displayName: "Guide", state: "published", grants: [], revision: 1 }], askable: [] }],
    "/hub/v1/pairings": () => [200, { pairings: [] }],
    [`/hub/v1/rooms/${ROOM}/messages`]: () => [200, { entries: [], room }],
    "/hub/v1/me/fleets": () => [200, { fleets: [] }],
    "/hub/v1/admin/overview": () => [200, { fleets: [], pairings: [] }], ...overrides,
  };
  client.setHubClient(client.createHubWebClient({ fetchImpl: async (url: string) => {
    const [status, json] = await (routes[url.split("?")[0]!] || (() => [404, { code: "not-found" }] as Reply))();
    return { ok: status >= 200 && status < 300, status, json: async () => json, headers: { get: () => null } };
  } }));
  panel.resetHubSession();
}
async function mount(tab = "ask", query = "", sessionRow = false) {
  p = page({ url: `https://hub.test/ui/hub${query}`, storage: { agend_tour_done: "1" } });
  p.document.body.setAttribute("data-hub", "hub"); router.startRouter(p.window);
  await p.mount(h("div", {}, sessionRow ? h(panel.HubSessionMenu, {}) : null, h(panel.HubPanel, { route: { tab }, navKey: tab })));
}

describe("#3290 Hub initial reads", () => {
  it("keeps the session unknown until its read settles, rather than presenting signed out", async () => {
    const pending = held(); api({ "/hub/v1/session": () => pending.promise }); await mount("ask", "", true);
    expect(p!.root.querySelector(".hub-session .skeleton")).not.toBeNull();
    expect(p!.root.querySelector(".p-hub .skeleton")).not.toBeNull();
    expect(p!.root.textContent).not.toContain("Not signed in");
    pending.release([401, {}]); await until(() => p!.root.querySelector("#hubLogin"));
    expect(p!.root.querySelector(".p-hub .skeleton")).toBeNull();
  });

  it("shows a pending room list instead of a completed choose/empty result", async () => {
    const pending = held(); api({ "/hub/v1/rooms": () => pending.promise }); await mount();
    await until(() => p!.root.querySelector(".hub-home .skeleton"));
    expect(p!.root.querySelector(".hub-home .empty")).toBeNull();
    pending.release([200, { rooms: [] }]); await until(() => p!.root.querySelector(".hub-home .hub-launch"));   // M-3190: nothing to open — the launcher
    expect(p!.root.querySelector(".hub-home .skeleton")).toBeNull();
  });

  it("keeps room lookup and history pending separately, then ends the empty history skeleton", async () => {
    const rooms = held(), history = held(); api({ "/hub/v1/rooms": () => rooms.promise, [`/hub/v1/rooms/${ROOM}/messages`]: () => history.promise });
    await mount("ask", `?room=${ROOM}`); await until(() => p!.root.querySelector(".hub-room-loading .skeleton"));
    rooms.release([200, { rooms: [room] }]); await until(() => p!.root.querySelector("#msgIn"));
    expect(p!.root.querySelector(".hub-scroller .skeleton")).not.toBeNull();
    expect(p!.root.querySelector(".hub-room-empty")).toBeNull();
    expect(p!.root.querySelector("#msgIn")).not.toBeNull();
    history.release([200, { entries: [], room }]); await until(() => p!.root.querySelector(".hub-room-empty"));
    expect(p!.root.querySelector(".hub-scroller .skeleton")).toBeNull();
  });

  it("a failed first history read ends with Retry and can reach a known empty room", async () => {
    let fail = true; api({ [`/hub/v1/rooms/${ROOM}/messages`]: () => fail ? [503, { code: "unreachable" }] : [200, { entries: [], room }] });
    await mount("ask", `?room=${ROOM}`); await until(() => p!.root.querySelector(".hub-scroller .error-state"));
    expect(p!.root.querySelector(".hub-scroller .skeleton")).toBeNull();
    expect(p!.root.querySelector(".hub-room-empty")).toBeNull();
    fail = false; fire(p!.root.querySelector(".hub-scroller .error-state button")!, "click");
    await until(() => p!.root.querySelector(".hub-room-empty"));
  });

  it("shows a skeleton until the pointer Fleet list is known", async () => {
    const fleets = held(); api({ "/hub/v1/me/fleets": () => fleets.promise });
    await mount("exposures", `?agent=${AGENT}&grant=1`);
    await until(() => p!.root.querySelector(".hub-owner .sk-rows"));
    expect(p!.root.textContent).not.toContain("You have no Fleet");
    fleets.release([200, { fleets: [{ id: "fleet", label: "Office Fleet", connected: true, ownerManage: true }] }]);
    await until(() => p!.root.textContent.includes("Office Fleet"));
    expect(p!.root.querySelector(".hub-owner .skeleton")).toBeNull();
  });

  it("retries a failed pointer Fleet list", async () => {
    let available = false;
    api({ "/hub/v1/me/fleets": () => available ? [200, { fleets: [] }] : [503, { code: "unreachable" }] });
    await mount("exposures");
    await until(() => p!.root.querySelector(".hub-owner .error-state"));
    available = true;
    fire(p!.root.querySelector(".hub-owner .error-state button")!, "click");
    await until(() => p!.root.textContent.includes("You have no Fleet"));
  });

  it("shows the owner's messages below the Fleet list while the Fleet is offline", async () => {
    api({
      "/hub/v1/session": () => [200, { ...signed, features: ["message-moderation-v1", "owner-message-preview-v1"] }],
      "/hub/v1/me/fleets": () => [200, { fleets: [{ id: "fleet", label: "Office Fleet", connected: false, ownerManage: true }] }],
      "/hub/v1/agent-messages": () => [200, { messages: [{
        id: AGENT, agent: "Planning notes", kind: "answer", recipient: "Alex",
        at: Date.now(), preview: { kind: "text", text: "Synthetic offline answer" },
      }] }],
    });
    await mount("exposures");
    await until(() => p!.root.querySelector(".hub-owned-messages")?.textContent?.includes("Synthetic offline answer"));
    const sections = p!.root.querySelectorAll("[data-hub-owner-pointer] > section");
    expect(sections[0]?.querySelector("h2")?.textContent).toBe("Shared agents");
    expect(sections[0]?.textContent).toContain("Office Fleet");
    expect(sections[0]?.textContent).toContain("Offline");
    expect(sections[1]?.querySelector("h2")?.textContent).toBe("Messages from your agents");
  });

  it("does not call unknown admin fleets zero, and a failure has a working Retry", async () => {
    const overview = held(); let first = true;
    api({ "/hub/v1/admin/overview": () => first ? overview.promise : [200, { fleets: [], pairings: [] }] }); await mount("admin");
    await until(() => p!.root.querySelector(".hub-admin .skeleton"));
    expect(p!.root.textContent).not.toContain("Paired fleets (0)");
    overview.release([503, { code: "unreachable" }]); await until(() => p!.root.querySelector(".hub-admin .error-state"));
    expect(p!.root.querySelector(".hub-admin .skeleton")).toBeNull();
    first = false; fire(p!.root.querySelector(".hub-admin .error-state button")!, "click");
    await until(() => p!.root.querySelector(".hub-steps"));
  });

  it("M-3190: the New chat launcher is pending until catalog data arrives — no empty card before it", async () => {
    // No chat yet (a chat would open on 對話 — M-3204), so 對話 is the list and its 新對話 the launcher.
    const catalog = held(); api({ "/hub/v1/exposures": () => catalog.promise, "/hub/v1/rooms": () => [200, { rooms: [] }] }); await mount();
    await until(() => p!.root.querySelector(".side-new")); fire(p!.root.querySelector(".side-new")!, "click");
    await until(() => p!.root.querySelector(".hub-launch .skeleton")); expect(p!.root.querySelector(".hub-launch-empty")).toBeNull();
    catalog.release([200, { askable: [] }]); await until(() => p!.root.querySelector(".hub-launch-empty"));
    expect([p!.root.querySelector(".hub-launch .skeleton"), p!.root.querySelector("dialog")]).toEqual([null, null]);
  });
});

describe("#3290 Hub-related fleet Settings", () => {
  it("pairing read failures end the skeleton and Retry can show the connect form", async () => {
    p = page(); const first = held(); let fail = false;
    client.setHubClient({ pairing: () => fail ? Promise.resolve({ state: "unpaired" }) : first.promise.then(() => { throw new Error("offline"); }), subscribe: () => () => {} });
    const { HubConnectCard } = await import("/ui/js/settings-hub.js");
    await p.mount(h(HubConnectCard, {})); expect(p.root.querySelector(".s-hub-connect .skeleton")).not.toBeNull();
    first.release([503, {}]); await until(() => p!.root.querySelector(".s-hub-connect .error-state"));
    expect(p.root.querySelector(".s-hub-connect .skeleton")).toBeNull();
    fail = true; fire(p.root.querySelector(".error-state button")!, "click"); await until(() => p!.root.querySelector("#hubAddress"));
  });

  it("exposure inventory has its own pending and failed states, never a false no-agents result", async () => {
    p = page(); let bad = true; const pending = held();
    client.setHubClient({ pairing: async () => ({ state: "paired", link: "online", hub: { name: "Hub", memberOrigin: "https://hub.test", fingerprint: { digest: "a".repeat(64) } } }),
      subscribe: () => () => {}, exposures: () => bad ? pending.promise.then(() => { throw new Error("offline"); }) : Promise.resolve([]) });
    const { HubConnectCard } = await import("/ui/js/settings-hub.js"); await p.mount(h(HubConnectCard, {}));
    await until(() => p!.root.querySelector(".hub-exposures .skeleton"));
    expect(p.root.textContent).not.toContain("No agents");
    pending.release([503, {}]); await until(() => p!.root.querySelector(".hub-exposures .error-state"));
    expect(p.root.querySelector(".hub-exposures .skeleton")).toBeNull();
    bad = false; fire(p.root.querySelector(".hub-exposures .error-state button")!, "click");
    await until(() => !p!.root.querySelector(".hub-exposures .error-state"));
  });

  it.each([
    ["membership", "HubMembershipSettings", ".hub-membership-settings", "settings-hub-membership.js"],
    ["retention", "HubRetentionSettings", ".hub-retention", "settings-hub-retention.js"],
    ["certificate", "HubBrowserCertificateSettings", ".hub-browser-certificate", "settings-hub-browser-certificate.js"],
  ])("%s first read has a skeleton and a failed read ends it", async (_name, component, selector, module) => {
    p = page(); const pending = held();
    vi.stubGlobal("fetch", vi.fn(async () => { await pending.promise; return { ok: false, status: 503, json: async () => ({}) }; }));
    const loaders: Record<string, () => Promise<any>> = {
      "settings-hub-membership.js": () => import("/ui/js/settings-hub-membership.js"),
      "settings-hub-retention.js": () => import("/ui/js/settings-hub-retention.js"),
      "settings-hub-browser-certificate.js": () => import("/ui/js/settings-hub-browser-certificate.js"),
    };
    const mod = await loaders[module!]!(); await p.mount(h(mod[component!], {}));
    expect(p.root.querySelector(`${selector} .skeleton`)).not.toBeNull();
    expect(p.root.querySelector(`${selector} input[role="switch"]`)).toBeNull();
    pending.release([503, {}]); await until(() => !p!.root.querySelector(`${selector} .skeleton`));
    expect(p.root.querySelector(`${selector} [role="status"]`)).not.toBeNull();
  });
});
