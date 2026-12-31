/** Mount the real single card. The browser acceptance separately exercises the actual protocol and Settings gate. */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
let widget: any, clientModule: any, words: any, confirmations: any, shell: any, asks: any;
const pages: AppPage[] = [];
const id = "11111111-2222-4333-8444-555555555555", pendingId = "a".repeat(32);
const paired = (link = "online") => ({ state: "paired", binding: "b".repeat(64), hub: { hubId: id, name: "Example Hub", memberOrigin: "https://member.example.test", webOrigin: "https://hub.example.test", fingerprint: { kind: "hub-key", digest: "f".repeat(64) } }, link });
const response = (body: any, status = 200) => ({ ok: status < 400, status, json: async () => body });
const deferred = () => { let resolve!: (value: any) => void; const promise = new Promise<any>(r => { resolve = r; }); return { promise, resolve }; };
const until = async (test: () => unknown) => { for (let i = 0; i < 100 && !test(); i++) await settle(4); expect(test()).toBeTruthy(); };
beforeAll(async () => {
  const p = page(); widget = await import("/ui/js/settings-hub-connection.js"); clientModule = await import("/ui/js/hub-client.js"); words = await import("/assets/app-i18n.js");
  confirmations = await import("/ui/js/settings-confirm.js"); shell = await import("/assets/app-shell.js"); asks = await import("/assets/ui-confirm.js"); p.restore();
});
afterEach(async () => {
  for (const p of pages.splice(0)) { await p.unmount(); p.restore(); }
  confirmations.resetConfirmations(); clientModule.setHubClient(null); vi.restoreAllMocks(); vi.unstubAllGlobals();
});
async function fixture(options: { enabled?: boolean; pairing?: any; language?: string; legacy?: boolean; public?: boolean; fixed?: boolean; verified?: boolean; bad?: any; heldRead?: Promise<any>; write?: Promise<any>; pending?: boolean; operation?: any; failedAfterWrite?: number; display?: any; probe?: (address: string) => any; start?: (body: any) => any } = {}) {
  const p = page({ url: "http://127.0.0.1:19290/settings/hub", storage: { agend_lang: options.language ?? "en" } }); pages.push(p);
  vi.stubGlobal("crypto", webcrypto); if (options.public || options.fixed) p.document.body.dataset.publicLink = "1";
  if (options.fixed) p.document.body.dataset.fixedLink = options.verified ? "verified" : "admin";
  words.setLang(options.language ?? "en"); (await import("/assets/web-authorize.js" as string)).resetWebAuthorization();
  let enabled = options.enabled ?? false, pairing = options.pairing ?? { state: "unpaired" }, changed = false, failures = options.failedAfterWrite ?? 0;
  const calls: any[] = [], listeners = new Set<(p: any) => void>(), off = vi.fn();
  let rows = [{ agent: "atlas", display: "Atlas", revision: 0, state: "private", exposureId: null, enforceable: true }];
  const c = { stub: false, pairing: vi.fn(async () => pairing), subscribe: vi.fn((fn: any) => { listeners.add(fn); return () => { off(); listeners.delete(fn); }; }),
    exposures: vi.fn(async () => rows), pairingNotices: () => [],
    setExposed: vi.fn(async (...args: any[]) => { rows = rows.map(r => ({ ...r, state: args[1] ? "published" : "withdrawn", revision: r.revision + 1 })); return { ok: true }; }),
    connect: vi.fn(), disconnect: vi.fn(), cancel: vi.fn() };
  clientModule.setHubClient(c);
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: any = {}) => {
    calls.push({ path, init });
    if (path.startsWith("/api/settings/hub/membership")) {
      if (init.method === "PUT") {
        if (options.write) return options.write;
        if (options.pending) return response({ result: "pending_confirmation", pending_change: { id: pendingId, state: "pending", can_self_confirm: true, can_withdraw: true, remaining_ms: 60000 } }, 202);
        enabled = JSON.parse(init.body).enabled; changed = true; return response({ ok: true, enabled });
      }
      if (changed && failures-- > 0) return response({ error: "unavailable" }, 503);
      if (options.heldRead) return options.heldRead;
      return response(options.bad ?? { ok: true, enabled, ...(!options.legacy && path.includes("?v=2") ? { connectionCardV1: true, pairing, ...(options.fixed && p.document.body.dataset.fixedLink !== "verified" ? { companySignInOnHost: true } : {}) } : {}) });
    }
    if (path === "/ui/authorization") return response(p.document.body.dataset.fixedLink === "verified" ? { state: "verified", until: Date.now() + 60_000, fixedLink: "verified" } : { state: "none", reason: "not_authorized", canRequest: true, fixedLink: "admin" });
    if (path.endsWith("/company-join/probe") && options.probe) return response(options.probe(JSON.parse(init.body).address));
    if (path.endsWith("/company-join/cancel") && options.start) return response({ ok: true, operation: { operationId: id, state: "cancelled", issued: false, outcomeKnown: true } });
    if (path.endsWith("/company-join/start") && options.start) { const r = options.start(JSON.parse(init.body)); if (r === "throw") throw new TypeError("network"); return response(r.body, r.status); }
    if (path === "/api/hub/member/company-join") return response({ ok: true, bound: pairing.state !== "unpaired", operation: options.operation ?? null, display: options.display ?? null });
    if (path.endsWith("/company-join/reconnect") || path.endsWith("/company-join/remove")) { pairing = { state: "unpaired" }; return response({ ok: true, operation: { operationId: id, state: "awaiting-sign-in" } }); }
    if (path.endsWith("/confirm")) { enabled = true; return response({ result: "pending_confirmation", pending_change: { id: pendingId, state: "applied", outcome: { result: { ok: true } } } }, 202); }
    return response({ ok: true });
  }));
  await p.mount(h("div", null, h(shell.PendingChanges, { inline: true }), h(widget.HubConnectionSettings))); await settle(30);
  return { p, calls, c, off, setEnabled: (v: boolean) => { enabled = v; }, update: (v: any) => { pairing = v; for (const fn of listeners) fn(v); } };
}
const button = (p: AppPage, label: string) => [...p.root.querySelectorAll("button")].find((b: any) => b.textContent === label);
async function click(p: AppPage, label: string) { const b = button(p, label); expect(b, label).toBeTruthy(); fire(b, "click"); await settle(20); }
describe("one Hub connection card", () => {
  it.each([
    ["en", "Over the fixed public link, only a verified administrator can connect this Fleet to a Hub or let agents recognize its account.", "Authorize this browser"],
    ["zh-TW", "透過固定連結時，只有已驗證的管理員能把這個 Fleet 連接到 Hub，或讓 Agent 辨認它的帳號。", "授權這個瀏覽器"],
  ])("#6243: over the fixed link a browser that isn't verified sees why and how to authorize it, and no way to connect (%s)", async (language, note, authorize) => {
    const f = await fixture({ fixed: true, enabled: true, language });
    await until(() => f.p.root.querySelector("[data-link-gate]"));
    expect(f.p.root.textContent).toContain(note); expect(f.p.root.textContent).toContain(authorize);
    expect([f.p.root.querySelector("#hubCompanyAddress"), f.p.root.querySelector("#hubAddress")]).toEqual([null, null]);
    expect(f.p.root.querySelector("#hubMemberEnabled")).toBeTruthy();   // what any of its admins may still do
    expect(f.calls.some(c => c.path.includes("/company-join/"))).toBe(false);
  });
  it("#6243: a verified administrator over the fixed link has the same card as on the AgEnD computer", async () => {
    const f = await fixture({ fixed: true, verified: true, enabled: true });
    // The organization's address and the pairing code's come from two modules the card loads on its own, in either order.
    await until(() => f.p.root.querySelector("#hubCompanyAddress") && f.p.root.querySelector("#hubAddress"));
    expect(f.p.root.querySelector("[data-link-gate]")).toBeNull();
  });
  it.each([false, true])("#6243: Reconnect waits for a verified browser; Remove doesn't (verified: %s)", async verified => {
    const pairing = { state: "held", hold: "revoked", hubId: id, binding: "b".repeat(64), memberOrigin: "https://member.example.test" }, display = { webOrigin: "https://hub.example.test", label: "My Fleet", hubName: "Example Hub", ownerLabel: null };
    const f = await fixture({ fixed: true, verified, enabled: true, pairing, display }); await until(() => button(f.p, "Remove this connection")); expect(!!button(f.p, "Reconnect")).toBe(verified);
  });
  it("#6243: over the temporary link the card says it needs the fixed link or the AgEnD computer, not that reading failed", async () => {
    const f = await fixture({ public: true, bad: { ok: false, error: "admin_required" } });
    await until(() => f.p.root.textContent.includes("This can't be done over a temporary public link."));
    expect(f.p.root.textContent).not.toContain("Connection settings could not be read");
  });
  it("a connected fixed link shows the Hub and can share an agent without a company session", async () => {
    const f = await fixture({ fixed: true, enabled: true, pairing: paired() });
    await until(() => f.p.root.querySelector(".hub-exposure-main input"));
    expect(f.p.root.querySelector("#hub-connection").getAttribute("data-state")).toBe("connected");
    expect(f.p.root.textContent).toContain("Example Hub");
    expect(f.calls.some(c => c.path.includes("/company-join/"))).toBe(false);
    const input = f.p.root.querySelector(".hub-exposure-main input");
    input.checked = true; fire(input, "change");
    await until(() => f.c.setExposed.mock.calls.length);
    expect(f.c.setExposed).toHaveBeenCalledWith("atlas", true, 0, { dataViewId: "agent", tools: [], contactLimit: true });
  });
  it.each(["en", "zh-TW"])("off and unconnected: one frame, main sign-in, manual switch under Advanced, no implicit writes (%s)", async language => {
    const f = await fixture({ language }); await until(() => f.p.root.querySelector("#hubCompanyAddress"));
    expect(f.p.root.querySelectorAll("section.card")).toHaveLength(1); expect(f.p.root.querySelector("#hub-membership")).toBeNull();
    expect(f.p.root.querySelector(".hub-connection-manual #hubMemberEnabled")).toBeTruthy(); expect(f.p.root.querySelector("#hubAddress")).toBeNull();
    expect(f.p.root.textContent).not.toContain("hubConnection."); expect(f.calls.every(c => !c.init.method || c.init.method === "GET")).toBe(true);
    expect(f.c.pairing).not.toHaveBeenCalled(); expect(f.c.setExposed).not.toHaveBeenCalled();
  });
  it("a retired prior join does not hide a new sign-in or claim an absent binding is Connected", async () => {
    const f = await fixture({ operation: { operationId: id, state: "saved", link: "online", issued: true, outcomeKnown: true } });
    await until(() => f.p.root.querySelector("#hubCompanyAddress"));
    expect(f.p.root.querySelector("#hub-connection").getAttribute("data-state")).toBe("unconnected");
    expect(f.p.root.textContent).not.toContain("Fleet connected"); expect(f.calls.filter(c => c.init.method)).toEqual([]);
  });
  it.each(["en", "zh-TW"])("shows only valid external links with per-address verification (%s)", async language => {
    const externalAddresses = [
      { origin: "https://outside.example.org", emailVerification: true },
      { origin: "https://other.example.org:8443", emailVerification: false },
      { origin: "https://wrong.example.org/path", emailVerification: true },
      { origin: "http://bad.example.org", emailVerification: false },
    ];
    const f = await fixture({ language, enabled: true, pairing: { ...paired(), externalAddresses } });
    await until(() => f.p.root.querySelector(".hub-exposure-main"));
    const list = f.p.root.querySelector(".hub-external-links");
    expect(list.querySelectorAll("a")).toHaveLength(2);
    const rows = list.querySelectorAll(".field-row");
    expect(rows[0].querySelector("small").textContent).toContain(language === "en" ? "your organization email" : "寄到組織信箱");
    expect(rows[1].querySelector("small")).toBeNull();
    expect(list.querySelectorAll("small")).toHaveLength(2);
    expect(list.querySelectorAll("small")[1].textContent).toBe(language === "en"
      ? "Use one of these when you are outside your organization's network."
      : "不在組織內部網路時，請用這裡的位址開啟 Hub。");
    expect(list.querySelector('a[href="https://outside.example.org/ui/hub"]').getAttribute("rel")).toBe("noopener noreferrer");
    expect(list.querySelector('a[href="https://other.example.org:8443/ui/hub"]')).toBeTruthy();
  });
  it("connected: readonly summary, Open/Pause and immediate opt-in Agent selection, without auto-share", async () => {
    const f = await fixture({ enabled: true, pairing: paired() }); await until(() => f.p.root.querySelector(".hub-exposure-main"));
    expect(f.p.root.querySelectorAll("section.card")).toHaveLength(1); expect(f.p.root.querySelector("#hub-connection").getAttribute("data-state")).toBe("connected");
    expect(f.p.root.textContent).toContain("Example Hub"); expect(f.p.root.querySelector("#hubCompanyAddress")).toBeNull(); expect(f.p.root.querySelector("#hubAddress")).toBeNull();
    expect(f.p.root.querySelector(".hub-external-links")).toBeNull();
    expect(f.p.root.querySelector('a[href="https://hub.example.test/ui/hub"]')).toBeTruthy(); expect(f.c.setExposed).not.toHaveBeenCalled();
    const input = f.p.root.querySelector('.hub-exposure-main input'); expect(input.checked).toBe(false); input.checked = true; fire(input, "change"); await settle(15);
    expect(f.c.setExposed).toHaveBeenCalledOnce(); expect(f.c.setExposed.mock.calls[0]).toMatchObject(["atlas", true, 0, { dataViewId: "agent" }]);
  });
  it("Pause uses only the existing boolean write, keeps the saved binding and physically removes active share reads", async () => {
    const f = await fixture({ enabled: true, pairing: paired() }); await until(() => f.p.root.querySelector(".hub-exposures")); await click(f.p, "Pause connection");
    await until(() => f.p.root.querySelector("#hub-connection").getAttribute("data-state") === "paused");
    expect(f.p.root.textContent).toContain("Example Hub"); expect(f.p.root.textContent).toContain("existing conversations are kept");
    expect(f.p.root.querySelector(".hub-exposures")).toBeNull(); expect(f.off).toHaveBeenCalled();
    const writes = f.calls.filter(c => c.init.method); expect(writes).toHaveLength(1); expect(JSON.parse(writes[0].init.body)).toEqual({ enabled: false }); expect(f.c.disconnect).not.toHaveBeenCalled();
  });
  it("an acknowledged Pause followed by a failed read clears Connected and active controls; Retry reads without another write", async () => {
    const f = await fixture({ enabled: true, pairing: paired(), failedAfterWrite: 1 }); await until(() => f.p.root.querySelector(".hub-exposures"));
    await click(f.p, "Pause connection"); await until(() => f.p.root.textContent.includes("could not be read"));
    expect(f.p.root.querySelector("#hub-connection").getAttribute("data-state")).not.toBe("connected");
    expect(f.p.root.querySelector(".dot.ok")).toBeNull(); expect(f.p.root.querySelector(".hub-exposures")).toBeNull(); expect(f.off).toHaveBeenCalled();
    expect(f.p.document.body.dataset.hub).not.toBe("member");
    expect(button(f.p, "Pause connection")).toBeFalsy(); expect(f.calls.filter(c => c.init.method === "PUT")).toHaveLength(1);
    await click(f.p, "Try again"); await until(() => f.p.root.querySelector("#hub-connection").getAttribute("data-state") === "paused");
    expect(f.calls.filter(c => c.init.method === "PUT")).toHaveLength(1); expect(f.c.disconnect).not.toHaveBeenCalled(); expect(f.c.setExposed).not.toHaveBeenCalled();
  });
  it("a fresh paused page retains its Hub, starts no member client and resumes through confirmed membership", async () => {
    const f = await fixture({ pairing: paired("offline") }); expect(f.p.root.querySelector("#hub-connection").getAttribute("data-state")).toBe("paused");
    expect(f.c.pairing).not.toHaveBeenCalled(); expect(f.c.exposures).not.toHaveBeenCalled(); expect(f.p.root.textContent).toContain("Example Hub");
    await click(f.p, "Resume connection"); await until(() => f.c.pairing.mock.calls.length > 0); expect(JSON.parse(f.calls.find(c => c.init.method).init.body)).toEqual({ enabled: true });
    expect(f.c.setExposed).not.toHaveBeenCalled();
  });
  it("a saved but offline link never shows Connected or a green status", async () => {
    const f = await fixture({ enabled: true, pairing: paired("offline") }); await until(() => f.p.root.querySelector(".hub-exposures"));
    expect(f.p.root.querySelector("#hub-connection").getAttribute("data-state")).toBe("connecting"); expect(f.p.root.querySelector(".dot.ok")).toBeNull();
  });
  const restart = () => ({ version: "2.4.1-beta.3", expectedBy: Date.now() + 300_000 });
  it("M-3887 S3: an offline link the Hub said is restarting for an update says so, never Connected", async () => {
    const f = await fixture({ enabled: true, pairing: { ...paired("offline"), hubRestart: restart() } }); await until(() => f.p.root.querySelector(".hub-exposures"));
    const card = f.p.root.querySelector("#hub-connection");
    expect(card.getAttribute("data-state")).toBe("connecting"); expect(f.p.root.querySelector(".dot.ok")).toBeNull();
    expect(card.textContent).toContain("Hub restarting");
    expect(card.textContent).toContain("The Hub is restarting to update to v2.4.1-beta.3. This Fleet reconnects by itself, usually within a minute or two.");
    expect(card.textContent).not.toContain("Waiting for the Hub link");
    // The restart hint comes first, directly under the tag; a planned restart offers no "reconnect" help or button.
    const kids = [...card.childNodes].filter((n: any) => n.nodeType === 1) as any[];
    expect(kids[0].localName).toBe("header"); expect(kids[1].getAttribute("class")).toContain("hub-restart-hint");
    // Lumen (M-3887): the Hub is down, so Open Hub is not the primary action while it restarts.
    const open = [...card.querySelectorAll("a.btn")].find((x: any) => x.textContent === "Open Hub") as any;
    expect(open).toBeTruthy(); expect(open.getAttribute("class")).toBe("btn");
    await until(() => card.querySelector(".hub-connection-settings"));
    expect(card.querySelector(".hub-reconnect-help")).toBeNull();
    expect(card.textContent).not.toContain("A temporary outage reconnects automatically");
  });
  it("M-3887 S3: the restarting words in zh-TW", async () => {
    const f = await fixture({ enabled: true, language: "zh-TW", pairing: { ...paired("offline"), hubRestart: restart() } }); await until(() => f.p.root.querySelector(".hub-exposures"));
    const text = f.p.root.querySelector("#hub-connection").textContent;
    expect(text).toContain("Hub 重新啟動中");
    expect(text).toContain("Hub 正在更新到 v2.4.1-beta.3，重新啟動中。這個 Fleet 會自動重新連接，通常一兩分鐘內完成。");
  });
  it.each([["past its time", { expectedBy: -1 }], ["a markup version", { version: "<b>x</b>" }], ["a non-string version", { version: 7 }]] as const)("M-3887 S3: a notice %s is the plain offline text", async (_, over) => {
    const r = restart(), hubRestart = { ...r, ...over, ...("expectedBy" in over ? { expectedBy: Date.now() - 1 } : {}) };
    const f = await fixture({ enabled: true, pairing: { ...paired("offline"), hubRestart } }); await until(() => f.p.root.querySelector(".hub-exposures"));
    expect(f.p.root.querySelector("#hub-connection").textContent).toContain("Waiting for the Hub link");
    expect(f.p.root.querySelector("#hub-connection").textContent).not.toContain("restarting");
    await until(() => f.p.root.querySelector("#hub-connection .hub-reconnect-help"));   // an unplanned outage keeps its recovery help
  });
  it("M-3887 S3: an online link ignores a leftover restart notice", async () => {
    const f = await fixture({ enabled: true, pairing: { ...paired("online"), hubRestart: { version: "2.4.1", expectedBy: Date.now() + 300_000 } } }); await until(() => f.p.root.querySelector(".hub-exposures"));
    expect(f.p.root.querySelector("#hub-connection").textContent).not.toContain("restarting");
    expect(f.p.root.querySelector(".dot.ok")).not.toBeNull();
  });
  it.each([{ ok: false }, { ok: true, enabled: false, connectionCardV1: false, pairing: { state: "unpaired" } }, { ok: true, enabled: false, connectionCardV1: true, pairing: { state: "paired" } }])("unknown/incompatible reads never invent an unconnected form %j", async bad => {
    const f = await fixture({ bad }); expect(f.p.root.querySelector("form")).toBeNull(); expect(f.p.root.textContent).toContain("could not be read"); expect(f.calls.every(c => !c.init.method)).toBe(true);
  });
  it("an earlier host retains its original UI and sends no write", async () => {
    const f = await fixture({ legacy: true }); await until(() => f.p.root.querySelector("#hub-membership")); expect(f.calls.every(c => !c.init.method)).toBe(true);
  });
  it("M-3278: a public-link page (its admin session) reads the connection as a local page does", async () => { const f = await fixture({ public: true }); expect(f.calls.length).toBeGreaterThan(0); });
  it("a late read after unmount cannot publish a member mark or connect", async () => {
    const d = deferred(), f = await fixture({ heldRead: d.promise }); await f.p.unmount(); d.resolve(response({ ok: true, enabled: true, connectionCardV1: true, pairing: paired() })); await settle(20);
    expect(f.p.document.body.dataset.hub).toBeUndefined(); expect(f.c.pairing).not.toHaveBeenCalled();
  });
  it("a failed Resume never reports Connected or retries a write automatically", async () => {
    const f = await fixture({ pairing: paired("offline"), write: Promise.resolve(response({ error: "unavailable" }, 503)) });
    await click(f.p, "Resume connection");
    expect(f.p.root.textContent).toContain("could not be verified"); expect(f.p.root.querySelector('[data-state="connected"]')).toBeNull();
    expect(f.c.pairing).not.toHaveBeenCalled(); expect(f.calls.filter(c => c.init.method === "PUT")).toHaveLength(1);
  });
  it("an unmounted pending write cannot start member reads or publish the new member mark", async () => {
    const d = deferred(), f = await fixture({ pairing: paired("offline"), write: d.promise });
    const before = f.calls.length; fire(button(f.p, "Resume connection"), "click"); await settle(4); await f.p.unmount();
    d.resolve(response({ ok: true, enabled: true })); await settle(20);
    expect(f.calls.slice(before).filter(c => !c.init.method)).toEqual([]); expect(f.c.pairing).not.toHaveBeenCalled();
    expect(f.p.document.body.dataset.hub).not.toBe("member");
  });
  it("one Resume remains pending until its exact shared confirmation applies in place", async () => {
    const f = await fixture({ pairing: paired("offline"), pending: true });
    const b = button(f.p, "Resume connection"); fire(b, "click"); fire(b, "click"); await until(() => f.p.root.querySelector('.pending-card[data-pending="'+pendingId+'"]'));
    expect(f.p.root.querySelector("#hub-connection").getAttribute("data-state")).toBe("paused"); expect(f.calls.filter(c => c.init.method === "PUT")).toHaveLength(1);
    const exact = f.p.root.querySelector('.pending-card[data-pending="'+pendingId+'"]'), scroll = vi.fn(), focus = vi.fn();
    exact.scrollIntoView = scroll; exact.querySelector("button,input,a").focus = focus;
    await click(f.p, "Go to the confirm card"); expect(scroll).toHaveBeenCalledWith({ block: "center" }); expect(focus).toHaveBeenCalledOnce();
    await click(f.p, "Apply now"); await until(() => f.p.document.body.dataset.hub === "member");
    expect(f.calls.filter(c => c.init.method === "POST").map(c => c.path)).toEqual(["/api/settings/pending/"+pendingId+"/confirm"]); expect(f.c.setExposed).not.toHaveBeenCalled();
  });
});

describe("M-2921: the connected and held card (spec 1.1 / 1.3)", () => {
  const display = { v: 1, webOrigin: "https://hub.example.test", label: "build-box", hubName: "Acme Hub", ownerLabel: "王小明" };
  const held = (hold: string) => ({ state: "held", hold, memberOrigin: "https://member.example.test", hubId: id, binding: "b".repeat(64) });
  it("connected: titled by the Hub's name, with the owner line and this Fleet's name; 「移除這個連接」 asks once, then removes exactly this pairing", async () => {
    const f = await fixture({ enabled: true, pairing: paired(), display }); await until(() => f.p.root.querySelector(".hub-owner-line"));
    expect(f.p.root.querySelector(".hub-connection-summary").textContent).toContain("Acme Hub");
    expect(f.p.root.querySelector(".hub-owner-line").textContent).toBe("Connected with 王小明's organization account \u00b7 This Fleet is called \u201cbuild-box\u201d");
    expect(f.p.root.querySelector(".hub-rights-line").textContent).toBe("Whether you can share agents or chat depends on what your Hub administrator allows; the Hub's home page shows yours.");   // M-2988 round 2 (option A)
    await click(f.p, "Remove this connection");
    expect(f.p.root.textContent).toContain("Remove the connection to \u201cAcme Hub\u201d? Agents you share will stop answering.");
    expect(f.calls.filter(c => c.path.endsWith("/remove"))).toEqual([]);
    await click(f.p, "Keep"); expect(f.p.root.textContent).not.toContain("Remove the connection to");
    await click(f.p, "Remove this connection"); await click(f.p, "Remove");
    const sent = f.calls.filter(c => c.path.endsWith("/company-join/remove"));
    expect(sent.map(c => JSON.parse(c.init.body))).toEqual([{ hubId: id, binding: "b".repeat(64), address: "https://hub.example.test" }]);
  });
  // S-1496: three controls end or stop the connection; each says what it does and whether it can be undone.
  const WORDS = {
    en: { pause: "Pause: this Fleet gets no new Hub questions and sends no answers until you resume. The connection and what you share are kept.",
      remove: "Remove: ends the connection, stops sharing your agents there, and clears this Hub from this page. It can't be undone: to come back, connect and share your agents again.",
      clear: "Remove: clears this Hub from this page. To come back, connect and share your agents again.",
      revoke: "Revoke: ends the connection and stops sharing your agents there, but keeps this Hub on this page so you can reconnect. Sharing doesn't come back by itself: share your agents again.",
      button: "Revoke connection", ask: "Revoke the connection to Example Hub? Every agent you share there is withdrawn.",
      held: "The Hub ended this Fleet's connection, for example after it moved the address Fleets connect to. Reconnect signs in again with your organization account. Then share your agents again." },
    "zh-TW": { pause: "暫停：恢復之前，這個 Fleet 不會收到 Hub 的新提問，也不會傳送回答。連接和分享設定都會保留。",
      remove: "移除：結束連接，停止在那裡分享你的 Agent，並從這個頁面清除這個 Hub。無法復原：要再使用，需要重新連接並重新分享 Agent。",
      clear: "移除：從這個頁面清除這個 Hub。要再使用，需要重新連接並重新分享 Agent。",
      revoke: "撤銷：結束連接，並停止在那裡分享你的 Agent，但這個頁面會保留這個 Hub，方便重新連接。分享不會自動恢復，需要重新分享 Agent。",
      button: "撤銷連接", ask: "要撤銷與 Example Hub 的連接嗎？你在那裡分享的 Agent 都會撤回。",
      held: "Hub 結束了這個 Fleet 的連接，例如它變更了 Fleet 連接位址之後。按「重新連接」以組織帳號再次登入，然後重新分享你的 Agent。" },
  } as const;
  const lines = (p: AppPage) => Object.fromEntries([...p.root.querySelectorAll(".hub-end-line")].map((e: any) => [e.getAttribute("data-line"), e.textContent]));
  it.each(["en", "zh-TW"] as const)("S-1496 (%s): Pause, Remove and Revoke each have their line; Revoke's question and button use its own name", async language => {
    const w = WORDS[language], f = await fixture({ enabled: true, language, pairing: paired(), display });
    await until(() => f.p.root.querySelector(".hub-connection-settings"));
    expect(lines(f.p)).toEqual({ pauseLine: w.pause, removeLine: w.remove, revokeLine: w.revoke });
    expect(f.p.root.querySelector(".hub-connection-settings .hub-end-line").textContent).toBe(w.revoke);
    f.c.disconnect.mockResolvedValue({ ok: false });
    (globalThis as any).confirm = undefined;   // this test answers the question itself (app-harness.ts)
    fire(button(f.p, w.button), "click"); await until(() => asks.confirmStore.get().queue.length);
    const ask = asks.confirmStore.get().queue[0];
    expect([ask.message, ask.confirmLabel, ask.danger]).toEqual([w.ask, w.button, true]);
    expect(f.c.disconnect).not.toHaveBeenCalled();
    asks.answerConfirm(ask.id, true);
    await until(() => f.c.disconnect.mock.calls.length);
    expect(f.c.disconnect).toHaveBeenCalledOnce();
  });
  it("S-1496: the Remove question opens right under its button row, above the lines", async () => {
    const f = await fixture({ enabled: true, pairing: paired(), display }); await until(() => button(f.p, "Remove this connection"));
    await click(f.p, "Remove this connection");
    const kids = [...f.p.root.querySelector("#hub-connection").childNodes].filter((n: any) => n.nodeType === 1) as any[];
    const at = (cls: string) => kids.findIndex(k => String(k.getAttribute("class")).includes(cls));
    expect(at("hub-remove-ask")).toBeGreaterThan(-1);
    expect(at("hub-remove-ask")).toBeLessThan(at("hub-end-line"));
    expect(kids[at("hub-remove-ask") - 1].getAttribute("class")).toBe("field-row");
  });
  it("S-1496: paused, the card explains the pause itself: no Pause line, Remove keeps its own", async () => {
    const f = await fixture({ pairing: paired("offline"), display }); await until(() => button(f.p, "Resume connection"));
    expect(lines(f.p)).toEqual({ removeLine: WORDS.en.remove });
  });
  it.each(["en", "zh-TW"] as const)("S-1496 (%s): a connection the Hub ended says that agents must be shared again after Reconnect, and what Remove does", async language => {
    const f = await fixture({ enabled: true, language, pairing: held("revoked"), display }); await until(() => f.p.root.querySelector(".hub-revoked-hint"));
    expect(f.p.root.querySelector(".hub-revoked-hint").textContent).toBe(WORDS[language].held);
    expect(lines(f.p)).toEqual({ clearLine: WORDS[language].clear });   // it doesn't say Remove ends what has already ended
  });
  it("an older Hub (no owner or Hub name saved): no owner line; the address stands for the name", async () => {
    const f = await fixture({ enabled: true, pairing: paired(), display: { ...display, hubName: null, ownerLabel: null } }); await until(() => f.p.root.querySelector(".hub-connection-summary"));
    await settle(10);
    expect(f.p.root.querySelector(".hub-owner-line")).toBeNull();
  });
  it.each(["revoked", "rejected", "refused", "expired", "disconnected"])("held (%s): one primary 「重新連接」 for exactly this pairing and its saved address", async hold => {
    const f = await fixture({ enabled: true, pairing: held(hold), display }); await until(() => button(f.p, "Reconnect"));
    expect(button(f.p, "Reconnect").className).toContain("btn-primary");
    expect(f.p.root.querySelector(".hub-held").textContent).toContain("Acme Hub");
    expect(f.p.root.querySelector("#hub-connection").textContent).not.toContain("member.example.test");    // the held card names the Hub, never the member address
    expect(f.p.root.querySelector("#hub-connection h3").textContent).toBe("Acme Hub");
    const open = vi.fn(); vi.stubGlobal("open", open);
    await click(f.p, "Reconnect");
    const sent = f.calls.filter(c => c.path.endsWith("/company-join/reconnect")).map(c => JSON.parse(c.init.body));
    expect(sent).toEqual([{ hubId: id, binding: "b".repeat(64), address: "https://hub.example.test", handoffId: expect.stringMatching(/^[a-f0-9-]{36}$/) }]);
    // the Fleet's own waiting tab, opened in the press, follows exactly that handoff to the Hub's sign-in
    expect(open).toHaveBeenCalledWith("/settings/hub?joinWait=" + sent[0].handoffId + "&joinConsent=1#target=" + encodeURIComponent("https://hub.example.test"), "_blank", "noopener");
  });
  it.each(["unsaved", "unknown_outcome"])("held (%s): no reconnect — that hold keeps its own recovery", async hold => {
    const f = await fixture({ enabled: true, pairing: held(hold), display }); await until(() => f.p.root.querySelector(".hub-held")); await settle(10);
    expect(button(f.p, "Reconnect")).toBeUndefined();
  });
  it("a pairing-code connection (no company-join record): 「重新連接」 opens 其他方式 instead of a request", async () => {
    const f = await fixture({ enabled: true, pairing: held("revoked") }); await until(() => button(f.p, "Reconnect"));
    await click(f.p, "Reconnect");
    expect(f.p.root.querySelector(".hub-connection-manual").open).toBe(true);
    expect(f.calls.filter(c => c.path.endsWith("/reconnect"))).toEqual([]);
  });
  // User decision 2aeecd58 (P6, "one way in"): a Hub that answers it takes company sign-in hides the other join paths.
  const offer = { ok: true, hubName: "Acme Hub", webOrigin: "https://hub.example.test", companyJoin: true, identity: "new", separateHosts: true, suggestedLabel: "box", features: [] };
  async function typeAddress(f: any, value: string) {
    const address = f.p.root.querySelector("#hubCompanyAddress"); address.value = value; fire(address, "input"); await settle(4); fire(address, "blur"); await settle(20);
  }
  it("P6: a Hub that offers organization sign-in hides Other ways; typing another address brings it back", async () => {
    const f = await fixture({ probe: a => a === "https://hub.example.test" ? offer : { ...offer, companyJoin: false } }); await until(() => f.p.root.querySelector("#hubCompanyAddress"));
    expect(f.p.root.querySelector(".hub-connection-manual")).toBeTruthy();
    await typeAddress(f, "hub.example.test");
    expect(f.calls.some(c => c.path.endsWith("/probe"))).toBe(true);
    expect(f.p.root.querySelector(".hub-connection-manual")).toBeNull();
    await typeAddress(f, "other.example.test");
    expect(f.p.root.querySelector(".hub-connection-manual")).toBeTruthy();
  });
  it.each([["no organization sign-in", { ...offer, companyJoin: false }], ["an untrusted certificate", { ok: false, reason: "certificate" }], ["an unreachable Hub", { ok: false, reason: "unreachable" }]])("P6: %s keeps Other ways", async (_label, answer) => {
    const f = await fixture({ probe: () => answer }); await until(() => f.p.root.querySelector("#hubCompanyAddress"));
    await typeAddress(f, "hub.example.test");
    expect(f.calls.some(c => c.path.endsWith("/probe"))).toBe(true);
    expect(f.p.root.querySelector(".hub-connection-manual")).toBeTruthy();
  });
  // Lumen (alpha.4 rehearsal leg P): pressing 「信任這個 Hub 並繼續」 continues straight into company sign-in, so from that press the
  // Hub counts as one that takes company sign-in — Other ways goes. A Hub that then turns out to have no company sign-in brings it back.
  const selfSigned = { ok: false, reason: "certificate", selfSigned: true, trust: { fingerprint: "c".repeat(64), previous: null } };
  const signingIn = { status: 200, body: { ok: true, operation: { operationId: id, state: "awaiting-sign-in", issued: false, outcomeKnown: true, hubOrigin: "https://hub.example.test" } } };
  it.each(["en", "zh-TW"])("P6 + pilot trust (%s): from the trust press, Other ways is hidden while signing in", async language => {
    vi.stubGlobal("open", vi.fn());
    const f = await fixture({ language, probe: () => selfSigned, start: () => signingIn }); await until(() => f.p.root.querySelector("#hubCompanyAddress"));
    await typeAddress(f, "hub.example.test");
    expect(f.p.root.querySelector(".hub-connection-manual")).toBeTruthy();   // untrusted: the page can't tell yet
    await click(f.p, language === "en" ? "Trust this Hub and continue" : "信任這個 Hub 並繼續"); await settle(20);
    expect(f.calls.filter(c => c.path.endsWith("/company-join/start"))).toHaveLength(1);
    expect(f.p.root.querySelector(".hub-connection-manual")).toBeNull();
  });
  it.each([["no organization sign-in", { status: 409, body: { ok: false, error: "incompatible" } }], ["the start fails", { status: 503, body: { ok: false, error: "unavailable" } }], ["the start request throws", "throw"]])("P6 + pilot trust: %s after the trust press brings Other ways back", async (_label, answer: any) => {
    vi.stubGlobal("open", vi.fn());
    const f = await fixture({ probe: () => selfSigned, start: () => answer }); await until(() => f.p.root.querySelector("#hubCompanyAddress"));
    await typeAddress(f, "hub.example.test");
    await click(f.p, "Trust this Hub and continue"); await settle(20);
    expect(f.calls.filter(c => c.path.endsWith("/company-join/start"))).toHaveLength(1);
    expect(f.p.root.querySelector(".hub-connection-manual")).toBeTruthy();
  });
  it("P6 + pilot trust: Cancel the sign-in, then another address — Other ways is back", async () => {
    vi.stubGlobal("open", vi.fn());
    const f = await fixture({ probe: a => a === "https://hub.example.test" ? selfSigned : { ok: false, reason: "unreachable" }, start: () => signingIn }); await until(() => f.p.root.querySelector("#hubCompanyAddress"));
    await typeAddress(f, "hub.example.test"); await click(f.p, "Trust this Hub and continue"); await settle(20);
    expect(f.p.root.querySelector(".hub-connection-manual")).toBeNull();
    await click(f.p, "Cancel"); await until(() => f.p.root.querySelector("#hubCompanyAddress"));
    await typeAddress(f, "other.example.test");
    expect(f.p.root.querySelector(".hub-connection-manual")).toBeTruthy();
  });
});

describe("M-4029 module load recovery", () => {
  it.each(["join", "connection", "legacy join"] as const)("offers a page reload when the %s module fails", async module => {
    const loadFailure = () => { throw new TypeError("module request failed"); };
    if (module !== "connection") vi.doMock("../src/ui/settings-hub-company-join.js", loadFailure);
    else vi.doMock("../src/ui/settings-hub.js", loadFailure);
    try {
      const { p, calls } = await fixture(module === "connection" ? { enabled: true, pairing: paired() } : { legacy: module === "legacy join" });
      const card = module === "legacy join" ? ".hub-membership-settings" : "#hub-connection";
      const reload = vi.fn();
      p.window.location.reload = reload;
      await until(() => p.root.querySelector(card + " [role=alert]"));
      expect(p.root.querySelectorAll(card + " .skeleton")).toHaveLength(0);
      const before = calls.length;
      await click(p, "Reload the page");
      expect(reload).toHaveBeenCalledOnce();
      expect(calls.slice(before)).toEqual([]);
    } finally {
      vi.doUnmock("../src/ui/settings-hub-company-join.js");
      vi.doUnmock("../src/ui/settings-hub.js");
    }
  });
});
