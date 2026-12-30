/**
 * The composer's row (#2215, the user's request, 2026-10-19): this browser's web authority in a few words, sharing one row
 * with the key hint — what each state would say at length is in its tooltip and accessible name, and a tap shows it.
 * - Verified: "✓ Verified" only; when it ends is in the tooltip, the accessible name and the bubble a tap opens.
 * - Not verified: "Not verified · Authorize" (the button's tooltip and name say what it does); pressing it asks once,
 *   and what it answered is said in the row, in the hint's place — never laid over the composer (#2216 review).
 * - Waiting: the short countdown; the ask in its tooltip.
 * - Why it can't be authorized: "Not verified" with the reason in its tooltip and for screen readers; the switch off
 *   links to Settings → Web.
 * - The temporary public link: its sentence; a guest uses the same authorization row.
 * - The chat's dock: one row, the authority before the hint.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let p: AppPage, state: any, askAnswer: any;
let sent: Array<{ method: string; path: string }> = [];
const realFetch = (globalThis as any).fetch;
const fakeFetch = async (path: string, init: { method?: string } = {}) => {
  const method = init.method ?? "GET";
  sent.push({ method, path });
  if (path === "/ui/authorization" && method === "POST") return { ok: askAnswer.ok, status: 200, json: async () => askAnswer };
  if (path === "/ui/authorization") return { ok: true, status: 200, json: async () => state };
  return { ok: true, status: 200, json: async () => ({}) };
};
beforeAll(() => { p = page({ url: "http://127.0.0.1:19280/ui/chat/alpha" }); (globalThis as any).fetch = fakeFetch; });
afterAll(() => { p.restore(); (globalThis as any).fetch = realFetch; });
beforeEach(() => { sent = []; askAnswer = { ok: true, expiresInMs: 300_000 }; });
afterEach(async () => { await p.unmount(); p.document.body.removeAttribute("data-public-link"); p.document.body.removeAttribute("data-tier"); });

async function row(st: any) {
  state = st;
  const { ComposerAuth, resetWebAuthorization } = await import("/assets/web-authorize.js");
  resetWebAuthorization();
  await p.unmount();
  await p.mount(h(ComposerAuth, {}));
  await settle(8);
  return p.root.querySelector(".webauth-row") as any;
}
const tip = () => p.root.querySelector(".webauth-tip") as any;
const UNTIL = /speaks as you until \S/;

describe("the composer row's authority: a few words, the rest in its tooltip", () => {
  it("verified: '✓ Verified' only; until when is in the tooltip, the accessible name and the bubble a tap opens", async () => {
    const r = await row({ state: "verified", until: Date.now() + 3_600_000 });
    const ok = r.querySelector("button.webauth-ok");
    expect([r.dataset.state, ok.textContent, UNTIL.test(ok.getAttribute("title")), UNTIL.test(ok.getAttribute("aria-label")), ok.getAttribute("aria-expanded")])
      .toEqual(["verified", "✓ Verified", true, true, "false"]);
    expect([tip().hidden, ok.getAttribute("aria-controls") === tip().id]).toEqual([true, true]);
    fire(ok, "click"); await settle(4);
    expect([tip().hidden, UNTIL.test(tip().textContent), ok.getAttribute("aria-expanded")]).toEqual([false, true, "true"]);
    fire(ok, "click"); await settle(4);
    expect(tip().hidden).toBe(true);
    fire(ok, "click"); await settle(4); fire(ok, "blur"); await settle(4);
    expect(tip().hidden).toBe(true);                                                    // tapping elsewhere closes it
    fire(ok, "click"); await settle(4); fire(ok, "keydown", { key: "Escape" }); await settle(4);
    expect(tip().hidden).toBe(true);                                                    // and Escape
  });
  it("a bubble left open is closed by a state change: back to verified later, it is not open by itself", async () => {
    await row({ state: "verified", until: Date.now() + 1_500 });
    fire(p.root.querySelector("button.webauth-ok"), "click"); await settle(4);
    expect(tip().hidden).toBe(false);
    state = { state: "none", reason: "authorization_expired" };
    await new Promise((r) => setTimeout(r, 2_800)); await settle(8);                      // re-read at its end
    expect(p.root.querySelector(".webauth-row").dataset.state).toBe("none");
    state = { state: "verified", until: Date.now() + 3_600_000 };
    fire(p.root.querySelector("button.webauth-ask"), "click"); await settle(8);           // asked again; the next read says verified
    await new Promise((r) => setTimeout(r, 3_100)); await settle(8);
    expect([p.root.querySelector(".webauth-row").dataset.state, tip().hidden]).toEqual(["verified", true]);
  });
  it("not verified: 'Authorize' asks once; 'Sent —' is in the bubble (open), and the countdown in the row", async () => {
    const r = await row({ state: "none", reason: "not_authorized" });
    const btn = r.querySelector("button.webauth-ask");
    expect([btn.textContent, btn.getAttribute("title"), btn.getAttribute("aria-label")])
      .toEqual(["Authorize", "Not verified: authorize this browser to speak as you", "Not verified: authorize this browser to speak as you"]);
    expect(r.textContent).toBe("Not verified ·Authorize");                              // the state, then the button (its name says both)
    fire(btn, "click"); await settle(8);
    expect(sent.filter(s => s.method === "POST").map(s => s.path)).toEqual(["/ui/authorization"]);
    const after = p.root.querySelector(".webauth-row") as any;
    expect(after.dataset.state).toBe("pending");
    expect(after.querySelector(".note").textContent).toMatch(/^Waiting for your Confirm \(\d:\d\d\)$/);
    expect(after.querySelector(".note").getAttribute("title")).toMatch(/^Waiting for your Confirm in Discord or Telegram \(\d:\d\d\) — Sent — confirm it in your DM within 5 minutes\.$/);
    const said = after.querySelector(".webauth-notice");
    expect([said.textContent, said.getAttribute("role"), tip()]).toEqual(["Sent — confirm it in your DM within 5 minutes.", "status", null]);   // in the row, no bubble
  });
  it("a refused ask says why in the row", async () => {
    askAnswer = { ok: false, refusal: "dm_unavailable" };
    const r = await row({ state: "none", reason: "not_authorized" });
    fire(r.querySelector("button"), "click"); await settle(8);
    expect([p.root.querySelector(".webauth-notice").textContent, tip()]).toEqual(["Couldn't send you a DM. Open your DMs with the bot, then try again.", null]);
  });
  it("can't be authorized here: 'Not verified', a tap shows the reason (#2889); the switch off links to Settings → Web", async () => {
    const off = await row({ state: "none", reason: "disabled" });
    const why = off.querySelector("button.webauth-why");
    expect([why.textContent, why.getAttribute("title"), why.getAttribute("aria-label"), why.getAttribute("aria-controls") === tip().id, tip().hidden,
      off.querySelector('a[href="/settings/access#webAuthority"]')?.textContent])
      .toEqual(["Not verified", "Web authority is turned off.", "Not verified: Web authority is turned off.", true, true, "Settings"]);
    const admin = await row({ state: "none", reason: "not_admin" });
    expect([admin.querySelector("button.webauth-why").getAttribute("title"), admin.querySelector("a")]).toEqual(["Your account is not a fleet admin here.", null]);
  });
  // §0.3: the public link's row is the server's state like any other (its option off: why, in the tooltip; on: Authorize).
  it("the temporary public link: the option off says why (in the tooltip, no Settings link); on, Authorize; a guest has the same action", async () => {
    p.document.body.setAttribute("data-public-link", "1");
    const off = await row({ state: "none", reason: "quick_link_off" });
    const why = "Over the temporary public link: turn on \"Also over the temporary public link\" in Settings → Access & security on the AgEnD computer.";
    expect([off.dataset.state, off.querySelector("button.webauth-why")?.getAttribute("title"), off.querySelector("a")]).toEqual(["none", why, null]);
    // #2525 review: the switch and "Only this computer" are changed on this computer — no Settings link over the link.
    const disabled = await row({ state: "none", reason: "disabled" });
    expect(disabled.querySelector('a[href="/settings/web"]')).toBeNull();
    const on = await row({ state: "none", reason: "not_authorized" });
    expect(on.querySelector("button.webauth-ask")?.textContent).toBe("Authorize");
    p.document.body.removeAttribute("data-public-link");
    p.document.body.setAttribute("data-tier", "guest");
    const guest = await row({ state: "none", reason: "not_authorized" });
    expect(guest.querySelector("button.webauth-ask")?.textContent).toBe("Authorize");
    expect(guest.textContent).toContain("Not verified");
  });
});

// #2889 (the user, hmsg-769c60a4): on a phone the reason was only in a tooltip, and touch has no hover.
describe("#2889: a tap on 'Not verified' shows why it can't be authorized here", () => {
  const REASONS: Array<[string, string]> = [
    ["no_account", "This browser has no chat-account identity. Open General in Telegram or Discord and send /web to sign in as your account."],
    ["not_admin", "Your account is not a fleet admin here."],
    ["public_link", "This sign-in can't be authorized over this link."],
    ["named_link_off", "Over your named link: turn on \"Also over my named link\" in Settings → Access & security on the AgEnD computer."],
    ["disabled", "Web authority is turned off."],
    ["token_rotated", "The dashboard's token changed: sign in again."],
    ["something_new", "This browser can't be authorized here."],
  ];
  for (const [reason, text] of REASONS) {
    it(`${reason}: a tap opens it, a second tap closes it`, async () => {
      const r = await row({ state: "none", reason });
      const btn = r.querySelector("button.webauth-why");
      expect([btn.getAttribute("aria-label"), btn.getAttribute("aria-expanded"), tip().hidden]).toEqual([`Not verified: ${text}`, "false", true]);
      fire(btn, "click"); await settle(4);
      expect([tip().hidden, tip().textContent, tip().getAttribute("role"), btn.getAttribute("aria-expanded")]).toEqual([false, text, "tooltip", "true"]);
      fire(btn, "click"); await settle(4);
      expect([tip().hidden, btn.getAttribute("aria-expanded")]).toEqual([true, "false"]);
    });
  }
  it("closes on a tap elsewhere, even where the tapped button never took focus (Safari); a tap on it doesn't", async () => {
    const r = await row({ state: "none", reason: "no_account" });
    const btn = r.querySelector("button.webauth-why");
    fire(btn, "click"); await settle(4);
    fire(btn, "pointerdown"); await settle(4);
    expect(tip().hidden).toBe(false);                                                   // its own tap is the toggle's
    fire(p.document.body, "pointerdown"); await settle(4);
    expect(tip().hidden).toBe(true);
    fire(btn, "click"); await settle(4); fire(p.document.body, "focusin"); await settle(4);
    expect(tip().hidden).toBe(true);                                                    // the message box taking focus
    fire(btn, "click"); await settle(4); fire(btn, "blur"); await settle(4);
    expect(tip().hidden).toBe(true);
  });
  it("a key typed anywhere else closes it (typing in the message box); a key on it doesn't", async () => {
    const r = await row({ state: "none", reason: "public_link" });
    const btn = r.querySelector("button.webauth-why");
    fire(btn, "click"); await settle(4);
    fire(btn, "keydown", { key: "Tab" }); await settle(4);
    expect(tip().hidden).toBe(false);
    fire(p.document.body, "keydown", { key: "h" }); await settle(4);
    expect(tip().hidden).toBe(true);
  });
  it("Escape closes it, from the button or anywhere; closed, nothing is left listening", async () => {
    const r = await row({ state: "none", reason: "not_admin" });
    const btn = r.querySelector("button.webauth-why");
    const base = (p.document as any).listenerCount("pointerdown");
    fire(btn, "click"); await settle(4);
    expect((p.document as any).listenerCount("pointerdown")).toBe(base + 1);
    const esc = fire(btn, "keydown", { key: "Escape" }); await settle(4);
    expect([tip().hidden, esc.propagationStopped]).toEqual([true, true]);
    fire(btn, "click"); await settle(4); fire(p.document.body, "keydown", { key: "Escape" }); await settle(4);
    expect([tip().hidden, (p.document as any).listenerCount("pointerdown")]).toEqual([true, base]);
  });
  it("the Settings link stays beside it where the reason is fixable; over the public link too (M-3278)", async () => {
    const r = await row({ state: "none", reason: "loopback_only" });
    expect([r.querySelector("button.webauth-why")?.textContent, r.querySelector('a[href="/settings/access#webAuthority"]')?.textContent]).toEqual(["Not verified", "Settings"]);
    p.document.body.setAttribute("data-public-link", "1");
    const pub = await row({ state: "none", reason: "disabled" });
    // M-3278 (decision 7933bf90): the Web authority card is reachable over the link too, so the fix link stays.
    expect([pub.querySelector("button.webauth-why")?.textContent, pub.querySelector('a[href="/settings/access#webAuthority"]')?.textContent]).toEqual(["Not verified", "Settings"]);
  });
  it("the not-authorized row is unchanged: no bubble, the Authorize button", async () => {
    const r = await row({ state: "none", reason: "authorization_expired" });
    expect([r.querySelector("button.webauth-why"), tip(), r.querySelector("button.webauth-ask")?.textContent]).toEqual([null, null, "Authorize"]);
  });
});
