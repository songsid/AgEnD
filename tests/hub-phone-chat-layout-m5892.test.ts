/**
 * M-5892 (Lumen's audit of the Hub chat): on a phone a one-to-one header is the name and one line, which opens the agent's
 * card; the waiting question's row shows all of its words and cuts them itself; and the rules that keep one left edge and
 * full tap sizes.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { createHubRoomsFixture } from "./support/hub-rooms-fixture.js";

const INTRO = "Answers questions about the weekly reports, the numbers behind them and where each file is kept.";
const g = globalThis as any, realES = g.EventSource;
let client: any, shell: any, store: any, router: any, i18n: any, hubPanel: any, thread: any;
const mounted: AppPage[] = [];
const until = async (fn: () => unknown, n = 200) => { for (let i = 0; i < n && !fn(); i++) await settle(5); };
beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  store = await import("/assets/app-store.js"); router = await import("/assets/app-nav.js"); shell = await import("/assets/app-shell.js");
  i18n = await import("/assets/app-i18n.js"); client = await import("/ui/js/hub-client.js"); hubPanel = await import("/ui/js/panel-hub.js");
  thread = await import("/ui/js/hub-room-thread.js");
  pg.restore();
});
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } client.setHubClient(null); i18n.setLang("en", { store: false }); g.EventSource = realES; });

/** The fixture's one-to-one chat (room-report), its agent with what `agent` adds, on a phone or a desktop. */
async function direct(narrow: boolean, agent: Record<string, unknown>, lang = "en") {
  const fx = createHubRoomsFixture(), realFetch = g.fetch;
  g.fetch = async (url: string, init?: any) => {
    const r = await fx.fetch(url, init), body = await r.json().catch(() => null);
    const add = (room: any) => { if (room?.id === "room-report" && room.agent) Object.assign(room.agent, agent); };
    add(body?.room); for (const room of body?.rooms ?? []) add(room);
    return { ok: r.ok, status: r.status, headers: r.headers, json: async () => body, text: async () => JSON.stringify(body) };
  };
  g.EventSource = fx.EventSource;
  const pg = page({ url: "http://127.0.0.1:19280/ui/hub?room=room-report", storage: { agend_tour_done: "1" }, matchNarrow: narrow });
  pg.document.body.setAttribute("data-hub", "hub"); pg.document.body.setAttribute("data-hub-name", "Team Hub"); mounted.push(pg);
  i18n.setLang(lang, { store: false });
  client.setHubClient(client.createHubWebClient()); hubPanel.resetHubSession(); router.startRouter(pg.window); store.applyStatus({ instances: [] });
  await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel || (() => null) }]]), onNewInstance() {} }));
  const title = () => pg.root.querySelector(".hub-room-page .hub-chat-head .hub-chat-title") as any;
  await until(() => pg.root.querySelector(".hub-room-page .thread .msg") && title());
  return { pg, title, restore: async () => { g.fetch = realFetch; mounted.splice(mounted.indexOf(pg), 1); await pg.unmount(); pg.restore(); } };
}

describe("a phone's one-to-one header", () => {
  it.each(["en", "zh-TW"])("the name and one line; the title opens the agent's card with the whole introduction (%s)", async lang => {
    const { pg, title, restore } = await direct(true, { intro: INTRO }, lang);
    try {
      await until(() => title().tagName === "BUTTON");
      expect(title().tagName).toBe("BUTTON");
      expect(title().getAttribute("aria-haspopup")).toBe("dialog");
      expect(title().querySelectorAll(".s")).toHaveLength(1);                        // one line under the name, not two blocks
      // Beside the name, a chevron says the title opens something; it is drawn only, so the button's name stays the words.
      const chevron = title().querySelector(".hub-about-name .hub-about-chev");
      expect(chevron).toBeTruthy(); expect(chevron.getAttribute("aria-hidden")).toBe("true");
      const line = title().querySelector(".s");
      expect(line.textContent).toContain(INTRO); expect(line.getAttribute("title")).toBe(line.textContent);
      expect(pg.root.querySelector("dialog[open]")).toBeNull();
      fire(title(), "click"); await until(() => pg.root.querySelector("dialog .hub-about"));
      expect(pg.root.querySelector("dialog .hub-about p")!.textContent).toBe(INTRO);
    } finally { await restore(); }
  });

  it("an answer-only agent's limit stays the line, whole; what the agent is for is in the card", async () => {
    const { pg, title, restore } = await direct(true, { intro: INTRO, answerOnly: true });
    try {
      await until(() => title().tagName === "BUTTON");
      const line = title().querySelector(".s");
      expect(line.className).toContain("hub-answer-only-note"); expect(line.textContent).not.toContain(INTRO); expect(line.textContent).not.toBe("");
      fire(title(), "click"); await until(() => pg.root.querySelector("dialog .hub-about"));
      expect(pg.root.querySelector("dialog .hub-about")!.textContent).toContain(INTRO);
    } finally { await restore(); }
  });

  it("no introduction, or a desktop: the title is text, as before", async () => {
    for (const [narrow, agent] of [[true, {}], [false, { intro: INTRO }]] as const) {
      const { title, restore } = await direct(narrow, agent);
      try { await settle(10); expect(title().tagName).toBe("SPAN"); expect(title().querySelector(".hub-about-chev")).toBeNull(); expect(!!title().querySelector(".hub-agent-intro-line")).toBe(!narrow); }
      finally { await restore(); }
    }
  });
});

it("the waiting question's row has all of its words between the marks; Withdraw's tooltip keeps the short form", async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui/hub" }); mounted.push(pg);
  const full = "What changed in the drop rules for the boss event this week?";
  await pg.mount(h(thread.RoomWorkingBar, { store: { subscribePresence: () => () => {} }, lineOf: () => null,
    unansweredOf: () => ({ question: "q", text: "Notes hasn't answered for 35 min", quote: "“What changed in the drop…”", full }), withdraw: () => ({ busy: false, onClick() {} }) }));
  const note = pg.root.querySelector(".work-bar .note") as any;
  expect(note.textContent).toBe(`“${full}”`); expect(note.querySelector(".cut").textContent).toBe(full);
  expect((pg.root.querySelector("#hubWithdrawBtn") as any).getAttribute("title")).toContain("“What changed in the drop…”");
});

describe("the sheet's rules (hub-chat.css)", () => {
  const css = readFileSync(new URL("../src/ui/shared/hub-chat.css", import.meta.url), "utf-8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = (selector: string) => [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)].filter(m => m[1]!.trim() === selector).map(m => m[2]).join(";");
  it("a header has a line under it, and the small controls take a full tap on touch", () => {
    expect(rule(".hub-chat-head")).toMatch(/border-bottom:\s*1px solid var\(--border\)/);
    for (const s of [".hub-chat .codeblock > .cb-head .chip-btn", ".hub-chat .msg-quote", ".hub-chat .st-more", ".hub-chat-about"])
      expect(rule(s), s).toMatch(/min-height:\s*var\(--tap\)/);
  });
  it("one left edge on a phone: the thread's gutter is the page's 16 px, and nothing in it is moved in", () => {
    expect(rule(".hub-chat .thread")).toMatch(/padding-inline:\s*max\(var\(--s-4\)/);
    expect(rule(".hub-chat .msg.status-line .st-text")).toMatch(/border-left:\s*0;\s*padding-left:\s*0/);
  });
});
