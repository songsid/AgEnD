/**
 * #3226 E: an answer's HTML page in the Hub's side panel.
 * - the fleet's panel (preview-panel, its actions, versions, pages) is served from /assets/ to both listeners; its old
 *   /ui/js/ paths are the same module. What only the fleet shows — Files & changes (workspace-panel.js) and a page's Share
 *   (page-share-dialog.js) — is registered by the fleet's /ui/js/preview-panel.js, never imported by the core;
 * - the Hub page reaches only Hub modules and /assets/ (a static walk of every import from the Hub's list);
 * - a Hub room: the card's Open in panel opens the room's panel where the info rail was, without Share; the panel's
 *   "Reply about this page" puts its line in the room's composer (once); the info button closes the page and brings the
 *   rail back; leaving the room closes it; the page's previews follow the Hub shell's data (here: not offered, in the
 *   Hub's words); this browser's opt-in asks in the Hub's words and lives in the Hub origin's storage.
 */
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { isServedAsset } from "../src/auth-api.js";
import { HUB_UI_MODULES } from "../src/hub/http/compose.js";

const SHARED = ["preview-panel.js", "preview-panel-actions.js", "preview-versions.js", "preview-pages.js"];
const ui = (...p: string[]) => join(process.cwd(), "src", "ui", ...p);
const codeLines = (f: string) => readFileSync(f, "utf8").split("\n").filter((l) => l.trim() && !l.trim().startsWith("//"));

describe("the side panel is shared (#3226 E)", () => {
  it("each module is under shared/ and in the /assets map; the old paths re-export it; the fleet's registers its three pieces", () => {
    for (const f of SHARED) expect([f, existsSync(ui("shared", f)), isServedAsset(f)]).toEqual([f, true, true]);
    for (const f of SHARED.slice(1)) expect(codeLines(ui(f)), f).toEqual([`export * from "/assets/${f}";`]);
    expect(codeLines(ui("preview-panel.js"))).toEqual([
      'import { ReplyFilePanel } from "./reply-file-preview.js";',
      'import { setReplyFileView, setWorkspaceView } from "/assets/preview-panel.js";',
      'import { setShareButton } from "/assets/preview-panel-actions.js";',
      'import { WorkspacePanel } from "./workspace-panel.js";',
      'import { PageShareButton } from "./page-share-dialog.js";',
      "setWorkspaceView(WorkspacePanel);",
      "setReplyFileView(ReplyFilePanel);",
      "setShareButton(PageShareButton);",
      'export * from "/assets/preview-panel.js";',
    ]);
  });
  it("the core imports nothing of the fleet's", () => {
    for (const f of SHARED) {
      const imports = codeLines(ui("shared", f)).filter((l) => /^\s*import\b/.test(l)).join("\n");
      expect(imports, f).not.toMatch(/workspace-panel|page-share|reply-file-preview|\/ui\/js\//);
    }
  });
  it("the old path and /assets are one module (one instance)", async () => {
    const pairs = [["preview-panel.js", "openPanel"], ["preview-panel-actions.js", "setPanelFeedback"], ["preview-versions.js", "versionsOf"], ["preview-pages.js", "pagesOf"]] as const;
    for (const [f, name] of pairs) {
      const old = await import(/* @vite-ignore */ `/ui/js/${f}`), shared = await import(/* @vite-ignore */ `/assets/${f}`);
      expect(old[name], f).toBe(shared[name]);
    }
  });
});

describe("what the Hub page reaches", () => {
  /** Every module the Hub's own list imports statically, followed to the end: url → file. (hub-client.js's import() of
   *  settings-confirm.js is the member fleet's card only, never the Hub's page.) */
  function closure() {
    const seen = new Map<string, string>(), todo = HUB_UI_MODULES.map((f) => `/ui/js/${f}`);
    const fileOf = (url: string) => (url.startsWith("/assets/") ? ui("shared", url.slice(8)) : url.startsWith("/ui/js/") ? ui(url.slice(7)) : null);
    while (todo.length) {
      const url = todo.pop()!;
      if (seen.has(url)) continue;
      const file = fileOf(url);
      seen.set(url, file ?? "");
      if (!file || !existsSync(file)) continue;
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(/(?:\bfrom\s*|^import\s*)["']([^"']+\.js)["']/gm)) {
        const spec = m[1]!;
        todo.push(spec.startsWith("/") ? spec : posix.join(posix.dirname(url), spec));
      }
    }
    return seen;
  }
  it("only Hub modules, shared strings and /assets/ for the panel", () => {
    const urls = [...closure().keys()];
    for (const u of urls) {
      if (u.startsWith("/assets/")) expect([u, isServedAsset(u.slice(8))]).toEqual([u, true]);
      else expect([u, HUB_UI_MODULES.includes(u.replace(/^\/ui\/js\//, ""))]).toEqual([u, true]);
    }
    expect(urls).toEqual(expect.arrayContaining(["/ui/js/hub-preview.js", "/assets/preview-panel.js", "/assets/preview-panel-actions.js", "/assets/page-share-strings.js"]));
    expect(urls.filter((u) => /workspace-panel|page-share-dialog/.test(u))).toEqual([]);
  });
});

let client: any, router: any, i18n: any, hubPanel: any, pp: any;
const mounted: AppPage[] = [];
const g = globalThis as any;
const until = async (fn: () => unknown, n = 200) => { for (let i = 0; i < n && !fn(); i++) await settle(5); expect(fn(), "waited for").toBeTruthy(); };
beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  router = await import("/assets/app-nav.js");
  i18n = await import("/assets/app-i18n.js");
  client = await import("/ui/js/hub-client.js");
  hubPanel = await import("/ui/js/panel-hub.js");
  pp = await import("/assets/preview-panel.js");
  pg.restore();
});
afterEach(async () => {
  g.confirm = undefined;
  for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
  client.setHubClient(null); pp.closePanel(); i18n.setLang("en", { store: false });
});

describe("a Hub room's HTML page in the side panel", () => {
  const R1 = "11111111-2222-4333-8444-555555555555";
  const SIGNED = { signedIn: true, displayName: "Alex", login: "alex", admin: false, csrf: "c".repeat(64), hub: { name: "Team Hub" } };
  const PAGE = "<!doctype html><title>Q3 report</title><h1>Q3</h1>";
  const room = { id: R1, exposureId: "e1", grantId: "g1", state: "active", exposureName: "Sales numbers", ownerName: "Olivia", exposureState: "published",
    grantExpiresAt: 2_000_000_000_000, lastAt: 1, waiting: false, features: [] };
  const R2 = "22222222-3333-4444-8555-666666666666";
  const room2 = { ...room, id: R2, exposureId: "e2", grantId: "g2", exposureName: "Design guide" };
  function hubApi() {
    const fetchImpl = async (path: string, init: any = {}) => {
      const key = `${init.method || "GET"} ${path.split("?")[0]}`;
      const routes: Record<string, [number, unknown]> = {
        "GET /hub/v1/session": [200, SIGNED],
        "GET /hub/v1/exposures": [200, { mine: [], askable: [] }],
        "GET /hub/v1/rooms": [200, { rooms: [room, room2] }],
        [`GET /hub/v1/rooms/${R2}/messages`]: [200, { room: room2, entries: [] }],
        [`GET /hub/v1/rooms/${R1}/messages`]: [200, { room, entries: [{ messageId: "m1", sequence: 1, askedAt: 1, receipt: { stage: "answered", at: 2 },
          question: "The Q3 page?", answer: `Here it is.\n\n\`\`\`html\n${PAGE}\n\`\`\`` }] }],
      };
      const [status, json] = routes[key] ?? [404, { code: "not-found" }];
      return { ok: status < 300, status, json: async () => json, headers: { get: () => null } };
    };
    client.setHubClient(client.createHubWebClient({ fetchImpl }));
    hubPanel.resetHubSession();
  }
  async function openRoom(dataset: Record<string, string> = { "data-preview-reason-code": "notOffered", "data-preview-reason": "" }, storage: Record<string, string> = {}) {
    hubApi();
    const pg = page({ url: `http://127.0.0.1:19280/ui/hub?room=${R1}`, storage: { agend_tour_done: "1", ...storage } });
    pg.document.body.setAttribute("data-hub", "hub"); pg.document.body.setAttribute("data-hub-name", "Team Hub");
    for (const [k, v] of Object.entries(dataset)) pg.document.body.setAttribute(k, v);
    mounted.push(pg);
    // A desktop (≥ 1100 px): the room shows its info rail.
    g.matchMedia = (q: string) => ({ matches: /min-width/.test(q), addEventListener() {}, removeEventListener() {} });
    router.startRouter(pg.window);
    await pg.mount(h(hubPanel.HubPanel, { route: { panel: "hub", tab: "ask" }, navKey: "hub:ask|1|en" }));
    await until(() => pg.root.querySelector(".msg.agent .pv-open"));
    return pg;
  }
  const $ = (pg: AppPage, sel: string) => pg.root.querySelector(sel) as any;
  /** A card's button: chat-thread sets its onclick (the mini DOM's click() runs listeners only). */
  const press = async (el: any) => { if (typeof el.onclick === "function") el.onclick(); else el.click(); await settle(10); };

  it("binds a completed direct answer to its server message ID for sharing", async () => {
    const { toThreadMessages } = await import("/ui/js/hub-room-thread.js");
    const { roomPreviewSharing } = await import("/ui/js/hub-preview.js");
    const answerId = `${R1}:answer`;
    const thread: Array<{ roomMessage?: string; shareablePreview?: boolean }> = toThreadMessages([
      { id: R1, author: { kind: "person", id: "member", name: "Asker" }, text: "Please make a page", at: 1 },
      { id: answerId, author: { kind: "agent", id: "agent", name: "Atlas" }, text: "<p>Page</p>", replyTo: R1, at: 2 },
      { id: R2, author: { kind: "agent", id: "agent", name: "Atlas" }, text: "<p>Room post</p>", at: 3 },
    ], { meId: "member", ids: new Map(), direct: true });
    const client = { previewShareScope: () => "test-scope" };
    const open = { key: "page", n: 0 };
    const resolve = roomPreviewSharing(client, R1, "direct", true)!;
    expect(resolve(open, thread.find(message => message.roomMessage === answerId))?.input).toEqual({
      kind: "direct", room: R1, answer: answerId, page: { kind: "fence", index: 0 },
    });
    expect(resolve(open, thread.find(message => message.roomMessage === R2))).toBeNull();
  });

  it.each(["en", "zh-TW"])("explains Hub share refusals in the open dialog (%s)", async lang => {
    const pg = page();
    mounted.push(pg);
    i18n.setLang(lang, { store: false });
    const { HubShareButton } = await import("/ui/js/hub-preview-sharing.js");
    let code = "invalid";
    const api = {
      previewShares: async () => ({ ok: true, canShare: true, shares: [] }),
      createPreviewShare: async () => ({ ok: false, code }),
    };
    await pg.mount(h(HubShareButton, { preview: { client: api, scope: "test", input: {}, key: "file" }, Icon: () => null }));
    await until(() => $(pg, "button.btn-sm"));
    await press($(pg, "button.btn-sm"));
    for (const [refusal, en, zh] of [
      ["invalid", "recognize this page", "辨識這個頁面"],
      ["not-found", "original reply", "原本的回覆"],
      ["denied", "permission", "權限"],
      ["unauthenticated", "Sign in", "重新登入"],
      ["duration", "shorter", "較短"],
      ["empty", "empty", "空的"],
      ["unavailable", "later", "稍後"],
      ["unreachable", "connection", "網路連線"],
      ["too_many", "20 live links", "20 個"],
      ["full", "reached its limit", "已達上限"],
      ["too_large", "8 MB", "8 MB"],
      ["unexpected-code", "couldn't be shared", "無法分享這個頁面"],
    ] as const) {
      code = refusal;
      await press($(pg, ".dlg-actions .btn-primary"));
      expect($(pg, '[role="alert"]').textContent, refusal).toContain(lang === "en" ? en : zh);
      // At the sharer's own limit the dialog leads to the links they can stop; no other refusal does.
      expect($(pg, ".dlg a.link")?.getAttribute("href"), refusal).toBe(refusal === "too_many" ? "/ui/hub?view=links" : undefined);
    }
  });

  it("Open in panel: the room's panel where the rail was, without Share; Reply about this page fills the composer once; info brings the rail back", async () => {
    const pg = await openRoom();
    expect($(pg, ".hub-chat > .u-rail")).toBeTruthy();
    await press($(pg, ".msg.agent .pv-open"));
    await until(() => $(pg, ".hub-chat > .pv-panel"));
    expect([$(pg, ".hub-chat > .u-rail"), $(pg, ".hub-chat").classList.contains("with-rail")]).toEqual([null, false]);
    expect(pp.panelStore.get().open.instance).toBe(`hub-room:${R1}`);
    expect(pg.root.querySelectorAll(".pv-fb-share, .pv-fb-shared")).toHaveLength(0);
    // Previews are not offered by this Hub's shell: said in the Hub's words, nothing runs.
    expect($(pg, ".pv-panel").textContent).toContain("Previews are not offered on this Hub.");
    expect(pg.root.querySelectorAll("iframe")).toHaveLength(0);
    $(pg, ".pv-fb-reply").click(); await settle(10);
    $(pg, ".pv-fb-reply").click(); await settle(10);
    expect($(pg, "#msgIn").value).toBe(i18n.t("chat.pvFbAboutNamed", "Q3 report"));
    const info = pg.root.querySelector('.hub-chat-head button[aria-pressed]') as any;
    expect(info.getAttribute("aria-pressed")).toBe("false");
    info.click();
    await until(() => $(pg, ".hub-chat > .u-rail"));
    expect([$(pg, ".pv-panel"), pp.shownKey(), info.getAttribute("aria-pressed")]).toEqual([null, null, "true"]);
  });

  it("another room (#3278 review): the page closes, and the composer the panel writes to is the new room's", async () => {
    const actions = await import("/assets/preview-panel-actions.js");
    const pg = await openRoom();
    await press($(pg, ".msg.agent .pv-open"));
    await until(() => $(pg, ".pv-panel"));
    const first = actions.panelFeedback();
    router.navigate(`/ui/hub?room=${R2}`);
    await until(() => $(pg, ".hub-chat-title strong")?.textContent === "Design guide");
    expect([pp.shownKey(), $(pg, ".pv-panel")]).toEqual([null, null]);
    const now = actions.panelFeedback();
    expect([!!now, now === first]).toEqual([true, false]);
    // The new room's composer takes the line (its own deps, bound after the first room let go).
    expect(actions.replyAboutPage({ key: "k", instance: `hub-room:${R2}`, msgKey: "hub-9", code: PAGE })).toBe(true);
    await settle(10);
    expect($(pg, "#msgIn").value).toBe(i18n.t("chat.pvFbAboutNamed", "Q3 report"));
  });

  it("a room that leaves clears only its own deps; the previews are set up once per page (#3278 review)", async () => {
    const hp = await import("/ui/js/hub-preview.js"), actions = await import("/assets/preview-panel-actions.js");
    const deps = (n: string) => ({ findMsg: () => null, addLine: () => {}, focus: () => {}, n });
    const releaseA = hp.bindRoomFeedback(deps("a")), b = actions.panelFeedback();
    const releaseB = hp.bindRoomFeedback(deps("b")), mineB = actions.panelFeedback();
    expect(mineB).not.toBe(b);
    releaseA();                                  // the earlier room's cleanup after the newer room's bind
    expect(actions.panelFeedback()).toBe(mineB);
    releaseB();
    expect(actions.panelFeedback()).toBe(null);
    const P = g.AgendPreview, init = P.init; let calls = 0;
    P.init = (...a: unknown[]) => { calls++; return init.apply(P, a); };
    const pg = page({ url: "http://127.0.0.1:19280/ui/hub" });
    try {
      hp.bootHubPreview(pg.document); hp.bootHubPreview(pg.document);
      expect(calls).toBe(1);
      const other = page({ url: "http://127.0.0.1:19280/ui/hub" });
      try { hp.bootHubPreview(other.document); } finally { other.restore(); }
      expect(calls).toBe(2);
    } finally { P.init = init; pg.restore(); }
  });

  it("M-4059: the page's previews recheck the Hub's shell, and a wrong boot id is said in the Hub's words", async () => {
    const hp = await import("/ui/js/hub-preview.js");
    const P = g.AgendPreview, init = P.init; let opts: any = null;
    P.init = (d: unknown, o: unknown) => { opts = o; return init.call(P, d, o); };
    const pg = page({ url: "http://127.0.0.1:19280/ui/hub" });
    const fetch0 = g.fetch, parser0 = g.DOMParser, asked: string[] = [];
    try {
      hp.bootHubPreview(pg.document);
      expect(typeof opts?.recheck).toBe("function");
      const signals: unknown[] = [];
      g.fetch = async (url: string, init: any) => { asked.push(url); signals.push(init.signal); return { ok: true, text: async () => "<html><body data-preview-boot=\"x\"></body></html>" }; };
      g.DOMParser = class { parseFromString() { return { body: { dataset: { hub: "hub", dashboardOrigin: "https://h:8443", previewOrigin: "https://h:19445", previewBoot: "b".repeat(32) } } }; } };
      const signal = new AbortController().signal;
      expect(await opts.recheck({ signal })).toEqual({ dashboardOrigin: "https://h:8443", previewOrigin: "https://h:19445", previewBoot: "b".repeat(32) });
      expect([asked, signals[0] === signal]).toEqual([["/ui/hub"], true]);
      expect(opts.text("pvWrongBoot")).toMatch(/^Preview unavailable: something other than this Hub answered on its preview port\. Reload the page/);
      i18n.setLang("zh-TW", { store: false });
      expect(opts.text("pvWrongBoot")).toBe("無法預覽：Hub 的預覽連接埠上回應的不是這個 Hub。請重新整理頁面再試；如果一直發生，請 Hub 管理員檢查預覽連接埠。");
    } finally { P.init = init; g.fetch = fetch0; g.DOMParser = parser0; pg.restore(); }
  });

  it("leaving the room closes its page and lets go of the composer", async () => {
    const pg = await openRoom();
    await press($(pg, ".msg.agent .pv-open"));
    await until(() => $(pg, ".pv-panel"));
    await pg.unmount();
    expect(pp.shownKey()).toBe(null);
    const actions = await import("/assets/preview-panel-actions.js");
    expect(actions.replyAboutPage({ key: "k", instance: "x", msgKey: "hub-2", code: PAGE })).toBe(false);
  });

  it("this browser's opt-in asks in the Hub's words and is kept in this origin's storage; Cancel keeps it off", async () => {
    const pg = await openRoom({ "data-preview-origin": "https://127.0.0.1:19281", "data-preview-boot": "a".repeat(32), "data-dashboard-origin": "http://127.0.0.1:19280" });
    const P = g.AgendPreview;
    expect([P.availability().ok, P.availability().why]).toEqual([false, "optin"]);
    expect(P.availability().reason).toBe("Previews are off in this browser. Allow them from the card's menu.");
    // The harness answers the app's confirm dialog with globalThis.confirm (tests/helpers/app-harness.ts).
    const asked: string[] = []; let yes = false;
    g.confirm = (m: string) => { asked.push(m); return yes; };
    await press($(pg, ".msg.agent .pv-opt")); await settle(10);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain("This applies to this Hub in this browser only.");
    expect(asked[0]).not.toContain("every device");
    expect([P.optedIn(), g.localStorage.getItem("agend_html_preview")]).toEqual([false, null]);
    yes = true;
    await press($(pg, ".msg.agent .pv-opt")); await settle(10);
    expect([P.optedIn(), g.localStorage.getItem("agend_html_preview"), P.availability().ok]).toEqual([true, "on", true]);
    // The banner's "I understand" lasts for this tab (the Hub has no fleet session handle), not just this page.
    P.ackBanner();
    expect(g.sessionStorage.getItem("agend_html_preview_banner_ack")).toBe("1");
  });

  it("zh-TW: not offered, in the Hub's words", async () => {
    i18n.setLang("zh-TW", { store: false });
    const pg = await openRoom();
    await press($(pg, ".msg.agent .pv-open"));
    await until(() => $(pg, ".pv-panel"));
    expect($(pg, ".pv-panel").textContent).toContain("這個 Hub 不提供預覽。");
  });
});
