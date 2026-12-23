import { expect, it } from "vitest";
import { h, page, settle, settleWhile } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

it("opens a directory link and checks the viewer's grant again at Start chat", async () => {
  const person = { realm: "corp", objectId: "11111111-2222-4333-8444-555555555555" };
  const pg = page({ url: "https://hub.example.test/ui/hub?view=person&person=corp%2F" + person.objectId });
  const client = await import("/ui/js/hub-client.js");
  const panel = await import("/ui/js/panel-hub.js");
  const router = await import("/assets/app-nav.js");
  const writes: unknown[] = [];
  try {
    router.startRouter(pg.window);
    client.setHubClient(client.createHubWebClient({ fetchImpl: async (path: string, init: any) => {
      if (init.body) writes.push([path, JSON.parse(init.body)]);
      const json = path === "/hub/v1/session" ? { signedIn: true, displayName: "Reader", login: "reader", csrf: "c".repeat(64), features: [] }
        : path === "/hub/v1/person" ? { name: "Person", login: "account", agents: [{ id: "a", name: "Atlas" }], fleetConnected: true, appConnected: false }
        : path === "/hub/v1/exposures" ? { askable: [{ exposure: { id: "a" }, grant: { id: "fresh" } }] }
        : path === "/hub/v1/rooms" && init.body ? { room: { id: "room" } } : { rooms: [] };
      return { ok: true, status: 200, json: async () => json, text: async () => JSON.stringify(json) };
    }}));
    await pg.mount(h(panel.HubPanel, { route: { tab: "ask" } }));
    // M-5445: the page's own module loads on first use, so wait for what is read below, not for a number of turns.
    await settleWhile(() => !pg.root.querySelector(".hub-person-page button.btn-primary"));
    const card = pg.root.querySelector(".hub-person-page");
    expect(card.textContent).toContain("AgEnD Fleet: connected");
    expect(card.textContent).toContain("AI app: not connected");
    expect(card.textContent).not.toContain("My shared agents");
    expect(card.querySelector("button.btn-primary").textContent).toBe("Start chat");
    fire(card.querySelector("button.btn-primary"), "click"); await settleWhile(() => writes.length < 2); await settle(10);
    expect(writes).toEqual([["/hub/v1/person", { person }], ["/hub/v1/rooms", { exposureId: "a", grantId: "fresh" }]]);
  } finally { await pg.unmount(); client.setHubClient(null); panel.resetHubSession(); pg.restore(); }
});
