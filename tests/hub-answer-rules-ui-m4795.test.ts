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
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } client.setHubClient(null); i18n.setLang("en", { store: false }); delete g.__rules; delete g.__hold; });

async function hub(lang = "en", answer: (body: any) => { status: number; json: any } = body => ({ status: 200, json: { ok: true, answerRules: { text: body.text.trim() ? body.text : "", version: body.version + 1 } } })) {
  const session = { signedIn: true, displayName: "Alex", login: "alex", admin: false, csrf: "c".repeat(64), features: ["mcp-apps-v1"] };
  const puts: any[] = [];
  client.setHubClient(client.createHubWebClient({ fetchImpl: async (path: string, init: any = {}) => {
    const key = `${init.method || "GET"} ${path.split("?")[0]}`;
    if (key === `PUT /hub/v1/me/external-agents/${AGENT}/answer-rules`) {
      const body = JSON.parse(init.body); puts.push(body); const out = answer(body);
      return { ok: out.status === 200, status: out.status, json: async () => out.json, headers: { get: () => null } };
    }
    if (key === "GET /hub/v1/me/ai-apps" && g.__hold) await g.__hold;
    if (key === "GET /hub/v1/me/ai-apps" && g.__rules && g.__rules() === null) return { ok: false, status: 503, json: async () => ({ code: "unavailable" }), headers: { get: () => null } };
    const json = key === "GET /hub/v1/session" ? session : key === "GET /hub/v1/rooms" ? { rooms: [] } : key === "GET /hub/v1/exposures" ? { mine: [], askable: [] }
      : key === "GET /hub/v1/me/fleets" ? { fleets: [] }
      : key === "GET /hub/v1/me/ai-apps" ? { apps: [{ id: APP_ID, name: "Orca bridge", scopes: ["agents:answer", "agents:state"], connectedAt: Date.now(), lastUsedAt: Date.now(),
          agents: [{ id: AGENT, name: "Helper", tool: "Orca", answerRules: g.__rules?.() ?? { text: "Never give dates.", version: 2 } },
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
  // M-4797: the help once per app, above both boxes, and each box points at it.
  const help = pg.root.querySelectorAll(".hub-answer-rules-help");
  expect(help.length).toBe(1);
  expect(help[0]!.textContent).toContain("not enforcement");
  expect(help[0]!.closest(".hub-answer-rules")).toBeNull();
  expect(help[0]!.getAttribute("id")).toBe(`hub-answer-rules-help-${APP_ID}`);
  expect(p.area.getAttribute("aria-describedby")).toBe(`hub-answer-rules-help-${APP_ID} hub-answer-rules-${AGENT}-count`);
  expect(second.area.getAttribute("aria-describedby")).toBe(`hub-answer-rules-help-${APP_ID} hub-answer-rules-${EMPTY}-count`);
  expect(second.area.getAttribute("placeholder")).toBe("For example: if someone asks about a bug, say it's being worked on and the expected version. Never give dates.");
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

it("a stale save keeps the typed text, reads the current version, and a second Save replaces it; reads in zh-TW", async () => {
  let current = { text: "Never give dates.", version: 2 };
  const { pg, puts } = await hub("zh-TW", body => {
    if (body.version !== 5) { current = { text: "Changed in another tab.", version: 5 }; return { status: 409, json: { code: "conflict" } }; }
    return { status: 200, json: { ok: true, answerRules: { text: body.text, version: 6 } } };
  });
  const p = parts(pg);
  expect(p.label).toBe("Helper 的回答規則");
  expect(pg.root.querySelector(".hub-answer-rules-help")?.textContent).toContain("不是強制限制");
  expect(parts(pg, 1).area.getAttribute("placeholder")).toBe("例如：有人問到 bug 時，可以說正在處理和預計的版本，但不要給日期。");
  // The page's read now returns the newer version, as the Hub would after the other save.
  (globalThis as any).__rules = () => current;
  await type(p.area, "My new rules");
  fire(p.save, "click"); await until(() => p.status());
  expect(p.status()).toBe("這些規則已在其他地方變更。你輸入的內容還在框裡，按「儲存」就會取代那個版本。");
  expect(p.box.querySelector("[role=status]")!.getAttribute("class")).toContain("hub-answer-rules-warn");   // Lumen: a warning, not a hint
  expect(p.area.value).toBe("My new rules");
  expect(p.save.disabled).toBe(false);
  fire(p.save, "click"); await until(() => puts.length === 2 && p.status()?.startsWith("已儲存"));
  expect(puts).toEqual([{ text: "My new rules", version: 2 }, { text: "My new rules", version: 5 }]);
  expect(p.area.value).toBe("My new rules");
});

it("a stale save whose current rules can't be read says to copy the text before reloading", async () => {
  const { pg } = await hub("en", () => ({ status: 409, json: { code: "conflict" } }));
  (globalThis as any).__rules = () => null;
  const p = parts(pg);
  await type(p.area, "x");
  fire(p.save, "click"); await until(() => p.status());
  expect(p.status()).toBe("These rules were changed somewhere else. Copy your text, reload the page and try again.");
  expect(p.area.value).toBe("x");
});

it("stays busy while a 409 reads the current rules, so a second Save can't race it (agy)", async () => {
  let current = { text: "Never give dates.", version: 2 };
  const { pg, puts } = await hub("en", () => { current = { text: "Changed in another tab.", version: 5 }; return { status: 409, json: { code: "conflict" } }; });
  g.__rules = () => current;
  let release!: () => void; g.__hold = new Promise<void>(yes => { release = yes; });
  const p = parts(pg);
  await type(p.area, "Mine");
  fire(p.save, "click"); await until(() => puts.length === 1); await settle(20);
  expect(p.area.disabled).toBe(true);
  expect(p.save.disabled).toBe(true);
  fire(p.save, "click"); await settle(10);
  expect(puts).toHaveLength(1);
  release(); await until(() => p.status());
  expect(p.status()).toContain("Your text is still in the box");
  expect(p.area.disabled).toBe(false);
  expect(p.save.disabled).toBe(false);
});

it("a 409 whose current rules already match the box says Cleared (or Saved), with Save off (agy)", async () => {
  const { pg } = await hub("en", () => ({ status: 409, json: { code: "conflict" } }));
  g.__rules = () => ({ text: "", version: 3 });   // the other tab cleared them too
  const p = parts(pg);
  await type(p.area, "");
  fire(p.save, "click"); await until(() => p.status());
  expect(p.status()).toBe("Cleared. Questions now go without rules.");
  expect(p.save.disabled).toBe(true);
  expect(p.box.querySelector("[role=status]")!.getAttribute("class")).not.toContain("hub-answer-rules-warn");
});
