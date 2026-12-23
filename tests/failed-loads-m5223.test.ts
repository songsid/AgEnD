/**
 * M-5223 (the beta.7 audit's H1, M22, M21, L7; #1408 §6): a load that failed never looks empty, and never names another action.
 * - H1: a chat whose history can't be read says so with Try again, not "Type a task below."; with live messages already
 *   there, the missing earlier ones are said above them. A chat read once keeps what it holds.
 * - M22: a task-board search that fails is not "No cards match".
 * - M21: a share link's tunnel says why it did not start, never "(unknown)" or a raw code.
 * - L7: an agent's secrets that can't be read, or deleted, never say "Couldn't save the secret".
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { OfficeShareService } from "../src/office-share-service.js";
import { CloudflaredInstallError, type CloudflaredInstallErrorKind } from "../src/tunnel/cloudflared-install.js";

type Reply = { status?: number; body?: unknown; hang?: Promise<void>; throws?: boolean };
let p: AppPage, i18n: any, app: any, chat: any, fleet: any, secrets: any, pageShare: any, officeShare: any;
let answer: (path: string, method: string) => Reply = () => ({ body: {} });
const calls: string[] = [];
const fetchFake = async (path: string, o: any = {}) => {
  calls.push(`${o.method ?? "GET"} ${path}`);
  const a = answer(path, o.method ?? "GET");
  if (a.hang) await a.hang;
  if (a.throws) throw new TypeError("Failed to fetch");
  const status = a.status ?? 200;
  return { ok: status < 300, status, json: async () => a.body ?? {} };
};
const on: Record<string, (m: unknown) => void> = {};
const stream = { on(ev: string, fn: (m: unknown) => void) { on[ev] = fn; return () => {}; } };

beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fetchFake;
  i18n = await import("/assets/app-i18n.js");
  app = await import("/assets/app-store.js");
  chat = await import("/ui/js/panel-chat.js");
  fleet = await import("/ui/js/fleet-tasks.js");
  secrets = await import("/ui/js/agent-secrets.js");
  pageShare = await import("/ui/js/page-share-dialog.js");
  officeShare = await import("/ui/js/office-share-dialog.js");
  chat.boot({ stream, boot: null, deps: { fetch: fetchFake } });
});
beforeEach(() => { calls.length = 0; answer = () => ({ body: {} }); });
afterEach(async () => { await p.unmount(); i18n.setLang("en"); });
afterAll(() => { p.restore(); delete (globalThis as any).fetch; });

const q = (s: string) => p.root.querySelector(s) as any;
const text = () => p.root.textContent ?? "";
const button = (label: string) => (Array.from(p.root.querySelectorAll("button")) as any[]).find((b) => b.textContent.trim() === label);
const press = async (el: any) => { fire(el, "click"); await settle(10); };

describe("H1: a chat whose history can't be read", () => {
  const history = (r: Reply) => { answer = (path) => (path.startsWith("/ui/history?") ? r : { body: {} }); };
  const reads = () => calls.filter((c) => c.startsWith("GET /ui/history?")).length;
  const open = async (name: string) => {
    app.applyStatus({ uptime: 1, connections: 0, instances: [{ name, status: "running", state: "idle", execution_state: "idle" }] });
    await p.mount(h(chat.ChatPanel, { route: { panel: "chat", instance: name }, navKey: `chat:${name}|1|${i18n.lang()}` }));
    await settle(10);
  };
  const row = (instance: string, id: number, body: string) => ({ instance, boot: "b0", id, role: "agent", sender: instance, text: body, ts: "2026-12-22T10:00:00.000Z" });

  for (const [lang, name, why, retry, empty, r] of [
    ["en", "net", "This chat's messages couldn't be loaded.", "Try again", "Type a task below.", { throws: true }],
    ["zh-TW", "err", "無法載入這個聊天的訊息。", "再試一次", "直接在下方輸入任務。", { status: 500, body: { error: "history_failed" } }],
  ] as const) it(`${lang}: says so with ${retry}, not "${empty}"; Try again reads it, and an empty chat is empty again`, async () => {
    i18n.setLang(lang);
    history(r); await open(name);
    expect([q(".error-state p")?.textContent, q(".empty"), text().includes(empty)]).toEqual([why, null, false]);
    let release!: () => void;
    history({ hang: new Promise<void>((done) => { release = done; }), body: { messages: [] } });
    await press(button(retry));
    expect([!!q(".error-state"), !!q(".scroller .skeleton"), text().includes(empty)], "while it is read again").toEqual([false, true, false]);
    release(); await settle(10);
    expect([!!q(".error-state"), !!q(".scroller .skeleton"), q(".empty-title")?.textContent, reads()]).toEqual([false, false, empty, 2]);
  });

  it("a retry that fails too says so again", async () => {
    history({ throws: true }); await open("twice");
    await press(button("Try again"));
    expect([q(".error-state p")?.textContent, reads()]).toEqual(["This chat's messages couldn't be loaded.", 2]);
  });

  it("messages that came live meanwhile stay, under a line that the earlier ones are missing; Try again brings them", async () => {
    history({ throws: true }); await open("live");
    on.message(row("live", 9, "a live one")); await settle(10);
    expect([q(".error-state p")?.textContent, text().includes("a live one")]).toEqual(["Earlier messages couldn't be loaded.", true]);
    history({ body: { messages: [row("live", 8, "an old one"), row("live", 9, "a live one")] } });
    await press(button("Try again"));
    expect([!!q(".error-state"), text().includes("an old one"), text().includes("a live one")]).toEqual([false, true, true]);
  });

  it("a chat read once keeps what it holds, with no error, when a later read (a gap's) fails", async () => {
    history({ body: { messages: [row("kept", 1, "kept text")] } }); await open("kept");
    history({ throws: true }); on.gap({}); await settle(10);
    expect([!!q(".error-state"), text().includes("kept text")]).toEqual([false, true]);
  });

  it("a chat left before its history came is no failure", async () => {
    const { createChatStore } = await import("/ui/js/chat-store.js") as any;
    const ac = new AbortController();
    const store = createChatStore({ fetch: async () => { ac.abort(); throw new DOMException("left", "AbortError"); }, toast() {}, announce() {}, t: (k: string) => k, setTimeout });
    await store.openHistory("w", null, ac.signal);
    expect(store.historyState("w")).toBe("");
  });

  it("Jump to latest whose read fails says so: only the held messages are left", async () => {
    const { createChatStore } = await import("/ui/js/chat-store.js") as any;
    let ok = true;
    const store = createChatStore({ fetch: async () => { if (!ok) throw new TypeError("down"); return { json: async () => ({ messages: [row("w", 1, "one")] }) }; },
      toast() {}, announce() {}, t: (k: string) => k, setTimeout });
    await store.openHistory("w");
    store.state.paging.w = { detached: true, held: [] }; ok = false;
    await store.backToLatest("w");
    expect(store.historyState("w")).toBe("failed");
  });

  /** A store whose first read failed, and the answers of the reads after it (each may be held). */
  const failedStore = async () => {
    const { createChatStore } = await import("/ui/js/chat-store.js") as any;
    let reply: (path: string) => unknown = () => { throw new TypeError("down"); };
    const store = createChatStore({ fetch: async (path: string) => { const body = await reply(path); return { ok: true, status: 200, json: async () => body }; },
      toast() {}, announce() {}, t: (k: string) => k, setTimeout });
    await store.openHistory("w");
    expect(store.historyState("w")).toBe("failed");
    return { store, answer: (fn: typeof reply) => { reply = fn; }, ids: () => (store.state.msgs.w || []).map((m: any) => m.id) };
  };
  const held = () => { let give!: (v: unknown) => void; const promise = new Promise((done) => { give = done; }); return { promise, give }; };
  const around = { messages: [row("w", 10, "ten"), row("w", 11, "eleven")], olderMore: true, newerMore: true };

  it("a pin or quote jump that reads the latest messages ends the error on screen", async () => {
    history({ throws: true }); await open("jump");
    expect(!!q(".error-state")).toBe(true);
    history({ body: { messages: [row("jump", 5, "the pinned one")] } });
    expect(await chat.store.findQuoted("jump", "b0-5")).toBe(true); await settle(10);
    expect([!!q(".error-state"), text().includes("the pinned one"), chat.store.historyState("jump")]).toEqual([false, true, ""]);
  });
  it("a jump whose read fails too, or can't be read, leaves the error", async () => {
    const { store, answer: say } = await failedStore();
    await store.findQuoted("w", "b0-5"); expect(store.historyState("w")).toBe("failed");
    say(() => ({})); await store.findQuoted("w", "b0-5"); expect(store.historyState("w")).toBe("failed");
  });
  it("a jump to an archive page ends the error, and a Retry still out puts nothing beside that page", async () => {
    const { store, answer: say, ids } = await failedStore();
    const retry = held(); say(() => retry.promise);
    const reading = store.openHistory("w");
    say((path) => (path.includes("/around") ? around : {}));                 // the newest can't be read, the archive can
    const told: string[] = []; store.subscribe((n: string, kind: string) => { if (kind === "history") told.push(`${n}:${store.historyState(n)}`); });
    expect(await store.findQuoted("w", "b0-10")).toBe(true);
    expect(told, "who shows the error is told").toEqual(["w:"]);
    expect([store.historyState("w"), ids()]).toEqual(["", [10, 11]]);
    retry.give({ messages: [row("w", 900, "newest")] }); await reading;
    expect([store.historyState("w"), ids(), store.pagingState("w").detached]).toEqual(["", [10, 11], true]);
    say(() => ({ messages: [row("w", 900, "newest")] })); await store.backToLatest("w");
    expect([store.historyState("w"), ids()], "Jump to latest reads the newest").toEqual(["", [900]]);
  });
  it("a jump's late answer neither joins nor replaces the page of a later jump", async () => {
    const { store, answer: say, ids } = await failedStore();
    const slow = held(); say(() => slow.promise);
    const first = store.findQuoted("w", "b0-3");
    const pages: string[] = [];
    say((path) => { if (!path.includes("/around")) return { messages: [] }; pages.push(new URL(path, "http://x").searchParams.get("key")!); return around; });
    await store.findQuoted("w", "b0-10");
    slow.give({ messages: [row("w", 900, "newest")] });
    expect([await first, ids(), pages]).toEqual([false, [10, 11], ["b0-10"]]);
  });
  it("a jump's late answer does not join the list Jump to latest read", async () => {
    const { store, answer: say, ids } = await failedStore();
    const slow = held(); say(() => slow.promise);
    const jump = store.findQuoted("w", "b0-3");
    store.state.paging.w = { detached: true, held: [] };
    say(() => ({ messages: [row("w", 900, "newest")] })); await store.backToLatest("w");
    slow.give({ messages: [row("w", 3, "old")] });
    expect([await jump, ids()]).toEqual([false, [900]]);
  });
  it("a jump's late answer after a gap does not end the error, or fill the list", async () => {
    const { store, answer: say, ids } = await failedStore();
    const slow = held(); say(() => slow.promise);
    const jump = store.findQuoted("w", "b0-3");
    say(() => { throw new TypeError("down"); }); store.onGap();
    slow.give({ messages: [row("w", 3, "old")] });
    expect([await jump, ids(), store.historyState("w")]).toEqual([false, [], "failed"]);
  });
});

describe("M22: a task-board search that fails", () => {
  for (const [lang, why, retry, none] of [["en", "Search did not work.", "Try again", "No cards match"], ["zh-TW", "搜尋沒有成功。", "再試一次", "沒有符合的卡片"]] as const)
    it(`${lang}: says so with ${retry}, not "${none}"; Try again searches again`, async () => {
      i18n.setLang(lang);
      let r: Reply = { status: 500, body: { error: "search_failed" } };
      answer = (path) => (path.startsWith("/ui/tasks/search") ? r : { body: { projects: [], cards: [] } });
      await p.mount(h(fleet.SearchBox, { onOpen() {} }));
      const box = q("input[type=search]"); box.value = "shop"; fire(box, "input");
      await new Promise((done) => setTimeout(done, 260)); await settle(10);
      expect([q(".tb-search-failed span")?.textContent, text().includes(none)]).toEqual([why, false]);
      r = { body: { results: [] } };
      await press(button(retry)); await new Promise((done) => setTimeout(done, 260)); await settle(10);
      expect([!!q(".tb-search-failed"), q(".tb-search-none")?.textContent]).toEqual([false, none]);
      expect(calls.filter((c) => c.includes("/ui/tasks/search"))).toHaveLength(2);
    });
  it("an answer that can't be read is a failure too, never no cards", async () => {
    answer = (path) => (path.startsWith("/ui/tasks/search") ? { status: 200, body: {} } : { body: { projects: [], cards: [] } });   // boardCall's {} for unreadable JSON
    await p.mount(h(fleet.SearchBox, { onOpen() {} }));
    const box = q("input[type=search]"); box.value = "shop"; fire(box, "input");
    await new Promise((done) => setTimeout(done, 260)); await settle(10);
    expect([q(".tb-search-failed span")?.textContent, !!q(".tb-search-none")]).toEqual(["Search did not work.", false]);
  });
});

describe("M21: a share link whose tunnel did not start", () => {
  const service = (ensure: () => Promise<{ path: string }>) => new OfficeShareService({
    source: { status: () => ({ instances: [] }), org: () => ({}), offices: () => ({ rev: 1, offices: [] }), acts: () => [], traffic: () => ({ now: "", items: [] }), needs: () => [], hidden: () => false } as never,
    manager: { start: async () => { throw new Error("not reached"); }, stop: async () => ({ confirmed: true }) } as never,
    ensure: ensure as never, provider: () => ({}) as never, config: () => ({ enabled: true }), officeExists: () => true, ownerCurrent: () => true,
  });
  for (const kind of ["unsupported-platform", "download-failed", "checksum-mismatch", "install-failed"] as CloudflaredInstallErrorKind[])
    it(`the host names an install that failed: ${kind}`, async () => {
      const svc = service(async () => { throw new CloudflaredInstallError(kind, "detail"); });
      expect(await svc.create({ office: "hq", owner: "discord:1" })).toMatchObject({ ok: false, error: "tunnel", reason: kind });
      await svc.close();
    });
  it("anything else it did not expect is still unknown", async () => {
    const svc = service(async () => { throw new Error("odd"); });
    expect(await svc.create({ office: "hq", owner: "discord:1" })).toMatchObject({ ok: false, error: "tunnel", reason: "unknown" });
    await svc.close();
  });

  const REASONS = ["unsupported-platform", "download-failed", "checksum-mismatch", "install-failed", "spawn-failed", "no-address", "unreachable", "lease-held",
    "gateway-failed", "closed", "unknown", "provisioning-failed", "process-exited", "bad-address", "exited", "constructor", undefined];
  for (const lang of ["en", "zh-TW"]) it(`${lang}: both dialogs say the same sentence, never the code, and never to try again where that can't help`, () => {
    i18n.setLang(lang);
    for (const reason of REASONS) {
      const said = pageShare.refusalText({ error: "tunnel", reason });
      expect(officeShare.refusalText({ error: "tunnel", reason }), String(reason)).toBe(said);
      expect(said, String(reason)).not.toMatch(/\(|（|shareTunnel|unknown|undefined/);
      if (reason) expect(said).not.toContain(reason);
    }
    for (const reason of ["unsupported-platform", "install-failed", "spawn-failed"]) expect(pageShare.refusalText({ error: "tunnel", reason })).not.toMatch(/try again|再試/i);
    expect(new Set(REASONS.map((reason) => pageShare.refusalText({ error: "tunnel", reason }))).size).toBe(5);
  });
});

describe("L7: an agent's secrets", () => {
  const list = { secrets: [{ name: "gh-token", savedAt: "2026-12-10T01:00:00.000Z" }], folder: "/w/.agend-secrets" };
  for (const [lang, why, retry, save] of [["en", "Couldn't load the secrets.", "Try again", "Couldn't save"], ["zh-TW", "無法載入機密。", "再試一次", "無法儲存"]] as const)
    it(`${lang}: a list that can't be read says so with ${retry}`, async () => {
      i18n.setLang(lang);
      answer = () => ({ throws: true });
      await p.mount(h(secrets.AgentSecrets, { name: "alpha" })); await settle(10);
      expect([q(".error-state p")?.textContent, text().includes(save)]).toEqual([why, false]);
      answer = () => ({ body: list });
      await press(button(retry));
      expect([!!q(".error-state"), text().includes("gh-token")]).toEqual([false, true]);
    });
  for (const [lang, go, why] of [["en", "Delete", "Couldn't delete the secret. Try again."], ["zh-TW", "刪除", "無法刪除機密，請再試一次。"]] as const)
    it(`${lang}: a delete that failed says delete, not save`, async () => {
      i18n.setLang(lang);
      const { Toasts } = await import("/assets/ui-toast.js") as any;
      answer = (_path, method) => (method === "POST" ? { throws: true } : { body: list });
      await p.mount(h("div", null, h(secrets.AgentSecrets, { name: "alpha" }), h(Toasts, {}))); await settle(10);
      await press(button(go));                                             // the harness answers its "Delete?" with yes
      expect(calls).toContain("POST /ui/secrets/delete");
      expect(text()).toContain(why);
    });
  it("a refusal keeps its own reason, with nothing to try again", async () => {
    answer = () => ({ status: 403, body: { error: "secret_not_verified" } });
    await p.mount(h(secrets.AgentSecrets, { name: "alpha" })); await settle(10);
    expect([text().includes("Only a verified administrator"), !!q(".error-state")]).toEqual([true, false]);
  });
});
