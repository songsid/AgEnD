/**
 * #1408 step 4 = #1386 part (b): "Needs you" in the app shell.
 * - The panel renders the store's `needs` (SSE `needs` / the /ui/poll field) and reads nothing itself — not on mount,
 *   not while it stays open (#1374). Grouped by instance in the server's order; the server's own wording.
 * - Its writes are a person's: a prompt's buttons through the chat store (one claim with Chat), Acknowledge on a
 *   delivery (POST /ui/needs/ack), and Open (a link to the chat).
 * - The shell: a sidebar entry with a count (hidden at 0), a bottom tab with a badge, "(N) " on the tab's title.
 * - Desktop notifications: opt-in per device, only for an unseen item while the page is hidden, a terminal wait only
 *   at ≥ 5 s, tag = id, a click opens that chat; not offered on a phone or a plain-HTTP LAN address.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

type Req = { method: string; url: string; body: any };
let reqs: Req[] = [];
let answer: (r: Req) => unknown = () => ({});
const fetchFake = async (url: string, init: any = {}) => {
  const r: Req = { method: init.method || "GET", url, body: init.body ? JSON.parse(init.body) : null };
  reqs.push(r);
  const body = await answer(r);
  const status = body && typeof (body as any).__status === "number" ? (body as any).__status : 200;
  return { ok: status < 300, status, json: async () => body };
};
const ITEMS = [
  { id: "prompt:p1", type: "prompt", instance: "api-server", reason: "assist", detail: "Ask General to help?", since: Date.now() - 140_000,
    nonce: "n1", actions: [{ id: "confirm", label: "Ask General" }, { id: "cancel", label: "Myself" }] },
  { id: "awaiting:api-server:1", type: "awaiting_input", instance: "api-server", reason: "permission", detail: "Allow psql?", since: Date.now() - 120_000 },
  { id: "instance:qa-bot:crashed:1", type: "instance", instance: "qa-bot", reason: "crashed", detail: "", since: Date.now() - 47 * 60_000 },
  { id: "delivery:d1", type: "delivery", instance: "docs-writer", reason: "delivery_uncertain", detail: "general → docs-writer · task", since: Date.now() - 3 * 3_600_000, deliveryId: "d1" },
];

let p: AppPage;
let N: any, app: any, chat: any, shell: any, nav: any, ctx: any, notifier: any, i18nMod: any, confirmMod: any;
let staleReasons: string[] = [];
beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19280/ui/needs", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fetchFake;
  app = await import("/assets/app-store.js");
  // A current page: app.js installed the agents' requests list (alpha.2, M-2300) — the panel reads nothing itself.
  app.appStore.set({ proposals: [] });
  shell = await import("/assets/app-shell.js");
  nav = await import("/assets/app-nav.js");
  ctx = await import("/assets/app-ctx.js");
  notifier = await import("/assets/app-needs.js");
  chat = await import("/ui/js/panel-chat.js");
  // As the entry does: the booted chat store is published as the page's prompt owner.
  app.appStore.set({ chatOwner: chat.boot({ stream: { on() { return () => {}; } }, boot: null, deps: { fetch: fetchFake } }) });
  const i18n = await import("/assets/app-i18n.js");
  i18nMod = i18n;
  confirmMod = await import("/assets/ui-confirm.js");
  // The pre-S4 module falls back to these raw keys. The newly loaded panel must supply its own words.
  i18n.register("app", Object.fromEntries(["en", "zh-TW"].map(lang => [lang, {
    needs_reason_hub_proposal: "app.needs_reason_hub_proposal", needs_reason_hub_execution_hold: "app.needs_reason_hub_execution_hold",
  }])));
  staleReasons = [i18n.t("app.needs_reason_hub_proposal"), i18n.t("app.needs_reason_hub_execution_hold")];
  N = await import("/ui/js/panel-needs.js");
  nav.startRouter(p.window);
});
afterAll(() => { p.restore(); delete (globalThis as any).fetch; });
beforeEach(async () => {
  vi.useRealTimers();
  await p.unmount();
  reqs = []; answer = () => ({});
  app.appStore.set({ ready: true, needsLoaded: true, needs: ITEMS.map(i => ({ ...i })), instances: [] });
});
const mount = (key = "needs:|1|en") => p.mount(h(N.NeedsPanel, { route: { panel: "needs" }, navKey: key }));
it("a fresh panel formats model switches when the retained shell knows only plain detail", async () => {
  const legacy = vi.spyOn(notifier, "configDetail").mockImplementation((item: any) => item.detail);
  try {
    app.appStore.set({ needs: [{ id: "model:worker:new", type: "instance", instance: "worker", reason: "model_switch", since: Date.now(),
      detail: "claude-opus-5-5 → claude-opus-4-8", modelSwitch: { original: "claude-opus-5-5", served: "claude-opus-4-8", cause: "safeguards", scope: "session" } }] });
    await mount(); await settle(4);
    expect(p.root.textContent).toContain("Model switched by safeguards: Opus 5.5 → Opus 4.8 · session");
  } finally { legacy.mockRestore(); }
});
const btn = (scope: any, text: string) => scope.querySelectorAll("button, a").find((b: any) => b.textContent.includes(text));

describe("Hub proposal rendering on a pre-upgrade shell", () => {
  it.each(["en", "zh-TW"])("renders local Hub proposal details and bounded hold words in %s without decision controls", async lang => {
    expect(staleReasons).toEqual(["app.needs_reason_hub_proposal", "app.needs_reason_hub_execution_hold"]);
    const i18n = await import("/assets/app-i18n.js"); i18n.setLang(lang);
    try {
      app.appStore.set({ needs: [{ id: "hub:proposal", type: "hub", instance: "api-server", reason: "hub_proposal", detail: "", since: 1,
        hubProposal: { action: "delete sample <script>", arguments: '{"target":"exact-sample"}', consequences: "The selected sample would be removed." } },
      { id: "hub:hold", type: "hub", instance: "api-server", reason: "hub_execution_hold", detail: "", since: 1 }] });
      await mount(); await settle(4);
      expect(p.root.textContent).not.toContain("app.needs_reason_hub_");
      expect(p.root.textContent).toContain(lang === "en" ? "Hub action proposed: review locally" : "Hub 提議操作：請在本機檢視");
      expect(p.root.textContent).toContain(lang === "en" ? "Hub work held: review locally" : "Hub 工作已暫停：請在本機檢視");
      expect(p.root.textContent).toContain("delete sample <script>");
      expect(p.root.querySelector("pre").textContent).toBe('{"target":"exact-sample"}');
      expect(p.root.textContent).toContain("The selected sample would be removed.");
      for (const card of p.root.querySelectorAll(".n-item")) expect(card.querySelectorAll("button, input, textarea, select, form, script")).toHaveLength(0);
      expect(reqs).toEqual([]);
    } finally { i18n.setLang("en"); }
  });
});

describe("#2246 step 3: task board cards in Needs you", () => {
  it("a card to confirm and a blocked one, in the server's words, each opening its card; a card nobody has is under the board", async () => {
    app.appStore.set({ needs: [
      { id: "task:u1:review:1", type: "task", instance: "api-server", reason: "task_review", detail: "(the fleet's words)", since: Date.now() - 60_000,
        card: { code: "M-3", version: 4, title: "Weekly leaderboard", gap: { unchecked: 2, total: 3 } } },
      { id: "task:u2:blocked:1", type: "task", instance: "", reason: "task_blocked", detail: "S-5 Build the API — Ties?", since: Date.now() - 60_000, card: { code: "S-5", version: 2 } },
    ] });
    await mount(); await settle(4);
    // A card's line in the page's language (its fields), else the server's words.
    expect(p.root.querySelectorAll(".n-detail").map((e: any) => e.textContent)).toEqual(["M-3 Weekly leaderboard — 1 of 3 checklist items ticked", "S-5 Build the API — Ties?"]);
    expect(p.root.querySelectorAll(".n-title strong").map((e: any) => e.textContent)).toEqual(["Waiting for your confirmation", "Blocked: asks you"]);
    expect(p.root.querySelectorAll(".n-group-head").map((e: any) => e.textContent)).toEqual(["api-server", "Task board (nobody assigned)"]);
    expect(p.root.querySelectorAll(".n-item a").map((a: any) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Open the card", "/ui/fleet?card=M-3"], ["Open chat", "/ui/chat/api-server"], ["Open the card", "/ui/fleet?card=S-5"]]);
    expect(reqs).toEqual([]);
  });
  it("M-4164: no gap and an older server's gap (unchecked/noResult, no total) both render the title alone", async () => {
    app.appStore.set({ needs: [
      { id: "task:u3:review:1", type: "task", instance: "api-server", reason: "task_review", detail: "(the fleet's words)", since: Date.now() - 60_000,
        card: { code: "M-7", version: 1, title: "All ticked" } },
      { id: "task:u4:review:1", type: "task", instance: "api-server", reason: "task_review", detail: "(the fleet's words)", since: Date.now() - 60_000,
        card: { code: "M-8", version: 1, title: "Older server", gap: { unchecked: 0, noResult: true } } },
      { id: "task:u5:review:1", type: "task", instance: "api-server", reason: "task_review", detail: "(the fleet's words)", since: Date.now() - 60_000,
        card: { code: "M-9", version: 1, title: "Older server, unticked", gap: { unchecked: 2, noResult: true } } },
    ] });
    await mount(); await settle(4);
    expect(p.root.querySelectorAll(".n-detail").map((e: any) => e.textContent)).toEqual(["M-7 All ticked", "M-8 Older server", "M-9 Older server, unticked"]);
  });
});

describe("#2829 configuration issues", () => {
  it("keeps configuration under Settings, separate from unassigned cards and sign-ins", async () => {
    const config = (file: string) => ({ id: `config:${file}`, type: "config", instance: "", reason: "config_invalid", detail: `${file}: fix YAML`, since: 1 });
    app.appStore.set({ needs: [config("fleet.yaml"),
      { id: "task:unassigned", type: "task", instance: "", reason: "task_blocked", detail: "Task asks you", since: 2 },
      config("classicBot.yaml"),
      { ...ITEMS[2] },
    ] });
    await mount(); await settle(4);
    expect(p.root.querySelectorAll(".n-group-head").map((e: any) => e.textContent)).toEqual(["Settings", "Task board (nobody assigned)", "qa-bot"]);
    expect(p.root.querySelectorAll(".n-group").map((e: any) => e.querySelectorAll(".n-detail").map((d: any) => d.textContent)))
      .toEqual([["fleet.yaml: fix YAML", "classicBot.yaml: fix YAML"], ["Task asks you"], []]);
    app.appStore.set({ needs: [config("fleet.yaml"), { id: "backend:codex", type: "backend", instance: "", reason: "backend_signin", detail: "Sign in", since: 3 }] });
    await settle(4);
    expect(p.root.querySelectorAll(".n-group-head").map((e: any) => e.textContent)).toEqual(["Settings", "AI accounts"]);
    expect(reqs).toEqual([]);
  });
});

describe("the panel renders the server's list and reads nothing itself (#1374)", () => {
  it("no request on mount, and none in two minutes open (only a display tick)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
    const m = mount(); await vi.advanceTimersByTimeAsync(50); await m;
    expect(p.root.querySelectorAll(".n-item")).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reqs).toEqual([]);
  });

  it("#1630: a group is headed by the instance's display name, its name on hover", async () => {
    app.appStore.set({ instances: [{ name: "api-server", status: "running", display_name: "Gateway" }, { name: "qa-bot", status: "running" }] });
    await mount(); await settle(4);
    const heads = p.root.querySelectorAll(".n-group-head a");
    expect(heads.map((a: any) => [a.textContent, a.getAttribute("title"), a.getAttribute("href")])).toEqual([
      ["Gateway", "api-server", "/ui/chat/api-server"], ["qa-bot", "qa-bot", "/ui/chat/qa-bot"], ["docs-writer", "docs-writer", "/ui/chat/docs-writer"]]);
  });

  it("grouped by instance in the server's order, in the server's words, each with Open; the store's next list is what shows", async () => {
    await mount(); await settle(4);
    expect(p.root.querySelectorAll(".n-group-head").map((e: any) => e.textContent)).toEqual(["api-server", "qa-bot", "docs-writer"]);
    expect(p.root.querySelectorAll(".n-title strong").map((e: any) => e.textContent)).toEqual(["Waiting at its terminal", "Permission needed", "Crashed", "Could not confirm delivery"]);
    expect(p.root.querySelectorAll(".n-age").map((e: any) => e.textContent)).toEqual(["2 min ago", "2 min ago", "47 min ago", "3 h ago"]);
    expect(p.root.querySelectorAll(".n-item a").map((a: any) => a.getAttribute("href"))).toEqual(["/ui/chat/api-server", "/ui/chat/api-server", "/ui/chat/qa-bot", "/ui/chat/docs-writer"]);
    // Resolved anywhere: the server's next list drops it, and so does the panel.
    app.appStore.set({ needs: ITEMS.filter(i => i.id !== "delivery:d1") });
    await settle(4);
    expect(p.root.querySelectorAll(".n-item")).toHaveLength(3);
    app.appStore.set({ needs: [] });
    await settle(4);
    expect(p.root.querySelector(".empty")?.textContent).toContain("Nothing needs you right now");
  });

  it("a hostile detail is text, never markup", async () => {
    app.appStore.set({ needs: [{ ...ITEMS[2], detail: '<img src=x onerror="alert(1)">' }] });
    await mount(); await settle(4);
    expect(p.root.querySelector(".n-detail").textContent).toBe('<img src=x onerror="alert(1)">');
    expect(p.root.querySelector(".n-detail img")).toBeNull();
  });
});

describe("its writes are a person's", () => {
  it("a prompt's button answers through the chat store: one POST /ui/prompt, and the buttons stay off while it is claimed", async () => {
    chat.store.applyPrompts([{ instance: "api-server", nonce: "n1", text: "Ask General to help?", actions: ITEMS[0]!.actions, expiresAt: Date.now() + 60_000 }]);
    const held: { open?: () => void } = {};
    answer = (r) => (r.url === "/ui/prompt" ? new Promise(res => { held.open = () => res({ answered: true }); }) : {});
    await mount(); await settle(4);
    const item = p.root.querySelectorAll(".n-item")[0];
    btn(item, "Ask General").click(); await settle(4);
    expect(reqs).toEqual([{ method: "POST", url: "/ui/prompt", body: { instance: "api-server", nonce: "n1", action: "confirm" } }]);
    const again = btn(p.root.querySelectorAll(".n-item")[0], "Myself") ?? btn(p.root.querySelectorAll(".n-item")[0], "Answering");
    expect(again.disabled).toBe(true);
    again.click(); await settle(2);
    expect(reqs.filter(r => r.url === "/ui/prompt")).toHaveLength(1);
    held.open!(); await settle(4);
    chat.store.resolvePrompt({ nonce: "n1", outcome: "answered" });
  });

  it("a prompt the chat store does not hold is answered directly, once", async () => {
    app.appStore.set({ needs: [{ ...ITEMS[0], id: "prompt:p9", nonce: "n9" }] });
    answer = () => ({ answered: true });
    await mount(); await settle(4);
    btn(p.root.querySelector(".n-item"), "Ask General").click(); await settle(6);
    expect(reqs).toEqual([{ method: "POST", url: "/ui/prompt", body: { instance: "api-server", nonce: "n9", action: "confirm" } }]);
  });

  it.each([["won", { answered: true }, /^You chose “Myself”\.$/], ["lost to another admin", { __status: 409, reason: "unknown", gone: true }, /^Alex answered at /]])(
    "before Chat has booted, a press that %s: the choice is said only for the one that won (M-5888)", async (how, reply, said) => {
      const { showPromptResult } = await import("/assets/prompt-words.js" as string);
      const owner = app.appStore.get().chatOwner, nonce = `chose-${how}`, live: string[] = [];
      const completion = { nonce, result: "answered", decision: { actor: "Alex", at: Date.now() } };
      try {
        app.appStore.set({ chatOwner: null, needs: [{ ...ITEMS[0], id: `prompt:${nonce}`, nonce }] });
        answer = () => { showPromptResult(completion, (x: string) => live.push(x)); return { ...reply, completion }; };   // the live event overtakes the answer
        await mount(); await settle(4);
        btn(p.root.querySelector(".n-item"), "Myself").click(); await settle(6);
        expect(live).toHaveLength(1); expect(live[0]).toMatch(said);
      } finally { app.appStore.set({ chatOwner: owner }); }
    });

  it("a projected prompt asks for confirmation before Chat has booted", async () => {
    const { confirmStore, answerConfirm } = await import("/assets/ui-confirm.js");
    const instance = ITEMS[0]!.instance;
    const nonce = "confirm-before-chat";
    const owner = app.appStore.get().chatOwner;
    vi.stubGlobal("confirm", undefined);
    try {
      app.appStore.set({ chatOwner: null, needs: [{
        id: `prompt:${nonce}`, nonce, type: "prompt", reason: "web_prompt", instance,
        prompt: {
          kind: "answer", instance, nonce, text: "Choose an action", expiresAt: Date.now() + 60_000,
          actions: [{ id: "confirm", label: "Apply", confirmation: { title: "Confirm the action" } }],
        },
      }] });
      answer = () => ({ answered: true });
      await mount(); await settle(4);
      expect(app.appStore.get().chatOwner).toBeNull();
      btn(p.root.querySelector(".n-item"), "Apply").click(); await settle(4);
      expect(reqs).toEqual([]);
      const confirmation = confirmStore.get().queue[0];
      expect(confirmation?.title).toBe("Confirm the action");
      answerConfirm(confirmation.id, true);
      await settle(4);
      expect(reqs).toContainEqual({ method: "POST", url: "/ui/prompt", body: { instance, nonce, action: "confirm" } });
    } finally {
      for (const pending of confirmStore.get().queue) answerConfirm(pending.id, false);
      app.appStore.set({ chatOwner: owner });
      vi.unstubAllGlobals();
    }
  });

  it.each(["removed", "removed after Chat adopted it", "action removed"])(
    "sends no answer when a confirming prompt is %s", async mode => {
      const { confirmStore, answerConfirm } = await import("/assets/ui-confirm.js");
      const owner = app.appStore.get().chatOwner;
      const instance = "api-server", nonce = "close-while-confirming";
      const row = { id: `prompt:${nonce}`, nonce, type: "prompt", reason: "web_prompt", instance,
        prompt: { kind: "answer", instance, nonce, expiresAt: Date.now() + 60_000, text: "Choose",
          actions: [{ id: "confirm", label: "Apply", confirmation: { title: "Confirm the action" } }] } };
      vi.stubGlobal("confirm", undefined);
      try {
        app.appStore.set({ chatOwner: null, needs: [row] });
        await mount(); await settle(4);
        btn(p.root.querySelector(".n-item"), "Apply").click(); await settle(4);
        const confirmation = confirmStore.get().queue[0];
        expect(confirmation?.title).toBe("Confirm the action");
        if (mode === "removed after Chat adopted it") {
          // The newly booted owner adopts the existing claim, then learns the prompt ended.
          const adopted = { ...owner, state: owner.state };
          app.appStore.set({ chatOwner: adopted });
          expect(adopted.state.prompts[nonce]?.confirming).toBe(true);
          adopted.resolvePrompt({ webPrompt: true, nonce });
        }
        app.appStore.set({ needs: mode === "action removed" ? [{ ...row, prompt: { ...row.prompt, actions: [] } }] : [] });
        answerConfirm(confirmation.id, true);
        await settle(4);
        expect(reqs.filter(r => r.url === "/ui/prompt")).toEqual([]);
      } finally {
        for (const pending of confirmStore.get().queue) answerConfirm(pending.id, false);
        app.appStore.set({ chatOwner: owner });
        vi.unstubAllGlobals();
      }
    },
  );

  it("Acknowledge: one POST /ui/needs/ack with the item's id, off while it runs; the item leaves with the server's next list", async () => {
    let open!: () => void;
    answer = (r) => (r.url === "/ui/needs/ack" ? new Promise(res => { open = () => res({ acknowledged: true, message: "Acknowledged." }); }) : {});
    await mount(); await settle(4);
    const ack = () => btn(p.root.querySelectorAll(".n-item")[3], "Acknowledg");
    ack().click(); await settle(2);
    expect(ack().disabled).toBe(true);
    ack().click(); await settle(2);
    expect(reqs).toEqual([{ method: "POST", url: "/ui/needs/ack", body: { id: "delivery:d1" } }]);
    open(); await settle(4);
    expect(ack().disabled).toBe(true);                             // taken: claimed until the server's list drops it (#1463 review)
    expect(ack().textContent.trim()).toBe("Acknowledge");
    app.appStore.set({ needs: ITEMS.filter(i => i.id !== "delivery:d1") }); await settle(4);
    expect(p.root.querySelectorAll(".n-item")).toHaveLength(3);
    expect(reqs).toHaveLength(1);
  });

  it("only deliveries offer Acknowledge, only prompts their buttons", async () => {
    await mount(); await settle(4);
    const items = p.root.querySelectorAll(".n-item");
    expect(items.map((i: any) => i.querySelectorAll("button").map((b: any) => b.textContent.trim()))).toEqual([["Ask General", "Myself"], [], [], ["Acknowledge"]]);
  });

  it("shows one count, age range and action for a delivery snapshot", async () => {
    const id = "delivery-group:abc";
    app.appStore.set({ needs: [{ id, type: "delivery", instance: "ccm", reason: "delivery_uncertain",
      detail: "", deliveryCount: 5, since: Date.now() - 8 * 3_600_000, newestSince: Date.now() - 5 * 3_600_000 }] });
    answer = () => ({ acknowledged: true, message: "Acknowledged." });
    await mount(); await settle(4);
    expect(p.root.querySelector(".n-title strong")?.textContent).toBe("Could not confirm delivery of 5 messages");
    expect(p.root.querySelector(".n-age")?.textContent).toBe("8 h ago → 5 h ago");
    btn(p.root.querySelector(".n-item"), "Acknowledge all 5").click(); await settle(4);
    expect(reqs).toEqual([{ method: "POST", url: "/ui/needs/ack", body: { id } }]);
  });

  it("a missed-offline item offers Acknowledge and posts its id", async () => {
    app.appStore.set({ needs: [{
      id: "missed:tg:9", type: "missed", instance: "ccm", reason: "missed_offline",
      detail: "han · Test Group · #101 · hello after restart", since: Date.now() - 3 * 3_600_000, missedId: "missed:tg:9",
    }] });
    answer = () => ({ acknowledged: true, message: "Acknowledged." });
    await mount(); await settle(4);
    expect(p.root.querySelector(".n-title strong")?.textContent).toBe("Missed while AgEnD was offline");
    btn(p.root.querySelector(".n-item"), "Acknowledg").click(); await settle(4);
    expect(reqs).toEqual([{ method: "POST", url: "/ui/needs/ack", body: { id: "missed:tg:9" } }]);
  });
});

describe("the shell", () => {
  const panels = () => new Map([["needs", { load: async () => N.NeedsPanel }], ["chat", { load: async () => () => h("div", { class: "panel" }, "chat") }]]);
  it("a sidebar entry with the count (hidden at 0), a bottom tab with a badge, and '(N) ' on the tab's title", async () => {
    nav.navigate("/ui/needs");
    await p.mount(h(shell.Shell, { panels: panels(), onNewInstance() {} })); await settle(8);
    const link = p.root.querySelector('.side-nav a[href="/ui/needs"]');
    expect(link.querySelector(".nav-count").textContent).toBe("4");
    expect(link.getAttribute("aria-label")).toBe("Needs you (4 waiting)");
    expect(link.getAttribute("aria-current")).toBe("page");
    expect(p.root.querySelector('.tabs a[href="/ui/needs"] .tab-badge').textContent).toBe("4");
    expect(p.document.title).toBe("(4) Needs you · AgEnD");
    app.appStore.set({ needs: [] }); await settle(4);
    expect(p.root.querySelector('.side-nav a[href="/ui/needs"] .nav-count')).toBeNull();
    expect(p.root.querySelector('.tabs a[href="/ui/needs"] .tab-badge')).toBeNull();
    expect(p.document.title).toBe("Needs you · AgEnD");
    await p.unmount();
  });

  it("View-only renders no Needs you at all", async () => {
    nav.navigate("/view");
    await p.mount(h(shell.Shell, { panels: new Map([["view", { load: async () => () => h("div", { class: "panel" }, "v") }]]), viewOnly: true })); await settle(6);
    expect(p.root.querySelector('a[href="/ui/needs"]')).toBeNull();
    await p.unmount();
  });

  it("the notifier starts in the signed-in branch of the entry only", () => {
    const src = readFileSync(join(process.cwd(), "src", "ui", "shared", "app.js"), "utf8");
    const full = src.slice(src.indexOf('if (mode === "full") {'), src.indexOf("} else appStore.set"));
    expect(full).toContain("startNeedsNotifier(");
    expect(src.split("startNeedsNotifier(").length - 1).toBe(1);
  });

  it("50 mounts leave nothing", async () => {
    await settle();
    const base = { leases: ctx.leaseCount(), doc: p.document.listenerCount(), win: p.window.listenerCount() };
    for (let i = 0; i < 50; i++) { await mount(`needs:|${i}|en`); await p.unmount(); }
    expect(ctx.leaseCount()).toBe(base.leases);
    expect(p.document.listenerCount()).toBe(base.doc);
    expect(p.window.listenerCount()).toBe(base.win);
  });
});

describe("desktop notifications (#1386 §6.3)", () => {
  function env(o: { ua?: string; secure?: boolean; permission?: string; noApi?: boolean } = {}) {
    const shown: Array<{ title: string; body: string; tag: string; n: any }> = [];
    const asked: number[] = [];
    let hidden = false;
    const listeners = new Set<() => void>();
    class FakeNotification {
      static permission = o.permission ?? "granted";
      static async requestPermission() { asked.push(1); return FakeNotification.permission; }
      onclick: null | (() => void) = null; closed = false;
      constructor(title: string, opts: { body: string; tag: string }) { shown.push({ title, body: opts.body, tag: opts.tag, n: this }); }
      close() { this.closed = true; }
    }
    const e: any = {
      Notification: o.noApi ? undefined : FakeNotification, navigator: { userAgent: o.ua ?? "Mozilla/5.0 (X11; Linux x86_64) Chrome/140" },
      isSecureContext: o.secure ?? true, focus: vi.fn(),
      document: { get hidden() { return hidden; }, addEventListener: (_: string, f: () => void) => listeners.add(f), removeEventListener: (_: string, f: () => void) => listeners.delete(f) },
    };
    return { e, shown, asked, FakeNotification, setHidden: (v: boolean) => { hidden = v; for (const f of [...listeners]) f(); }, listeners };
  }
  beforeEach(() => { p.storage.set("agend_needs_notify", "1"); app.appStore.set({ needs: [] }); });

  it("only an item this page has not seen, only while hidden; tag = id; once", async () => {
    const x = env();
    const opened: string[] = [];
    const stop = notifier.startNeedsNotifier({ env: x.e, open: (n: string) => opened.push(n) });
    app.appStore.set({ needs: [ITEMS[2]] });                        // visible: seen, no notification
    expect(x.shown).toEqual([]);
    x.setHidden(true);
    app.appStore.set({ needs: [ITEMS[2], ITEMS[3]] });
    expect(x.shown.map(s => [s.title, s.body, s.tag])).toEqual([["docs-writer", "Could not confirm delivery: general → docs-writer · task", "delivery:d1"]]);
    app.appStore.set({ needs: [ITEMS[2], ITEMS[3]] });              // the same again: nothing new
    expect(x.shown).toHaveLength(1);
    x.shown[0]!.n.onclick();
    expect(opened).toEqual(["docs-writer"]);
    expect(x.e.focus).toHaveBeenCalled();
    expect(x.shown[0]!.n.closed).toBe(true);
    stop();
    expect(x.listeners.size).toBe(0);
  });

  it("a terminal wait notifies only at 5 s, and not if it went meanwhile", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(1_000_000);
    const x = env();
    const stop = notifier.startNeedsNotifier({ env: x.e });
    x.setHidden(true);
    const young = { ...ITEMS[1], id: "awaiting:a:2", since: 1_000_000 - 2_000 };
    const gone = { ...ITEMS[1], id: "awaiting:a:3", since: 1_000_000 - 1_000 };
    app.appStore.set({ needs: [young, gone] });
    expect(x.shown).toEqual([]);
    await vi.advanceTimersByTimeAsync(2_900);
    expect(x.shown).toEqual([]);
    expect(vi.getTimerCount()).toBe(2);
    app.appStore.set({ needs: [young] });                           // the dialog was answered by AgEnD itself
    expect(vi.getTimerCount(), "the wait that left the list has no timer left").toBe(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(x.shown.map(s => s.tag)).toEqual(["awaiting:a:2"]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(x.shown.map(s => s.tag)).toEqual(["awaiting:a:2"]);
    stop();
  });

  it("off unless chosen on this device and permitted; asking the browser happens only on the toggle", async () => {
    p.storage.delete("agend_needs_notify");
    const x = env();
    const stop = notifier.startNeedsNotifier({ env: x.e });
    x.setHidden(true);
    app.appStore.set({ needs: [ITEMS[3]] });
    expect(x.shown).toEqual([]);
    expect(x.asked).toEqual([]);
    stop();
    const d = env({ permission: "denied" });
    expect(await notifier.setNotify(true, d.e)).toBe("denied");
    expect(d.asked).toHaveLength(1);
    expect(p.storage.get("agend_needs_notify")).toBeUndefined();
    const g = env({ permission: "default" });
    g.FakeNotification.requestPermission = async () => { g.asked.push(1); g.FakeNotification.permission = "granted"; return "granted"; };
    expect(await notifier.setNotify(true, g.e)).toBe("on");
    expect(p.storage.get("agend_needs_notify")).toBe("1");
    expect(await notifier.setNotify(false, g.e)).toBe("off");
    expect(p.storage.get("agend_needs_notify")).toBeUndefined();
  });

  it("not offered on a phone, on a plain-HTTP LAN address, or without the API — and the panel says why", async () => {
    expect(notifier.notifySupport(env().e)).toBe("ok");
    expect(notifier.notifySupport(env({ ua: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Mobile/15E148" }).e)).toBe("mobile");
    expect(notifier.notifySupport(env({ ua: "Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile" }).e)).toBe("mobile");
    expect(notifier.notifySupport(env({ secure: false }).e)).toBe("insecure");
    expect(notifier.notifySupport(env({ noApi: true }).e)).toBe("unsupported");
    // In the panel (this mini-dom has no Notification API): no toggle, and the reason in words.
    await mount(); await settle(4);
    const card = p.root.querySelector(".n-notify");
    expect(card.querySelector("button")).toBeNull();
    expect(card.textContent).toContain("This browser cannot show notifications.");
  });
});

// ── #1463 review: claims belong to the page, not to a render or a mount ──

describe("#1463 review: one claim per prompt and per acknowledgement, for the life of the page", () => {
  const held = () => { let open!: (v: unknown) => void; const p = new Promise(r => { open = r; }); return { p, open }; };
  const item = () => p.root.querySelectorAll(".n-item")[0];
  const nPosts = (url: string) => reqs.filter(r => r.method === "POST" && r.url === url).length;
  beforeEach(() => { for (const n of Object.keys(chat.store.state.prompts)) delete chat.store.state.prompts[n]; N.claims.set({ acks: {}, prompts: {} }); });

  it("a prompt: two clicks in the same turn send one answer", async () => {
    const h1 = held();
    answer = (r) => (r.url === "/ui/prompt" ? h1.p : {});
    await mount(); await settle(4);
    btn(item(), "Ask General").click(); btn(item(), "Myself").click();
    await settle(2);
    expect(nPosts("/ui/prompt")).toBe(1);
    h1.open({ answered: true }); await settle(4);
  });

  it("a prompt: Chat learning of it while its answer is out does not free it", async () => {
    const h1 = held();
    answer = (r) => (r.url === "/ui/prompt" ? h1.p : {});
    await mount(); await settle(4);
    btn(item(), "Ask General").click(); await settle(2);
    chat.store.applyPrompts([{ instance: "api-server", nonce: "n1", text: "Ask General to help?", actions: ITEMS[0]!.actions, expiresAt: Date.now() + 60_000 }]);
    chat.store.onPrompt({ instance: "api-server", nonce: "n1", text: "Ask General to help?", actions: ITEMS[0]!.actions, expiresAt: Date.now() + 60_000 });
    await settle(4);
    expect(btn(item(), "Myself") ?? btn(item(), "Answering")).toHaveProperty("disabled", true);
    (btn(item(), "Myself") ?? btn(item(), "Answering")).click(); await settle(2);
    expect(nPosts("/ui/prompt")).toBe(1);
    h1.open({ answered: true }); await settle(4);
  });

  it("a prompt: answered, and the list has not caught up yet — still taken; the server's outcome settles it", async () => {
    answer = (r) => (r.url === "/ui/prompt" ? { answered: true } : {});
    await mount(); await settle(4);
    btn(item(), "Ask General").click(); await settle(6);
    btn(item(), "Myself")?.click(); btn(item(), "Answering")?.click(); await settle(4);
    expect(nPosts("/ui/prompt")).toBe(1);
    chat.store.resolvePrompt({ nonce: "n1", outcome: "answered" }); await settle(4);
    expect(nPosts("/ui/prompt")).toBe(1);
  });

  it("Acknowledge: two clicks in the same turn send one", async () => {
    const h1 = held();
    answer = (r) => (r.url === "/ui/needs/ack" ? h1.p : {});
    await mount(); await settle(4);
    const ack = () => btn(p.root.querySelectorAll(".n-item")[3], "Acknowledg");
    ack().click(); ack().click();
    await settle(2);
    expect(nPosts("/ui/needs/ack")).toBe(1);
    h1.open({ acknowledged: true, message: "Acknowledged." }); await settle(4);
  });

  it("Acknowledge: leaving Needs you and opening it again while it is out finds it taken", async () => {
    const h1 = held();
    answer = (r) => (r.url === "/ui/needs/ack" ? h1.p : {});
    await mount(); await settle(4);
    btn(p.root.querySelectorAll(".n-item")[3], "Acknowledg").click(); await settle(2);
    await p.unmount();
    await mount("needs:|2|en"); await settle(4);
    const again = btn(p.root.querySelectorAll(".n-item")[3], "Acknowledg");
    expect(again.disabled).toBe(true);
    again.click(); await settle(2);
    expect(nPosts("/ui/needs/ack")).toBe(1);
    h1.open({ __status: 500, error: "could not record" }); await settle(4);
    expect(btn(p.root.querySelectorAll(".n-item")[3], "Acknowledg").disabled).toBe(false);   // refused: free again
  });

  it("the notification choice: a toggle mounted while the browser was asking learns the answer", async () => {
    const notifier = await import("/assets/app-needs.js");
    let grant!: (v: string) => void;
    class FakeNotification { static permission = "default"; static requestPermission() { return new Promise<string>(r => { grant = (v) => { FakeNotification.permission = v; r(v); }; }); } }
    const real = { N: (globalThis as any).Notification, secure: (globalThis as any).isSecureContext, ua: (globalThis as any).navigator };
    (globalThis as any).Notification = FakeNotification; (globalThis as any).isSecureContext = true;
    (globalThis as any).navigator = { userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/140", language: "en" };
    p.storage.delete("agend_needs_notify");
    notifier.notifyStore.set({ state: "off", asking: false });
    try {
      await mount(); await settle(4);
      btn(p.root.querySelector(".n-notify"), "Turn on").click(); await settle(2);
      await p.unmount();
      await mount("needs:|3|en"); await settle(4);
      expect(btn(p.root.querySelector(".n-notify"), "Turn on").disabled).toBe(true);     // the browser is asking
      grant("granted"); await settle(6);
      expect(p.storage.get("agend_needs_notify")).toBe("1");
      expect(btn(p.root.querySelector(".n-notify"), "Turn off")).toBeDefined();
      expect(p.root.querySelector(".n-notify .note").textContent).toContain("Notifications are on");
    } finally {
      (globalThis as any).Notification = real.N; (globalThis as any).isSecureContext = real.secure; (globalThis as any).navigator = real.ua;
      notifier.notifyStore.set({ state: "off", asking: false });
    }
  });
});

describe("#1463 review: before Chat has booted, the page's own claim — handed to the chat store when it comes", () => {
  it("one answer for a prompt, kept across a remount until the list drops it", async () => {
    vi.resetModules();
    const fresh = await import("/ui/js/panel-needs.js");
    const appFresh = await import("/assets/app-store.js");
    appFresh.appStore.set({ needs: [ITEMS[0]], chatOwner: null });
    let open!: (v: unknown) => void;
    answer = (r) => (r.url === "/ui/prompt" ? new Promise(res => { open = res; }) : {});
    // A fresh module graph has its own Preact: render with it (the harness's render is the first graph's).
    const P = await import("/assets/preact.module.js");
    P.options.requestAnimationFrame = (cb: () => void) => setTimeout(cb, 0);
    const mountFresh = async (k: string) => { P.render(P.h(fresh.NeedsPanel, { route: { panel: "needs" }, navKey: k }), p.root); await settle(); };
    const unmountFresh = async () => { P.render(null, p.root); await settle(); };
    try {
      await mountFresh("f1"); await settle(4);
      btn(p.root.querySelector(".n-item"), "Ask General").click(); btn(p.root.querySelector(".n-item"), "Myself").click();
      await settle(2);
      await unmountFresh(); await mountFresh("f2"); await settle(4);
      btn(p.root.querySelector(".n-item"), "Myself")?.click(); await settle(2);
      expect(reqs.filter(r => r.url === "/ui/prompt")).toHaveLength(1);
      open({ answered: true }); await settle(4);
      btn(p.root.querySelector(".n-item"), "Myself")?.click(); await settle(2);
      expect(reqs.filter(r => r.url === "/ui/prompt")).toHaveLength(1);
      appFresh.appStore.set({ needs: [] }); await settle(2);
      expect(fresh.claims.get().prompts).toEqual({});
    } finally { await unmountFresh(); vi.resetModules(); }
  });

  it("a claim taken before Chat booted is the chat store's once it boots: no second answer from Chat or Needs you", async () => {
    vi.resetModules();
    const fresh = await import("/ui/js/panel-needs.js");
    const appFresh = await import("/assets/app-store.js");
    const chatFresh = await import("/ui/js/panel-chat.js");
    appFresh.appStore.set({ needs: [ITEMS[0]], chatOwner: null });
    let open!: (v: unknown) => void;
    answer = (r) => (r.url === "/ui/prompt" ? new Promise(res => { open = res; }) : {});
    const P = await import("/assets/preact.module.js");
    P.options.requestAnimationFrame = (cb: () => void) => setTimeout(cb, 0);
    const mountFresh = async () => { P.render(P.h(fresh.NeedsPanel, { route: { panel: "needs" }, navKey: "h1" }), p.root); await settle(); };
    try {
      await mountFresh(); await settle(4);
      btn(p.root.querySelector(".n-item"), "Ask General").click(); await settle(2);
      // Chat boots now (the entry publishes its store): the claim is handed over.
      const owner = chatFresh.boot({ stream: { on() { return () => {}; } }, boot: null, deps: { fetch: fetchFake } });
      appFresh.appStore.set({ chatOwner: owner }); await settle(4);
      expect(owner.state.prompts.n1?.busy).toBe(true);
      owner.answerByNonce(ITEMS[0], "cancel"); await settle(2);                     // Chat's button: already taken
      btn(p.root.querySelector(".n-item"), "Myself")?.click(); btn(p.root.querySelector(".n-item"), "Answering")?.click(); await settle(2);
      expect(reqs.filter(r => r.url === "/ui/prompt")).toHaveLength(1);
      open({ error: "refused" }); await settle(4);                                  // refused: free again, in the owner
      expect(owner.state.prompts.n1?.busy).toBe(false);
      expect(fresh.claims.get().prompts).toEqual({});
    } finally { P.render(null, p.root); await settle(); vi.resetModules(); }
  });
});


describe("#3047 Kiro compatibility attention", () => {
  it("an already mounted tab receives the post-upgrade hold and keeps its actions read-only", async () => {
    app.appStore.set({needs:[]});await mount();await settle(3);
    expect(p.root.textContent).toContain("Nothing needs you");
    // The open tab stays mounted while the server starts refusing the upgraded CLI.
    app.appStore.set({needs:[{id:"kiro-choice:general:1",type:"instance",instance:"general",reason:"dialog",kiroChoice:true,since:1,
      detail:"Kiro CLI 3.0.0 no longer supports Classic, so this agent was not started. Its saved conversation is unchanged."}]});
    await settle(4);
    expect(p.root.textContent).toContain("Kiro needs your decision");
    expect(p.root.textContent).toContain("Its saved conversation is unchanged.");
    const open=btn(p.root,"Open agent"),instructions=btn(p.root,"Migration instructions");
    expect(open.getAttribute("href")).toBe("/ui/chat/general");
    expect(instructions.getAttribute("href")).toBe("https://github.com/songsid/AgEnD/blob/main/src/general-knowledge/skills/kiro-engine-migration/SKILL.md");
    expect(reqs).toEqual([]);expect(p.root.querySelectorAll(".n-item button")).toEqual([]);
  });
});

describe("S-1464: safeguard trim busy label appears only after confirm", () => {
  it.each(["en", "zh-TW"] as const)("keeps normal label while inspecting/confirming and shows busy label only after confirm (%s)", async lang => {
    const i18n = i18nMod;
    const normalLabel = lang === "zh-TW" ? "移除被擋下的那一輪" : "Remove flagged turn";
    const busyLabel = lang === "zh-TW" ? "移除中…" : "Removing…";
    const item = {
      id: "model:worker:00000000-0000-4000-8000-000000000001:notice:00000000-0000-4000-8000-000000000002",
      type: "instance",
      instance: "worker",
      reason: "model_switch",
      canTrimSafeguard: true,
      since: Date.now() - 60_000,
      detail: "claude-opus-4-7 → claude-sonnet-4-6",
      modelSwitch: { original: "claude-opus-4-7", served: "claude-sonnet-4-6", cause: "safeguards", scope: "session" },
    };
    const prevSave = app.appStore.get().saveNeedsRead;
    vi.stubGlobal("confirm", undefined);
    i18n.setLang(lang);
    try {
      app.appStore.set({ needs: [item], saveNeedsRead: async () => {} });
      await mount(`needs:|1|${lang}`); await settle(4);

      const trimBtn = () => p.root.querySelector(".n-item .btn-primary");
      expect(trimBtn().textContent).toBe(normalLabel);
      expect(trimBtn().disabled).toBe(false);

      // 1. Inspect in flight -> button disabled, label stays normal
      let resolveInspect!: (v: unknown) => void;
      let resolveTrim!: (v: unknown) => void;
      answer = (r) => {
        if (r.body?.action === "inspect-trim") return new Promise(res => { resolveInspect = res; });
        if (r.body?.action === "trim") return new Promise(res => { resolveTrim = res; });
        return {};
      };

      trimBtn().click(); await settle(4);
      expect(trimBtn().disabled).toBe(true);
      expect(trimBtn().textContent).toBe(normalLabel);

      // 2. Confirm dialog open -> button stays disabled with normal label (NOT busyLabel)
      resolveInspect({ ok: true, planId: "p1", removeTurns: 2, laterTurns: 1, flaggedAt: Date.UTC(2026, 11, 30, 14, 12, 0), originalModel: "claude-opus-4-7" });
      await settle(6);
      const q1 = confirmMod.confirmStore.get().queue[0];
      expect(q1).toBeTruthy();
      expect(trimBtn().disabled).toBe(true);
      expect(trimBtn().textContent).toBe(normalLabel);
      expect(trimBtn().textContent).not.toBe(busyLabel);

      // 3. Cancel dialog -> re-enabled with normal label, zero trim POST
      confirmMod.answerConfirm(q1.id, false);
      await settle(6);
      expect(trimBtn().disabled).toBe(false);
      expect(trimBtn().textContent).toBe(normalLabel);
      expect(reqs.filter(r => r.body?.action === "trim")).toHaveLength(0);

      // 4. Click again, inspect resolves, accept confirm -> trim POST in flight shows busyLabel
      trimBtn().click(); await settle(4);
      resolveInspect({ ok: true, planId: "p2", removeTurns: 2, laterTurns: 1, flaggedAt: Date.UTC(2026, 11, 30, 14, 12, 0), originalModel: "claude-opus-4-7" });
      await settle(6);
      const q2 = confirmMod.confirmStore.get().queue[0];
      expect(q2).toBeTruthy();
      expect(trimBtn().textContent).toBe(normalLabel);

      confirmMod.answerConfirm(q2.id, true);
      await settle(6);
      expect(trimBtn().disabled).toBe(true);
      expect(trimBtn().textContent).toBe(busyLabel);
      expect(reqs.filter(r => r.body?.action === "trim")).toHaveLength(1);

      // 5. Trim resolves -> returns to idle normal label
      resolveTrim({ ok: true, undoId: "u1", instance: "worker", originalModel: "claude-opus-4-7" });
      await settle(6);
      expect(trimBtn().disabled).toBe(false);
      expect(trimBtn().textContent).toBe(normalLabel);
    } finally {
      for (const q of [...confirmMod.confirmStore.get().queue]) confirmMod.answerConfirm(q.id, false);
      app.appStore.set({ saveNeedsRead: prevSave });
      i18n.setLang("en");
      vi.unstubAllGlobals();
    }
  });
});
