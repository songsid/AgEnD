// M-4795 (#5496): the owner's Answer rules box under a connected bridge app on My agents → My AI apps.
import { afterEach, beforeAll, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let client: any, shell: any, router: any, i18n: any, hubPanel: any;
const mounted: AppPage[] = [];
const g = globalThis as any;
const APP_ID = "a1111111-1111-4111-8111-111111111111", AGENT = "b2222222-2222-4222-8222-222222222222", EMPTY = "c3333333-3333-4333-8333-333333333333";
const until = async (fn: () => unknown, n = 200) => { for (let i = 0; i < n && !fn(); i++) await settle(5); };
beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  router = await import("/assets/app-nav.js"); shell = await import("/assets/app-shell.js"); i18n = await import("/assets/app-i18n.js");
  client = await import("/ui/js/hub-client.js"); hubPanel = await import("/ui/js/panel-hub.js");
  pg.restore();
});
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } client.setHubClient(null); i18n.setLang("en", { store: false }); });

async function hub(lang = "en", answer: (body: any) => { status: number; json: any } = body => ({ status: 200, json: { ok: true, answerRules: { text: body.text.trim() ? body.text : "", version: body.version + 1 } } })) {
  const session = { signedIn: true, displayName: "Alex", login: "alex", admin: false, csrf: "c".repeat(64), features: ["mcp-apps-v1"] };
  const puts: any[] = [];
  client.setHubClient(client.createHubWebClient({ fetchImpl: async (path: string, init: any = {}) => {
    const key = `${init.method || "GET"} ${path.split("?")[0]}`;
    if (key === `PUT /hub/v1/me/external-agents/${AGENT}/answer-rules`) {
      const body = JSON.parse(init.body); puts.push(body); const out = answer(body);
      return { ok: out.status === 200, status: out.status, json: async () => out.json, headers: { get: () => null } };
    }
    const json = key === "GET /hub/v1/session" ? session : key === "GET /hub/v1/rooms" ? { rooms: [] } : key === "GET /hub/v1/exposures" ? { mine: [], askable: [] }
      : key === "GET /hub/v1/me/fleets" ? { fleets: [] }
      : key === "GET /hub/v1/me/ai-apps" ? { apps: [{ id: APP_ID, name: "Orca bridge", scopes: ["agents:answer", "agents:state"], connectedAt: Date.now(), lastUsedAt: Date.now(),
          agents: [{ id: AGENT, name: "Helper", tool: "Orca", answerRules: { text: "Never give dates.", version: 2 } },
            { id: EMPTY, name: "Second", tool: "Orca", answerRules: { text: "", version: 0 } }] }], address: "https://hub.example.com/mcp", available: true }
      : {};
    return { ok: true, status: 200, json: async () => json, headers: { get: () => null } };
  } }));
  hubPanel.resetHubSession();
  i18n.setLang(lang, { store: false });
  const pg = page({ url: "http://127.0.0.1:19280/ui/hub/exposures?section=ai-apps", storage: { agend_tour_done: "1" } });
  mounted.push(pg);
  router.startRouter(pg.window);
  await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel }]]), onNewInstance() {} }));
  await until(() => pg.document.querySelector("link[data-hub-apps-css]"));
  fire(pg.document.querySelector("link[data-hub-apps-css]")!, "load");
  await until(() => pg.root.querySelector(`#hub-answer-rules-${AGENT}`));
  return { pg, puts };
}
const parts = (pg: AppPage, i = 0) => {
  const box = pg.root.querySelectorAll(".hub-answer-rules")[i]!;
  const buttons = [...box.querySelectorAll("button")] as any[];
  return { box, area: box.querySelector("textarea") as any, buttons, save: buttons[0], label: box.querySelector("label")?.textContent,
    count: () => box.querySelector(".hub-answer-rules-count")?.textContent, status: () => box.querySelector("[role=status]")?.textContent };
};
const type = async (el: any, value: string) => { el.value = value; fire(el, "input"); await settle(4); };

it("shows each agent's rules under the bridge app saves with the read version, and clears by saving an empty box", async () => {
  const { pg, puts } = await hub();
  const p = parts(pg), second = parts(pg, 1);
  expect(pg.root.querySelectorAll(".hub-answer-rules").length).toBe(2);
  expect(p.box.closest(".hub-app-entry")?.textContent).toContain("Orca bridge");
  expect([p.label, second.label]).toEqual(["Answer rules for Helper", "Answer rules for Second"]);
  expect(p.box.querySelector(".hub-answer-rules-help")?.textContent).toContain("not enforcement");
  expect(p.area.getAttribute("aria-describedby")).toBe(`hub-answer-rules-${AGENT}-help hub-answer-rules-${AGENT}-count`);
  expect(p.area.getAttribute("maxlength")).toBe("2000");
  expect(p.buttons).toHaveLength(1);   // no one-click Clear (Lumen)
  expect(p.area.value).toBe("Never give dates.");
  expect(p.count()).toBe("17 / 2,000");
  expect(second.area.value).toBe("");
  expect(second.count()).toBe("0 / 2,000");
  expect(p.save.disabled).toBe(true);   // nothing changed yet
  await type(p.area, "Never give dates.\nSay which version.");
  expect(p.count()).toBe("36 / 2,000");
  expect(p.save.disabled).toBe(false);
  fire(p.save, "click"); await until(() => p.status());
  expect(puts).toEqual([{ text: "Never give dates.\nSay which version.", version: 2 }]);
  expect(p.status()).toBe("Saved. They apply from the next question.");
  expect(p.save.disabled).toBe(true);
  await type(p.area, "");
  fire(p.save, "click"); await until(() => puts.length === 2 && p.status()?.startsWith("Cleared"));
  expect(puts[1]).toEqual({ text: "", version: 3 });
  expect(p.status()).toBe("Cleared. Questions now go without rules.");
  expect(p.area.value).toBe("");
});

it("says the rules changed elsewhere on a stale save, and reads in zh-TW", async () => {
  const { pg } = await hub("zh-TW", () => ({ status: 409, json: { code: "conflict" } }));
  const p = parts(pg);
  expect(p.label).toBe("Helper 的回答規則");
  expect(pg.root.querySelector(".hub-answer-rules-help")?.textContent).toContain("不是強制限制");
  await type(p.area, "x");
  fire(p.save, "click"); await until(() => p.status());
  expect(p.status()).toBe("這些規則已在其他地方變更。請重新載入頁面後再試一次。");
});
