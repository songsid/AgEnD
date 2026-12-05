/** Production Preact in the real shared Dialog, with an inert Hub client. No directory/network operation. */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
let ui: any, i18n: any, notices: any, clients: any;
const mounted: AppPage[] = [], ID = "11111111-1111-4111-8111-111111111111", GROUP = "22222222-2222-4222-8222-222222222222";
const liveCode = () => ({ id: ID, code: "1234-ABCD", state: "live", uses: 2, maxUses: 30, inFlight: 1,
  expiresAt: Date.now() + 3600000, perPersonFleets: 1, scope: { kind: "directory" }, recent: [] });
beforeAll(async () => { const p = page(); ui = await import("/ui/js/hub-enrolment-code.js"); i18n = await import("/assets/app-i18n.js"); notices = await import("/ui/js/hub-quick-pairing.js"); clients = await import("/ui/js/hub-client.js"); p.restore(); });
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function fake(over: Record<string, unknown> = {}): any {
  return { enrolmentCodeV1: true, enrolmentCodes: vi.fn(async () => ({ ok: true, codes: [] })),
    createEnrolmentCode: vi.fn(async () => ({ ok: true, ...liveCode(), freeFleetRows: 256 })),
    revokeEnrolmentCode: vi.fn(async () => ({ ok: true })),
    resolveGroup: vi.fn(async (dn: string) => ({ ok: true, realm: "corp", objectId: GROUP, dn })), ...over };
}
async function mount(client: any, props: any = {}, lang = "en") {
  const p = page({ url: "https://hub.example.test/ui/hub?view=admin", storage: { agend_lang: lang } }); mounted.push(p);
  i18n.setLang(lang, { store: false });
  await p.mount(h(ui.HubEnrolmentCode, { client, enabled: true, host: "hub.example.test", ...props })); await settle(15); return p;
}
const text = (p: AppPage) => p.root.textContent || "";
const buttons = (p: AppPage, name: string) => [...p.root.querySelectorAll("button")].filter((b: any) => b.textContent === name);
async function open(p: AppPage) { fire(buttons(p, "Create join code")[0], "click"); await settle(10); }
async function submit(p: AppPage) { fire(p.root.querySelector("#hubEnrolmentCreate"), "submit"); await settle(15); }
async function confirmEnd(p: AppPage) { expect(p.root.querySelector("dialog")).not.toBeNull(); fire(p.root.querySelector("dialog .btn-danger"), "click"); await settle(10); }
function input(p: AppPage, id: string, value: string, event = "input") { const el = p.root.querySelector(id); el.value = value; fire(el, event); }
async function groupDn(p: AppPage, value: string) {
  // Actual U2 picker, unsupported on this fixture client: it hands over to the existing exact-DN resolver.
  if (!p.root.querySelector("#hubCodeGroupDn")) {
    input(p, "#hubEnrolmentScopeSearch", "De"); await new Promise(resolve => setTimeout(resolve, 330)); await settle(5);
  }
  input(p, "#hubCodeGroupDn", value); await settle(3);
}

describe("B2 code management: explicit configured-admin actions", () => {
  it.each([
    ["en", "live-code-limit", "At most 8 join codes can be live. End one before creating another."],
    ["en", "hourly-code-limit", "At most 10 join codes can be created in one hour. Try again later."],
    ["zh-TW", "live-code-limit", "最多 8 組有效的加入碼，請先停用一組，再建立新的加入碼。"],
    ["zh-TW", "hourly-code-limit", "一小時內最多建立 10 組加入碼，請晚點再試。"],
  ])("a %s/%s creation limit names its real remedy", async (lang, reason, message) => {
    const fetchImpl = vi.fn(async (_url: string, init: any) => ({ ok: init.method === "GET", status: init.method === "GET" ? 200 : 429, headers: new Headers(),
      json: async () => init.method === "GET" ? { codes: [] } : { code: "backpressure", reason } }));
    const c = clients.createHubWebClient({ fetchImpl }), p = await mount(c, {}, lang);
    fire(buttons(p, lang === "en" ? "Create join code" : "建立加入碼")[0], "click"); await settle(8); await submit(p);
    expect(text(p)).toContain(message); expect(text(p)).not.toContain(lang === "en" ? "The Hub is busy" : "Hub 目前忙碌");
    expect(fetchImpl.mock.calls.filter(([, init]: any) => init.method === "POST")).toHaveLength(1);
  });
  it.each(["en", "zh-TW"])("%s end-code confirmation names affected joins, supports Cancel and shows success", async lang => {
    let ended = false;
    const c = fake({ enrolmentCodes: vi.fn(async () => ({ ok: true, codes: [{ ...liveCode(), inFlight: 3,
      inFlightLabels: ["Design Fleet", "<img src=x>", "QA Fleet"], ...(ended ? { state: "revoked", code: null } : {}) }] })),
      revokeEnrolmentCode: vi.fn(async () => { ended = true; return { ok: true }; }) });
    const p = await mount(c, { enabled: false }, lang), end = lang === "en" ? "End this code now" : "立即停用這組碼";
    fire(buttons(p, end)[0], "click"); await settle(5);
    expect(c.revokeEnrolmentCode).not.toHaveBeenCalled();
    const dialog = p.root.querySelector("dialog"); expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain("1234-ABCD"); expect(dialog.textContent).toContain("Design Fleet");
    expect(dialog.textContent).toContain(lang === "en" ? "3 Fleet connections in progress will stop" : "正在連接的 3 台 Fleet 將中斷");
    expect(dialog.textContent).toContain("<img src=x>"); expect(dialog.querySelector("img")).toBeNull();
    fire([...dialog.querySelectorAll("button")].find((b: any) => b.textContent === (lang === "en" ? "Cancel" : "取消")), "click"); await settle(5);
    expect(c.revokeEnrolmentCode).not.toHaveBeenCalled(); expect(p.root.querySelector("dialog")).toBeNull();
    fire(buttons(p, end)[0], "click"); await settle(5); fire(p.root.querySelector("dialog .btn-danger"), "click"); await settle(15);
    expect(c.revokeEnrolmentCode).toHaveBeenCalledExactlyOnceWith(ID); expect(p.root.querySelector("dialog")).toBeNull();
    expect(text(p)).toContain(lang === "en" ? "The code has ended. Fleets already connected are unchanged." : "加入碼已停用，已連接的 Fleet 不受影響。");
  });
  it("sign-out retires an unconfirmed end-code dialog without a write", async () => {
    let signedOut!: () => void;
    const c = fake({ enrolmentCodes: async () => ({ ok: true, codes: [liveCode()] }), onSignedOut: (fn: any) => { signedOut = fn; return () => {}; } });
    const p = await mount(c); fire(buttons(p, "End this code now")[0], "click"); await settle(5);
    expect(p.root.querySelector("dialog")).not.toBeNull(); signedOut(); await settle(5);
    expect(p.root.querySelector("dialog")).toBeNull(); expect(c.revokeEnrolmentCode).not.toHaveBeenCalled();
  });
  it("is a named opt-in slot and stays inert with a cached client", async () => {
    expect(ui.enrolmentCodeV1).toBe(true); expect(ui.HubEnrolmentCode).toBeTypeOf("function");
    const c = fake({ enrolmentCodeV1: undefined }), p = await mount(c);
    expect(text(p)).toBe(""); expect(c.enrolmentCodes).not.toHaveBeenCalled(); expect(c.createEnrolmentCode).not.toHaveBeenCalled();
  });
  it.each([
    ["en", "The Hub is busy. Try again shortly.", "Too many codes were created"],
    ["zh-TW", "Hub 目前忙碌，請稍後再試。", "建立的加入碼太多"],
  ])("busy code-list read gives truthful %s guidance without claiming creations", async (lang, message, misleading) => {
    const c = fake({ enrolmentCodes: vi.fn(async () => ({ ok: false, code: "backpressure" })) });
    const p = await mount(c, {}, lang);
    expect(text(p)).toContain(message); expect(text(p)).not.toContain(misleading);
    expect(c.createEnrolmentCode).not.toHaveBeenCalled();
  });
  it("entry only reads; the shared dialog submits the specified defaults once", async () => {
    const c = fake(), changed = vi.fn(), p = await mount(c, { onChanged: changed });
    expect(c.createEnrolmentCode).not.toHaveBeenCalled(); await open(p);
    expect(p.root.querySelector("dialog.dlg")).not.toBeNull(); expect(p.root.querySelector(".card .card")).toBeNull();
    expect(p.root.querySelector("#hubCodeExpires").value).toBe("today");
    await submit(p);
    expect(c.createEnrolmentCode).toHaveBeenCalledExactlyOnceWith({ expires: "today", maxUses: 30, perPersonFleets: 1, scope: { kind: "directory" } });
    expect(changed).toHaveBeenCalledOnce(); expect(p.root.querySelector("dialog")).toBeNull();
  });
  it.each(["0", "201", "2.5", ""])("refuses an invalid maximum (%s) without a write", async value => {
    const c = fake(), p = await mount(c); await open(p); input(p, "#hubCodeMax", value); await settle(3); await submit(p);
    expect(c.createEnrolmentCode).not.toHaveBeenCalled();
  });
  it.each(["0", "9", "1.5"])("refuses an invalid per-person maximum (%s)", async value => {
    const c = fake(), p = await mount(c); await open(p); input(p, "#hubCodePerPerson", value); await settle(3); await submit(p);
    expect(c.createEnrolmentCode).not.toHaveBeenCalled();
  });
  it("resolves the selected DN before sending its exact group identity", async () => {
    const c = fake(), p = await mount(c); await open(p); input(p, "#hubCodeScope", "group", "change"); await settle(5); await submit(p);
    expect(c.createEnrolmentCode).not.toHaveBeenCalled(); const dn = "CN=Developers,DC=example,DC=test";
    await groupDn(p, dn); fire(buttons(p, "Find group")[0], "click"); await settle(10); await submit(p);
    expect(c.resolveGroup).toHaveBeenCalledExactlyOnceWith(dn);
    expect(c.createEnrolmentCode.mock.calls[0][0].scope).toEqual({ kind: "group", realm: "corp", objectId: GROUP, dn });
  });
  it("an unknown group does not enable creation", async () => {
    const c = fake({ resolveGroup: vi.fn(async () => ({ ok: true, reason: "unknown" })) }), p = await mount(c);
    await open(p); input(p, "#hubCodeScope", "group", "change"); await settle(5); await groupDn(p, "CN=Unknown");
    fire(buttons(p, "Find group")[0], "click"); await settle(10); await submit(p);
    expect(c.createEnrolmentCode).not.toHaveBeenCalled(); expect(text(p)).toContain("could not be verified");
  });
  it("creation disabled does not disable the narrowing revoke action", async () => {
    const c = fake({ enrolmentCodes: vi.fn(async () => ({ ok: true, codes: [liveCode()] })) }), changed = vi.fn();
    const p = await mount(c, { enabled: false, onChanged: changed }); expect(buttons(p, "Create join code")[0].disabled).toBe(true);
    fire(buttons(p, "End this code now")[0], "click"); await settle(15);
    await confirmEnd(p);
    expect(c.revokeEnrolmentCode).toHaveBeenCalledExactlyOnceWith(ID); expect(changed).toHaveBeenCalledOnce();
    expect(c.createEnrolmentCode).not.toHaveBeenCalled();
  });
  it("copies the displayed host and code only on a press, without changing the URL", async () => {
    const writeText = vi.fn(async () => {});
    const c = fake({ enrolmentCodes: async () => ({ ok: true, codes: [liveCode()] }) }), p = await mount(c);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    expect(writeText).not.toHaveBeenCalled(); fire(buttons(p, "Copy")[0], "click"); await settle(5);
    expect(writeText).toHaveBeenCalledExactlyOnceWith("In AgEnD Settings → Hub, enter hub.example.test and this code.\n1234-ABCD");
    expect(location.href).not.toContain("1234"); expect(text(p)).toContain("Copied");
  });
  it.each(["expired", "exhausted", "revoked"])("never renders or copies a retained %s code", async state => {
    const c = fake({ enrolmentCodes: async () => ({ ok: true, codes: [{ ...liveCode(), state }] }) }), p = await mount(c);
    expect(text(p)).not.toContain("1234-ABCD"); expect(buttons(p, "Copy")).toHaveLength(0); expect(buttons(p, "End this code now")).toHaveLength(0);
  });
  it("retains counters, bounded recent entries and untrusted names as text", async () => {
    const row = { ...liveCode(), recent: Array.from({ length: 51 }, () => ({ label: "<img src=x>", owner: { name: "<script>" }, at: 1000 })) };
    const p = await mount(fake({ enrolmentCodes: async () => ({ ok: true, codes: [row] }) }));
    expect(text(p)).toContain("Connected 2 / 30"); expect(text(p)).toContain("1 connections in progress");
    expect(p.root.querySelectorAll("li")).toHaveLength(50); expect(p.root.querySelector("img")).toBeNull(); expect(text(p)).toContain("<script>");
  });
  it("an uncertain write never loops or silently enables another code creation", async () => {
    const c = fake({ createEnrolmentCode: vi.fn(async () => ({ ok: false, code: "unreachable" })) }), p = await mount(c);
    await open(p); await submit(p); expect(c.createEnrolmentCode).toHaveBeenCalledOnce();
    expect(text(p)).toContain("Check the code list before creating another code");
    expect(buttons(p, "Create join code")[0].disabled).toBe(true);
    expect(p.root.querySelector("form")).toBeNull();
  });
  it("warns from the server's remaining capacity after creation", async () => {
    const c = fake({ createEnrolmentCode: vi.fn(async () => ({ ok: true, ...liveCode(), freeFleetRows: 2 })) }), p = await mount(c);
    await open(p); await submit(p); expect(text(p)).toContain("Only 2 Fleet spaces remain"); expect(text(p)).toContain("up to 30");
  });
  it("two same-turn submit events make one write", async () => {
    let release!: (value: any) => void; const c = fake({ createEnrolmentCode: vi.fn(() => new Promise(resolve => { release = resolve; })) }), p = await mount(c);
    await open(p); const form = p.root.querySelector("form"); fire(form, "submit"); fire(form, "submit"); await settle(3);
    expect(c.createEnrolmentCode).toHaveBeenCalledOnce(); release({ ok: true }); await settle(10);
  });
  it("a session end clears codes and suppresses a held write's callback", async () => {
    let signedOut!: () => void, release!: (value: any) => void;
    const c = fake({ onSignedOut: (fn: any) => { signedOut = fn; return () => {}; },
      enrolmentCodes: async () => ({ ok: true, codes: [liveCode()] }), revokeEnrolmentCode: vi.fn(() => new Promise(resolve => { release = resolve; })) });
    const changed = vi.fn(), p = await mount(c, { onChanged: changed }); fire(buttons(p, "End this code now")[0], "click"); await settle(3);
    await confirmEnd(p);
    signedOut(); await settle(5); expect(text(p)).not.toContain("1234-ABCD");
    release({ ok: true }); await settle(10); expect(changed).not.toHaveBeenCalled(); expect(text(p)).not.toContain("1234-ABCD");
  });
  it("a held old read cannot resurrect the code after revoke", async () => {
    let release!: (value: any) => void, read = 0;
    const c = fake({ enrolmentCodes: vi.fn(() => ++read === 2 ? new Promise(resolve => { release = resolve; })
      : Promise.resolve({ ok: true, codes: [{ ...liveCode(), ...(read >= 3 ? { state: "revoked", code: null } : {}) }] })) });
    const timers: Array<() => void> = [], original = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation((fn: any, ms: any, ...args: any[]) => ms === 5000 ? (timers.push(fn), 123 as any) : original(fn, ms, ...args));
    const p = await mount(c); timers.shift()!(); await settle(3); fire(buttons(p, "End this code now")[0], "click"); await settle(10);
    await confirmEnd(p);
    release({ ok: true, codes: [liveCode()] }); await settle(10);
    expect(text(p)).not.toContain("1234-ABCD"); expect(text(p)).toContain("Ended");
  });
  it("reads at five seconds only while the document is visible", async () => {
    const timers: Array<() => void> = [], original = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation((fn: any, ms: any, ...args: any[]) => ms === 5000 ? (timers.push(fn), 123 as any) : original(fn, ms, ...args));
    const c = fake(), p = await mount(c); expect(c.enrolmentCodes).toHaveBeenCalledOnce();
    Object.defineProperty(p.document, "visibilityState", { value: "hidden", configurable: true }); timers.shift()!(); await settle(3); expect(c.enrolmentCodes).toHaveBeenCalledOnce();
    Object.defineProperty(p.document, "visibilityState", { value: "visible", configurable: true }); timers.shift()!(); await settle(5); expect(c.enrolmentCodes).toHaveBeenCalledTimes(2);
  });
  it("an offscreen card pauses reads and observes again without starting a second polling loop", async () => {
    let observe!: (entries: any[]) => void; const disconnect = vi.fn();
    class Observer { constructor(fn: any) { observe = fn; } observe() { observe([{ isIntersecting: false }]); } disconnect = disconnect; }
    vi.stubGlobal("IntersectionObserver", Observer);
    const timers: Array<() => void> = [], original = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation((fn: any, ms: any, ...args: any[]) => ms === 5000 ? (timers.push(fn), 123 as any) : original(fn, ms, ...args));
    const c = fake(), p = await mount(c); expect(c.enrolmentCodes).not.toHaveBeenCalled();
    timers.shift()!(); await settle(3); expect(c.enrolmentCodes).not.toHaveBeenCalled();
    observe([{ isIntersecting: true }]); await settle(5); expect(c.enrolmentCodes).toHaveBeenCalledOnce();
    await p.unmount(); p.restore(); mounted.splice(mounted.indexOf(p), 1); expect(disconnect).toHaveBeenCalledOnce();
    for (const tick of timers) tick(); await settle(3); expect(c.enrolmentCodes).toHaveBeenCalledOnce();
  });
  it("zh-TW uses the specified join-code vocabulary", async () => {
    const p = await mount(fake({ enrolmentCodes: async () => ({ ok: true, codes: [liveCode()] }) }), {}, "zh-TW");
    expect(text(p)).toContain("建立加入碼"); expect(text(p)).toContain("已連接 2 / 30"); expect(text(p)).toContain("立即停用這組碼");
    expect(text(p)).not.toMatch(/配對|連線|公開|組織帳號/);
  });
  it("a code notice states its actual approval source, without calling it group permission", async () => {
    const p = page({ storage: { agend_lang: "en" } }); mounted.push(p); i18n.setLang("en", { store: false });
    clients.setHubClient({});
    await p.mount(h(notices.PairingNotices, { memberNotices: [{ id: ID, fleetId: GROUP, generation: 1, label: "Fleet", source: "code", codeId: ID, at: 1000, revoked: true }] }));
    await settle(5); expect(text(p)).toContain("Approved with a join code."); expect(text(p)).not.toContain("Approved by your Hub's group policy.");
    clients.setHubClient(null);
  });
});

describe("S-307: ended codes in step 2", () => {
  const T0 = Date.UTC(2026, 11, 4, 9, 30);
  const ended = (n: number, o: any) => ({ id: `3333333${n}-1111-4111-8111-111111111111`, code: null, uses: n, maxUses: 30, inFlight: 0, perPersonFleets: 1,
    scope: { kind: "directory" }, recent: [], createdAt: T0 - 86_400_000 * n, expiresAt: T0 + 86_400_000 * 5, ...o });
  const codes = () => [ended(1, { state: "revoked", endedAt: T0 - 3_600_000 }), liveCode(), ended(2, { state: "exhausted", endedAt: T0 - 7_200_000 })];
  it.each([
    ["en", "Ended codes (2)", "Created", "Ended", "Valid until"],
    ["zh-TW", "已結束的加入碼（2）", "建立於", "結束於", "有效到"],
  ])("%s: live code on top; ended rows under a collapsed heading with a count, each with Created and Ended, no code and no future Valid until", async (lang, heading, created, endedWord, until) => {
    const { dateTimeText } = await import("/assets/clock-text.js");
    const p = await mount(fake({ enrolmentCodes: vi.fn(async () => ({ ok: true, codes: codes() })) }), {}, lang);
    const root = p.root.querySelector("[data-enrolment-codes]");
    // Live first, outside the group.
    const first = root.querySelector("section[data-enrolment-code]");
    expect(first.getAttribute("data-code-state")).toBe("live"); expect(first.closest("details")).toBeNull();
    const group = root.querySelector("details.hub-codes-ended");
    expect(group.hasAttribute("open") || group.open === true).toBe(false);   // collapsed
    expect(group.querySelector("summary").textContent).toBe(heading);
    const rows = [...group.querySelectorAll("section[data-enrolment-code]")];
    expect(rows.map((r: any) => r.getAttribute("data-code-state"))).toEqual(["revoked", "exhausted"]);
    expect(rows.map((r: any) => r.querySelector("[data-code-times]").textContent)).toEqual([
      `${created} ${dateTimeText(T0 - 86_400_000)} · ${endedWord} ${dateTimeText(T0 - 3_600_000)}`,
      `${created} ${dateTimeText(T0 - 172_800_000)} · ${endedWord} ${dateTimeText(T0 - 7_200_000)}`]);
    for (const r of rows) { expect(r.textContent).not.toContain(until); expect(r.querySelector("code")).toBeNull(); expect(r.querySelectorAll("button")).toHaveLength(0); }
    // The live code keeps its code, Valid until and actions.
    expect(first.querySelector("code").textContent).toBe("1234-ABCD"); expect(first.textContent).toContain(until);
  });
  it("only live codes: no ended heading", async () => {
    const p = await mount(fake({ enrolmentCodes: vi.fn(async () => ({ ok: true, codes: [liveCode()] })) }));
    expect(p.root.querySelector("details.hub-codes-ended")).toBeNull();
  });
  it("an older Hub without endedAt: an expired code ended at its expiry, others show Created only", async () => {
    const { dateTimeText } = await import("/assets/clock-text.js");
    const old = [ended(1, { state: "expired", createdAt: T0 - 7_200_000, expiresAt: T0 - 3_600_000 }), ended(2, { state: "revoked", createdAt: T0 - 7_200_000 })];
    const q = await mount(fake({ enrolmentCodes: vi.fn(async () => ({ ok: true, codes: old })) }));
    expect([...q.root.querySelectorAll("[data-code-times]")].map((x: any) => x.textContent)).toEqual([
      `Created ${dateTimeText(T0 - 7_200_000)} · Ended ${dateTimeText(T0 - 3_600_000)}`, `Created ${dateTimeText(T0 - 7_200_000)}`]);
  });
  it("CSS: about 8px between code rows; the ended group is its own block", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("../src/ui/shared/hub-owner.css", import.meta.url), "utf8");
    expect(css).toContain(".hub-code-rows > section + section { margin-top: var(--s-2); }");
    // The rows' paragraphs have no margin, so the list itself clears Create join code above it (capture review).
    expect(css).toContain(".hub-code-rows { margin-top: var(--s-3); }");
    // Prism: on touch layouts the Ended codes heading has the shared tap height.
    expect(css).toMatch(/@media \(max-width: 899px\), \(pointer: coarse\) \{[^}]*\}[^@]*\.hub-codes-ended > summary \{ min-height: var\(--tap\); \}/);
    expect(css).toMatch(/\.hub-codes-ended \{ margin-top: var\(--s-3\); \}/);
  });
});
