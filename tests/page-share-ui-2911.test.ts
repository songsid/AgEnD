/**
 * #2911 item 8: page share links in the web chat — the preview panel's Share page (an admin's, where the fleet offers
 * it): a confirm dialog every time (what, "runs the page's own scripts", for how long), the link shown once to copy,
 * "Shared until …" with Stop sharing on that page, and Settings' list with Stop and Stop all. The page only names the
 * block ({ instance, boot, id, fence | att }): the server reads the page itself.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { installDom, settle, fire } from "./helpers/mini-dom.js";
import { h, page, type AppPage } from "./helpers/app-harness.js";

const BOOT = "e".repeat(32);
let PV: any, panel: any, pp: any, PS: any;
const stream: Record<string, (m: unknown) => void> = {};
let current: AppPage | null = null;

beforeAll(async () => {
  // @ts-expect-error — a JS module of the app, with no types
  await import("../src/ui/chat-render.js");
  // @ts-expect-error — a JS module of the app, with no types
  await import("../src/ui/preview.js");
  PV = (globalThis as any).AgendPreview;
  const base = installDom({ storage: { agend_tour_done: "1" } });
  // @ts-expect-error — a JS module of the app, with no types
  panel = await import("../src/ui/panel-chat.js");
  // @ts-expect-error — a JS module of the app, with no types
  pp = await import("../src/ui/preview-panel.js");
  // @ts-expect-error — a JS module of the app, with no types
  PS = await import("../src/ui/page-share-dialog.js");
  const { appStore } = await import("/assets/app-store.js");
  panel.boot({
    stream: { on(ev: string, fn: (m: unknown) => void) { stream[ev] = fn; } },
    boot: { dashboardOrigin: "http://127.0.0.1:19280", previewOrigin: "http://127.0.0.1:19281", previewBoot: BOOT, previewReason: "" },
    deps: { fetch: () => new Promise(() => {}) },
  });
  appStore.set({ ready: true, instances: [{ name: "w", status: "running" }] });
  base.restore();
});

const URL_ = `https://s1.trycloudflare.com/p/${"T".repeat(43)}`;
/** The host's /ui/page-share, recorded. */
function host(over: { enabled?: boolean; cdn?: boolean; post?: (b: any) => [number, unknown]; expiresInMs?: number } = {}) {
  const calls: Array<{ method: string; path: string; body?: any }> = [];
  let shares: any[] = [];
  const fetchMock = vi.fn(async (path: string, o: { method?: string; body?: string } = {}): Promise<any> => {
    const method = o.method ?? "GET";
    calls.push({ method, path, ...(o.body ? { body: JSON.parse(o.body) } : {}) });
    const reply = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
    if (path.startsWith("/ui/file/")) {
      const bytes = new TextEncoder().encode("<title>Report</title><p>r</p>");
      return { ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => bytes.buffer, json: async () => ({}) };
    }
    if (path !== "/ui/page-share" && !path.startsWith("/ui/page-share/")) return reply(404, {});
    if (method === "GET") { shares = shares.filter((x) => x.expiresAt > Date.now()); return reply(200, { enabled: over.enabled !== false, cdn: over.cdn === true, shares }); }
    if (method === "POST") {
      const b = JSON.parse(o.body!);
      const share = { id: "a1b2c3d4", instance: b.instance, title: "Counter", owner: "person:discord:1", from: { boot: b.boot, id: b.id, ...(b.att ? { att: b.att } : { fence: b.fence }) }, bytes: 10, createdAt: Date.now(), expiresAt: Date.now() + (over.expiresInMs ?? b.minutes * 60_000) };
      const [status, body] = over.post ? over.post(b) : [200, { share, url: URL_ }];
      if (status === 200) shares = [share];
      return reply(status, body);
    }
    if (method === "DELETE") { const n = shares.length; shares = []; return reply(n ? 200 : 404, n ? { revoked: n } : { error: "not_found" }); }
    return reply(404, {});
  });
  return { fetchMock, calls };
}

afterEach(async () => {
  vi.restoreAllMocks();
  await current?.unmount();
  PV.stopAll("test-end");
  pp.closePanel();
  panel.store.state.msgs.w = [];
  current?.restore();
  current = null;
  delete (globalThis as any).AgendAuth;
});

const agent = (id: number, text: string, extra: object = {}) => ({ boot: "b", id, instance: "w", sender: "w", role: "agent", text, ts: "2026-01-01T00:00:01Z", ...extra });
const FENCE = (body: string) => "```html\n" + body + "\n```";
const click = async (el: any) => { if (typeof el.onclick === "function") el.onclick(); else el.click(); await settle(); };

async function chat(msgs: unknown[], opts: { admin?: boolean; enabled?: boolean; cdn?: boolean; post?: (b: any) => [number, unknown]; expiresInMs?: number } = {}) {
  const hst = host(opts);
  current = page({ storage: { agend_html_preview: "on", agend_tour_done: "1" } });
  (globalThis as any).fetch = hst.fetchMock;
  (globalThis as any).AgendAuth = { canWrite: async () => opts.admin !== false };
  await PS.refreshPageShares();
  panel.store.state.msgs.w = msgs;
  await current.mount(h(panel.ChatPanel, { route: { instance: "w" }, navKey: "one" }));
  const doc = current.document as any;
  (doc.querySelector(".chat-split") as any).clientWidth = 1200;
  const opens = doc.querySelectorAll(".msg.agent .html-card .pv-open");
  await click(opens[opens.length - 1]);                       // the last block: its number names it
  await settle(3);
  return { doc, hst };
}

describe("#2911 Share page in the preview panel", () => {
  it("an admin: Share page → the confirm dialog (what, runs the page's own scripts, never \"safe\") → Share → the link once → Shared until · Stop sharing", async () => {
    const { doc, hst } = await chat([agent(1, "Two\n" + FENCE("<title>Old</title>") + "\n" + FENCE("<title>Counter</title><h1>v1</h1>"))]);
    const btn = doc.querySelector(".pv-panel .pv-fb-share");
    expect(btn, "Share page").toBeTruthy();
    expect(btn.textContent).toBe("Share page");
    await click(btn); await settle(2);
    const dlg = doc.querySelector(".ps");
    expect(dlg.querySelector(".ps-what").textContent).toContain("“Counter”");
    expect(dlg.querySelector(".ps-runs").textContent).toContain("runs the page's own scripts");
    expect(doc.querySelector(".dlg-box")?.textContent ?? dlg.textContent).not.toMatch(/\bsafe/i);
    expect(hst.calls.filter(c => c.method === "POST"), "nothing shared before the click").toEqual([]);
    const how = dlg.querySelector(".ps-how");
    how.value = "480"; fire(how, "change"); await settle(1);
    await click(doc.querySelector(".ps-create")); await settle(4);
    expect(hst.calls.find(c => c.method === "POST")?.body).toEqual({ instance: "w", boot: "b", id: 1, fence: 1, minutes: 480 });
    expect(doc.querySelector(".ps-url").value).toBe(URL_);
    expect(doc.querySelector(".ps-copy")).toBeTruthy();
    // Closed and reopened: the link is not shown again; the bar says until when, and Stop sharing ends it.
    doc.querySelectorAll(".dlg-actions button").at(-1).click(); await settle(3);
    const shared = doc.querySelector(".pv-panel .pv-fb-shared");
    expect(shared, "Shared until …").toBeTruthy();
    expect(shared.textContent).toMatch(/^Shared until /);
    await click(shared); await settle(2);
    expect(doc.querySelector(".ps-url"), "the link is shown only once").toBe(null);
    expect(doc.querySelector(".ps-now").textContent).toContain("Stop sharing ends the link at once");
    await click(doc.querySelector(".ps-stop")); await settle(4);
    expect(hst.calls.filter(c => c.method === "DELETE").map(c => c.path)).toEqual(["/ui/page-share/a1b2c3d4"]);
    expect(doc.querySelector(".pv-panel .pv-fb-share"), "Share page again").toBeTruthy();
  });

  it("an attached .html file is named by its id; a refusal is said in words, nothing to copy", async () => {
    const att = { id: "f".repeat(32), kind: "document", name: "report.html", size: 40, mime: "text/html" };
    const { doc, hst } = await chat([agent(2, "A report.", { attachments: [att] })], { post: () => [413, { error: "too_large" }] });
    const btn = doc.querySelector(".pv-panel .pv-fb-share");
    expect(btn, "Share page for an attached page").toBeTruthy();
    await click(btn); await settle(2);
    await click(doc.querySelector(".ps-create")); await settle(4);
    expect(hst.calls.find(c => c.method === "POST")?.body).toMatchObject({ instance: "w", boot: "b", id: 2, att: att.id });
    expect(doc.querySelector(".ps-err").textContent).toContain("too large to share");
    expect(doc.querySelector(".ps-url")).toBe(null);
  });

  it("no Share page for a session that is not an admin's (and nothing asked), or where the fleet turned it off", async () => {
    const a = await chat([agent(1, FENCE("<title>X</title>"))], { admin: false });
    expect(a.doc.querySelector(".pv-panel .pv-fb-reply"), "the panel is open").toBeTruthy();
    expect(a.doc.querySelector(".pv-fb-share")).toBe(null);
    expect(a.hst.calls).toEqual([]);
    await current?.unmount(); current?.restore(); current = null; pp.closePanel();
    const b = await chat([agent(1, FENCE("<title>X</title>"))], { enabled: false });
    expect(b.doc.querySelector(".pv-fb-share")).toBe(null);
  });

  it("#2924 review: when the share ends, the open shares are read again by themselves — the bar goes back to Share page without a reload", async () => {
    const { doc, hst } = await chat([agent(1, FENCE("<title>Counter</title>"))], { expiresInMs: 200 });
    await click(doc.querySelector(".pv-panel .pv-fb-share")); await settle(2);
    await click(doc.querySelector(".ps-create")); await settle(4);
    doc.querySelectorAll(".dlg-actions button").at(-1).click(); await settle(3);
    expect(doc.querySelector(".pv-panel .pv-fb-shared"), "shared").toBeTruthy();
    const gets = () => hst.calls.filter(c => c.method === "GET").length;
    const before = gets();
    await new Promise((r) => setTimeout(r, 1600));             // its end + the 1 s margin (never sooner than 1 s)
    await settle(4);
    expect(gets(), "read again at its end").toBe(before + 1);
    expect(doc.querySelector(".pv-panel .pv-fb-shared")).toBe(null);
    expect(doc.querySelector(".pv-panel .pv-fb-share"), "Share page again").toBeTruthy();
  });

  it("#2924 review: with web.preview_cdn on, the confirm dialog says viewers' browsers will request cdnjs / jsDelivr; off, it does not", async () => {
    const on = await chat([agent(1, FENCE("<title>Chart</title>"))], { cdn: true });
    await click(on.doc.querySelector(".pv-panel .pv-fb-share")); await settle(2);
    expect(on.doc.querySelector(".ps-cdn")?.textContent).toBe("This page may load libraries from cdnjs / jsDelivr; viewers' browsers will request them.");
    await current?.unmount(); current?.restore(); current = null; pp.closePanel();
    const off = await chat([agent(1, FENCE("<title>Chart</title>"))]);
    await click(off.doc.querySelector(".pv-panel .pv-fb-share")); await settle(2);
    expect(off.doc.querySelector(".ps"), "the dialog").toBeTruthy();
    expect(off.doc.querySelector(".ps-cdn")).toBe(null);
  });

  it("refusal words", () => {
    expect(PS.refusalText({ error: "tunnel", reason: "rate-limited" })).toContain("Try again in a few minutes");
    expect(PS.refusalText({ error: "disabled" })).toContain("web.page_share.enabled: false");
    expect(PS.refusalText({ error: "page_gone" })).toContain("no longer in the chat");
    expect(PS.refusalText({ error: "weird" })).toBe("The link could not be made.");
  });

  it("shareOf matches a share to its block (fence or attachment) and instance", () => {
    const shares = [{ id: "1", instance: "w", from: { boot: "b", id: 1, fence: 0 } }, { id: "2", instance: "w", from: { boot: "b", id: 2, att: "f".repeat(32) } }];
    expect(PS.shareOf(shares, "w", { boot: "b", id: 1, fence: 0 })?.id).toBe("1");
    expect(PS.shareOf(shares, "w", { boot: "b", id: 1, fence: 1 })).toBe(null);
    expect(PS.shareOf(shares, "x", { boot: "b", id: 1, fence: 0 })).toBe(null);
    expect(PS.shareOf(shares, "w", { boot: "b", id: 2, att: "f".repeat(32) })?.id).toBe("2");
  });
});

describe("#2911 Settings → Shared pages", () => {
  it("lists the open ones with Stop and Stop all; hidden from a session that is not an admin's", async () => {
    const hst = host();
    (globalThis as any).fetch = hst.fetchMock;
    (globalThis as any).AgendAuth = { canWrite: async () => true };
    await hst.fetchMock("/ui/page-share", { method: "POST", body: JSON.stringify({ instance: "w", boot: "b", id: 1, fence: 0, minutes: 60 }) });
    await PS.refreshPageShares();
    current = page({});
    await current.mount(h(PS.PageSharesCard, {}));
    await settle(3);
    const doc = current.document as any;
    expect(doc.querySelectorAll(".ps-card .os-row")).toHaveLength(1);
    expect(doc.querySelector(".ps-card .os-row").textContent).toContain("Counter");
    expect(doc.querySelector(".ps-card .os-row").textContent).toContain("from w");
    await click(doc.querySelector(".ps-card .os-row button")); await settle(4);
    expect(hst.calls.filter(c => c.method === "DELETE").map(c => c.path)).toEqual(["/ui/page-share/a1b2c3d4"]);
    expect(doc.querySelector(".ps-card .os-none")).toBeTruthy();
    await current.unmount(); current.restore(); current = null;
    (globalThis as any).AgendAuth = { canWrite: async () => false };
    await PS.refreshPageShares();
    current = page({});
    await current.mount(h(PS.PageSharesCard, {}));
    await settle(2);
    expect((current.document as any).querySelector(".ps-card")).toBe(null);
  });
});

describe("M-5208: Stop sharing says it ended only when the host does; a failed read never reads as not shared", () => {
  type Answer = { status: number; body?: unknown } | "offline";
  const FROM = { boot: "b", id: 1, fence: 0 };
  const share = (id: string) => ({ id, instance: "w", title: "Counter", from: FROM, createdAt: Date.now(), expiresAt: Date.now() + 3_600_000 });
  /** A host whose DELETE and GET answers are set per step; `shares` is what it really keeps open. */
  function flaky(ids: string[]) {
    const st = { shares: ids.map(share), del: null as Answer | null, list: null as Answer | null, onDelete: () => {} };
    const give = (a: Answer) => { if (a === "offline") throw new TypeError("Failed to fetch"); return { ok: a.status >= 200 && a.status < 300, status: a.status, json: async () => { if (a.body === undefined) throw new SyntaxError("not JSON"); return a.body; } }; };
    const get = async (path: string, o: { method?: string } = {}) => {
      if (o.method === "DELETE") {
        st.onDelete();
        if (st.del) return give(st.del);
        const id = path.split("/").at(-1), n = st.shares.length;
        st.shares = id === "all" ? [] : st.shares.filter((x) => x.id !== id);
        return give(n > st.shares.length ? { status: 200, body: { revoked: n - st.shares.length } } : { status: 404, body: { error: "not_found" } });
      }
      return give(st.list ?? { status: 200, body: { enabled: true, shares: st.shares } });
    };
    return { st, get };
  }
  const Icon = () => null;
  const BLOCK = { instance: "w", from: FROM, title: "Counter", sender: "w", ts: "2026-01-01T00:00:01Z" };
  let T: any;
  /** The preview's button on an already shared page, its dialog open, and the toasts. */
  async function shared(host: ReturnType<typeof flaky>) {
    current = page({});
    (globalThis as any).fetch = host.get;
    (globalThis as any).AgendAuth = { canWrite: async () => true };
    await PS.refreshPageShares();
    T = await import("/assets/ui-toast.js");
    await current.mount(h("div", {}, h(PS.PageShareButton, { block: BLOCK, Icon }), h(T.Toasts, {})));
    await settle(2);
    const doc = current.document as any;
    for (const x of doc.querySelectorAll(".toast")) await click(x);          // one from the test before lives 4 s
    await click(doc.querySelector(".pv-fb-shared")); await settle(2);
    return doc;
  }
  const toasts = (doc: any) => doc.querySelectorAll(".toast").map((x: any) => x.textContent);
  const failed = (doc: any) => doc.querySelector(".ps-not-stopped")?.textContent ?? null;
  const SAID = "The link couldn't be stopped. Try again.";

  it.each([["the network is down", "offline"], ["a server error", { status: 500, body: { error: "x" } }], ["not an admin any more", { status: 403, body: { error: "page_share_needs_an_admin_session" } }],
    ["a 200 that is not the host's answer (a sign-in page)", { status: 200 }], ["an older route's 404", { status: 404, body: { error: "not found" } }]] as Array<[string, Answer]>)("Stop sharing fails — %s: said in the dialog, still shown as shared, and Stop sharing works again", async (_n, del) => {
    const hst = flaky(["a1b2c3d4"]); hst.st.del = del;
    const doc = await shared(hst);
    await click(doc.querySelector(".ps-stop")); await settle(5);
    expect([failed(doc), toasts(doc)]).toEqual([SAID, []]);
    expect(doc.querySelector(".ps-now").textContent).toContain("Shared until");
    expect(doc.querySelector(".pv-fb-shared"), "the bar still says shared").toBeTruthy();
    hst.st.del = null;
    await click(doc.querySelector(".ps-stop")); await settle(5);
    expect([failed(doc), toasts(doc), !!doc.querySelector(".ps"), !!doc.querySelector(".pv-fb-share")]).toEqual([null, ["The page is no longer shared."], false, true]);
  });

  it("everything fails, the list too (offline): still shared, never \"Share page\"", async () => {
    const hst = flaky(["a1b2c3d4"]);
    const doc = await shared(hst);
    hst.st.del = hst.st.list = "offline";
    await click(doc.querySelector(".ps-stop")); await settle(5);
    expect([failed(doc), toasts(doc), !!doc.querySelector(".pv-fb-shared"), !!doc.querySelector(".pv-fb-share")]).toEqual([SAID, [], true, false]);
  });

  it("the sign-in ended meanwhile: still shown as shared", async () => {
    const hst = flaky(["a1b2c3d4"]);
    const doc = await shared(hst);
    hst.st.del = { status: 401, body: {} };
    (globalThis as any).AgendAuth = { canWrite: async () => false, sessionEnded: () => true };
    await click(doc.querySelector(".ps-stop")); await settle(5);
    expect([failed(doc), toasts(doc), !!doc.querySelector(".pv-fb-shared")]).toEqual([SAID, [], true]);
  });

  it("the host said it ended, and only the list read fails: no longer shared", async () => {
    const hst = flaky(["a1b2c3d4"]);
    const doc = await shared(hst);
    hst.st.onDelete = () => { hst.st.list = "offline"; };
    await click(doc.querySelector(".ps-stop")); await settle(5);
    expect([toasts(doc), !!doc.querySelector(".pv-fb-share")]).toEqual([["The page is no longer shared."], true]);
  });

  it("the answer was lost, or it had ended already: the list, or the host's not_found, confirms it", async () => {
    for (const lost of [true, false]) {
      const hst = flaky(["a1b2c3d4"]);
      const doc = await shared(hst);
      if (lost) hst.st.del = "offline";
      hst.st.onDelete = () => { hst.st.shares = []; };
      await click(doc.querySelector(".ps-stop")); await settle(5);
      expect([lost, failed(doc), toasts(doc).at(-1)]).toEqual([lost, null, "The page is no longer shared."]);
      await current?.unmount(); current?.restore(); current = null;
    }
  });

  it("a read already under way when Stop sharing is pressed does not decide: one is made after it", async () => {
    const hst = flaky(["a1b2c3d4"]);
    const doc = await shared(hst);
    const before = { ok: true, status: 200, json: async () => ({ enabled: true, shares: [share("a1b2c3d4")] }) };
    let release: (v: unknown) => void = () => {};
    void PS.refreshPageShares(() => new Promise((r) => { release = r; }));
    await settle(2);
    await click(doc.querySelector(".ps-stop")); await settle(2);
    release(before); await settle(5);
    expect([toasts(doc).at(-1), !!doc.querySelector(".pv-fb-share")]).toEqual(["The page is no longer shared.", true]);
  });

  it("Settings: a failed Stop, Stop all and list read are said; \"No pages are shared.\" only from the host's list", async () => {
    const hst = flaky(["a1b2c3d4", "e5f6a7b8"]);
    (globalThis as any).AgendAuth = { canWrite: async () => true };
    await PS.refreshPageShares(hst.get);
    current = page({});
    await current.mount(h(PS.PageSharesCard, { get: hst.get })); await settle(3);
    const doc = current.document as any;
    const rows = () => doc.querySelectorAll(".os-rows .os-row").length;
    hst.st.del = "offline";
    await click(doc.querySelector(".os-rows .os-row button")); await settle(5);
    expect([rows(), failed(doc)]).toEqual([2, SAID]);
    await click(doc.querySelector(".os-all")); await settle(5);
    expect([rows(), failed(doc)]).toEqual([2, "The links couldn't be stopped. Try again."]);
    hst.st.del = null; hst.st.onDelete = () => { hst.st.list = { status: 502 }; };
    await click(doc.querySelector(".os-all")); await settle(5);
    expect([rows(), failed(doc), doc.querySelector(".os-none"), doc.querySelector(".os-unread span").textContent]).toEqual([0, null, null, "The share links couldn't be loaded."]);
    hst.st.list = null;
    await click(doc.querySelector(".os-unread button")); await settle(4);
    expect([doc.querySelector(".os-unread"), doc.querySelector(".os-none").textContent]).toEqual([null, "No pages are shared."]);
  });
});
