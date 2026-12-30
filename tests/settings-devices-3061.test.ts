/**
 * Refs #3061 (P2a, P2b): Settings → Access & security → Sign-in & authorization → "Devices & sign-in" (src/ui/settings-devices.js),
 * as rendered. P2b (the last describe): the signed-in devices — this one marked, how each was approved, whether its owner is
 * verified, when it was last active — a Sign out for the others that only the owner gets (the server decides; a disabled
 * button is the page saying so), its confirmation and answers, and the QR link (?approve=<code>) that opens the dialog with
 * the code filled in. P2a, as rendered:
 *  - a fleet with a chat connection (the server says webOnly: false): no card;
 *  - not the verified owner (the server's `owner: false`): the card, its explanation, a DISABLED "Add device" and the line
 *    saying who can;
 *  - the owner: "Add device" opens the dialog; Continue waits for 8 characters; it looks the code up (POST /ui/devices/lookup)
 *    and shows who is asking — the label, the code, whether it came from this computer or the network, its address, the time
 *    left — what is and is not granted, and that approving copies nothing; Allow / Deny post the decision for that code;
 *  - the answers: nothing waits with that code (404), a pause (429, as words), already decided (409), the owner's authority
 *    gone (403 — and the card reads its state again); a request that runs out while it is on screen goes back to the field;
 *  - zh-TW follows.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { buildSettingsImpactSchema } from "../src/instance-config-impact.js";

const schema = buildSettingsImpactSchema();
let p: AppPage, devices: any, chat = false;
let sent: Array<{ method: string; path: string; body: any }> = [];
let answers: Record<string, { status: number; body: any }> = {};
const realFetch = (globalThis as any).fetch;
const REQUEST = { code: "ABCD-EFGH", label: "Chrome on Android", peer: "network", address: "192.168.1.23", expiresAt: 0, state: "pending" };
const fakeFetch = async (path: string, init: { method?: string; body?: string } = {}) => {
  const method = init.method ?? "GET";
  sent.push({ method, path, body: init.body ? JSON.parse(init.body) : undefined });
  const preset = answers[`${method} ${path}`];
  if (preset) return { ok: preset.status < 300, status: preset.status, json: async () => preset.body };
  const body = (() => {
    if (method === "POST" && path === "/ui/devices/lookup") return { request: { ...REQUEST, expiresAt: Date.now() + 240_000 } };
    if (method === "POST" && path.startsWith("/ui/devices/")) return { request: { ...REQUEST, state: path.endsWith("approve") ? "approved" : "denied" } };
    if (method !== "GET") return { ok: true };
    if (path === "/ui/devices") return devices;
    if (path === "/ui/outside") return { webOnly: true, here: true, enrolled: false, enrolledAt: null, outside: false, pausedForMs: 0, link: null };
    if (path === "/api/settings/web-authority") return { state: { enabled: true, loopbackOnly: false, epoch: 1 }, configured: {}, hours: { min: 1, max: 48, default: 48 }, lanHosts: [], authorized: [] };
    if (path === "/api/settings/guests") return { enabled: false, chat: true, instances: [], connections: [], guests: [] };
    if (path === "/api/settings/schema") return schema;
    if (path === "/api/settings/fleet/raw") return { defaults: { locale: "en" }, instances: {}, ...(chat ? { channels: [{ type: "telegram", id: "telegram" }] } : {}), web: {} };
    if (path === "/api/settings/classic") return { channels: {}, defaults: {} };
    if (path === "/api/settings/connections") return [];
    if (path === "/api/fleet") return { version: "2.3.5", instances: [] };
    return [];
  })();
  return { ok: true, status: 200, json: async () => body };
};
beforeAll(() => { p = page({ url: "http://127.0.0.1:19280/settings/access" }); (globalThis as any).fetch = fakeFetch; });
afterAll(() => { p.restore(); (globalThis as any).fetch = realFetch; });
beforeEach(() => { sent = []; answers = {}; chat = false; });
afterEach(async () => { await p.unmount(); });

async function open(state: Record<string, unknown> = { webOnly: true, owner: true }) {
  devices = state;
  const { SettingsPanel } = await import("/ui/js/panel-settings.js");
  await p.unmount();
  await p.mount(h(SettingsPanel, { route: { panel: "settings", section: "access" }, navKey: "settings:access" }));
  await settle(14);
  const $ = (sel: string) => p.root.querySelector(sel) as any;
  const click = async (el: any) => { fire(el, "click"); await settle(8); };
  const type = async (el: any, v: string) => { el.value = v; fire(el, "input"); await settle(); };
  const posts = () => sent.filter(s => s.method === "POST" && s.path.startsWith("/ui/devices")).map(s => [s.path, s.body]);
  const text = (el: any) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
  return { $, click, type, posts, text };
}
/** Add device → type a code → Continue: the confirm screen. */
async function toConfirm() {
  const w = await open();
  await w.click(w.$("#devicesAdd"));
  await w.type(w.$("#devCodeInput"), "abcd-efgh");
  await w.click(w.$("#devFind"));
  return w;
}

describe("#3061 P2a: the helpers", () => {
  it("a pause as words, the time left as m:ss", async () => {
    const { pauseWords, leftClock } = await import("/ui/js/settings-devices.js");
    expect([pauseWords(120_000), pauseWords(60_000), pauseWords(1), pauseWords(5 * 60_000)]).toEqual(["2 minutes", "1 minute", "1 minute", "5 minutes"]);
    expect([leftClock(240_000), leftClock(59_001), leftClock(0), leftClock(-5000), leftClock(300_000)]).toEqual(["4:00", "1:00", "0:00", "0:00", "5:00"]);
  });
});

describe("#3061 P2a: Settings → Devices & sign-in", () => {
  it("a failed read: no card (a fleet with a chat connection has one now: the describe at the end)", async () => {
    answers["GET /ui/devices"] = { status: 503, body: { error: "down" } };
    expect((await open()).$("#devicesCard")).toBeNull();
  });

  it("not the verified owner: the card and its words, a disabled Add device, and who can", async () => {
    const w = await open({ webOnly: true, owner: false });
    expect(w.text(w.$("#devicesCard h3"))).toBe("Devices & sign-in");
    expect(w.text(w.$("#devicesLead"))).toBe("Sign in a new device with an 8-character code. You approve it here, on a device that is already signed in as the owner.");
    expect(w.text(w.$("#devicesNoCopy"))).toBe("Approving does not copy this device's sign-in. The new device gets a session of its own.");
    expect(w.text(w.$("#devicesOwnerOnly"))).toBe("Only a device whose owner is verified can add a device. Use the AgEnD computer, or sign in with the authenticator app.");
    expect(w.$("#devicesAdd").disabled).toBe(true);
    await w.click(w.$("#devicesAdd"));
    expect(w.$("#devLead")).toBeNull();                                                   // no dialog opened
  });

  it("the card sits right after Owner verification, before the sign-in session settings", async () => {
    const w = await open();
    const order = [...p.root.querySelectorAll("section.card")].map((e: any) => e.id || (e.className || "").split(" ").find((c: string) => c.startsWith("s-access-session")) || "");
    expect(order.indexOf("outsideCard")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("devicesCard")).toBe(order.indexOf("outsideCard") + 1);
    expect(w.$("#devicesAdd").disabled).toBe(false);
  });

  it("the owner: Add device → the code field (Continue waits for 8 characters) → the confirm screen: who asks, what is granted, nothing is copied", async () => {
    const w = await open();
    expect(w.$("#devicesOwnerOnly")).toBeNull();
    await w.click(w.$("#devicesAdd"));
    expect(w.text(w.$(".dlg-title"))).toBe("Add device");
    expect(w.text(w.$("#devLead"))).toBe("On the new device, choose “Sign in with another device”, then enter the code it shows.");
    expect(w.$("#devFind").disabled).toBe(true);
    await w.type(w.$("#devCodeInput"), "abcd-efg");
    expect(w.$("#devFind").disabled).toBe(true);                                          // seven characters
    await w.type(w.$("#devCodeInput"), "abcd-efgh");
    expect(w.$("#devFind").disabled).toBe(false);
    await w.click(w.$("#devFind"));
    expect(w.posts()).toEqual([["/ui/devices/lookup", { code: "abcd-efgh" }]]);
    expect(w.text(w.$("#devConfirmLead"))).toBe("Allow this device to sign in?");
    expect([w.text(w.$("#devLabel")), w.text(w.$("#devCodeShown")), w.text(w.$("#devFrom")), w.text(w.$("#devAddress"))])
      .toEqual(["Chrome on Android", "ABCD-EFGH", "The network (LAN or tailnet)", "192.168.1.23"]);
    expect(w.text(w.$("#devLeft"))).toMatch(/^[34]:\d\d$/);
    expect(w.text(w.$("#devGrants"))).toBe("General web actions only. Owner authorization is not included; it is verified separately.");
    expect(w.text(w.$("#devNoCopy"))).toBe("Approving does not copy this device's sign-in. The new device gets a session of its own.");
    expect([w.text(w.$("#devBack")), w.text(w.$("#devDeny")), w.text(w.$("#devAllow"))]).toEqual(["Back", "Deny", "Allow"]);
  });

  it("a request from the AgEnD computer says so", async () => {
    answers["POST /ui/devices/lookup"] = { status: 200, body: { request: { ...REQUEST, peer: "host", address: "127.0.0.1", expiresAt: Date.now() + 200_000 } } };
    const w = await toConfirm();
    expect(w.text(w.$("#devFrom"))).toBe("The AgEnD computer");
  });

  it("Allow posts the approval for THAT code (as the server gave it) and says what happens; Done closes it", async () => {
    const w = await toConfirm();
    await w.click(w.$("#devAllow"));
    expect(w.posts()).toEqual([["/ui/devices/lookup", { code: "abcd-efgh" }], ["/ui/devices/approve", { code: "ABCD-EFGH" }]]);
    expect(w.text(w.$("#devDone"))).toBe("Approved. The new device signs in within a few seconds.");
    await w.click(w.$("#devDoneBtn"));
    expect([w.$("#devDone"), w.$("#devCodeInput")]).toEqual([null, null]);
  });

  it("Deny posts the denial; Back returns to the field", async () => {
    const w = await toConfirm();
    await w.click(w.$("#devBack"));
    expect(w.$("#devCodeInput")).not.toBeNull();
    await w.click(w.$("#devFind"));
    await w.click(w.$("#devDeny"));
    expect(w.posts().at(-1)).toEqual(["/ui/devices/deny", { code: "ABCD-EFGH" }]);
    expect(w.text(w.$("#devDone"))).toBe("Denied. The new device was told it may not sign in.");
  });

  it("the server's answers, in words: nothing waits with that code (404); a pause (429); already decided (409)", async () => {
    const w = await open();
    await w.click(w.$("#devicesAdd"));
    await w.type(w.$("#devCodeInput"), "ZZZZ-ZZZZ");
    answers["POST /ui/devices/lookup"] = { status: 404, body: { error: "not_found" } };
    await w.click(w.$("#devFind"));
    expect(w.text(w.$("#devMsg"))).toBe("No device is waiting with that code. Check the code on the new device; it may have expired.");
    answers["POST /ui/devices/lookup"] = { status: 429, body: { error: "paused", retryAfterMs: 100_000 } };
    await w.click(w.$("#devFind"));
    expect(w.text(w.$("#devMsg"))).toBe("Too many wrong codes. Try again in 2 minutes.");
    answers["POST /ui/devices/lookup"] = { status: 409, body: { error: "already_decided" } };
    await w.click(w.$("#devFind"));
    expect(w.text(w.$("#devMsg"))).toBe("That request was already decided.");
    await w.type(w.$("#devCodeInput"), "ZZZZ-ZZZY");                                      // typing again clears the line
    expect(w.$("#devMsg")).toBeNull();
  });

  it("the owner's authority gone (403): said so, and the card reads its state again", async () => {
    const w = await toConfirm();
    devices = { webOnly: true, owner: false };
    answers["POST /ui/devices/approve"] = { status: 403, body: { error: "owner_required" } };
    await w.click(w.$("#devAllow"));
    expect(w.text(w.$("#devMsg"))).toBe("This device can no longer approve sign-ins: its owner verification has ended.");
    await settle(10);
    expect(w.$("#devicesOwnerOnly")).not.toBeNull();
    expect(sent.filter(s => s.method === "GET" && s.path === "/ui/devices").length).toBeGreaterThanOrEqual(2);
  });

  it("a request that runs out while it is on screen goes back to the field with the reason; the countdown counts", async () => {
    answers["POST /ui/devices/lookup"] = { status: 200, body: { request: { ...REQUEST, expiresAt: Date.now() + 1500 } } };
    const w = await toConfirm();
    expect(w.text(w.$("#devLeft"))).toMatch(/^0:0[12]$/);
    for (let n = 0; n < 60 && !w.$("#devMsg"); n++) await new Promise(r => setTimeout(r, 100));
    expect(w.text(w.$("#devMsg"))).toBe("That code has expired. Ask the new device for a new one.");
    expect(w.$("#devCodeInput")).not.toBeNull();
  }, 10_000);

  it("zh-TW: the card, the dialog and the answers", async () => {
    const i18n = await import("/assets/app-i18n.js");
    i18n.setLang("zh-TW");
    try {
      const w = await open({ webOnly: true, owner: false });
      expect([w.text(w.$("#devicesCard h3")), w.text(w.$("#devicesAdd")), w.text(w.$("#devicesOwnerOnly"))]).toEqual(["裝置與登入", "新增裝置", "只有已驗證擁有者的裝置才能新增裝置。請使用 AgEnD 電腦，或用驗證器 App 登入。"]);
      const o = await open();
      await o.click(o.$("#devicesAdd"));
      await o.type(o.$("#devCodeInput"), "abcd-efgh");
      await o.click(o.$("#devFind"));
      expect([o.text(o.$("#devConfirmLead")), o.text(o.$("#devFrom")), o.text(o.$("#devGrants")), o.text(o.$("#devAllow")), o.text(o.$("#devDeny"))])
        .toEqual(["允許這台裝置登入？", "網路（區網或 tailnet）", "只能使用一般的網頁功能，不含擁有者授權；擁有者授權需另外驗證。", "允許", "拒絕"]);
      answers["POST /ui/devices/approve"] = { status: 404, body: { error: "not_found" } };
      await o.click(o.$("#devAllow"));
      expect(o.text(o.$("#devMsg"))).toBe("沒有等待中的裝置使用這組裝置登入碼。請確認新裝置上的裝置登入碼；它可能已失效。");
    } finally { i18n.setLang("en"); }
  });
});


// ── P2b ──
const NOW = Date.now();
/**
 * M-2536: the rows' times are relative to NOW, and the list says how long ago each was active by Date.now() at render.
 * Unpinned, a row 20 s old read "1 min ago" once the run reached it 10 s or more after this module loaded (agoWords
 * rounds to whole minutes: 30 s is the boundary). Pin Date — only Date, so the harness's timers stay real — to NOW.
 */
function pinClock() {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); });
  afterEach(() => { vi.useRealTimers(); });
}
const ROWS = [
  { handle: "aaaaaaaaaaaaaaaa", label: "Firefox on Linux", via: "host", tier: "admin", verified: true, current: true, surface: "local", created: NOW - 3_600_000, lastSeen: NOW, expiresAt: NOW + 3_600_000 },
  { handle: "bbbbbbbbbbbbbbbb", label: "Chrome on Android", via: "device", tier: "admin", verified: false, current: false, surface: "local", created: NOW - 900_000, lastSeen: NOW - 5 * 60_000, expiresAt: NOW + 3_600_000 },
  { handle: "cccccccccccccccc", label: "Safari on iPhone", via: "totp", tier: "admin", verified: true, current: false, surface: "gateway", created: NOW - 7_200_000, lastSeen: NOW - 3 * 3_600_000, expiresAt: NOW + 3_600_000 },
  { handle: "dddddddddddddddd", label: "Edge on Windows", via: "code", tier: "admin", verified: false, current: false, surface: "local", created: NOW - 7_200_000, lastSeen: NOW - 20_000, expiresAt: NOW + 3_600_000 },
];
/** What the server says per row for a reader who is / is not the verified owner (the others' canSignOut, and why not). */
const forReader = (owner: boolean) => ROWS.map(r => ({ ...r, canSignOut: !r.current && owner, ...(!r.current && !owner ? { signOutBlocked: "owner_required" } : {}) }));
const ROWS_OWNER = forReader(true), ROWS_NONOWNER = forReader(false);
/** A row as [its name (and mark), its details, its button]. */
const rowText = (w: any, handle: string) => [w.text(w.$(`[data-handle="${handle}"] .s-dev-name`)), w.text(w.$(`[data-handle="${handle}"] .s-dev-meta`)), w.text(w.$(`[data-handle="${handle}"] [data-signout]`))];

describe("#3061 P2b: the signed-in devices", () => {
  pinClock();
  it("every device, this one marked: how it was approved, whether its owner is verified, when it was last active", async () => {
    const w = await open({ webOnly: true, owner: true, canEndOthers: true, devices: ROWS_OWNER });
    expect(w.text(w.$("#devicesListTitle"))).toBe("Signed-in devices");
    expect([...p.root.querySelectorAll(".s-dev-row")].length).toBe(4);
    expect(rowText(w, "aaaaaaaaaaaaaaaa")).toEqual(["Firefox on Linux This device", "Approved by the AgEnD computer · Owner ✓ · active just now", ""]);
    expect(rowText(w, "bbbbbbbbbbbbbbbb")).toEqual(["Chrome on Android", "Approved by device code · Admin · not verified · active 5 min ago", "Sign out"]);
    expect(rowText(w, "cccccccccccccccc")).toEqual(["Safari on iPhone", "Approved by authenticator app · Owner ✓ · active 3 h ago", "Sign out"]);
    expect(rowText(w, "dddddddddddddddd")).toEqual(["Edge on Windows", "Approved by sign-in code · Admin · not verified · active just now", "Sign out"]);
    // Only the others have a Sign out — never the device being used.
    expect(w.$('[data-handle="aaaaaaaaaaaaaaaa"] [data-signout]')).toBeNull();
    expect([...p.root.querySelectorAll("[data-signout]")].map((b: any) => b.disabled)).toEqual([false, false, false]);
    expect([w.$('[data-handle="bbbbbbbbbbbbbbbb"] [data-owner]').getAttribute("data-owner"), w.$('[data-handle="cccccccccccccccc"] [data-owner]').getAttribute("data-owner")]).toEqual(["no", "yes"]);
    // Labels are other browsers' User-Agents: text, never markup.
    const hostile = [{ ...ROWS_OWNER[0], label: "<img src=x onerror=alert(1)>" }];
    const x = await open({ webOnly: true, owner: true, devices: hostile });
    expect(x.$(".s-dev-row img")).toBeNull();
    expect(x.text(x.$(".s-dev-name"))).toContain("<img src=x onerror=alert(1)>");
  });

  it("not the owner: the list is shown, every Sign out is disabled, and the line says who can — nothing is posted", async () => {
    const w = await open({ webOnly: true, owner: false, canEndOthers: false, devices: ROWS_NONOWNER });
    expect([...p.root.querySelectorAll("[data-signout]")].map((b: any) => b.disabled)).toEqual([true, true, true]);
    expect(w.text(w.$("#devicesSignOutOwnerOnly"))).toBe("Only a device whose owner is verified can sign out another device.");
    await w.click(w.$('[data-signout="bbbbbbbbbbbbbbbb"]'));
    expect(w.$("#devSignOutLead")).toBeNull();
    expect(sent.filter(s => s.path === "/ui/devices/signout")).toEqual([]);
    // Alone (no other device) there is nothing to sign out and no line about it.
    const alone = await open({ webOnly: true, owner: false, canEndOthers: false, devices: [ROWS_NONOWNER[0]] });
    expect(alone.$("#devicesSignOutOwnerOnly")).toBeNull();
  });

  it("the owner: Sign out asks first, then posts that device's handle; the list is read again and the line says it", async () => {
    const w = await open({ webOnly: true, owner: true, canEndOthers: true, devices: ROWS_OWNER });
    await w.click(w.$('[data-signout="bbbbbbbbbbbbbbbb"]'));
    expect(w.text(w.$("#devSignOutLead"))).toBe("Chrome on Android will have to sign in again.");
    expect(sent.filter(s => s.path === "/ui/devices/signout")).toEqual([]);              // nothing yet
    await w.click(w.$("#devSignOutCancel"));
    expect([w.$("#devSignOutLead"), sent.filter(s => s.path === "/ui/devices/signout").length]).toEqual([null, 0]);
    await w.click(w.$('[data-signout="bbbbbbbbbbbbbbbb"]'));
    devices = { webOnly: true, owner: true, canEndOthers: true, devices: ROWS_OWNER.filter(r => r.handle !== "bbbbbbbbbbbbbbbb") };
    const before = sent.filter(s => s.method === "GET" && s.path === "/ui/devices").length;
    await w.click(w.$("#devSignOutGo"));
    expect(sent.filter(s => s.path === "/ui/devices/signout").map(s => s.body)).toEqual([{ handle: "bbbbbbbbbbbbbbbb" }]);
    expect(w.text(w.$("#devicesNote"))).toBe("Chrome on Android was signed out.");
    expect(sent.filter(s => s.method === "GET" && s.path === "/ui/devices").length).toBeGreaterThan(before);
    // This card's own rows (S-120: 存取與安全 → 總覽 lists the devices too, in its own tab, read again when it is shown).
    expect(w.$('.s-dev-row[data-handle="bbbbbbbbbbbbbbbb"]')).toBeNull();
    expect([...p.root.querySelectorAll(".s-dev-row")].length).toBe(3);
  });

  it("the server's answers, in words: the owner's authority gone (403: the card reads again), already gone (404), not saved (500), anything else", async () => {
    const w = await open({ webOnly: true, owner: true, canEndOthers: true, devices: ROWS_OWNER });
    const attempt = async () => { await w.click(w.$('[data-signout="cccccccccccccccc"]')); await w.click(w.$("#devSignOutGo")); return w.text(w.$("#devicesNote")); };
    answers["POST /ui/devices/signout"] = { status: 404, body: { error: "not_found" } };
    expect(await attempt()).toBe("That device is already signed out.");
    answers["POST /ui/devices/signout"] = { status: 500, body: { ok: false, durable: false, error: "not_durable" } };
    expect(await attempt()).toMatch(/^Signed out for now, but the change could not be saved: a restart may bring the session back\./);
    answers["POST /ui/devices/signout"] = { status: 502, body: {} };
    expect(await attempt()).toBe("That did not work — try again.");
    devices = { webOnly: true, owner: false, canEndOthers: false, devices: ROWS_NONOWNER };
    answers["POST /ui/devices/signout"] = { status: 403, body: { error: "owner_required" } };
    expect(await attempt()).toBe("This device can no longer approve sign-ins: its owner verification has ended.");
    await settle(10);
    expect([...p.root.querySelectorAll("[data-signout]")].map((b: any) => b.disabled)).toEqual([true, true, true]);
  });

  it("the QR link: ?approve=<code> opens the dialog with the code filled in for the owner — Continue is still pressed, nothing is looked up — and leaves the address", async () => {
    history.replaceState(null, "", "/settings/access?approve=ABCD-EFGH&keep=1");
    const w = await open({ webOnly: true, owner: true, canEndOthers: true, devices: ROWS_OWNER });
    expect(w.text(w.$(".dlg-title"))).toBe("Add device");
    expect(w.$("#devCodeInput").value).toBe("ABCD-EFGH");
    expect(w.$("#devFind").disabled).toBe(false);
    expect(sent.filter(s => s.path.startsWith("/ui/devices/") && s.method === "POST")).toEqual([]);   // no lookup by itself
    expect(location.search).toBe("?keep=1");                                              // the code is out of the address (and the history)
    await w.click(w.$("#devFind"));
    expect(w.posts()).toEqual([["/ui/devices/lookup", { code: "ABCD-EFGH" }]]);
    expect(w.text(w.$("#devConfirmLead"))).toBe("Allow this device to sign in?");
  });

  it("the QR link for anyone but the owner opens nothing (and is still taken out of the address); a value that is not a code is ignored", async () => {
    history.replaceState(null, "", "/settings/access?approve=ABCD-EFGH");
    const w = await open({ webOnly: true, owner: false, canEndOthers: false, devices: ROWS_NONOWNER });
    expect([w.$(".dlg-title"), w.$("#devCodeInput"), location.search]).toEqual([null, null, ""]);
    for (const bad of ["x", "ABCD-EFGH-IJKL-MNOP", "<script>", "ABCD%20EFGH", "ABCD_EFGH"]) {
      history.replaceState(null, "", `/settings/access?approve=${bad}`);
      const o = await open({ webOnly: true, owner: true, canEndOthers: true, devices: ROWS_OWNER });
      expect([o.$(".dlg-title"), o.$("#devCodeInput")], bad).toEqual([null, null]);
    }
    // Read once per page: opened, closed, it does not come back with the next read of the list.
    history.replaceState(null, "", "/settings/access?approve=WXYZ-2345");
    const once = await open({ webOnly: true, owner: true, canEndOthers: true, devices: ROWS_OWNER });
    await once.click(once.$("#devCancel"));
    await once.click(once.$("#devicesRefresh"));
    expect(once.$("#devCodeInput")).toBeNull();
  });

  it("the helpers: how long ago as words; the code a QR link carries", async () => {
    const { agoWords, approveCodeFrom } = await import("/ui/js/settings-devices.js");
    const now = 10_000_000_000;
    expect([agoWords(now - 10_000, now), agoWords(now - 5 * 60_000, now), agoWords(now - 89 * 60_000, now), agoWords(now - 3 * 3_600_000, now)]).toEqual(["just now", "5 min ago", "89 min ago", "3 h ago"]);
    expect([approveCodeFrom("?approve=ABCD-EFGH"), approveCodeFrom("?x=1&approve=wxyz2345"), approveCodeFrom(""), approveCodeFrom("?approve="), approveCodeFrom("?approve=a b")]).toEqual(["ABCD-EFGH", "wxyz2345", "", "", ""]);
  });

  it("zh-TW: the list, the marks, the confirmation and the answers", async () => {
    const i18n = await import("/assets/app-i18n.js");
    i18n.setLang("zh-TW");
    try {
      const w = await open({ webOnly: true, owner: true, canEndOthers: true, devices: ROWS_OWNER });
      expect(w.text(w.$("#devicesListTitle"))).toBe("已登入的裝置");
      expect(rowText(w, "aaaaaaaaaaaaaaaa")).toEqual(["Firefox on Linux 這台裝置", "核准方式：AgEnD 電腦 · 擁有者 ✓ · 剛剛活動", ""]);
      expect(rowText(w, "bbbbbbbbbbbbbbbb")).toEqual(["Chrome on Android", "核准方式：其他裝置核准 · 管理員 · 未驗證 · 5 分鐘前活動", "登出"]);
      expect(rowText(w, "cccccccccccccccc")[1]).toContain("核准方式：驗證器 App");
      expect(rowText(w, "dddddddddddddddd")[1]).toContain("核准方式：一次性裝置登入碼");
      await w.click(w.$('[data-signout="bbbbbbbbbbbbbbbb"]'));
      expect([w.text(w.$(".dlg-title")), w.text(w.$("#devSignOutLead")), w.text(w.$("#devSignOutGo"))]).toEqual(["登出這台裝置？", "Chrome on Android 需要重新登入。", "登出"]);
      await w.click(w.$("#devSignOutGo"));
      expect(w.text(w.$("#devicesNote"))).toBe("已登出 Chrome on Android。");
      const n = await open({ webOnly: true, owner: false, canEndOthers: false, devices: ROWS_NONOWNER });
      expect(n.text(n.$("#devicesSignOutOwnerOnly"))).toBe("只有已驗證擁有者的裝置才能登出其他裝置。");
    } finally { i18n.setLang("en"); }
  });
});

// ── P2b security review: three small things ──
describe("#3061 P2b review: web authorization off — the card says why nobody can add or sign out a device, and what to do", () => {
  pinClock();
  const OFF = { webOnly: true, owner: false, canEndOthers: false, authority: false, devices: ROWS_NONOWNER };

  it("authority off: one line replaces the two 'owner not verified' lines — nobody is the owner (web-only: no General, no ask-the-owner)", async () => {
    const w = await open(OFF);
    expect(w.text(w.$("#devicesAuthorityOff"))).toBe("Web authorization is off, so no device is the owner: none can add a device or sign another one out.");
    expect(w.$("#devicesRotate")).toBeNull();
    expect(p.root.textContent).not.toContain("agend web-token rotate");
    expect(p.root.textContent).not.toContain("computer's owner");
    expect(p.root.textContent).not.toContain("/web revoke");
    // The advice that would not help ("use the AgEnD computer") is not given.
    expect([w.$("#devicesOwnerOnly"), w.$("#devicesSignOutOwnerOnly")]).toEqual([null, null]);
    expect(p.root.textContent).not.toContain("Use the AgEnD computer");
    // Nothing can be done from here: Add device and every Sign out are off, and a click posts nothing.
    expect([w.$("#devicesAdd").disabled, ...[...p.root.querySelectorAll("[data-signout]")].map((b: any) => b.disabled)]).toEqual([true, true, true, true]);
    await w.click(w.$("#devicesAdd"));
    await w.click(w.$('[data-signout="bbbbbbbbbbbbbbbb"]'));
    expect([w.$(".dlg-title"), w.posts()]).toEqual([null, []]);
  });

  it("authority off with no other device signed in: the line is still there (Add device is off too)", async () => {
    const w = await open({ webOnly: true, owner: false, canEndOthers: false, authority: false, devices: [ROWS_NONOWNER[0]] });
    expect(w.$("#devicesAuthorityOff")).not.toBeNull();
    expect(w.$("#devicesAdd").disabled).toBe(true);
  });

  it("authority ON but this device is not the owner, or an older server that says nothing: the old lines, not the rotate advice", async () => {
    const on = await open({ webOnly: true, owner: false, canEndOthers: false, authority: true, devices: ROWS_NONOWNER });
    expect([on.$("#devicesAuthorityOff"), on.$("#devicesOwnerOnly") !== null, on.$("#devicesSignOutOwnerOnly") !== null]).toEqual([null, true, true]);
    const old = await open({ webOnly: true, owner: false, canEndOthers: false, devices: ROWS_NONOWNER });
    expect([old.$("#devicesAuthorityOff"), old.$("#devicesOwnerOnly") !== null, old.$("#devicesSignOutOwnerOnly") !== null]).toEqual([null, true, true]);
    const owner = await open({ webOnly: true, owner: true, canEndOthers: true, authority: true, devices: ROWS_OWNER });
    expect([owner.$("#devicesAuthorityOff"), owner.$("#devicesOwnerOnly"), owner.$("#devicesSignOutOwnerOnly")]).toEqual([null, null, null]);
  });

  it("zh-TW", async () => {
    const i18n = await import("/assets/app-i18n.js");
    i18n.setLang("zh-TW");
    try {
      const w = await open(OFF);
      expect(w.text(w.$("#devicesAuthorityOff"))).toBe("網頁授權已關閉，所以沒有任何裝置是擁有者：不能新增裝置，也不能登出其他裝置。");
      expect(w.$("#devicesRotate")).toBeNull();
    } finally { i18n.setLang("en"); }
  });
});

describe("#3061 P2b review: the confirm screen — where the request is from and its address lead; allow only if the new device shows the same code", () => {
  pinClock();
  it("the reminder, and the order: from, address (the two that tell devices apart), then the code, the device name (the browser's own word), the time left", async () => {
    const w = await toConfirm();
    expect(w.text(w.$("#devSameCode"))).toBe("Only allow this if the new device's screen shows this same code. The device name comes from the browser and can be faked, so go by where it is from and its address.");
    const rows = [...w.$("#devFacts").querySelectorAll("div")] as any[];                // the dl holds nothing but its rows
    expect(rows.map(r => w.text(r.querySelector("dt")))).toEqual(["From", "Address", "Code", "Device", "Time left"]);
    expect(rows.map(r => r.classList.contains("s-dev-key"))).toEqual([true, true, false, false, false]);   // the two that stand out
    expect([w.text(w.$("#devFrom")), w.text(w.$("#devAddress")), w.text(w.$("#devCodeShown")), w.text(w.$("#devLabel"))])
      .toEqual(["The network (LAN or tailnet)", "192.168.1.23", "ABCD-EFGH", "Chrome on Android"]);
    // The reminder comes before what is granted, and the buttons are still the same three.
    const order = [...w.$(".dlg-body").querySelectorAll("#devSameCode, #devGrants, #devNoCopy")].map((e: any) => e.id);
    expect(order).toEqual(["devSameCode", "devGrants", "devNoCopy"]);
    expect([w.text(w.$("#devBack")), w.text(w.$("#devDeny")), w.text(w.$("#devAllow"))]).toEqual(["Back", "Deny", "Allow"]);
  });

  it("opened from the QR link (?approve=): the same confirm screen, the same reminder — and a device name that claims to be something else is only text", async () => {
    history.replaceState(null, "", "/settings/access?approve=ABCD-EFGH");
    answers["POST /ui/devices/lookup"] = { status: 200, body: { request: { ...REQUEST, label: "<b>This computer</b>", peer: "network", address: "203.0.113.9", expiresAt: Date.now() + 200_000 } } };
    const w = await open({ webOnly: true, owner: true, canEndOthers: true, devices: ROWS_OWNER });
    await w.click(w.$("#devFind"));
    expect(w.text(w.$("#devSameCode"))).toContain("Only allow this if the new device's screen shows this same code.");
    expect([w.text(w.$("#devFrom")), w.text(w.$("#devAddress"))]).toEqual(["The network (LAN or tailnet)", "203.0.113.9"]);
    expect(w.$("#devLabel b")).toBeNull();
    expect(w.text(w.$("#devLabel"))).toBe("<b>This computer</b>");
  });

  it("zh-TW", async () => {
    const i18n = await import("/assets/app-i18n.js");
    i18n.setLang("zh-TW");
    try {
      const w = await toConfirm();
      expect(w.text(w.$("#devSameCode"))).toBe("只有新裝置的畫面上顯示的是同一組裝置登入碼時才允許。裝置名稱來自瀏覽器、可能被偽造，請以來源和位址為準。");
      expect([...w.$("#devFacts").querySelectorAll("dt")].map((e: any) => w.text(e))).toEqual(["來源", "位址", "裝置登入碼", "裝置", "剩餘時間"]);
    } finally { i18n.setLang("en"); }
  });
});

// ── AGEND-138 (#3486): the same list on a fleet with a chat connection, every tier, and "Sign out everywhere" ──
const CHAT_ROWS = [
  { handle: "aaaaaaaaaaaaaaaa", label: "Admin A laptop", tier: "admin", via: "code", verified: true, current: true, surface: "local", created: NOW - 3_600_000, lastSeen: NOW, expiresAt: NOW + 3_600_000, canSignOut: false },
  { handle: "bbbbbbbbbbbbbbbb", label: "Admin A phone", tier: "admin", via: "code", verified: false, current: false, surface: "local", created: NOW - 900_000, lastSeen: NOW - 5 * 60_000, expiresAt: NOW + 3_600_000, canSignOut: true },
  { handle: "cccccccccccccccc", label: "Admin B laptop", tier: "admin", via: "code", verified: true, current: false, surface: "local", created: NOW - 900_000, lastSeen: NOW - 60_000, expiresAt: NOW + 3_600_000, canSignOut: false, signOutBlocked: "other_admin" },
  { handle: "dddddddddddddddd", label: "A guest", tier: "guest", via: "code", verified: false, current: false, surface: "gateway", created: NOW - 900_000, lastSeen: NOW - 120_000, expiresAt: NOW + 3_600_000, canSignOut: true },
  { handle: "eeeeeeeeeeeeeeee", label: "A reader", tier: "read", via: "code", verified: false, current: false, surface: "local", created: NOW - 900_000, lastSeen: NOW - 180_000, expiresAt: NOW + 3_600_000, canSignOut: true },
];
const CHAT = { webOnly: false, owner: true, canEndOthers: true, authority: true, devices: CHAT_ROWS };
describe("AGEND-138 (#3486): Settings → Devices on a fleet with a chat connection", () => {
  it("the card is there, its own lead, no Add device, and every row names its role (Owner ✓ / Admin · not verified / Guest / Read-only)", async () => {
    const w = await open(CHAT);
    expect(w.text(w.$("#devicesLead"))).toContain("Every device signed in to this dashboard.");
    expect([w.$("#devicesAdd"), w.$("#devicesNoCopy"), w.$("#devicesOwnerOnly")]).toEqual([null, null, null]);
    const role = (h: string) => w.text(w.$(`[data-handle="${h}"] [data-role]`));
    expect(["a", "b", "c", "d", "e"].map(c => role(c.repeat(16)))).toEqual(["Owner ✓", "Admin · not verified", "Owner ✓", "Guest", "Read-only"]);
    expect(["a", "b", "c", "d", "e"].map(c => w.$(`[data-handle="${c.repeat(16)}"] [data-role]`).getAttribute("data-role"))).toEqual(["owner", "admin", "owner", "guest", "read"]);
  });

  it("another admin's device: Sign out is disabled with the reason; own, a guest's and a reader's are enabled — and posting names the handle", async () => {
    const w = await open(CHAT);
    const btn = (h: string) => w.$(`[data-signout="${h.repeat(16)}"]`);
    expect(["b", "c", "d", "e"].map(h => btn(h).disabled)).toEqual([false, true, false, false]);
    expect(btn("c").getAttribute("title")).toBe("Only the admin who owns a device can sign it out.");
    expect(w.text(w.$("#devicesSignOutOtherAdmin"))).toBe("Only the admin who owns a device can sign it out.");
    expect(w.$('[data-handle="' + "a".repeat(16) + '"] [data-signout]')).toBeNull();     // this device: Sign out is the menu's
    await w.click(btn("c"));
    expect(w.$("#devSignOutLead")).toBeNull();                                           // a disabled button asks nothing…
    expect(w.posts()).toEqual([]);                                                       // …and posts nothing
    await w.click(btn("d"));
    expect(w.text(w.$("#devSignOutLead"))).toBe("A guest will have to sign in again.");
    await w.click(w.$("#devSignOutGo"));
    expect(w.posts()).toEqual([["/ui/devices/signout", { handle: "d".repeat(16) }]]);
  });

  it("the server refusing another admin's device (403 other_admin) is said in its own words", async () => {
    const w = await open(CHAT);
    answers["POST /ui/devices/signout"] = { status: 403, body: { error: "other_admin" } };
    await w.click(w.$(`[data-signout="${"b".repeat(16)}"]`));
    await w.click(w.$("#devSignOutGo"));
    expect(w.text(w.$("#devicesNote"))).toBe("That device belongs to another admin: only they can sign it out.");
  });

  it("zh-TW: the roles, the reason and the lead", async () => {
    const i18n = await import("/assets/app-i18n.js");
    i18n.setLang("zh-TW");
    try {
      const w = await open(CHAT);
      expect(["a", "b", "d", "e"].map(h => w.text(w.$(`[data-handle="${h.repeat(16)}"] [data-role]`)))).toEqual(["擁有者 ✓", "管理員 · 未驗證", "訪客", "唯讀"]);
      expect(w.text(w.$("#devicesSignOutOtherAdmin"))).toBe("只有這台裝置所屬的管理員本人能登出它。");
      expect(w.text(w.$("#devicesLead"))).toContain("別的管理員的裝置只有那位管理員本人能登出");
    } finally { i18n.setLang("en"); }
  });
});

describe("AGEND-138 (#3486): Sign out everywhere moved here from the session menu", () => {
  it.each(["success", "unmounted", "refused", "cancel", "other device"])("installed badge after %s", async outcome => {
    const { appStore } = await import("/assets/app-store.js");
    const { watchAppBadge } = await import("/assets/app-install.js");
    const w = await open(CHAT);
    const calls: (number | string)[] = [];
    const stop = watchAppBadge(appStore, (s: any) => s.needs.length, {
      matchMedia: () => ({ matches: true }),
      navigator: { setAppBadge: (n: number) => calls.push(n), clearAppBadge: () => calls.push(0) },
    });
    const previous = appStore.get();
    const assign = vi.spyOn(location, "assign").mockImplementation(url => { calls.push(String(url)); });
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    try {
      appStore.set({ endAppBadge: stop, needs: Array.from({ length: 4 }, () => ({})) });
      expect(calls.at(-1)).toBe(4);
      calls.length = 0;
      if (outcome === "other device") {
        await w.click(w.$(`[data-signout="${"d".repeat(16)}"]`));
        await w.click(w.$("#devSignOutGo"));
        expect(w.posts()).toEqual([["/ui/devices/signout", { handle: "d".repeat(16) }]]);
      } else {
        if (outcome === "refused") answers["DELETE /auth/sessions"] = { status: 403, body: {} };
        (globalThis as any).fetch = async (...args: Parameters<typeof fakeFetch>) => {
          const response = fakeFetch(...args);
          if (args[1]?.method === "DELETE") await pending;
          return response;
        };
        await w.click(w.$("#devicesSignOutAll"));
        await w.click(w.$(outcome === "cancel" ? "#devSignOutAllCancel" : "#devSignOutAllGo"));
        expect(sent.filter(s => s.method === "DELETE")).toHaveLength(outcome === "cancel" ? 0 : 1);
        if (outcome === "unmounted") await p.unmount();
        expect(calls).toEqual([]);
        release();
        await settle(8);
      }
      appStore.set({ needs: Array.from({ length: 7 }, () => ({})) });
      expect(calls).toEqual(outcome === "success" ? [0, "/signin"] : outcome === "unmounted" ? [0] : [7]);
    } finally {
      release();
      (globalThis as any).fetch = fakeFetch;
      assign.mockRestore();
      stop();
      appStore.set({ endAppBadge: previous.endAppBadge, needs: previous.needs });
    }
  });

  it("asks first (and says what it ends), then DELETEs /auth/sessions and goes to the sign-in page", async () => {
    const w = await open(CHAT);
    expect(w.$("#devicesSignOutAll").disabled).toBe(false);
    await w.click(w.$("#devicesSignOutAll"));
    expect(w.text(w.$("#devSignOutAllLead"))).toBe("This device, your other devices and every guest and read-only session are signed out. Other admins' devices stay signed in. You will have to sign in again.");
    await w.click(w.$("#devSignOutAllCancel"));
    expect(sent.filter(s => s.method === "DELETE")).toEqual([]);
    await w.click(w.$("#devicesSignOutAll"));
    await w.click(w.$("#devSignOutAllGo"));
    expect(sent.filter(s => s.method === "DELETE").map(s => s.path)).toEqual(["/auth/sessions"]);
    expect((globalThis as any).location.assigned).toBe("/signin");
  });
  it("web-only: the owner has it (the whole fleet's lead); a non-owner sees it disabled; alone, there is none", async () => {
    const owner = await open({ webOnly: true, owner: true, canEndOthers: true, devices: ROWS_OWNER });
    await owner.click(owner.$("#devicesSignOutAll"));
    expect(owner.text(owner.$("#devSignOutAllLead"))).toBe("Every device is signed out, this one too. You will have to sign in again.");
    const non = await open({ webOnly: true, owner: false, canEndOthers: false, devices: ROWS_NONOWNER });
    expect(non.$("#devicesSignOutAll").disabled).toBe(true);
    const alone = await open({ webOnly: true, owner: true, canEndOthers: true, devices: [ROWS_OWNER[0]] });
    expect(alone.$("#devicesSignOutAll")).toBeNull();
  });
});
