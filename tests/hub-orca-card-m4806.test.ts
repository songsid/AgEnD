/**
 * M-4806 (#5496): My AI apps shows how to connect an external agent (Orca) — only when the administrator allows external
 * agents and this person may connect apps (the server's `externalAgents`). The commands use
 * this Hub's own address (the bridge's `--hub`: the HTTPS origin of the MCP resource), each Copy copies exactly what is
 * shown, and the full guide is linked. #5877: Orca chat, Orca terminal and herdr each have their own complete steps.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let client: any, shell: any, router: any, i18n: any, hubPanel: any, apps: any;
const mounted: AppPage[] = [];
const g = globalThis as any;
const AI_APPS = "/ui/hub/exposures?section=ai-apps";
const until = async (fn: () => unknown, n = 200) => { for (let i = 0; i < n && !fn(); i++) await settle(5); };
beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  router = await import("/assets/app-nav.js"); shell = await import("/assets/app-shell.js"); i18n = await import("/assets/app-i18n.js");
  client = await import("/ui/js/hub-client.js"); hubPanel = await import("/ui/js/panel-hub.js"); apps = await import("/ui/js/hub-ai-apps.js");
  pg.restore();
});
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } client.setHubClient(null); i18n.setLang("en", { store: false }); });

async function hub(view: Record<string, unknown>, lang = "en") {
  for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }   // one page at a time
  const session = { signedIn: true, displayName: "Alex", login: "alex", admin: false, csrf: "c".repeat(64), features: ["mcp-apps-v1"] };
  client.setHubClient(client.createHubWebClient({ fetchImpl: async (path: string, init: any = {}) => {
    const key = `${init.method || "GET"} ${path.split("?")[0]}`;
    const json = key === "GET /hub/v1/session" ? session : key === "GET /hub/v1/rooms" ? { rooms: [] } : key === "GET /hub/v1/exposures" ? { mine: [], askable: [] }
      : key === "GET /hub/v1/me/fleets" ? { fleets: [] } : key === "GET /hub/v1/me/ai-apps" ? { apps: [], address: "https://hub.example.com/mcp", available: true, ...view } : {};
    return { ok: true, status: 200, json: async () => json, headers: { get: () => null } };
  } }));
  hubPanel.resetHubSession();
  i18n.setLang(lang, { store: false });
  const pg = page({ url: `http://127.0.0.1:19280${AI_APPS}`, storage: { agend_tour_done: "1" } });
  pg.document.body.setAttribute("data-hub", "hub"); pg.document.body.setAttribute("data-hub-name", "Team Hub");
  mounted.push(pg);
  router.startRouter(pg.window);
  await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel }]]), onNewInstance() {} }));
  await until(() => pg.document.querySelector("link[data-hub-apps-css]"));
  fire(pg.document.querySelector("link[data-hub-apps-css]")!, "load");
  await until(() => pg.root.querySelectorAll("#my-ai-apps .card h3").length >= 2);
  await settle(10);
  return pg;
}
const titles = (pg: AppPage) => [...pg.root.querySelectorAll("#my-ai-apps .card h3")].map((n: any) => n.textContent);
const pick = async (pg: AppPage, kind: string) => { const s = card(pg).querySelector("select"); s.value = kind; fire(s, "change"); await settle(5); };
const shownLines = (pg: AppPage) => [...card(pg).querySelectorAll(".hub-bridge-line code")].map((c: any) => c.textContent);
const card = (pg: AppPage) => pg.root.querySelector(".hub-bridge-card") as any;

const bridge = (f: string) => readFileSync(new URL(`../packages/agendhub-bridge/${f}`, import.meta.url), "utf8");
const GUIDE = `https://github.com/songsid/AgEnD/blob/bridge-v${JSON.parse(bridge("package.json")).version}/packages/agendhub-bridge/README.md`;

describe("M-4806 the external-agent (Orca) card on My AI apps", () => {
  it("the steps show only with external agents allowed and app permission", async () => {
    expect(titles(await hub({ externalAgents: true }))).toEqual(["Connect your app", "Connect an external agent (Orca / herdr)", "Connected apps"]);
    for (const view of [{ externalAgents: false }, {}, { available: false, externalAgents: true }]) {
      const pg = await hub(view);
      expect([pg.root.querySelector(".hub-bridge-steps"), pg.root.querySelector(".hub-bridge-line")], JSON.stringify(view)).toEqual([null, null]);
      // M-5463: while it's off the page still names the feature; a Hub that doesn't report it never does.
      expect(titles(pg).includes("Connect an external agent (Orca / herdr)"), JSON.stringify(view)).toBe(view.externalAgents === false);
    }
  });

  it("M-5463: My AI apps shows the off card, after the setup steps, or after the refusal for a person who may not connect apps", async () => {
    let pg = await hub({ externalAgents: false });
    expect(titles(pg)).toEqual(["Connect your app", "Connect an external agent (Orca / herdr)", "Connected apps"]);
    expect(card(pg).textContent).toContain("This is off for your account on this Hub.");
    pg = await hub({ available: false, externalAgents: false });
    expect(titles(pg)).toEqual(["Connect an external agent (Orca / herdr)", "Connected apps"]);
    expect(card(pg).textContent).toContain("This is off for your account on this Hub.");
    expect(pg.root.querySelectorAll(".hub-ai-apps code, .hub-ai-apps select")).toHaveLength(0);   // M-4052: no setup steps
  });

  it.each([["en", "This is off for your account on this Hub. A Hub administrator can turn it on in Administration → Features → AI apps.", "Open AI apps settings"],
    ["zh-TW", "這個 Hub 尚未對你的帳號開放這項功能。Hub 管理員可以在「管理 → 功能 → AI\u00a0App」中開啟。", "開啟 AI App 設定"]])("#5877: the off card says who can turn it on, with no command; only an administrator gets the button (%s)", async (lang, off, open) => {
    for (const admin of [false, true]) {
      for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }   // one page at a time
      const pg = page({ url: `http://127.0.0.1:19280${AI_APPS}` }); mounted.push(pg); i18n.setLang(lang, { store: false });
      await pg.mount(h(apps.ExternalAgentOffCard, { admin })); await settle(5);
      expect(card(pg).textContent).toContain(off); expect(card(pg).querySelectorAll("code, button, select")).toHaveLength(0);
      expect([...card(pg).querySelectorAll("a")].map((a: any) => [a.textContent, a.getAttribute("href")])).toEqual(admin ? [[open, "/ui/hub/admin?view=ai-apps"]] : []);
    }
  });

  it("the steps use this Hub's own address, and each Copy copies exactly what is shown", async () => {
    const copied: string[] = [];
    const pg = await hub({ externalAgents: true }); await pick(pg, "terminal");
    // After the page exists: its harness puts its own navigator in place.
    const had = Object.getOwnPropertyDescriptor(g, "navigator");
    Object.defineProperty(g, "navigator", { configurable: true, value: { ...(g.navigator || {}), clipboard: { writeText: async (s: string) => { copied.push(s); } } } });
    try {
      const shown = shownLines(pg);
      expect(shown).toEqual([
        "npm install -g @songsid/agendhub-bridge@next",
        "orca-ide terminal list --json",
        'agendhub-bridge login --hub https://hub.example.com --agent "Helper=<terminal handle>"',
        "agendhub-bridge run --hub https://hub.example.com",
        "When you get an orchestration notice, run orca-ide orchestration check, then answer with orca-ide orchestration reply --id <id> and keep the subject unchanged.",
      ]);
      for (const button of card(pg).querySelectorAll(".hub-bridge-line button")) { fire(button, "click"); await settle(3); }
      expect(copied).toEqual(shown);
      expect([...card(pg).querySelectorAll(".hub-bridge-line button")].map((b: any) => b.getAttribute("aria-label"))).toEqual(["Copy step 1", "Copy step 2", "Copy step 3", "Copy step 4", "Copy"]);
      await new Promise(r => setTimeout(r, 150)); await settle(2);   // M-4811: the live region is set a moment after it empties
      expect(card(pg).querySelector('[role="status"]').textContent).toBe("Copied.");   // ha("copied"), as the setup card says it
      // Lumen's note 1: after the steps, the room manager still has to let the agent in.
      expect(card(pg).querySelector(".hub-bridge-room").textContent).toBe("Then ask a room manager to allow the agent in the room’s settings, under External agents.");
    } finally { if (had) Object.defineProperty(g, "navigator", had); else delete g.navigator; }
  });

  it("#5877: each kind of agent has its own complete commands, and only an Orca terminal agent needs the instruction", async () => {
    const pg = await hub({ externalAgents: true });
    const install = "npm install -g @songsid/agendhub-bridge@next", at = "--hub https://hub.example.com";
    const texts = () => [...card(pg).querySelectorAll(".hub-bridge-steps > li")].map((li: any) => (li.firstElementChild ?? li).textContent);
    expect([...card(pg).querySelectorAll("option")].map((o: any) => [o.value, o.textContent])).toEqual([["chat", "Orca chat"], ["terminal", "Orca terminal"], ["herdr", "herdr"]]);
    expect(shownLines(pg), "Orca chat first").toEqual([install, "orca-ide agent list --json", `agendhub-bridge login ${at} --agent "Helper=orca_session_id:<id>"`, `agendhub-bridge run ${at}`]);
    expect(card(pg).querySelector(".hub-bridge-windows").textContent).toBe("On Windows, use orca.exe instead of orca-ide.");
    expect([...card(pg).querySelectorAll(".hub-bridge-windows .hub-bridge-name")].map((n: any) => n.textContent), "kept whole on a phone").toEqual(["orca.exe", "orca-ide"]);
    expect(card(pg).querySelectorAll(".hub-bridge-windows")).toHaveLength(1); expect(card(pg).textContent).not.toContain("orchestration");
    expect(texts()[1]).toMatch(/copy its address \(it starts with orca_session_id:\)\.$/);
    await pick(pg, "terminal"); expect(texts()[1]).toMatch(/copy its handle \(it starts with term_\)\.$/);
    expect(shownLines(pg)).toHaveLength(5); expect(card(pg).querySelectorAll(".hub-bridge-windows")).toHaveLength(1);
    expect(texts()[2]).toContain("Open a new Orca terminal for the bridge. Log in there"); expect(texts()[3]).toBe("Start the bridge in that same terminal and keep it running.");
    await pick(pg, "herdr");
    expect(shownLines(pg)).toEqual([install, "herdr agent list", `agendhub-bridge login --driver herdr ${at} --agent "Helper=<pane ID or name>"`, `agendhub-bridge run --driver herdr ${at}`]);
    expect(card(pg).querySelectorAll(".hub-bridge-windows")).toHaveLength(0); expect(card(pg).textContent).not.toContain("orchestration");
    // Lumen (#5883): the option and its value stay in one piece on a phone; the text is still exactly the command.
    const pieces = [...card(pg).querySelectorAll(".hub-bridge-line code")].map((c: any) => [...c.querySelectorAll(".hub-bridge-word")].map((w: any) => w.textContent));
    expect(pieces.map(p => p.includes("--driver herdr"))).toEqual([false, false, true, true]); expect(pieces[1]).toEqual(["herdr", "agent", "list"]);
    expect(pieces.map(p => p.join(" "))).toEqual(shownLines(pg));
    // The room manager's step is the last one for every kind.
    for (const kind of apps.BRIDGE_KINDS) { await pick(pg, kind); const steps = [...card(pg).querySelectorAll(".hub-bridge-steps > li")] as any[]; expect(steps).toHaveLength(5); expect(steps.at(-1).getAttribute("class")).toBe("hub-bridge-room"); }
  });

  it("#5877: the commands are the bridge's own: its README has them, and its command line takes every option", () => {
    const readme = bridge("README.md"), cli = bridge("src/cli.js"), hubAt = "https://hub.example.org";
    const example: Record<string, [string, string]> = { chat: ["Helper=orca_session_id:<id>", "Helper=orca_session_id:<id>"], terminal: ["Helper=<terminal handle>", "Helper=$AGENT_ADDRESS"], herdr: ["Helper=<pane ID or name>", "Helper=w1:p1"] };
    for (const kind of apps.BRIDGE_KINDS) for (const [, command] of apps.bridgeSteps(hubAt, kind)) {
      expect(readme, command).toContain(command.replace(...example[kind]!));
      if (!command.startsWith("agendhub-bridge ")) continue;
      for (const [, option] of command.matchAll(/ --(\w+)/g)) expect(cli).toContain(`${option}:{type:'string'`);
    }
  });

  it("links the full guide (the README of the bridge version it installs), in a new tab; the requirements and safety lines; zh-TW copy", async () => {
    let pg = await hub({ externalAgents: true });
    let link = card(pg).querySelector("a");
    expect([link.getAttribute("href"), link.getAttribute("target"), link.getAttribute("rel"), link.textContent])
      .toEqual([GUIDE, "_blank", "noopener noreferrer", "Read the full guide"]);
    expect(card(pg).textContent).toContain("Needs Linux or Windows, Node.js 22.13 or later, Orca or herdr, and a desktop keyring (or Windows DPAPI).");
    expect(card(pg).querySelector(".hub-bridge-safety").textContent).toBe("Neither Orca nor herdr limits what the agent does with these questions, so connect a dedicated agent that is read-only or sandboxed.");
    pg = await hub({ externalAgents: true }, "zh-TW");
    link = card(pg).querySelector("a");
    expect([link.getAttribute("href"), link.textContent]).toEqual([GUIDE, "閱讀完整指南"]);
    expect(card(pg).querySelector("p.note").textContent).toBe("Orca 或 herdr 裡的 Agent 可以透過你電腦上的 bridge，回答房間裡對它的 @ 提及。它只會回答，不能讀房間、不能在房間發言，也不能變更 Hub 上的任何東西。");
    expect(card(pg).querySelector(".hub-bridge-safety").textContent).toBe("Orca 和 herdr 都不會限制 Agent 如何處理這些問題，所以請連接專用的唯讀或沙盒 Agent。");
    expect(card(pg).querySelector("h3").textContent).toBe("連接外部 Agent（Orca / herdr）");
    expect(card(pg).querySelector(".hub-bridge-room").textContent).toBe("接著請房間管理員在房間設定的「外部 Agent」裡允許這個 Agent。");
  });

  it("M-4808: a Copy's result shows by the pressed button (one line at a time), and a screen reader still hears it", async () => {
    const pg = await hub({ externalAgents: true });
    const had = Object.getOwnPropertyDescriptor(g, "navigator");
    Object.defineProperty(g, "navigator", { configurable: true, value: { ...(g.navigator || {}), clipboard: { writeText: async () => {} } } });
    try {
      const lines = () => [...card(pg).querySelectorAll(".hub-bridge-line")] as any[];
      const done = () => lines().map((l) => l.querySelector(".hub-bridge-done")?.textContent ?? null);
      expect(done()).toEqual([null, null, null, null]);   // Orca chat's four commands
      fire(lines()[1].querySelector("button"), "click"); await settle(3);
      expect(done(), "by step 2's Copy only").toEqual([null, "Copied.", null, null]);
      expect(lines()[1].querySelector(".hub-bridge-done").getAttribute("aria-hidden")).toBe("true");
      await new Promise(r => setTimeout(r, 150)); await settle(2);   // M-4811: the live region is set a moment after it empties
      expect(card(pg).querySelector('.sr-only[role="status"]').textContent, "one live region says it").toBe("Copied.");
      fire(lines()[3].querySelector("button"), "click"); await settle(3);
      expect(done(), "it moves to the newly pressed one").toEqual([null, null, null, "Copied."]);
    } finally { if (had) Object.defineProperty(g, "navigator", had); else delete g.navigator; }
  });

  it("M-4808: each word of a command is kept whole (no break at orca-ide's hyphen), and the shown text is still what Copy copies", async () => {
    const pg = await hub({ externalAgents: true }); await pick(pg, "terminal");
    const instruction = [...card(pg).querySelectorAll(".hub-bridge-line code")][4] as any;
    const word = [...instruction.querySelectorAll(".hub-bridge-word")].map((w: any) => w.textContent);
    expect(word).toContain("orca-ide");
    expect(word.join(" ")).toBe(instruction.textContent);
    const css = (await import("node:fs")).readFileSync(new URL("../src/ui/shared/hub-ai-apps.css", import.meta.url), "utf8");
    expect(css).toContain(".hub-bridge-word { display: inline-block; max-width: 100%; overflow-wrap: anywhere; }");
    // M-4820: the Copy pill keeps the shared outline edge (M-4819): nothing here sets its own.
    expect(css).not.toMatch(/\.hub-bridge-line \.hub-app-button \{[^}]*border-color/);
    // M-4850 (Lumen): the safety note reads as a warning, not a grey hint.
    expect(css).toContain(".hub-ai-apps .hub-bridge-safety { color: var(--warn); }");
  });

  it("M-4811: a second Copy is announced again (the live region empties, then says it); a failed copy says the card's own line", async () => {
    const pg = await hub({ externalAgents: true });
    const had = Object.getOwnPropertyDescriptor(g, "navigator");
    let fail = false;
    Object.defineProperty(g, "navigator", { configurable: true, value: { ...(g.navigator || {}), clipboard: { writeText: async () => { if (fail) throw new Error("denied"); } } } });
    try {
      const lines = () => [...card(pg).querySelectorAll(".hub-bridge-line")] as any[];
      const live = () => card(pg).querySelector('.sr-only[role="status"]').textContent;
      fire(lines()[0].querySelector("button"), "click"); await settle(2);
      await new Promise(r => setTimeout(r, 150)); await settle(2);
      expect(live()).toBe("Copied.");
      fire(lines()[1].querySelector("button"), "click"); await settle(2);
      expect(live(), "emptied first").toBe("");
      await new Promise(r => setTimeout(r, 150)); await settle(2);
      expect(live(), "then the same words again").toBe("Copied.");
      fail = true;
      fire(lines()[2].querySelector("button"), "click"); await settle(2);
      await new Promise(r => setTimeout(r, 150)); await settle(2);
      const failed = "Couldn't copy. Select the text and copy it yourself.";   // M-4820: the 4th Copy holds an instruction, not a command (leader 12-19)
      expect([lines()[2].querySelector(".hub-bridge-done").textContent, live()]).toEqual([failed, failed]);
    } finally { if (had) Object.defineProperty(g, "navigator", had); else delete g.navigator; }
    // zh-TW: the card's own line; the shared failed-copy string is untouched.
    const { ha } = await import("/ui/js/hub-ai-apps-strings.js");
    i18n.setLang("zh-TW", { store: false });
    expect(i18n.t("hubOrcaCard.copyFailed")).toBe("無法複製。請選取文字自行複製。");
    expect(ha("copyFailed")).not.toBe("無法複製。請選取文字自行複製。");
  });

  it("the bridge's --hub is this Hub's HTTPS origin; no card for an address that isn't one", () => {
    expect(apps.bridgeHub("https://hub.example.com/mcp")).toBe("https://hub.example.com");
    expect(apps.bridgeHub("https://hub.example.com:8443/mcp")).toBe("https://hub.example.com:8443");
    for (const bad of ["http://hub.example.com/mcp", "", null, "not a url"]) expect(apps.bridgeHub(bad)).toBe("");
  });
});
