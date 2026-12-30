/**
 * #1939 S2b: the "Authorize this browser" line (under the composer, and in the session menu), as rendered against a fake
 * /ui/authorization: verified (until when), waiting for the card (with its countdown), "Not verified · Authorize this
 * browser", every reason it can't be authorized here (the switch off links to Settings → Web), the refusals an ask can get,
 * and the temporary public link (says why, never asks). Guests get their own status and can ask for their own DM card.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

async function flush(turns = 8) {
  if (!vi.isFakeTimers()) { await settle(turns); return; }
  for (let i = 0; i < turns; i++) await vi.advanceTimersByTimeAsync(1);
}
async function drain<T>(promise: Promise<T>): Promise<T> {
  if (!vi.isFakeTimers()) return promise;
  let done = false;
  const markDone = () => { done = true; };
  promise.then(markDone, markDone);
  for (let i = 0; i < 64 && !done; i++) await vi.advanceTimersByTimeAsync(1);
  return promise;
}
function useFakeClock(iso = "2026-12-14T23:59:59.950Z") {
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.setSystemTime(Date.parse(iso));
}

let p: AppPage, state: any, askAnswer: any, signedOut = false;
let sent: Array<{ method: string; path: string }> = [];
const realFetch = (globalThis as any).fetch;
const fakeFetch = async (path: string, init: { method?: string } = {}) => {
  const method = init.method ?? "GET";
  sent.push({ method, path });
  if (path === "/ui/authorization" && method === "POST") return { ok: askAnswer.ok, status: 200, json: async () => askAnswer };
  if (path === "/ui/authorization") return signedOut ? { ok: false, status: 401, json: async () => ({ error: "unauthorized" }) } : { ok: true, status: 200, json: async () => state };
  return { ok: true, status: 200, json: async () => ({}) };
};
beforeAll(() => { p = page({ url: "http://127.0.0.1:19280/ui/chat/alpha" }); (globalThis as any).fetch = fakeFetch; });
afterAll(() => { p.restore(); (globalThis as any).fetch = realFetch; });
beforeEach(() => { sent = []; signedOut = false; askAnswer = { ok: true, expiresInMs: 300_000 }; });
afterEach(async () => {
  await drain(p.unmount());
  if (vi.isFakeTimers()) await flush(2);
  vi.useRealTimers();
  p.document.body.removeAttribute("data-public-link");
  p.document.body.removeAttribute("data-tier");
});

async function chip(st: any) {
  state = st;
  const { AuthorizeChip, resetWebAuthorization } = await import("/assets/web-authorize.js");
  resetWebAuthorization();                                                               // each case is its own page load
  await drain(p.unmount());
  await drain(p.mount(h(AuthorizeChip, {})));
  await flush(8);
  return p.root.querySelector(".webauth-chip") as any;
}

describe("this browser's authorization line", () => {
  it("verified: says until when", async () => {
    const c = await chip({ state: "verified", until: Date.now() + 3_600_000 });               // an hour ahead: never a fixed date (it expired 2026-10-20 09:00 UTC)
    expect(c.dataset.state).toBe("verified");
    expect(c.textContent).toMatch(/Verified · speaks as you until /);
    expect(c.querySelector("button")).toBeNull();
  });
  it.each(["admin", "guest"])("%s sees the same button, POST and pending card", async tier => {
    p.document.body.setAttribute("data-tier", tier);
    const c = await chip({ state: "none", reason: "not_authorized" });
    const btn = c.querySelector("button");
    expect(btn.textContent).toBe("Authorize this browser");
    fire(btn, "click"); await settle(8);
    expect(sent.filter(s => s.method === "POST").map(s => s.path)).toEqual(["/ui/authorization"]);
    const after = p.root.querySelector(".webauth-chip") as any;
    expect(after.dataset.state).toBe("pending");
    expect(after.textContent).toContain("Sent — confirm it in your DM within 5 minutes.");
    expect(after.textContent).toMatch(/Waiting for your Confirm in Discord or Telegram \(\d:\d\d\)/);
  });
  it("an end that isn't today says the day too (an authorization lasts up to 48 h)", async () => {
    useFakeClock("2026-12-14T23:59:59.950Z");
    const later = new Date(Date.now() + 2 * 86_400_000);
    const c = await chip({ state: "verified", until: later.getTime() });
    expect(c.textContent).toContain(later.toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }));
  });
  it("once the card is decided, 'Sent —' goes with it (the next poll's answer is verified)", async () => {
    useFakeClock();
    const c = await chip({ state: "none", reason: "not_authorized" });
    fire(c.querySelector("button"), "click");
    await flush(4);
    expect(p.root.querySelector(".webauth-chip").textContent).toContain("Sent —");
    state = { state: "verified", until: Date.now() + 3_600_000 };
    // The 3 000 ms interval was armed during flush above, so 2 900 ms is strictly before its first tick.
    await vi.advanceTimersByTimeAsync(2_900);
    expect(p.root.querySelector(".webauth-chip").dataset.state).toBe("pending");
    await vi.advanceTimersByTimeAsync(100); await flush(4);
    const after = p.root.querySelector(".webauth-chip") as any;
    expect(after.dataset.state).toBe("verified");
    expect(after.textContent).not.toContain("Sent —");
  });
  it("#2126 P3: 'Verified · until X' is read again at X: a page left open says Not verified after it ends", async () => {
    useFakeClock();
    const until = Date.now() + 1_500;
    await chip({ state: "verified", until });
    expect(p.root.querySelector(".webauth-chip").dataset.state).toBe("verified");
    state = { state: "none", reason: "authorization_expired" };
    const reads = sent.filter((s) => s.path === "/ui/authorization").length;
    // web-authorize schedules the re-read at until + 1 000 ms.
    const beforeFire = until + 1_000 - Date.now() - 1;
    expect(beforeFire).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(beforeFire);
    expect(sent.filter((s) => s.path === "/ui/authorization").length).toBe(reads);
    await vi.advanceTimersByTimeAsync(1); await flush(4);
    expect(sent.filter((s) => s.path === "/ui/authorization").length).toBe(reads + 1);
    expect(p.root.querySelector(".webauth-chip").dataset.state).toBe("none");
    expect(p.root.querySelector(".webauth-chip button").textContent).toBe("Authorize this browser");
  });
  it("signed out while a card waits (Not me): the next poll answers 401 and the line goes", async () => {
    useFakeClock();
    await chip({ state: "pending", expiresInMs: 200_000 });
    signedOut = true;
    await vi.advanceTimersByTimeAsync(2_900);
    expect(p.root.querySelector(".webauth-chip")).not.toBeNull();
    await vi.advanceTimersByTimeAsync(100); await flush(4);
    expect(p.root.querySelector(".webauth-chip")).toBeNull();
  });
  it("an authorization that ran out offers the button again", async () => {
    const c = await chip({ state: "none", reason: "authorization_expired" });
    expect(c.querySelector("button").textContent).toBe("Authorize this browser");
  });
  it.each([
    ["rate_limited", { ok: false, refusal: "rate_limited", retryAfterMs: 25 * 60_000 }, "Three requests this hour — try again in 25 min."],
    ["pending", { ok: false, refusal: "pending" }, "A request is already waiting in your DM."],
    ["dm_unavailable", { ok: false, refusal: "dm_unavailable" }, "Couldn't send you a DM. Open your DMs with the bot, then try again."],
    ["a §3 reason", { ok: false, refusal: "not_admin" }, "Your account is not a fleet admin here."],
  ])("an ask refused (%s) says why", async (_n, answer, text) => {
    const c = await chip({ state: "none", reason: "not_authorized" });
    askAnswer = answer;
    fire(c.querySelector("button"), "click"); await settle(8);
    expect(p.root.querySelector(".webauth-chip [role=status]").textContent).toBe(text);
  });
  it("S-356: three lines waiting on one card share one 3 s read and one 1 s countdown, paused while the tab is hidden", async () => {
    const timers: Array<{ ms: number; fn: () => void; cleared: boolean }> = [];
    const realSet = globalThis.setInterval, realClear = globalThis.clearInterval;
    (globalThis as any).setInterval = (fn: () => void, ms: number) => (ms === 1000 || ms === 3000 ? (timers.push({ ms, fn, cleared: false }), -timers.length) : realSet(fn, ms));
    (globalThis as any).clearInterval = (id: any) => (typeof id === "number" && id < 0 ? (timers[-id - 1].cleared = true) : realClear(id));
    let hidden = false;
    Object.defineProperty(p.document, "hidden", { configurable: true, get: () => hidden });
    try {
      state = { state: "pending", expiresInMs: 200_000 };
      const { AuthorizeChip, resetWebAuthorization } = await import("/assets/web-authorize.js");
      resetWebAuthorization(); await p.unmount();
      await p.mount(h("div", null, h(AuthorizeChip, {}), h(AuthorizeChip, {}), h(AuthorizeChip, {}))); await settle(8);
      expect(p.root.querySelectorAll('.webauth-chip[data-state="pending"]').length).toBe(3);
      const live = () => timers.filter(t => !t.cleared);
      expect(live().map(t => t.ms).sort()).toEqual([1000, 3000]);
      const reads = () => sent.filter(r => r.method === "GET" && r.path === "/ui/authorization").length;
      const poll = live().find(t => t.ms === 3000)!;
      let before = reads(); poll.fn(); await settle(5);
      expect(reads()).toBe(before + 1);                                                   // one read for the three lines
      hidden = true; before = reads(); poll.fn(); poll.fn(); await settle(5);
      expect(reads()).toBe(before);
      hidden = false; fire(p.document as any, "visibilitychange", { bubbles: false }); await settle(5);
      expect(reads()).toBe(before + 1);
      state = { state: "verified", until: Date.now() + 3_600_000 };
      poll.fn(); await settle(8);
      expect(live()).toEqual([]);                                                         // decided: both stop
    } finally {
      (globalThis as any).setInterval = realSet; (globalThis as any).clearInterval = realClear;
      delete (p.document as any).hidden;
    }
  });
  it("pending: the countdown", async () => {
    const c = await chip({ state: "pending", expiresInMs: 125_000 });
    expect(c.textContent).toMatch(/Waiting for your Confirm in Discord or Telegram \(2:0\d\)/);
  });
  it.each([
    ["disabled", "Not verified: Web authority is turned off.", true],
    ["loopback_only", "Not verified: Only the AgEnD computer can authorize, and this browser is not on it.", true],
    ["no_account", "Not verified: This browser has no chat-account identity. Open General in Telegram or Discord and send /web to sign in as your account.", false],
    ["not_admin", "Not verified: Your account is not a fleet admin here.", false],
    ["token_rotated", "Not verified: The dashboard's token changed: sign in again.", false],
    ["something_new", "Not verified: This browser can't be authorized here.", false],
  ])("can't be authorized here (%s): says why, never offers the button", async (reason, text, settings) => {
    const c = await chip({ state: "none", reason });
    expect(c.textContent.trim()).toBe(settings ? `${text} Settings` : text);
    expect(c.querySelector("button")).toBeNull();
    expect(c.querySelector('a[href="/settings/access#webAuthority"]') !== null).toBe(settings);
  });
  it("M-3864 (#4583): in zh-TW the reason follows the full-width colon of its own sentence, not an English one", async () => {
    const { setLang } = await import("/assets/app-i18n.js") as any;
    setLang("zh-TW");
    try {
      const c = await chip({ state: "none", reason: "no_account" });
      expect(c.textContent.trim()).toMatch(/^未驗證：這個瀏覽器沒有聊天帳號身分。/);
      expect(c.textContent).not.toContain("未驗證: ");
    } finally { setLang("en"); }
  });
  // §0.3: over the public link the server answers too — Authorize while its link's option is on, why not while it is off.
  it("the temporary public link: asks the server like any page — the option off says how to turn it on (no Settings link: not over the link)", async () => {
    p.document.body.setAttribute("data-public-link", "1");
    const c = await chip({ state: "none", reason: "quick_link_off" });
    expect(c.textContent).toBe("Not verified: Over the temporary public link: turn on \"Also over the temporary public link\" in Settings → Access & security on the AgEnD computer.");
    expect(c.querySelector('a[href="/settings/web"]')).toBeNull();
    expect(sent.filter(s => s.path === "/ui/authorization").length).toBe(1);
    const off = await chip({ state: "none", reason: "loopback_only" });
    expect(off.querySelector('a[href="/settings/web"]'), "#2525 review: no Settings link over the link").toBeNull();
  });
  it("the temporary public link with its option on: Authorize, as on this computer", async () => {
    p.document.body.setAttribute("data-public-link", "1");
    const c = await chip({ state: "none", reason: "not_authorized" });
    expect(c.querySelector("button")?.textContent).toBe("Authorize this browser");
  });
  it("one read per page load: a second line (the session menu's) and coming back read nothing", async () => {
    const c = await chip({ state: "verified", until: Date.now() + 3_600_000 });               // an hour ahead: never a fixed date (it expired 2026-10-20 09:00 UTC)
    expect(c).not.toBeNull();
    const { AuthorizeChip } = await import("/assets/web-authorize.js");
    sent.length = 0;
    await p.unmount();
    await p.mount(h(AuthorizeChip, {})); await settle(8);
    expect(p.root.querySelector(".webauth-chip").dataset.state).toBe("verified");
    expect(sent.filter(s => s.path === "/ui/authorization")).toEqual([]);
  });
  it("the guest composer offers authorization and never displays the administrator badge", async () => {
    p.document.body.setAttribute("data-tier", "guest");
    const { ComposerAuth, resetWebAuthorization } = await import("/assets/web-authorize.js");
    for (const authorized of [false, true]) {
      resetWebAuthorization();
      state = authorized ? { state: "guest-authorized", until: Date.now() + 3600000 } : { state: "none", reason: "not_authorized" };
      await p.mount(h(ComposerAuth, {}));
      await flush();
      expect(p.root.textContent).toContain(authorized ? "Authorized guest" : "Authorize");
      expect(p.root.querySelector('[data-state="verified"]')).toBeNull();
      expect(p.root.querySelector(authorized ? ".webauth-tip" : ".webauth-row .note")?.textContent)
        .toContain(authorized ? "Authorized guest · speaks as you until" : "Not verified");
      await p.unmount();
    }
  });
  it("a guest has the shared session status without Settings or host rebind", async () => {
    p.document.body.setAttribute("data-tier", "guest");
    const active = await chip({ state: "guest-authorized", until: Date.now() + 3600000 });
    expect(active.querySelector(".webauth-ok").textContent).toContain("Authorized guest · speaks as you until");
    for (const reason of ["disabled", "loopback_only", "host_sign_in"]) {
      const blocked = await chip({ state: "none", reason });
      expect(blocked.querySelector("a")).toBeNull();
      expect(blocked.querySelector("button")).toBeNull();
    }
  });
  it("a guest can ask for its own DM card", async () => {
    p.document.body.setAttribute("data-tier", "guest");
    const c = await chip({ state: "none", reason: "not_authorized" });
    expect(c?.textContent).toContain("Authorize");
    expect(sent.filter(s => s.path === "/ui/authorization")).toHaveLength(1);
  });
});
