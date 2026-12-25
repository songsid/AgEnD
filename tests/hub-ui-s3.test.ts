/**
 * AgEnD Hub P1, slice 3 (docs/design/hub-ui-client.md), the page — in a mini DOM:
 * - the stub client's projections: connect checks (UX only), pending with both confirmations, paired with separate
 *   member/web origins, key changed (both fingerprints, labelled), held (a code), at least 128 comparison bits, exposures
 *   against a revision (a stale tab conflicts), withdraw/disconnect saying whether the Hub confirmed;
 * - the shell: no mark — nothing new drawn or loaded; a member page — "My Fleet ↔ Hub" only once paired, opening the
 *   approved web origin in a new tab (no opener); a Hub workspace — "AgEnD Hub · <name>", Ask / My exposures /
 *   Administration and no fleet list;
 * - Settings → Connect to a Hub through each state; the Hub's placeholder pages; en and zh-TW.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let client: any, shell: any, store: any, router: any, i18n: any, card: any, hubPanel: any;
const mounted: AppPage[] = [];
const g = globalThis as any;
const until = async (fn: () => unknown, n = 200) => { for (let i = 0; i < n && !fn(); i++) await settle(5); };
beforeAll(async () => {
  const pg = page({ url: "http://127.0.0.1:19280/ui", storage: { agend_tour_done: "1" } });
  g.fetch = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" });
  store = await import("/assets/app-store.js");
  router = await import("/assets/app-nav.js");
  shell = await import("/assets/app-shell.js");
  i18n = await import("/assets/app-i18n.js");
  client = await import("/ui/js/hub-client.js");
  card = await import("/ui/js/settings-hub.js");
  hubPanel = await import("/ui/js/panel-hub.js");
  pg.restore();
});
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } client.setHubClient(null); i18n.setLang("en", { store: false }); });

function stub() {
  const c = client.createStubClient({ now: () => 1_000_000, agents: () => [{ name: "builder", display_name: "Builder" }, { name: "notes" }] });
  client.setHubClient(c);
  return c;
}
async function pageWith(mark: string | null, path = "/ui", name?: string) {
  const pg = page({ url: `http://127.0.0.1:19280${path}`, storage: { agend_tour_done: "1" } });
  if (mark) pg.document.body.setAttribute("data-hub", mark);
  if (name) pg.document.body.setAttribute("data-hub-name", name);
  mounted.push(pg);
  return pg;
}

describe("the stub client (projections, not wire records)", () => {
  it("connect: UX checks only — an https:// address, a code of the shape people type (no fixed length); then pending, both confirmations needed", async () => {
    const c = stub();
    expect(await c.connect({ address: "http://hub.example.test", code: "ABCD-EFGH" })).toEqual({ ok: false, error: "address" });
    expect(await c.connect({ address: "https://hub.example.test", code: "ab" })).toEqual({ ok: false, error: "code" });
    const r = await c.connect({ address: "https://hub.example.test/", code: "ABCD-EFGH-IJKL" });
    expect(r.ok).toBe(true);
    expect(r.pairing).toMatchObject({ state: "pending", memberOrigin: "https://hub.example.test", ownerConfirmed: false, adminApproved: false, fingerprint: { kind: "pairing" } });
    expect(r.pairing.fingerprint.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(await c.connect({ address: "https://hub.example.test", code: "ABCD-EFGH" })).toEqual({ ok: false, error: "busy" });
  });
  it("at least 128 comparison bits: 8 groups of 4 hex; the full digest stays available", () => {
    const groups = client.compareGroups("0123456789ABCDEF0123456789abcdef0123456789abcdef0123456789abcdef");
    expect(groups).toBe("0123 4567 89ab cdef 0123 4567 89ab cdef");
    expect(groups.replace(/ /g, "").length * 4).toBeGreaterThanOrEqual(128);
  });
  it("paired: member and web origins separate; only a paired, https web origin is ever opened — never after a key change", async () => {
    const c = stub();
    await c.connect({ address: "https://hub-transport.example.test", code: "ABCD-EFGH" });
    expect(client.safeWebOrigin(await c.pairing())).toBeNull();
    c.control.approve({ name: "Team Hub", webOrigin: "https://hub.example.test" });
    const p = await c.pairing();
    expect([p.hub.memberOrigin, p.hub.webOrigin, p.hub.fingerprint.kind, client.safeWebOrigin(p)])
      .toEqual(["https://hub-transport.example.test", "https://hub.example.test", "hub-key", "https://hub.example.test"]);
    expect(client.safeWebOrigin({ state: "paired", hub: { webOrigin: "http://hub.example.test" } })).toBeNull();
    expect(client.safeWebOrigin({ state: "paired", hub: { webOrigin: "https://user:pw@hub.example.test" } })).toBeNull();
    c.control.keyChanged();
    const k = await c.pairing();
    expect([k.state, k.offered.kind, k.offered.digest === k.hub.fingerprint.digest, client.safeWebOrigin(k)]).toEqual(["key_changed", "hub-key", false, null]);
  });
  it("exposures: this fleet's own agents by their stable name; publishing against the shown revision (stale: conflict); not enforceable: refused; withdrawing says whether the Hub confirmed", async () => {
    const c = stub();
    const [b] = await c.exposures();
    expect(b).toMatchObject({ agent: "builder", display: "Builder", state: "withdrawn", revision: 0, enforceable: false, reason: "restricted_execution_pending" });
    expect(await c.setExposed("builder", true, 0)).toEqual({ ok: false, error: "not_paired" });
    await c.connect({ address: "https://hub.example.test", code: "ABCD-EFGH" }); c.control.approve({});
    expect(await c.setExposed("builder", true, 0)).toEqual({ ok: false, error: "not_enforceable" });
    c.control.enforceable(["builder"]);
    expect((await c.setExposed("builder", true, 0)).ok).toBe(true);
    expect(await c.setExposed("builder", false, 0)).toEqual({ ok: false, error: "conflict" });     // a tab that showed revision 0
    expect(await c.setExposed("builder", false, 1)).toEqual({ ok: true, remote: "confirmed" });
    c.control.link("offline");
    await c.setExposed("builder", true, 2);
    expect(await c.setExposed("builder", false, 3)).toEqual({ ok: true, remote: "pending" });
    expect(await c.disconnect()).toEqual({ ok: true, remote: "pending" });
  });
});

describe("the shell", () => {
  async function app(mark: string | null, path = "/ui", name?: string) {
    const pg = await pageWith(mark, path, name);
    router.startRouter(pg.window);
    store.applyStatus({ instances: [{ name: "builder", status: "running", backend: "claude-code", tags: [] }] });
    const panels = new Map([["chat", { Component: () => h("div", { class: "stub-chat" }, "chat") }], ["hub", { Component: () => h("div", { class: "stub-hub" }, "hub") }]]);
    await pg.mount(h(shell.Shell, { panels, onNewInstance() {} }));
    await settle(10);
    return pg;
  }
  it("no mark: nothing new is drawn or loaded (no switcher, no Hub stylesheet)", async () => {
    stub();
    const pg = await app(null);
    await settle(20);
    expect([pg.root.querySelector(".hub-switch"), pg.document.querySelector('link[data-hub-css="1"]'), pg.root.querySelector(".hub-brand")]).toEqual([null, null, null]);
  });
  it("a member page: the switcher appears only once paired, and opens the Hub's own web origin in a new tab", async () => {
    const c = stub();
    const pg = await app("member");
    await settle(20);
    expect(pg.root.querySelector(".hub-switch")).toBeNull();
    await c.connect({ address: "https://hub-transport.example.test", code: "ABCD-EFGH" }); c.control.approve({ name: "Team Hub", webOrigin: "https://hub.example.test" });
    await until(() => pg.root.querySelector(".hub-switch"));
    const link = pg.root.querySelector(".hub-switch a") as any;
    expect([pg.root.querySelector(".hub-switch .is-current")!.textContent, link.textContent, link.getAttribute("href"), link.getAttribute("target"), link.getAttribute("rel")])
      .toEqual(["My Fleet", "Team Hub", "https://hub.example.test", "_blank", "noopener noreferrer"]);
    c.control.keyChanged();
    await until(() => !pg.root.querySelector(".hub-switch"));
    expect(pg.root.querySelector(".hub-switch")).toBeNull();
  });
  it("a Hub workspace: the one-line brand (its name the tooltip); signed out, no conversation list and no fleet list; zh-TW", async () => {
    const fetched: string[] = [];
    const realFetch = g.fetch;
    g.fetch = async (url: string) => { fetched.push(String(url)); return { ok: true, status: 200, json: async () => ({ signedIn: false }), text: async () => "", headers: { get: () => null } }; };
    try {
    client.setHubClient(client.createHubWebClient());
    hubPanel.resetHubSession();
    const pg = await app("hub", "/ui/hub/exposures", "Team Hub");
    // cid-hub-shell-parity, M-3190 (Argon): the dashboard's brand row — AgEnD Hub, the Hub's name once, on a small line under it.
    expect([pg.root.querySelector(".side-head .brand")!.textContent, pg.root.querySelector(".side-head .brand")!.getAttribute("title"), pg.root.querySelector(".hub-brand"),
      [...pg.root.querySelectorAll(".side-head .side-brand-name")].map((x: any) => x.textContent)]).toEqual(["AgEnD Hub", null, null, ["Team Hub"]]);
    // #3226 B: the sidebar is the Hub module's conversation list — nothing of it while signed out (the page is the sign-in).
    await settle(10);
    expect([pg.root.querySelector(".side-nav .hub-nav"), pg.root.querySelectorAll(".side-nav a.side-row").length]).toEqual([null, 0]);
    expect(pg.root.querySelector("#instanceList")).toBeNull();
    // S3b: none of the fleet's bottom tabs or rails; the session row is the Hub's own (never /auth/session).
    expect([pg.root.querySelector("nav.tabs"), pg.root.querySelector(".u-rail-body")]).toEqual([null, null]);
    // Signed out, the foot is this device's Settings only (the Hub's own; never /auth/session).
    await until(() => pg.root.querySelector(".side-foot .hub-prefs"));
    expect([!!pg.root.querySelector(".side-foot .hub-prefs summary.side-row"), pg.root.querySelector(".side-foot .hub-session-row")]).toEqual([true, null]);
    expect(fetched.filter((u) => !u.startsWith("/hub/v1/") && !u.startsWith("/assets/"))).toEqual([]);
    } finally { g.fetch = realFetch; }
  });
  it("signed in: the dashboard's rows, the chats under their section (waiting marked), and the session's menu (no Administration for a non-admin); zh-TW", async () => {
    const realFetch = g.fetch;
    const rooms = [{ id: "11111111-2222-4333-8444-555555555555", exposureId: "e1", grantId: "g1", state: "active", exposureName: "Sales numbers", ownerName: "Olivia", lastAt: 1, waiting: true, features: [] }];
    g.fetch = async (url: string) => {
      const u = String(url);
      const body = u.startsWith("/hub/v1/session") ? { signedIn: true, displayName: "Alex", login: "alex", admin: false, csrf: "c".repeat(64) } : u.startsWith("/hub/v1/rooms") ? { rooms } : {};
      return { ok: true, status: 200, json: async () => body, text: async () => "", headers: { get: () => null } };
    };
    try {
      client.setHubClient(client.createHubWebClient());
      hubPanel.resetHubSession();
      const pg = await app("hub", "/ui/hub", "Team Hub");
      // M-3092: the Fleet roster's row (today's chat: waiting marked by the Fleet's working dot and its accessible description).
      await until(() => pg.root.querySelector(".hub-side-rooms .v-inst"));
      const row = pg.root.querySelector(".hub-side-rooms .v-inst")!;
      expect([row.getAttribute("href"), row.querySelector(".inst-name")!.textContent, row.querySelector(".inst-alt")!.textContent, !!row.querySelector(".inst-status.busy")])
        .toEqual(["/ui/hub?room=11111111-2222-4333-8444-555555555555", "Sales numbers", "Waiting for an answer", true]);
      expect([...pg.root.querySelectorAll(".side-nav .side-row .grow")].map((x: any) => x.textContent)).toEqual(["Chats", "My agents", "Search"]);
      expect([pg.root.querySelector(".side-nav .side-new"), pg.root.querySelector("#sidebar .hub-side-rooms .side-new")!.textContent]).toEqual([null, "New chat"]);   // M-3190: it heads the list
      await until(() => pg.root.querySelector(".side-foot .hub-session-row button"));
      (pg.root.querySelector(".side-foot .hub-session-row button") as any).click(); await settle(5);
      expect([...pg.root.querySelectorAll(".side-foot [role=menuitem]")].map((b: any) => b.textContent.trim())).toEqual(["Alex (alex)", "Sign out"]);   // Argon #10: the nav's rows aren't repeated in the menu
      i18n.setLang("zh-TW", { store: false }); await settle(5);
      expect(pg.root.querySelector("#sidebar .hub-side-rooms .side-new")!.textContent).toBe("新聊天");
    } finally { g.fetch = realFetch; }
  });
});

describe("Settings → Connect to a Hub", () => {
  it.each(["en", "zh-TW"])("shows actionable fixed provider guidance in %s and keeps every unavailable Share disabled", async lang => {
    i18n.setLang(lang, { store: false });
    const c = stub(); await c.connect({ address: "https://hub.example.test", code: "ABCD-EFGH" }); c.control.approve({});
    const reasons = ["engine-unavailable", "engine-unsupported", "image-unconfigured", "image-mismatch", "credential-unconfigured", "unavailable", "provider-unavailable", "PRIVATE-KEY <script>", "__proto__"];
    c.exposures = async () => reasons.map((reason, n) => ({ agent: `agent-${n}`, display: `Agent ${n}`, exposureId: null, revision: 0, state: "withdrawn", policy: null, enforceable: false, reason }));
    const pg = await mountCard(); await until(() => pg.root.querySelectorAll(".hub-exposure").length === reasons.length);
    expect(pg.root.querySelectorAll(".hub-provider-guidance").length).toBe(7);
    const text = pg.root.textContent!;
    for (const term of ["Docker", "Linux/amd64", "imageId", "SHA-256", "credentialRef", "API"]) expect(text).toContain(term);
    expect(text).toContain(lang === "en" ? "Start the local Docker engine" : "請啟動本機 Docker 引擎");
    expect(text).toContain(lang === "en" ? "Images are never pulled automatically" : "系統不會自動下載映像檔");
    expect(text).not.toContain("PRIVATE-KEY"); expect(text).not.toContain("hub.provider_");
    expect(pg.root.querySelectorAll("script").length).toBe(0);
    const boxes = [...pg.root.querySelectorAll(".hub-exposure-main input")] as any[];
    expect(boxes).toHaveLength(reasons.length); expect(boxes.every(box => box.disabled)).toBe(true);
  });
  async function mountCard() {
    const pg = await pageWith("member", "/settings/access");
    await pg.mount(h(card.HubConnectCard, {}));
    await settle(10);
    return pg;
  }
  const input = (pg: AppPage, id: string, value: string) => { const el = pg.root.querySelector(`#${id}`) as any; el.value = value; fire(el, "input"); };
  it("unpaired: the form, Connect only with an https:// address and a code; the preview note says nothing leaves the page", async () => {
    stub();
    const pg = await mountCard();
    expect(pg.root.querySelector(".hub-preview")!.textContent).toContain("nothing here leaves this page");
    const go = () => pg.root.querySelector(".hub-connect button[type=submit]") as any;
    expect(go().disabled).toBe(true);
    input(pg, "hubAddress", "https://hub.example.test"); input(pg, "hubCode", "1a2b-3c4d-5e6f"); await settle(5);
    expect(go().disabled).toBe(false);
  });
  it("pending: the pairing fingerprint (8 groups, full on request) and both steps; each step marked as it is done", async () => {
    const c = stub();
    const pg = await mountCard();
    input(pg, "hubAddress", "https://hub.example.test"); input(pg, "hubCode", "1a2b-3c4d-5e6f"); await settle(5);
    fire(pg.root.querySelector("form.hub-connect")!, "submit"); await until(() => pg.root.querySelector(".hub-pending"));
    expect(pg.root.querySelector(".hub-fp-label")!.textContent).toBe("Pairing fingerprint");
    expect(pg.root.querySelector(".hub-fp-groups")!.textContent!.split(" ").length).toBe(8);
    (pg.root.querySelector(".hub-fp button") as any).click(); await settle(5);
    expect(pg.root.querySelector(".hub-fp-full")!.textContent).toMatch(/^[0-9a-f]{64}$/);
    expect([...pg.root.querySelectorAll(".hub-steps li")].map((li: any) => li.className)).toEqual(["", ""]);
    c.control.ownerConfirmed(); await settle(5);
    expect([...pg.root.querySelectorAll(".hub-steps li")].map((li: any) => li.className)).toEqual(["is-done", ""]);
  });
  it("paired: the Hub key's fingerprint, Open the Hub (its web origin), the shared agents — each private, unsharable while the stub says so", async () => {
    const c = stub();
    await c.connect({ address: "https://hub-transport.example.test", code: "ABCD-EFGH" }); c.control.approve({ name: "Team Hub", webOrigin: "https://hub.example.test" });
    const pg = await mountCard();
    await until(() => pg.root.querySelector(".hub-exposure"));
    expect(pg.root.querySelector(".hub-paired h4")!.textContent).toContain("Connected to Team Hub");
    expect(pg.root.querySelector(".hub-fp-label")!.textContent).toBe("Hub key fingerprint");
    expect((pg.root.querySelector(".hub-paired a.btn") as any).getAttribute("href")).toBe("https://hub.example.test");
    const boxes = [...pg.root.querySelectorAll(".hub-exposure-main input")] as any[];
    expect(boxes.map((b) => [b.checked, b.disabled])).toEqual([[false, true], [false, true]]);
    expect(pg.root.querySelector(".hub-exposure-why")!.textContent).toBe("This agent can't be shared right now. Reload the page and try again.");
  });
  it("key changed: both keys, labelled; no Open the Hub; on hold: why, in words", async () => {
    const c = stub();
    await c.connect({ address: "https://hub.example.test", code: "ABCD-EFGH" }); c.control.approve({});
    const pg = await mountCard();
    c.control.keyChanged(); await until(() => pg.root.querySelector(".hub-key-changed"));
    expect([...pg.root.querySelectorAll(".hub-fp-label")].map((l: any) => l.textContent)).toEqual(["Approved key", "Key the Hub presents now"]);
    expect(pg.root.querySelector(".hub-key-changed a")).toBeNull();
    c.control.hold("unsaved"); await until(() => pg.root.querySelector(".hub-held"));
    expect(pg.root.querySelector(".hub-held p")!.textContent).toBe("This Fleet couldn't save its Hub settings. Nothing connects until they can be saved.");
  });
  it("zh-TW", async () => {
    stub();
    i18n.setLang("zh-TW", { store: false });
    const pg = await mountCard();
    expect(pg.root.querySelector(".s-hub-connect h3")!.textContent).toBe("連接 Hub");
  });
});

describe("the Hub workspace's pages (S3b: the real client over /hub/v1/*)", () => {
  /** A fake Hub API: what the page asked for, and a router of answers. */
  function hubApi(routes: Record<string, (body: any, init: any) => [number, unknown]>) {
    const calls: { method: string; path: string; body: any; csrf: string | null }[] = [];
    const fetchImpl = async (path: string, init: any = {}) => {
      const method = init.method || "GET", body = init.body ? JSON.parse(init.body) : undefined;
      calls.push({ method, path, body, csrf: init.headers?.["X-AgEnD-Hub-CSRF"] ?? null });
      const key = `${method} ${path.split("?")[0]}`;
      const [status, json] = routes[key] ? routes[key]!(body, init) : [404, { code: "not-found" }];
      return { ok: status >= 200 && status < 300, status, json: async () => json, headers: { get: (h: string) => (h === "Retry-After" && status === 429 ? "10" : null) } };
    };
    const c = client.createHubWebClient({ fetchImpl });
    client.setHubClient(c);
    hubPanel.resetHubSession();
    return { c, calls };
  }
  const SIGNED = { signedIn: true, displayName: "Alex", login: "alex", admin: false, csrf: "c".repeat(64), hub: { name: "Team Hub" } };
  async function mountTab(tab: string) {
    const pg = await pageWith("hub", tab === "ask" ? "/ui/hub" : `/ui/hub/${tab}`, "Team Hub");
    await pg.mount(h(hubPanel.HubPanel, { route: { panel: "hub", tab }, navKey: `hub:${tab}|1|en` }));
    await settle(10);
    return pg;
  }
  const input = (pg: AppPage, sel: string, value: string) => { const el = pg.root.querySelector(sel) as any; el.value = value; fire(el, "input"); };

  it("signed out: the sign-in form; a refusal is one generic line; signing in shows the page and keeps the CSRF token", async () => {
    let tries = 0;
    const { calls } = hubApi({
      "GET /hub/v1/session": () => [200, { signedIn: false, hub: { name: "Team Hub" } }],
      "POST /hub/v1/session": (b) => (++tries === 1 ? [403, { code: "denied" }] : [200, { ...SIGNED, login: b.login }]),
      "GET /hub/v1/exposures": () => [200, { mine: [], askable: [] }],
      "GET /hub/v1/rooms": () => [200, { rooms: [] }],
    });
    const pg = await mountTab("ask");
    await until(() => pg.root.querySelector(".hub-signin"));
    input(pg, "#hubLogin", "alex"); input(pg, "#hubPassword", "pw"); await settle(5);
    fire(pg.root.querySelector(".hub-signin form")!, "submit");
    await until(() => pg.root.querySelector(".hub-signin [role=alert]"));
    expect(pg.root.querySelector(".hub-signin [role=alert]")!.textContent).toBe("That account and password didn't work. If you're sure they're right, ask your Hub administrator.");
    expect((pg.root.querySelector("#hubPassword") as any).value).toBe("");
    input(pg, "#hubPassword", "pw"); await settle(5);
    fire(pg.root.querySelector(".hub-signin form")!, "submit");
    await until(() => pg.root.querySelector(".hub-home"));
    await until(() => pg.root.querySelector(".hub-home-pick .hub-launch-empty"));   // M-3190: nothing to open — the launcher
    expect(pg.root.querySelector(".hub-home-pick")!.textContent).toContain("No agent has been shared with you directly yet");
    expect(calls.filter((x) => x.method === "POST").map((x) => x.body)).toEqual([{ login: "alex", password: "pw" }, { login: "alex", password: "pw" }]);
  });

  // M-3563 (the user, 11-24): Chrome / Edge offered the email address from their saved personal info for 帳號. The fields
  // are a named login form; a login that works is handed to the browser's password manager as typed.
  it("M-3563: a named login form; refusal is generic and successful input is offered to the browser as typed", async () => {
    let tries = 0;
    hubApi({
      "GET /hub/v1/session": () => [200, { signedIn: false, hub: { name: "Team Hub" } }],
      "POST /hub/v1/session": (b) => (++tries === 1 ? [403, { code: "denied" }] : [200, { ...SIGNED, login: b.login }]),
      "GET /hub/v1/exposures": () => [200, { mine: [], askable: [] }],
      "GET /hub/v1/rooms": () => [200, { rooms: [] }],
    });
    const stored: any[] = [];
    const pg = await mountTab("ask");
    // After the mount: the page's own window (and navigator) is the global one now.
    const g = globalThis as any, hadPC = "PasswordCredential" in g, oldPC = g.PasswordCredential, nav = g.navigator, oldCred = nav?.credentials;
    g.PasswordCredential = class { id: string; password: string; name: string; constructor(o: any) { this.id = o.id; this.password = o.password; this.name = o.name; } };
    Object.defineProperty(nav, "credentials", { configurable: true, value: { store: async (c: any) => { stored.push({ id: c.id, password: c.password }); return c; } } });
    try {
      await until(() => pg.root.querySelector(".hub-signin"));
      const [login, pw] = ["#hubLogin", "#hubPassword"].map((sel) => pg.root.querySelector(sel) as any);
      expect([login.getAttribute("name"), login.getAttribute("autocomplete"), pw.getAttribute("name"), pw.getAttribute("autocomplete")])
        .toEqual(["username", "username", "password", "current-password"]);
      // The AD shell offers full-email sign-in; a refusal stays generic.
      pg.document.body.setAttribute("data-hub-login", "email-or-account");
      input(pg, "#hubLogin", "alex@example.com"); input(pg, "#hubPassword", "pw"); await settle(5);
      fire(pg.root.querySelector(".hub-signin form")!, "submit");
      await until(() => pg.root.querySelector(".hub-signin [role=alert]"));
      expect(pg.root.querySelector(".hub-signin [role=alert]")!.textContent).toBe("That account and password didn't work. If you're sure they're right, ask your Hub administrator.");
      expect(stored, "a refusal is never saved").toEqual([]);
      input(pg, "#hubLogin", " alex "); input(pg, "#hubPassword", "pw"); await settle(5);
      fire(pg.root.querySelector(".hub-signin form")!, "submit");
      await until(() => pg.root.querySelector(".hub-home"));
      expect(stored).toEqual([{ id: " alex ", password: "pw" }]);
    } finally {
      if (oldCred === undefined) delete nav.credentials; else Object.defineProperty(nav, "credentials", { configurable: true, value: oldCred });
      if (hadPC) g.PasswordCredential = oldPC; else delete g.PasswordCredential;
    }
  });
  it("M-3795 DOM: submits browser-filled fields and removes the successful form with the exact typed credential", async () => {
    const { calls } = hubApi({
      "GET /hub/v1/session": () => [200, { signedIn: false, hub: { name: "Team Hub" } }],
      "POST /hub/v1/session": () => [200, { ...SIGNED, login: "alex" }],
      "GET /hub/v1/exposures": () => [200, { mine: [], askable: [] }],
      "GET /hub/v1/rooms": () => [200, { rooms: [] }],
    });
    const pg = await mountTab("ask"); await until(() => pg.root.querySelector(".hub-signin form"));
    const form = pg.root.querySelector(".hub-signin form") as any;
    const login = form.querySelector("#hubLogin"), password = form.querySelector("#hubPassword");
    expect(form.tagName.toLowerCase()).toBe("form");
    expect([login.id, login.getAttribute("name"), login.getAttribute("autocomplete"), password.id, password.getAttribute("name"), password.getAttribute("autocomplete")])
      .toEqual(["hubLogin", "username", "username", "hubPassword", "password", "current-password"]);
    const oldPC = g.PasswordCredential, nav = g.navigator, oldCred = nav.credentials, stored: any[] = [];
    g.PasswordCredential = class { constructor(o: any) { Object.assign(this, o); } };
    Object.defineProperty(nav, "credentials", { configurable: true, value: { store: async (c: any) => { stored.push({ id: c.id, password: c.password, fieldLogin: login.value, fieldPassword: password.value, mounted: !!pg.root.querySelector(".hub-signin form") }); return c; } } });
    try {
      // Model a password manager filling native DOM values without framework input events.
      login.value = " alex@example.test "; password.value = "pw";
      fire(form, "submit"); await until(() => pg.root.querySelector(".hub-home"));
      expect(calls.filter(x => x.method === "POST").map(x => x.body)).toEqual([{ login: "alex@example.test", password: "pw" }]);
      expect(stored).toEqual([{ id: " alex@example.test ", password: "pw", fieldLogin: " alex@example.test ", fieldPassword: "pw", mounted: true }]);
      expect(pg.root.querySelector(".hub-signin form")).toBeNull();
      expect(pg.root.querySelector("#hubLogin")).toBeNull(); expect(pg.root.querySelector("#hubPassword")).toBeNull();
    } finally {
      if (oldPC === undefined) delete g.PasswordCredential; else g.PasswordCredential = oldPC;
      if (oldCred === undefined) delete nav.credentials; else Object.defineProperty(nav, "credentials", { configurable: true, value: oldCred });
    }
  });
  // #4386 review: a Hub may sign in by an account that holds an "@" (userPrincipalName, mail): no mark, no such advice.
  it("M-3563: a Hub whose account may hold an \"@\" (no mark): a refused 'user@domain' gets the plain line only", async () => {
    hubApi({
      "GET /hub/v1/session": () => [200, { signedIn: false, hub: { name: "Team Hub" } }],
      "POST /hub/v1/session": () => [403, { code: "denied" }],
    });
    const pg = await mountTab("ask");
    await until(() => pg.root.querySelector(".hub-signin"));
    expect(pg.document.body.getAttribute("data-hub-login")).toBeNull();
    input(pg, "#hubLogin", "alex@example.com"); input(pg, "#hubPassword", "pw"); await settle(5);
    fire(pg.root.querySelector(".hub-signin form")!, "submit");
    await until(() => pg.root.querySelector(".hub-signin [role=alert]"));
    expect(pg.root.querySelector(".hub-signin [role=alert]")!.textContent).toBe("That account and password didn't work. If you're sure they're right, ask your Hub administrator.");
    // The lead says what is true now: the Hub keeps nothing; the browser may offer to save.
    expect(pg.root.querySelector(".hub-signin-lead")!.textContent).toBe("Use your organization account. The Hub checks your password with the directory and never keeps it; your browser may offer to save it for you.");
  });
  it("M-3563: no Credential Management API (Firefox, Safari): signing in works as before, nothing thrown", async () => {
    expect(() => hubPanel.rememberLogin("alex", "pw")).not.toThrow();
  });

  it("Ask: New chat (the launcher, M-3190) lists what is granted, a row opens the room — the question is sent with a fresh idempotency key and the CSRF token; its stage shows; one read per poll", async () => {
    const e = { id: "e1", displayName: "Sales numbers", revision: 1 };
    const R1 = "11111111-2222-4333-8444-555555555555";
    let opened = false;
    const room = { id: R1, exposureId: "e1", grantId: "g1", state: "active", exposureName: "Sales numbers", ownerName: "Olivia", exposureState: "published", grantExpiresAt: 2_000_000_000_000, lastAt: 1, waiting: false, features: [] };
    const { calls } = hubApi({
      "GET /hub/v1/session": () => [200, SIGNED],
      "GET /hub/v1/exposures": () => [200, { mine: [], askable: [{ exposure: e, grant: { id: "g1", expiresAt: 2_000_000_000_000 }, ownerName: "Olivia" }] }],
      "GET /hub/v1/rooms": () => [200, { rooms: opened ? [room] : [] }],
      "POST /hub/v1/rooms": () => { opened = true; return [200, { room: { id: R1, exposureId: "e1", grantId: "g1", state: "active", exposureName: "Sales numbers" } }]; },
      [`POST /hub/v1/rooms/${R1}/messages`]: (b) => [200, { receipt: { messageId: "m1", contentDigest: "d", stage: "queued", sequence: 0, at: 1 }, echo: b }],
      [`GET /hub/v1/rooms/${R1}/messages`]: () => [200, { entries: [], room }],
    });
    const pg = await pageWith("hub", "/ui/hub", "Team Hub");
    router.startRouter(pg.window);
    await pg.mount(h(hubPanel.HubPanel, { route: { panel: "hub", tab: "ask" }, navKey: "hub:ask|1|en" }));
    await until(() => pg.root.querySelector(".hub-home .side-new"));
    (pg.root.querySelector(".hub-home .side-new") as any).click();
    await until(() => pg.root.querySelector(".hub-launch-row"));
    expect([pg.window.location.search, pg.root.querySelector(".hub-launch-row strong")!.textContent, pg.root.querySelector(".hub-launch-row small")!.textContent])
      .toEqual(["?view=new", "Sales numbers", "Owner: Olivia"]);
    fire(pg.root.querySelector(".hub-launch-row") as any, "click");
    await until(() => pg.root.querySelector(".hub-chat-main"));
    expect(pg.window.location.search).toBe(`?room=${R1}`);
    expect(pg.root.querySelector(".hub-chat-title strong")!.textContent).toBe("Sales numbers");
    // #3145: every asker shares the representative agent's one conversation — said before anyone types; and who asks.
    await until(() => pg.root.querySelector(".hub-room-empty"));
    expect(pg.root.querySelector(".hub-room-empty")!.textContent).toContain("shares its one conversation");
    expect(pg.root.querySelector(".hub-identity")!.textContent).toContain("The agent answers within what its owner allows");
    const box = pg.root.querySelector("#msgIn") as any; box.value = "Q3?"; fire(box, "input"); await settle(5);
    (pg.root.querySelector("#sendBtn") as any).click();
    await until(() => pg.root.querySelector(".msg.user .tick"));
    expect(pg.root.querySelector(".msg.user .body")!.textContent).toContain("Q3?");
    expect(pg.root.querySelector(".msg.user .tick")!.getAttribute("aria-label")).toBe("Sent");
    const ask = calls.find((x) => x.method === "POST" && x.path === `/hub/v1/rooms/${R1}/messages`)!;
    expect(ask.body.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(ask.body.text).toBe("Q3?");
    expect(ask.csrf).toBe("c".repeat(64));
    // A read is never faster than the pacing (one at mount; the next only after POLL_MS).
    expect(calls.filter((x) => x.path.startsWith(`/hub/v1/rooms/${R1}/messages`) && x.method === "GET")).toHaveLength(1);
    expect(hubPanel.POLL_MS).toBe(10_000);
  });

  it.each([["en", "Offline", "Online"], ["zh-TW", "離線", "在線"]])("old owner links show Fleet status on the pointer (%s)", async (language, offline, online) => {
    i18n.setLang(language, { store: false });
    const { calls } = hubApi({
      "GET /hub/v1/session": () => [200, SIGNED],
      "GET /hub/v1/me/fleets": () => [200, { fleets: [
        { id: "a", label: "Desk Fleet", connected: true, ownerManage: true },
        { id: "b", label: "Lab Fleet", connected: false, ownerManage: false },
      ] }],
    });
    const pg = await pageWith("hub", "/ui/hub/exposures?agent=old&grant=1", "Team Hub");
    await pg.mount(h(hubPanel.HubPanel, { route: { panel: "hub", tab: "exposures" }, navKey: "hub:exposures|1|en" }));
    await until(() => pg.root.querySelectorAll("[data-hub-owner-pointer] .hub-row").length === 2);
    const pointer = pg.root.querySelector("[data-hub-owner-pointer]")!;
    const rows = Array.from((pointer as Element).querySelectorAll(".hub-row"));
    expect(rows.map(row => row.querySelector("strong")?.textContent)).toEqual(["Desk Fleet", "Lab Fleet"]);
    expect(rows.map(row => row.querySelector(".status")?.textContent)).toEqual([online, offline]);
    expect(rows[0]!.querySelector("small")).toBeNull();
    expect(rows[1]!.querySelector("small")).not.toBeNull();
    expect(pointer.querySelector("a")).toBeNull();
    expect(calls.some(call => call.path === "/hub/v1/me/agents")).toBe(false);
  });

  describe("M-5221: a member revokes their own Fleet from My agents", () => {
    const FEATURES = { ...SIGNED, features: ["quick-pairing-v1"] };
    afterEach(() => { vi.unstubAllGlobals(); });
    async function mounted(revoke: () => [number, unknown], session: unknown = FEATURES) {
      i18n.setLang("en", { store: false });
      let rows = [{ id: "a", label: "Desk Fleet", generation: 3, connected: true, ownerManage: true }, { id: "b", label: "Lab Fleet", generation: 1, connected: false, ownerManage: true }];
      const { calls } = hubApi({
        "GET /hub/v1/session": () => [200, session],
        "GET /hub/v1/me/fleets": () => [200, { fleets: rows }],
        "POST /hub/v1/fleets/a/revoke": () => { const out = revoke(); if (out[0] === 200) rows = rows.filter(row => row.id !== "a"); return out; },
      });
      const pg = await mountTab("exposures");
      const list = () => Array.from(pg.root.querySelectorAll(".hub-owner-fleet-list .hub-row")) as any[];
      await until(() => list().length === 2);
      const revokes = () => calls.filter(call => call.path === "/hub/v1/fleets/a/revoke");
      const choose = async (confirm: boolean) => {
        // The harness answers confirmDialog through the page's confirm (tests/helpers/app-harness.ts).
        const asked: string[] = []; vi.stubGlobal("confirm", (m: string) => { asked.push(m); return confirm; });
        list()[0].querySelector(".icon-btn").click();
        await until(() => pg.document.querySelector('[role="menuitem"]'));
        const item = pg.document.querySelector('[role="menuitem"]') as any; expect(item.textContent).toContain("Revoke this fleet"); item.click();
        await settle(20);
        expect(asked).toHaveLength(1); expect(asked[0]).toContain("Revoke Desk Fleet?");
      };
      return { list, revokes, choose };
    }
    it("asks first, sends the listed generation, and the Fleet leaves the list", async () => {
      const w = await mounted(() => [200, { ok: true }]);
      await w.choose(false); expect(w.revokes()).toHaveLength(0); expect(w.list()).toHaveLength(2);
      await w.choose(true); await until(() => w.list().length === 1);
      expect(w.revokes().map(call => call.body)).toEqual([{ generation: 3 }]);
      expect(w.list()[0].querySelector("strong").textContent).toBe("Lab Fleet");
    });
    it("a refusal is said on the row, and the Fleet stays", async () => {
      const w = await mounted(() => [404, { code: "not-found" }]);
      await w.choose(true); await until(() => w.list()[0].querySelector('[role="alert"]'));
      expect(w.list()[0].querySelector('[role="alert"]').textContent).toContain("could not be revoked"); expect(w.list()).toHaveLength(2);
    });
    it("is not offered by a Hub without the member's revoke route", async () => {
      const w = await mounted(() => [200, { ok: true }], SIGNED);
      expect(w.list().every(row => !row.querySelector("button"))).toBe(true);
    });
  });

  describe("M-5221: a member stops their own pending pairing from My agents", () => {
    afterEach(() => { vi.unstubAllGlobals(); });
    const WAITING = { id: "p1", fingerprint: "ab".repeat(32), expiresAt: Date.now() + 300_000, ownerConfirmed: false, adminApproved: false, kind: "manual" };
    const UNUSED = { id: "u1", expiresAt: Date.now() + 300_000 };
    async function mounted(list: Record<string, unknown>, cancel: () => [number, unknown] = () => [200, { ok: true }]) {
      i18n.setLang("en", { store: false });
      let now = list;
      const { calls } = hubApi({
        "GET /hub/v1/session": () => [200, SIGNED],
        "GET /hub/v1/me/fleets": () => [200, { fleets: [] }],
        "GET /hub/v1/pairings": () => [200, now],
        "POST /hub/v1/pairings/p1/cancel": () => { now = { pairings: [], unused: [] }; return cancel(); },
        "POST /hub/v1/pairings/u1/cancel": () => { now = { pairings: [], unused: [] }; return cancel(); },
      });
      const pg = await mountTab("exposures"), cards = () => Array.from(pg.root.querySelectorAll(".hub-pending-pairing")) as any[];
      await until(() => cards().length > 0);
      const stop = async (confirm: boolean) => {
        const asked: string[] = []; vi.stubGlobal("confirm", (m: string) => { asked.push(m); return confirm; });
        const buttons = Array.from(cards()[0].querySelectorAll("button")) as any[]; buttons.find(b => b.textContent === "Stop").click(); await settle(20);
        expect(asked).toHaveLength(1); expect(asked[0]).toContain("Stop this connection?");
      };
      return { pg, cards, stop, cancels: () => calls.filter(call => call.path.endsWith("/cancel")).map(call => call.path), reads: () => calls.filter(call => call.path === "/hub/v1/me/fleets").length };
    }
    it("Stop is beside Confirm; it asks first, and the pairing leaves the page", async () => {
      const w = await mounted({ pairings: [WAITING], unused: [] });
      expect((Array.from(w.cards()[0].querySelectorAll("button")) as any[]).map(b => b.textContent)).toEqual(["Confirm", "Stop"]);
      expect((Array.from(w.cards()[0].querySelector(".hub-pairing-buttons").children) as any[]).map(b => b.textContent)).toEqual(["Confirm", "Stop"]);   // they wrap together
      await w.stop(false); expect(w.cancels()).toEqual([]); expect(w.cards()).toHaveLength(1);
      await w.stop(true); await until(() => w.cards().length === 0);
      expect(w.cancels()).toEqual(["/hub/v1/pairings/p1/cancel"]); expect(w.pg.root.querySelector(".hub-pairings")).toBeNull();
    });
    it("a code nobody has used is listed with Stop alone", async () => {
      const w = await mounted({ pairings: [], unused: [UNUSED] });
      expect(w.cards()[0].textContent).toContain("A pairing code for you hasn't been used yet."); expect(w.cards()[0].querySelector("code")).toBeNull();
      expect((Array.from(w.cards()[0].querySelectorAll("button")) as any[]).map(b => b.textContent)).toEqual(["Stop"]);
      await w.stop(true); expect(w.cancels()).toEqual(["/hub/v1/pairings/u1/cancel"]);
    });
    it("a Hub that lists no unused codes draws as before", async () => {
      expect((await mounted({ pairings: [WAITING] })).cards()).toHaveLength(1);
    });
    it("one that connected first is said, and the Fleets are read again", async () => {
      const w = await mounted({ pairings: [{ ...WAITING, ownerConfirmed: true }], unused: [] }, () => [404, { code: "not-found" }]);
      const before = w.reads(); await w.stop(true); await until(() => w.cards().length === 0);
      expect(w.pg.root.querySelector('.hub-pairings [role="alert"]').textContent).toContain("had already finished or ended"); expect(w.reads()).toBe(before + 1);
    });
  });

  it("the pointer tells someone without a Fleet where to connect one, and Administration remains admin-only", async () => {
    hubApi({
      "GET /hub/v1/session": () => [200, SIGNED],
      "GET /hub/v1/me/fleets": () => [200, { fleets: [] }],
    });
    const pg = await mountTab("exposures");
    await until(() => pg.root.querySelector("[data-hub-owner-pointer]")?.textContent?.includes("You have no Fleet"));
    expect(pg.root.querySelector("[data-hub-owner-pointer]")?.textContent).toContain("You have no Fleet connected to this Hub");
    await pg.mount(h(hubPanel.HubPanel, { route: { panel: "hub", tab: "admin" }, navKey: "hub:admin|1|en" }));
    await until(() => pg.root.querySelector(".hub-empty"));
    expect(pg.document.querySelector(".hub-empty")!.textContent).toContain("Only Hub administrators");
  });

  it("the sidebar's session row is the Hub's (never /auth/session), and a 401 anywhere signs the page out", async () => {
    let signedIn = true, ended = false;
    const { calls } = hubApi({
      "GET /hub/v1/session": () => [200, signedIn ? SIGNED : { signedIn: false }],
      "GET /hub/v1/me/fleets": () => [401, { code: "signed-out" }],
      // #3226 B: signing in reads the conversation list; it answers 401 only once the session has ended on the server.
      "GET /hub/v1/rooms": () => (ended ? [401, { code: "signed-out" }] : [200, { rooms: [] }]),
    });
    const pg = await pageWith("hub", "/ui/hub", "Team Hub");
    await pg.mount(h(hubPanel.HubSessionMenu, {}));
    await until(() => pg.root.querySelector(".hub-session .dot.ok"));
    expect(pg.root.querySelector(".hub-session")!.textContent).toContain("Alex");
    ended = true;
    await pg.mount(h(hubPanel.HubPanel, { route: { panel: "hub", tab: "exposures" }, navKey: "hub:exposures|1|en" }));
    await until(() => pg.root.querySelector(".hub-signin"));
    expect(calls.every((x) => x.path.startsWith("/hub/v1/"))).toBe(true);
    signedIn = false;
  });
});

describe("Settings → Connect to a Hub: a conflict reloads the list (Fable on #3098)", () => {
  it("a stale tab's Share gets conflict: the message says so and the list is read again", async () => {
    const c = stub();
    await c.connect({ address: "https://hub.example.test", code: "ABCD-EFGH" }); c.control.approve({}); c.control.enforceable(["builder"]);
    let reads = 0;
    const exposures = c.exposures.bind(c);
    c.exposures = async () => { reads++; return exposures(); };
    const setExposed = c.setExposed.bind(c);
    c.setExposed = async (agent: string, on: boolean) => setExposed(agent, on, 99);          // the page showed an old revision
    const pg = await pageWith("member", "/settings/access");
    await pg.mount(h(card.HubConnectCard, {}));
    await until(() => pg.root.querySelector(".hub-exposure input"));
    const before = reads;
    const box = pg.root.querySelector(".hub-exposure input") as any;
    box.checked = true; fire(box, "change");
    // P1 representative agent: switching on shares the agent itself at once (no picker; the owner confirms after).
    await until(() => pg.root.querySelector(".hub-exposures .err"));
    expect(pg.root.querySelector(".hub-exposures .err")!.textContent).toBe("This list changed in another tab. It has been reloaded; try again.");
    expect(reads).toBe(before + 1);
  });
});

describe("alpha.6 feedback: the Hub's signed-out page", () => {
  it("is the sign-in page alone: no panel header, the shell's chrome hidden while it shows, the button always ready; signing in brings it all back", async () => {
    const pg = page({ url: "http://127.0.0.1:19280/ui/hub", storage: { agend_tour_done: "1" } });
    pg.document.body.setAttribute("data-hub", "hub"); pg.document.body.setAttribute("data-hub-name", "Team Hub");
    mounted.push(pg);
    let ok = false;
    const c = client.createHubWebClient({ fetchImpl: async (path: string, init: any = {}) => {
      const key = `${init.method || "GET"} ${path.split("?")[0]}`;
      const signed = { signedIn: true, displayName: "Alex", login: "alex", admin: false, csrf: "c".repeat(64), hub: { name: "Team Hub" } };
      const json = key === "GET /hub/v1/session" ? (ok ? signed : { signedIn: false, hub: { name: "Team Hub" } })
        : key === "POST /hub/v1/session" ? (ok = true, signed) : key === "GET /hub/v1/rooms" ? { rooms: [] } : key === "GET /hub/v1/exposures" ? { mine: [], askable: [] } : {};
      return { ok: true, status: 200, json: async () => json, headers: { get: () => null } };
    } });
    client.setHubClient(c); hubPanel.resetHubSession();
    await pg.mount(h(hubPanel.HubPanel, { route: { panel: "hub", tab: "ask" }, navKey: "hub:ask|1|en" }));
    await until(() => pg.root.querySelector(".hub-signin-page"));
    expect([pg.root.querySelector(".panel-head"), pg.document.body.classList.contains("hub-signed-out")]).toEqual([null, true]);
    expect(pg.root.querySelector(".hub-signin-brand")!.textContent).toBe("AgEnD HubTeam Hub");
    const go = pg.root.querySelector(".hub-signin-go") as any;
    expect(go.disabled, "ready before anything is typed").toBe(false);
    fire(pg.root.querySelector(".hub-signin form")!, "submit"); await settle(4);
    expect(pg.document.activeElement?.id, "an empty field takes the focus; nothing is sent").toBe("hubLogin");
    expect(ok).toBe(false);
    const input = (sel: string, v: string) => { const el = pg.root.querySelector(sel) as any; el.value = v; fire(el, "input"); };
    input("#hubLogin", "alex"); input("#hubPassword", "pw"); await settle(4);
    fire(pg.root.querySelector(".hub-signin form")!, "submit");
    await until(() => !pg.root.querySelector(".hub-signin-page"));
    expect(pg.document.body.classList.contains("hub-signed-out"), "the chrome is back once signed in").toBe(false);
  });
  it("#3318 review F1: signed out from the phone drawer's session menu, the drawer closes and <main> is not inert — the sign-in page takes input", async () => {
    i18n.setLang("en", { store: false });              // its own language: an earlier test leaves the page in zh-TW
    let signedIn = true;
    const signed = { signedIn: true, displayName: "Alex", login: "alex", admin: false, csrf: "c".repeat(64), hub: { name: "Team Hub" } };
    client.setHubClient(client.createHubWebClient({ fetchImpl: async (path: string, init: any = {}) => {
      const key = `${init.method || "GET"} ${path.split("?")[0]}`;
      const json = key === "GET /hub/v1/session" ? (signedIn ? signed : { signedIn: false, hub: { name: "Team Hub" } })
        : key === "DELETE /hub/v1/session" ? (signedIn = false, {}) : key === "GET /hub/v1/rooms" ? { rooms: [] } : key === "GET /hub/v1/exposures" ? { mine: [], askable: [] } : {};
      return { ok: true, status: 200, json: async () => json, headers: { get: () => null } };
    } }));
    hubPanel.resetHubSession();
    const pg = page({ url: "http://127.0.0.1:19280/ui/hub", storage: { agend_tour_done: "1" }, matchNarrow: true });
    pg.document.body.setAttribute("data-hub", "hub"); pg.document.body.setAttribute("data-hub-name", "Team Hub");
    mounted.push(pg);
    router.startRouter(pg.window);
    await pg.mount(h(shell.Shell, { panels: new Map([["hub", { Component: hubPanel.HubPanel }]]), onNewInstance() {} }));
    await until(() => pg.root.querySelector(".side-foot .hub-session-row button"));
    shell.openDrawer(); await settle(5);
    expect([shell.shellStore.get().drawer, pg.root.querySelector("#main")!.hasAttribute("inert")], "the drawer is open over an inert <main>").toEqual([true, true]);
    (pg.root.querySelector(".side-foot .hub-session-row button") as any).click(); await settle(5);
    const out = [...pg.root.querySelectorAll(".side-foot [role=menuitem]")].find((b: any) => b.textContent.trim() === "Sign out") as any;
    out.click();
    await until(() => pg.root.querySelector(".hub-signin-page"));
    await settle(5);
    expect([signedIn, shell.shellStore.get().drawer, pg.root.querySelector("#main")!.hasAttribute("inert")]).toEqual([false, false, false]);
  });
});
