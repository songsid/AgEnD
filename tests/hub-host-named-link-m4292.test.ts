/**
 * M-4292 (user 12/9, decision 7933bf90): Settings → Hub's host surfaces over the public link — on the fixed (named) link,
 * for its verified admin only, as AgEnD connectors (M-4291). The temporary link answers 404 before dispatch; the host gate
 * (hubSetupSession) admits the link's verified admin besides the AgEnD computer's own session; a secret typed, or an
 * address moved, over the link posts the never-silent security Notice once committed (the 11-09 rule: their own commit is
 * their Apply now).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../src/logger.js", async original => {
  const silent: Record<string, unknown> = new Proxy({}, { get: (_t, key) => (key === "child" ? () => silent : key === "level" ? "silent" : () => {}) });
  return { ...await original<typeof import("../src/logger.js")>(), createLogger: () => silent };
});
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
const { createPublicWebGateway, isPublicWebRoute, isPublicHubHostRoute } = await import("../src/public-web-gateway.js");
const { bindGatewayRequest } = await import("../src/web-request-context.js");
const { WebSessionStore, tokenEpoch, csrfTokenFor } = await import("../src/web-session.js");
const { FleetManager } = await import("../src/fleet-manager.js");
const { HubLinkNoticeBook, hubLinkNoticeText } = await import("../src/hub-link-notice.js");
const { handleHubWebAddressHttp } = await import("../src/hub/settings-web-address-http.js");
const { handleHubWebAliasesHttp } = await import("../src/hub/settings-web-aliases-http.js");
const { handleHubMemberAddressHttp } = await import("../src/hub/settings-member-address-http.js");
const { handleHubDirectoryHostSettingsHttp } = await import("../src/hub/settings-directory-host-http.js");
const { handleHubWebInitHttp } = await import("../src/hub/init/web-http.js");
const { hubBodyAttrs } = await import("../src/web-api.js");
const { setLocale } = await import("../src/locale.js") as any;

const TOKEN = "d".repeat(48), HOST = "dash.example.org", EXPOSURE = "f".repeat(32), ORIGIN = `https://${HOST}`, UUID = "a1111111-1111-4111-8111-111111111111";
afterEach(() => { setLocale?.("en"); });

const ROUTES: Array<[string, string]> = [
  ["GET", "/api/settings/hub/setup"], ...["prepare", "test", "commit", "cancel", "ca/inspect", "ca/fetch"].map(a => ["POST", `/api/settings/hub/setup/${a}`] as [string, string]),
  ["GET", "/api/settings/hub/directory"], ...["prepare", "test", "save", "cancel", "ca/inspect", "ca/fetch"].map(a => ["POST", `/api/settings/hub/directory/${a}`] as [string, string]),
  ["GET", "/api/settings/hub/web-address"], ["POST", "/api/settings/hub/web-address/prepare"], ["POST", "/api/settings/hub/web-address/commit"],
  ["GET", "/api/settings/hub/web-aliases"], ["POST", "/api/settings/hub/web-aliases/prepare"], ["POST", "/api/settings/hub/web-aliases/commit"],   // M-4309
  ["GET", "/api/settings/hub/member-address"], ["GET", "/api/settings/hub/member-address/notices"], ["POST", "/api/settings/hub/member-address/prepare"],
  ["POST", "/api/settings/hub/member-address/commit"], ["POST", `/api/settings/hub/member-address/notices/${UUID}/ack`],
  ["GET", "/api/settings/hub/security-notices/directory"], ["POST", `/api/settings/hub/security-notices/directory/${UUID}/ack`],
];

describe("M-4292: the gateway passes the Hub host surfaces on the fixed link only", () => {
  it("each route with its method, and no other method or action", () => {
    for (const [m, p] of ROUTES) {
      expect([m, p, isPublicHubHostRoute(m, p), isPublicWebRoute(m, p)]).toEqual([m, p, true, true]);
    }
    for (const [m, p] of [["POST", "/api/settings/hub/setup"], ["GET", "/api/settings/hub/setup/commit"], ["POST", "/api/settings/hub/setup/save"],
      ["POST", "/api/settings/hub/directory/commit"], ["DELETE", "/api/settings/hub/directory"], ["POST", "/api/settings/hub/web-address/test"],
      ["POST", "/api/settings/hub/web-aliases"], ["GET", "/api/settings/hub/web-aliases/commit"], ["POST", "/api/settings/hub/web-aliases/test"], ["DELETE", "/api/settings/hub/web-aliases"],
      ["POST", "/api/settings/hub/member-address/notices"], ["GET", `/api/settings/hub/member-address/notices/${UUID}/ack`],
      ["POST", "/api/settings/hub/security-notices/directory/x/ack"], ["GET", "/api/settings/hub/security-notices"], ["POST", "/api/settings/hub/setup/prepare/x"]] as const) {
      expect([m, p, isPublicHubHostRoute(m, p)]).toEqual([m, p, false]);
    }
  });
  it("the temporary link's host: 404 before dispatch for every one; the fixed hostname: dispatched", async () => {
    let callback!: (req: unknown, res: unknown) => void;
    const server: any = Object.assign(new EventEmitter(), { setTimeout: vi.fn(), listen: (_p: number, _h: string, cb: () => void) => cb(), address: () => ({ port: 1 }), close() {}, closeAllConnections() {} });
    const dispatch = vi.fn();
    const g = createPublicWebGateway({ hostname: HOST, exposureId: EXPOSURE, isCurrent: () => true, isOpen: () => true, dispatch, create: ((cb: any) => { callback = cb; return server; }) as never });
    await g.listen();
    const call = (host: string, method: string, path: string) => {
      let status = 0;
      callback(Object.assign(new EventEmitter(), { method, url: path, headers: { host } }), { headersSent: false, setHeader() {}, writeHead(c: number) { status = c; }, end() {} });
      return status;
    };
    g.setHost("sample.trycloudflare.com");
    for (const [m, p] of ROUTES) expect([m, p, call("sample.trycloudflare.com", m, p)]).toEqual([m, p, 404]);
    expect(dispatch).not.toHaveBeenCalled();
    g.setHost(HOST);
    for (const [m, p] of ROUTES) call(HOST, m, p);
    expect(dispatch).toHaveBeenCalledTimes(ROUTES.length);
  });
});

/** FleetManager.hubLinkHostSession on a stub `this`: a real session store and request, the settings role stubbed. */
function linkGate(o: { tier?: "admin" | "read"; named?: boolean | null; method?: string; origin?: string | null; header?: Record<string, string>; role?: () => boolean; verified?: () => boolean; account?: boolean } = {}) {
  const sessions = new WebSessionStore();
  const s = sessions.create({ tier: o.tier ?? "admin", surface: "gateway", exposureId: EXPOSURE, label: "t", tokenEpoch: tokenEpoch(TOKEN) });
  let ok = o.role ?? (() => true), verified = o.verified ?? (() => true), live = true, handle = s.record.handle;
  const self: any = {
    webToken: TOKEN, webSessions: sessions, shuttingDown: false, webAuthorityState: () => ({ epoch: 3 }),
    settingsRole: () => ({ role: ok() ? { ok: true, actor: { adapter_id: "discord", user_id: "u1" }, account: o.account ?? true, onHost: false, outsideSession: false } : { ok: false, reason: "no" },
      handle }),
    webPerson: () => ({ name: "Alex" }),
    webAuthority: ({ session }: any) => ({ authority: { kind: verified() ? "web-verified" : "none", session: { handle: session.handle } } }),
  };
  for (const name of ["hubLinkSession", "verifiedLinkAdmin"]) self[name] = (FleetManager.prototype as any)[name];
  const req = Object.assign(new EventEmitter(), { method: o.method ?? "GET", url: "/api/settings/hub/setup",
    headers: { host: HOST, cookie: `__Host-agend_session=${s.sessionId}`, "x-agend-csrf": csrfTokenFor(s.sessionId), "sec-fetch-site": "same-origin",
      ...(o.origin === null ? {} : { origin: o.origin ?? ORIGIN }), ...(o.header ?? {}) } });
  if (o.named !== null) bindGatewayRequest(req as never, { surface: "gateway", named: o.named ?? true, exposureId: EXPOSURE, expectedOrigin: ORIGIN, isCurrent: () => live });
  const owner = () => (FleetManager.prototype as any).hubLinkHostSession.call(self, req);
  const card = () => (FleetManager.prototype as any).hubLinkCardSession.call(self, req);
  return { owner, card, self, setRole: (f: () => boolean) => { ok = f; }, setVerified: (f: () => boolean) => { verified = f; }, endLink: () => { live = false; }, setHandle: (h: string) => { handle = h; } };
}

describe("M-4292: the host gate admits the fixed link's verified admin, and no one else over a link", () => {
  it("the fixed link, a verified admin: an owner marked over-link, naming them", () => {
    const g = linkGate();
    const owner = g.owner();
    expect(owner).not.toBeNull();
    expect(owner.overLink).toEqual({ who: "Alex" });
    expect(owner.current()).toBe(true);
  });
  it("the temporary link, no link context, a role that says no, a read session, a header token, a foreign Origin on a write: none", () => {
    expect(linkGate({ named: false }).owner()).toBeNull();
    expect(linkGate({ named: null }).owner()).toBeNull();
    expect(linkGate({ role: () => false }).owner()).toBeNull();
    expect(linkGate({ header: { "x-agend-token": TOKEN } }).owner()).toBeNull();
    expect(linkGate({ method: "POST", origin: "https://evil.example.org" }).owner()).toBeNull();
    expect(linkGate({ method: "POST", origin: "http://dash.example.org" }).owner()).toBeNull();   // the link's host, not its origin
    expect(linkGate({ method: "POST", origin: null }).owner()).toBeNull();   // a write names its Origin (a read needs none)
    expect(linkGate({ origin: null }).owner()).not.toBeNull();
    expect(linkGate({ method: "POST" }).owner()).not.toBeNull();
  });
  it("#6243: an admin whose browser isn't verified: no owner of the host surfaces; the connection card's reading session is there", () => {
    const g = linkGate({ verified: () => false });
    expect(g.owner()).toBeNull(); expect(g.card()?.current()).toBe(true);
    for (const o of [{ named: false }, { named: null }, { role: () => false }, { header: { "x-agend-token": TOKEN } }]) expect(linkGate(o).card()).toBeNull();
    const h = linkGate(), owner = h.owner(), card = h.card(); h.setVerified(() => false);
    expect([owner.current(), card.current()]).toEqual([false, true]);
  });
  it("current() turns false when the link ends, or the role answers for another session", () => {
    const a = linkGate(), first = a.owner();
    a.endLink();
    expect(first.current()).toBe(false);
    const b = linkGate(), second = b.owner();
    b.setHandle("someone-else");
    expect(second.current()).toBe(false);
  });
  it("current() turns false when the role lapses, or the authority epoch moves", () => {
    const g = linkGate(), owner = g.owner();
    g.setRole(() => false);
    expect(owner.current()).toBe(false);
    const h = linkGate(), other = h.owner();
    h.self.webAuthorityState = () => ({ epoch: 4 });
    expect(other.current()).toBe(false);
  });
});

describe("M-4292: the security Notice for a change made over the link", () => {
  const link = { kind: "host-session" as const, ownerKey: {}, sessionId: "s1", authorityEpoch: 1, requestId: "r", current: () => true, overLink: { who: "Alex" } };
  const host = { ...link, overLink: undefined };
  it("posted once, after the same session's commit; never for the AgEnD computer's own session, another session, or a cancel", () => {
    const posted: any[] = [];
    const book = new HubLinkNoticeBook((entry, who) => posted.push({ entry, who }));
    const entry = { kind: "secret" as const, lines: [{ key: "hub_link_notice.directory_secret" }] };
    book.prepared(host as never, "ref1", entry); book.committed(host as never, "ref1");
    book.prepared(link, "ref2", entry); book.committed({ ...link, sessionId: "s2" }, "ref2");
    book.prepared(link, "ref3", entry); book.forget(link, "ref3"); book.committed(link, "ref3");
    expect(posted).toEqual([]);
    book.prepared(link, "ref4", entry); book.committed(link, "ref4"); book.committed(link, "ref4");
    expect(posted).toEqual([{ entry, who: "Alex" }]);
  });
  it("nothing is evicted (Fable on #5023): a full session is refused its next prepare instead; others are not", () => {
    const posted: any[] = [];
    const book = new HubLinkNoticeBook(e => posted.push(e));
    const entry = { kind: "link" as const, lines: [{ key: "x" }] };
    book.prepared(link, "A", entry);
    for (let i = 0; i < 31; i++) { expect(book.hasRoom(link)).toBe(true); book.prepared(link, `r${i}`, entry); }
    expect(book.hasRoom(link)).toBe(false);
    expect(book.hasRoom({ ...link, sessionId: "s2" })).toBe(true);
    expect(book.hasRoom(host as never)).toBe(true);
    book.committed(link, "A");
    expect(posted).toHaveLength(1);
    expect(book.hasRoom(link)).toBe(true);
  });
  it("an old entry is purged when room is asked; a failing sink never fails the change", () => {
    let now = 0;
    const book = new HubLinkNoticeBook(() => {}, () => now);
    for (let i = 0; i < 32; i++) book.prepared(link, `r${i}`, { kind: "link", lines: [{ key: "x" }] });
    expect(book.hasRoom(link)).toBe(false);
    now = 31 * 60_000;
    expect(book.hasRoom(link)).toBe(true);
    const throwing = new HubLinkNoticeBook(() => { throw Error("down"); });
    throwing.prepared(link, "r", { kind: "link", lines: [{ key: "x" }] });
    expect(() => throwing.committed(link, "r")).not.toThrow();
  });
  it("an address commit with nothing remembered still posts over the link (its own answer's address); never on the computer", () => {
    const posted: any[] = [];
    const book = new HubLinkNoticeBook((e, who) => posted.push({ e, who }));
    const always = { kind: "link" as const, lines: [{ key: "hub_link_notice.web_address", args: ["https://hub.example.org"] }] };
    book.committed(host as never, "unknown", always);
    expect(posted).toEqual([]);
    book.committed(link, "unknown", always);
    expect(posted).toEqual([{ e: always, who: "Alex" }]);
  });
  it("M-4308: a Notice with no line has no blank row where the lines go, EN and zh-TW", () => {
    setLocale("en");
    const en = hubLinkNoticeText({ kind: "link", lines: [] }, "Alex");
    expect(en).not.toMatch(/\n\n|changed to/);
    expect(en).toContain("from another device by Alex.\nOutcome: Change applied.\nIf this was not you");
    setLocale("zh-TW");
    const zh = hubLinkNoticeText({ kind: "link", lines: [] }, "Alex");
    expect(zh).not.toMatch(/\n\n|已改為/);
    expect(zh).toMatch(/設定變更。\n結果：/);
  });
  it("its words: the kind, the field (never a value), the address shown as a value, EN and zh-TW", () => {
    setLocale("en");
    expect(hubLinkNoticeText({ kind: "secret", lines: [{ key: "hub_link_notice.directory_secret" }] }, "Alex"))
      .toBe("🔔 A Settings change that changes a secret was confirmed from another device by Alex.\nHub directory: its service account password was changed.\nOutcome: Change applied.\nIf this was not you, sign that browser out of the dashboard.");
    expect(hubLinkNoticeText({ kind: "link", lines: [{ key: "hub_link_notice.web_address", args: ["https://hub.example.org/@x"] }] }, "Alex"))
      .toContain("Hub address: changed to https://hub.example.org/\\[at\\]x.");   // shown as the card shows a value
    setLocale("zh-TW");
    expect(hubLinkNoticeText({ kind: "secret", lines: [{ key: "hub_link_notice.setup_secret" }, { key: "hub_link_notice.setup_browser_key" }] }, "Alex"))
      .toContain("Hub 設定：已設定目錄的服務帳號密碼。\nHub 設定：已匯入瀏覽器憑證與私鑰。");
    // M-4294: the outcome in the reader's language, never the raw state ("結果：applied").
    const zh = hubLinkNoticeText({ kind: "secret", lines: [{ key: "hub_link_notice.setup_secret" }] }, "Alex");
    expect(zh).toContain("：變更已套用。");
    expect(zh).not.toMatch(/applied/);
    setLocale("en");
  });
});

/** Drive one handler: a prepare then a commit by the same owner, with a fake control. */
async function drive(handle: (req: any, res: any, url: URL, deps: any) => boolean, deps: any, method: string, path: string, body?: unknown) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const req = Object.assign(new PassThrough(), { method, url: path, headers: { "content-type": "application/json" } });
    let status = 0;
    const res = Object.assign(new EventEmitter(), { destroyed: false, writableEnded: false, headersSent: false, setHeader() {},
      writeHead(c: number) { status = c; }, end(t: string) { (res as any).writableEnded = true; resolve({ status, body: t ? JSON.parse(t) : null }); } });
    expect(handle(req, res, new URL(path, ORIGIN), deps)).toBe(true);
    queueMicrotask(() => req.end(body === undefined ? undefined : JSON.stringify(body)));
  });
}

describe("M-4292: each surface tells the book what a change typed or moved", () => {
  const owner = (overLink: boolean) => Object.freeze({ kind: "host-session" as const, ownerKey: {}, sessionId: "s1", authorityEpoch: 1, requestId: "r", current: () => true,
    ...(overLink ? { overLink: { who: "Alex" } } : {}) });
  const REF = "R".repeat(32);
  const setup = (overLink: boolean) => {
    const posted: any[] = [];
    const o = owner(overLink);
    return { posted, o, book: new HubLinkNoticeBook((entry, who) => posted.push({ kind: entry.kind, keys: entry.lines.map(l => l.key), args: entry.lines.flatMap(l => l.args ?? []), who })) };
  };
  it("Hub address: an imported key and the new address, once committed; nothing on the AgEnD computer", async () => {
    for (const overLink of [true, false]) {
      const { posted, o, book } = setup(overLink);
      const control = { read: async () => ({ ok: true }), prepare: async () => ({ ok: true, ref: REF }), commit: async () => ({ ok: true }) };
      const deps = { hubSetupSession: () => o, hubWebAddress: async () => control, hubLinkNotices: book };
      await drive(handleHubWebAddressHttp, deps, "POST", "/api/settings/hub/web-address/prepare", { origin: "https://hub.example.org", listen: { host: "0.0.0.0", port: 8443 }, certificate: { mode: "import", certPem: "c", keyPem: "k" } });
      expect(posted).toEqual([]);
      await drive(handleHubWebAddressHttp, deps, "POST", "/api/settings/hub/web-address/commit", { ref: REF });
      expect(posted).toEqual(overLink ? [{ kind: "link", keys: ["hub_link_notice.web_address", "hub_link_notice.web_address_key"], args: ["https://hub.example.org"], who: "Alex" }] : []);
    }
  });
  it("M-4309 Hub address aliases: each added address, once committed over the link; a removal, the computer, a failed commit: nothing", async () => {
    const lists = (origins: string[]) => ({ external: origins.map(origin => ({ origin, verify: "on" as const })), internal: [] as string[] });
    const writer = (origins: { from: string[]; to: string[] }, fail = false) => { const summary = { from: lists(origins.from), to: lists(origins.to) }; return { readHub: () => ({}), email: () => "ready" as const, settle() {}, writer: {
      prepare: () => ({ ref: REF, summary: { field: "web-addresses" as const, ...summary }, expiresAt: 1 }),
      commit: () => { if (fail) throw Error("x"); return { receiptId: "r", summary: { field: "web-addresses" as const, ...summary } }; } } }; };
    const run = async (overLink: boolean, summary: { from: string[]; to: string[] }, o: { prepare?: boolean; fail?: boolean } = {}) => {
      const { posted, o: owner_, book } = setup(overLink);
      const deps = { hubSetupSession: () => owner_, hubWebAliases: async () => writer(summary, o.fail), hubLinkNotices: book };
      if (o.prepare !== false) {
        expect((await drive(handleHubWebAliasesHttp, deps, "POST", "/api/settings/hub/web-aliases/prepare", { addresses: lists(summary.to) })).status).toBe(200);
        expect(posted, "nothing before the commit").toEqual([]);
      }
      const done = await drive(handleHubWebAliasesHttp, deps, "POST", "/api/settings/hub/web-aliases/commit", { ref: REF });
      return { posted, status: done.status };
    };
    const add = { from: ["https://a.example.org"], to: ["https://a.example.org", "https://b.example.org", "https://c.example.org"] };
    expect((await run(true, add)).posted).toEqual([{ kind: "link", keys: ["hub_link_notice.web_alias", "hub_link_notice.web_alias"], args: ["https://b.example.org", "https://c.example.org"], who: "Alex" }]);
    expect((await run(true, add, { prepare: false })).posted, "a commit with no prepare in this session: the same").toEqual([{ kind: "link", keys: ["hub_link_notice.web_alias", "hub_link_notice.web_alias"], args: ["https://b.example.org", "https://c.example.org"], who: "Alex" }]);
    expect((await run(false, add)).posted, "on the AgEnD computer").toEqual([]);
    expect((await run(true, { from: ["https://a.example.org", "https://b.example.org"], to: ["https://a.example.org"] })).posted, "a removal opens nothing").toEqual([]);
    expect((await run(true, { from: ["https://A.example.org"], to: ["https://a.example.org"] }, { prepare: false })).posted, "the same address in other case").toEqual([]);
    const failed = await run(true, add, { fail: true });
    expect([failed.status >= 400, failed.posted]).toEqual([true, []]);    const line = { kind: "link" as const, lines: [{ key: "hub_link_notice.web_alias", args: ["https://b.example.org"] }] };
    expect(hubLinkNoticeText(line, "Alex")).toContain("Hub address: now also accepts https://b.example.org.");
    setLocale("zh-TW");
    expect(hubLinkNoticeText(line, "Alex")).toContain("Hub 位址：現在也接受 https://b.example.org。");
    setLocale("en");
  });
  it("Hub address: a commit that fails posts nothing", async () => {
    const { posted, o, book } = setup(true);
    const control = { prepare: async () => ({ ok: true, ref: REF }), commit: async () => { throw Error("stale"); } };
    const deps = { hubSetupSession: () => o, hubWebAddress: async () => control, hubLinkNotices: book };
    await drive(handleHubWebAddressHttp, deps, "POST", "/api/settings/hub/web-address/prepare", { origin: "https://hub.example.org", certificate: { mode: "generate" } });
    expect((await drive(handleHubWebAddressHttp, deps, "POST", "/api/settings/hub/web-address/commit", { ref: REF })).status).toBeGreaterThanOrEqual(400);
    expect(posted).toEqual([]);
  });
  it("Fleet connection address: the new address, once committed", async () => {
    const { posted, o, book } = setup(true);
    const control = { prepare: async () => ({ ok: true, ref: REF }), commit: async () => ({ ok: true }) };
    const deps = { hubSetupSession: () => o, hubMemberAddress: async () => control, hubLinkNotices: book };
    await drive(handleHubMemberAddressHttp, deps, "POST", "/api/settings/hub/member-address/prepare", { origin: "https://member.example.org", listen: { host: "0.0.0.0", port: 9443 } });
    await drive(handleHubMemberAddressHttp, deps, "POST", "/api/settings/hub/member-address/commit", { ref: REF });
    expect(posted).toEqual([{ kind: "link", keys: ["hub_link_notice.member_address"], args: ["https://member.example.org"], who: "Alex" }]);
  });
  it("M-4308: an address commit whose answer has no address posts the Notice without an address line (never 「已改為 。」)", async () => {
    const commitOnly = async (handler: any, depKey: string, path: string, answer: unknown) => {
      const { posted, o, book } = setup(true);
      const control = { prepare: async () => ({ ok: true, ref: REF }), commit: async () => answer };
      await drive(handler, { hubSetupSession: () => o, [depKey]: async () => control, hubLinkNotices: book }, "POST", path, { ref: REF });
      return posted;
    };
    const web = (answer: unknown) => commitOnly(handleHubWebAddressHttp, "hubWebAddress", "/api/settings/hub/web-address/commit", answer);
    const member = (answer: unknown) => commitOnly(handleHubMemberAddressHttp, "hubMemberAddress", "/api/settings/hub/member-address/commit", answer);
    for (const answer of [{ ok: true }, { ok: true, origin: "" }, { ok: true, origin: "   " }, { ok: true, origin: 7 }]) {
      expect(await web(answer), JSON.stringify(answer)).toEqual([{ kind: "link", keys: [], args: [], who: "Alex" }]);
      expect(await member(answer), JSON.stringify(answer)).toEqual([{ kind: "link", keys: [], args: [], who: "Alex" }]);
    }
    expect(await web({ ok: true, origin: "https://hub.example.org" })).toEqual([{ kind: "link", keys: ["hub_link_notice.web_address"], args: ["https://hub.example.org"], who: "Alex" }]);
    expect(await member({ ok: true, origin: "https://member.example.org" })).toEqual([{ kind: "link", keys: ["hub_link_notice.member_address"], args: ["https://member.example.org"], who: "Alex" }]);
  });
  it("M-4308: a Hub setup with blank addresses names only what it opens for real", async () => {
    const { posted, o, book } = setup(true);
    const control = { prepare: async () => ({ v: 1, ref: REF }), commit: async () => ({ ok: true }) };
    const deps = { hubSetupSession: () => o, hubSetup: async () => control, hubLinkNotices: book };
    await drive(handleHubWebInitHttp, deps, "POST", "/api/settings/hub/setup/prepare", { bindPassword: "syn-not-real", webOrigin: " ", memberOrigin: "https://member.example.org" });
    await drive(handleHubWebInitHttp, deps, "POST", "/api/settings/hub/setup/commit", { ref: REF });
    expect(posted).toEqual([{ kind: "secret", keys: ["hub_link_notice.setup_secret", "hub_link_notice.member_address"], args: ["https://member.example.org"], who: "Alex" }]);
  });
  // M-5073 (#5734, Prism): over HTTP, a name the directory does not have is 400 `administrator`; a directory failure stays 503.
  it("M-5073: setup refusals over HTTP: 400 administrator for an unknown name, 503 directory for the connection", async () => {
    const { HubWebInitError } = await import("../src/hub/init/web-error.js");
    const { o, book } = setup(false);
    for (const [code, status] of [["administrator", 400], ["directory", 503]] as const) {
      const control = { prepare: async () => { throw new HubWebInitError(code); } };
      const deps = { hubSetupSession: () => o, hubSetup: async () => control, hubLinkNotices: book };
      expect(await drive(handleHubWebInitHttp, deps, "POST", "/api/settings/hub/setup/prepare", { bindPassword: "syn-not-real" })).toEqual({ status, body: { error: code } });
    }
  });
  it("M-4308: a prepare with a blank address remembers no address line", async () => {
    const { posted, o, book } = setup(true);
    const control = { prepare: async () => ({ ok: true, ref: REF }), commit: async () => ({ ok: true }) };
    const deps = { hubSetupSession: () => o, hubMemberAddress: async () => control, hubLinkNotices: book };
    await drive(handleHubMemberAddressHttp, deps, "POST", "/api/settings/hub/member-address/prepare", { origin: " ", listen: { host: "0.0.0.0", port: 9443 } });
    await drive(handleHubMemberAddressHttp, deps, "POST", "/api/settings/hub/member-address/commit", { ref: REF });
    expect(posted).toEqual([{ kind: "link", keys: [], args: [], who: "Alex" }]);
  });
  it("Directory: a service account password typed, once saved; a change without one, a cancel, and a restored save: nothing", async () => {
    const run = async (prepareBody: unknown, save: unknown, end: "save" | "cancel") => {
      const { posted, o, book } = setup(true);
      const control = { prepare: async () => ({ ok: true, ref: REF }), apply: async () => save, cancel: () => ({ ok: true }) };
      const deps = { hubSetupSession: () => o, hubDirectorySettings: async () => control, hubLinkNotices: book };
      await drive(handleHubDirectoryHostSettingsHttp, deps, "POST", "/api/settings/hub/directory/prepare", prepareBody);
      await drive(handleHubDirectoryHostSettingsHttp, deps, "POST", `/api/settings/hub/directory/${end}`, { ref: REF });
      return posted;
    };
    expect(await run({ directory: {}, bindPassword: "syn-not-real" }, { ok: true, state: "saved" }, "save"))
      .toEqual([{ kind: "secret", keys: ["hub_link_notice.directory_secret"], args: [], who: "Alex" }]);
    expect(await run({ directory: {} }, { ok: true, state: "saved" }, "save")).toEqual([]);
    expect(await run({ directory: {}, bindPassword: "syn-not-real" }, { ok: true }, "cancel")).toEqual([]);
    expect(await run({ directory: {}, bindPassword: "syn-not-real" }, { ok: true, state: "restored" }, "save")).toEqual([]);
  });
  it("Hub setup: the service account password and a browser key, once the Hub is created", async () => {
    const { posted, o, book } = setup(true);
    const control = { prepare: async () => ({ v: 1, ref: REF }), commit: async () => ({ ok: true }) };
    const deps = { hubSetupSession: () => o, hubSetup: async () => control, hubLinkNotices: book };
    await drive(handleHubWebInitHttp, deps, "POST", "/api/settings/hub/setup/prepare", { bindPassword: "syn-not-real", browserTls: { certPem: "c", keyPem: "k" } });
    await drive(handleHubWebInitHttp, deps, "POST", "/api/settings/hub/setup/commit", { ref: REF });
    expect(posted).toEqual([{ kind: "secret", keys: ["hub_link_notice.setup_secret", "hub_link_notice.setup_browser_key"], args: [], who: "Alex" }]);
  });
  it("M-4301: each host surface hands the link's label to its control (for the Hub audit); none on the computer", async () => {
    for (const overLink of [true, false]) {
      const seen: unknown[] = [];
      const { o, book } = setup(overLink);
      const web = { prepare: async () => ({ ok: true, ref: REF }), commit: async (_raw: unknown, ctx: { overLink?: unknown }) => { seen.push(ctx.overLink); return { ok: true, origin: "https://n.example.org" }; } };
      const member = { prepare: async () => ({ ok: true, ref: REF }), commit: async (_raw: unknown, ctx: { overLink?: unknown }) => { seen.push(ctx.overLink); return { ok: true, origin: "https://m.example.org" }; } };
      const directory = { prepare: async () => ({ ok: true, ref: REF }), apply: async (_raw: unknown, ctx: { overLink?: unknown }) => { seen.push(ctx.overLink); return { ok: true, state: "saved" }; }, cancel: () => ({ ok: true }) };
      await drive(handleHubWebAddressHttp, { hubSetupSession: () => o, hubWebAddress: async () => web, hubLinkNotices: book }, "POST", "/api/settings/hub/web-address/commit", { ref: REF });
      await drive(handleHubMemberAddressHttp, { hubSetupSession: () => o, hubMemberAddress: async () => member, hubLinkNotices: book }, "POST", "/api/settings/hub/member-address/commit", { ref: REF });
      await drive(handleHubDirectoryHostSettingsHttp, { hubSetupSession: () => o, hubDirectorySettings: async () => directory, hubLinkNotices: book }, "POST", "/api/settings/hub/directory/save", { ref: REF });
      expect(seen).toEqual(overLink ? [{ who: "Alex" }, { who: "Alex" }, { who: "Alex" }] : [undefined, undefined, undefined]);
    }
  });
  it("M-4301: a commit over the link with nothing remembered posts its own fallback (web, member, setup); on the computer, nothing", async () => {
    for (const overLink of [true, false]) {
      const commitOnly = async (handler: any, depKey: string, path: string, answer: unknown) => {
        const { posted, o, book } = setup(overLink);
        const control = { prepare: async () => ({ ok: true, ref: REF }), commit: async () => answer };
        await drive(handler, { hubSetupSession: () => o, [depKey]: async () => control, hubLinkNotices: book }, "POST", path, { ref: REF });
        return posted;
      };
      const who = overLink ? [] : null;
      const web = await commitOnly(handleHubWebAddressHttp, "hubWebAddress", "/api/settings/hub/web-address/commit", { ok: true, origin: "https://n.example.org" });
      const member = await commitOnly(handleHubMemberAddressHttp, "hubMemberAddress", "/api/settings/hub/member-address/commit", { ok: true, origin: "https://m.example.org" });
      const hub = await commitOnly(handleHubWebInitHttp, "hubSetup", "/api/settings/hub/setup/commit", { ok: true });
      if (who === null) { expect([web, member, hub]).toEqual([[], [], []]); continue; }
      expect(web).toEqual([{ kind: "link", keys: ["hub_link_notice.web_address"], args: ["https://n.example.org"], who: "Alex" }]);
      expect(member).toEqual([{ kind: "link", keys: ["hub_link_notice.member_address"], args: ["https://m.example.org"], who: "Alex" }]);
      expect(hub).toEqual([{ kind: "secret", keys: ["hub_link_notice.setup_secret"], args: [], who: "Alex" }]);
    }
  });
  it("a commit whose connection closes, or whose owner lapses, after it succeeded still posts (Fable on #5023)", async () => {
    for (const card of ["web", "member", "directory", "setup"] as const) {
      const { posted, book } = setup(true);
      let live = true;
      const o = { ...owner(true), current: () => live };
      const done = async () => { live = false; return card === "directory" ? { ok: true, state: "saved" } : { ok: true, origin: "https://n.example.org" }; };
      const control: any = { prepare: async () => ({ ok: true, v: 1, ref: REF }), commit: done, apply: done };
      const deps: any = { hubSetupSession: () => o, hubLinkNotices: book, hubWebAddress: async () => control, hubMemberAddress: async () => control,
        hubDirectorySettings: async () => control, hubSetup: async () => control };
      const [handler, base, end, body] = card === "web" ? [handleHubWebAddressHttp, "/api/settings/hub/web-address", "commit", { origin: "https://n.example.org", certificate: { mode: "generate" } }]
        : card === "member" ? [handleHubMemberAddressHttp, "/api/settings/hub/member-address", "commit", { origin: "https://n.example.org" }]
        : card === "directory" ? [handleHubDirectoryHostSettingsHttp, "/api/settings/hub/directory", "save", { directory: {}, bindPassword: "syn-not-real" }]
        : [handleHubWebInitHttp, "/api/settings/hub/setup", "commit", { bindPassword: "syn-not-real" }];
      await drive(handler as never, deps, "POST", `${base}/prepare`, body);
      const r = await drive(handler as never, deps, "POST", `${base}/${end}`, { ref: REF });
      expect([card, r.status]).toEqual([card, 403]);
      expect([card, posted.length]).toEqual([card, 1]);
    }
  });
  it("a session over the link with no room left: its prepare is refused before the control is asked", async () => {
    for (const card of ["web", "member", "directory", "setup"] as const) {
      const { o, book } = setup(true);
      for (let i = 0; i < 32; i++) book.prepared(o, `r${i}`, { kind: "link", lines: [{ key: "x" }] });
      const prepare = vi.fn(async () => ({ ok: true, ref: REF }));
      const control: any = { prepare };
      const deps: any = { hubSetupSession: () => o, hubLinkNotices: book, hubWebAddress: async () => control, hubMemberAddress: async () => control,
        hubDirectorySettings: async () => control, hubSetup: async () => control };
      const [handler, path] = card === "web" ? [handleHubWebAddressHttp, "/api/settings/hub/web-address/prepare"] : card === "member" ? [handleHubMemberAddressHttp, "/api/settings/hub/member-address/prepare"]
        : card === "directory" ? [handleHubDirectoryHostSettingsHttp, "/api/settings/hub/directory/prepare"] : [handleHubWebInitHttp, "/api/settings/hub/setup/prepare"];
      const r = await drive(handler as never, deps, "POST", path as string, { origin: "https://n.example.org" });
      expect([card, r.status >= 400 && r.status < 500 && r.status !== 403]).toEqual([card, true]);
      expect(prepare).not.toHaveBeenCalled();
    }
  });
  it("Hub setup over the link names the two addresses it opens", async () => {
    const { posted, o, book } = setup(true);
    const control = { prepare: async () => ({ v: 1, ref: REF }), commit: async () => ({ ok: true }) };
    const deps = { hubSetupSession: () => o, hubSetup: async () => control, hubLinkNotices: book };
    await drive(handleHubWebInitHttp, deps, "POST", "/api/settings/hub/setup/prepare", { bindPassword: "syn-not-real", webOrigin: "https://hub.example.org", memberOrigin: "https://member.example.org" });
    await drive(handleHubWebInitHttp, deps, "POST", "/api/settings/hub/setup/commit", { ref: REF });
    expect(posted).toEqual([{ kind: "secret", keys: ["hub_link_notice.setup_secret", "hub_link_notice.web_address", "hub_link_notice.member_address"],
      args: ["https://hub.example.org", "https://member.example.org"], who: "Alex" }]);
  });
  it("Hub setup: the owner lapsing during the work withholds the answer (asked again before it is sent)", async () => {
    let live = true;
    const o = { ...owner(true), current: () => live };
    const control = { inspect: async () => { live = false; return { ok: true, secret: "x" }; } };
    const r = await drive(handleHubWebInitHttp, { hubSetupSession: () => o, hubSetup: async () => control }, "GET", "/api/settings/hub/setup");
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).not.toContain("secret");
  });
});

describe("M-4292: the Hub tab's host cards are marked for the link's verified admin", () => {
  const MARKS = ["data-hub-setup", "data-hub-directory-settings", "data-hub-directory-notices", "data-hub-web-address", "data-hub-member-address"];
  const ctx = (owner: unknown) => ({ getRawFleetConfig: () => ({ hub: { hubId: "h1" } }), hubSetupSession: () => owner, hubDirectorySettings() {}, hubDirectoryNotices() {},
    hubWebAddress() {}, hubMemberAddress() {} });
  const req = () => { const r = Object.assign(new EventEmitter(), { method: "GET", url: "/settings/hub", headers: { host: HOST } }); bindGatewayRequest(r as never, { surface: "gateway", named: true, exposureId: EXPOSURE, expectedOrigin: ORIGIN, isCurrent: () => true }); return r; };
  it("over the link with the host gate's owner: every card; without it: none", () => {
    const marked = hubBodyAttrs(req() as never, ctx({ kind: "host-session", overLink: { who: "Alex" } }) as never);
    for (const m of MARKS) expect(marked).toContain(`${m}="1"`);
    const notLink = hubBodyAttrs(req() as never, ctx({ kind: "host-session" }) as never);   // an owner the link gate didn't make
    for (const m of MARKS) expect(notLink).not.toContain(m);
    const plain = hubBodyAttrs(req() as never, ctx(null) as never);
    for (const m of MARKS) expect(plain).not.toContain(m);
  });
});
