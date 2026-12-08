/** M-4260: the waiting tab opened by "Sign in with organization account" shows and takes its own confirmation. */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
let panel: any, confirmations: any, shell: any;
const mounted: AppPage[] = [], calls: any[] = [];
const handoff = "0f1e2d3c-4b5a-4968-8776-655443322110", pendingId = "c".repeat(32);
const waitUrl = "http://127.0.0.1:19290/settings/hub?joinWait=" + handoff + "&joinConsent=1#target=https%3A%2F%2Fhub.example.test";
beforeAll(async () => {
  const p = page(); panel = await import("/ui/js/settings-hub-company-join.js"); confirmations = await import("/ui/js/settings-confirm.js"); shell = await import("/assets/app-shell.js"); p.restore();
});
afterEach(async () => {
  for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); }
  confirmations.resetConfirmations(); vi.restoreAllMocks(); vi.unstubAllGlobals(); calls.length = 0;
});
const response = (body: any, status = 200) => ({ ok: status < 400, status, json: async () => body });
const btn = (p: AppPage, text: string) => [...p.root.querySelectorAll("button")].find((b: any) => b.textContent === text);
function clock() {
  const timers = new Map<number, { fn: () => any; ms: number }>(); let seq = 100000; const real = globalThis.setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: any, ms: any, ...args: any[]) => {
    if (ms === 1500 || ms === 2000 || ms >= 290000 && ms <= 300000) { const id = ++seq; timers.set(id, { fn, ms: ms >= 290000 ? 300000 : ms }); return id as any; }
    return real(fn, ms, ...args);
  }) as any);
  const clear = globalThis.clearTimeout; vi.spyOn(globalThis, "clearTimeout").mockImplementation(((id: any) => { timers.delete(id); return clear(id); }) as any);
  return { count: (ms: number) => [...timers.values()].filter(t => t.ms === ms).length, async next(ms: number) { const e = [...timers].find(([, v]) => v.ms === ms); expect(e, `no timer ${ms}`).toBeTruthy(); timers.delete(e![0]); await e![1].fn(); await settle(10); } };
}
/** The server: this session's held change for the handoff, made only once the original tab's Start arrives (`started`). */
function server(claim: () => any, extra: (path: string, init: any) => any = () => undefined) {
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: any = {}) => {
    calls.push({ path, init });
    const own = extra(path, init); if (own) return own;
    if (path === "/api/settings/pending") { const c = claim(); return response(c ? [c] : []); }
    if (path === "/api/settings/pending/" + pendingId) return response(claim());
    return response({ ok: true, operation: claim()?.state === "applied" ? claim().outcome.result.operation : null });
  }));
}
const view = (over: any = {}) => ({ id: pendingId, state: "pending", presentation: "hub-join", remaining_ms: 300000, can_withdraw: true,
  hubJoin: { handoffId: handoff, target: "https://hub.example.test" }, ...over });
const applied = () => view({ state: "applied", can_withdraw: false, outcome: { state: "applied", reason_code: "applied", result: { ok: true, operation: { operationId: handoff, handoffId: handoff, state: "awaiting-sign-in" } } } });
/** The waiting tab as Settings mounts it: one look at this session's held changes, then the join panel. */
async function waitingTab() {
  const p = page({ url: waitUrl, storage: { agend_lang: "en" } }); mounted.push(p);
  await confirmations.attach();
  await p.mount(h("div", null, h(shell.PendingChanges, { inline: true }), h(panel.CompanyJoinSettings))); await settle(10);
  return p;
}

describe("M-4260 the waiting tab confirms its own connection", () => {
  it("a Start that reaches the server after the tab's first look still brings the code here, and the confirmed code opens the Hub sign-in", async () => {
    const c = clock(), replace = vi.fn(); let claim: any = null, codes = 0;
    server(() => claim, (path, init) => {
      if (!path.endsWith("/confirm-totp")) return;
      codes++; expect(JSON.parse(init.body)).toEqual({ code: "123456", digest: "d1" }); claim = applied();
      return response({ result: "pending_confirmation", pending_change: view({ state: "applying", can_withdraw: false }) }, 202);
    });
    const p = await waitingTab(); (globalThis.location as any).replace = replace;
    expect(p.root.querySelector(".hub-join-code")).toBeNull(); expect(p.root.textContent).toContain("Opening Hub sign-in");
    claim = view({ totp: "ready", confirm_digest: "d1" });   // the original tab's Start arrives now
    await c.next(1500);
    const form = p.root.querySelector(".hub-join-code"); expect(form).toBeTruthy();
    expect(p.root.textContent).toContain("Your authenticator code is required."); expect(p.root.textContent).toContain("Hub: https://hub.example.test");
    expect(p.root.querySelector(".pending-card")).toBeNull();
    const input = form.querySelector("input"); input.value = "123456"; fire(input, "input"); await settle(5); fire(form, "submit"); await settle(12);
    expect(codes).toBe(1);
    await c.next(1500);
    expect(replace).toHaveBeenCalledWith("/api/hub/member/company-join/bridge?operationId=" + handoff);
    expect(calls.filter(x => x.init.method === "POST").map(x => x.path)).toEqual(["/api/settings/pending/" + pendingId + "/confirm-totp"]);
  });
  it("stops looking for held changes once it holds its own", async () => {
    const c = clock(); const claim = view({ totp: "ready", confirm_digest: "d1" });
    server(() => claim);
    await waitingTab();
    const looks = () => calls.filter(x => x.path === "/api/settings/pending").length;
    expect(looks()).toBe(1);
    await c.next(1500); await c.next(1500);
    expect(looks()).toBe(1);
  });
  it("Apply now: the tab offers it when the server does, and a refusal says so", async () => {
    const c = clock(); let claim: any = null, refuse = true;
    server(() => claim, path => {
      if (!path.endsWith("/confirm")) return;
      if (refuse) return response({ error: "self_confirm_unavailable" }, 403);
      claim = applied(); return response({ result: "pending_confirmation", pending_change: view({ state: "applying", can_withdraw: false }) }, 202);
    });
    const p = await waitingTab();
    claim = view({ can_self_confirm: true }); await c.next(1500);
    expect(p.root.textContent).toContain("Confirm here that it's really you connecting it.");
    expect(p.root.textContent).not.toContain("Enter your authenticator code here");
    fire(btn(p, "Confirm and continue"), "click"); await settle(12);
    expect(p.root.textContent).toContain("This page can't confirm it now.");
    expect(btn(p, "Confirm and continue")).toBeUndefined();
    claim = view({ can_self_confirm: true }); refuse = false; await c.next(2000);
    fire(btn(p, "Confirm and continue"), "click"); await settle(12);
    expect(calls.filter(x => x.path.endsWith("/confirm")).length).toBe(2);
    expect(p.root.textContent).not.toContain("This page can't confirm it now.");
  });
  it.each([
    ["withdrawn", { state: "rejected", can_withdraw: false, outcome: { state: "rejected", reason_code: "withdrawn", message: "" } }, "The confirmation was withdrawn. The Hub sign-in did not start."],
    ["expired", { state: "expired", can_withdraw: false, outcome: { state: "expired", reason_code: "expired", message: "" } }, "The confirmation ended without going through. The Hub sign-in did not start."],
  ])("%s on the original tab: this tab says so and starts again from Settings with the Hub filled in", async (_n, ended, words) => {
    const c = clock(), assign = vi.fn(); let claim: any = view({ totp: "ready", confirm_digest: "d1" });
    server(() => claim);
    const p = await waitingTab(); (globalThis.location as any).assign = assign;
    expect(p.root.querySelector(".hub-join-code")).toBeTruthy();
    claim = view(ended); await c.next(2000);
    expect(p.root.textContent).toContain(words);
    expect(p.root.querySelector(".hub-join-code")).toBeNull(); expect(p.root.textContent).not.toContain("Opening Hub sign-in");
    expect(c.count(1500)).toBe(0);   // an ended claim stops this tab's status reads
    fire(btn(p, "Start again"), "click");
    expect(assign).toHaveBeenCalledWith("/settings/hub#join=https%3A%2F%2Fhub.example.test");
    expect(calls.filter(x => x.init.method && x.init.method !== "GET")).toHaveLength(0);
  });
  // #4974 r4 P2: and only on a known, unissued outcome — a lost answer (outcomeKnown false) or an issued credential is blocked.
  it.each([["cancelled", null, true, {}], ["ended", null, true, {}], ["held", "expired", true, {}], ["held", "unknown", false, {}],
    ["held", "expired", false, { outcomeKnown: false }], ["ended", null, false, { outcomeKnown: false }],
    ["held", "expired", false, { issued: true }], ["cancelled", null, false, { issued: true }]] as const)("this tab's own attempt %s (%s): Start again is offered only when it can't be resumed and nothing was issued %o", async (state, reason, offered, over) => {
    clock(); const assign = vi.fn();
    server(() => null, path => path === "/api/hub/member/company-join"
      ? response({ ok: true, operation: { operationId: handoff, handoffId: handoff, state, reason, outcomeKnown: true, issued: false, hubOrigin: "https://hub.example.test", ...over } }) : undefined);
    const p = await waitingTab(); (globalThis.location as any).assign = assign;
    const again = btn(p, "Start again"); expect(!!again).toBe(offered);
    expect(p.root.querySelector('a[href="https://hub.example.test/ui/hub"]')).toBeTruthy();   // inspection stays either way
    if (state === "held") expect(btn(p, "Cancel connection")).toBeTruthy();   // and a held attempt keeps its safe Cancel
    if (offered) { fire(again, "click"); expect(assign).toHaveBeenCalledWith("/settings/hub#join=https%3A%2F%2Fhub.example.test"); }
    expect(calls.filter(x => x.init.method && x.init.method !== "GET")).toHaveLength(0);
  });
  // #4974 r1 P2: a claim withdrawn before this tab's first look (or before a reload) is never listed: the timed-out wait
  // looks again on Check again and goes back to Settings, and claims nothing about what happened.
  it("a claim this tab never saw: the timed-out wait looks again and returns to Settings, without Start again", async () => {
    const c = clock(), assign = vi.fn(); let claim: any = null;
    server(() => claim);
    const p = await waitingTab(); (globalThis.location as any).assign = assign;
    await c.next(300000);
    expect(p.root.textContent).toContain("The wait for the confirmation has ended without a verified connection result.");
    expect(btn(p, "Start again")).toBeUndefined();
    expect(c.count(1500)).toBe(0);   // #4974 r3: a claim this tab never saw keeps the timeout: no more status reads
    fire(btn(p, "Return to Fleet Settings"), "click"); expect(assign).toHaveBeenCalledWith("/settings/hub");
    const looks = () => calls.filter(x => x.path === "/api/settings/pending").length, before = looks();
    claim = view({ totp: "ready", confirm_digest: "d1" });
    fire(btn(p, "Check again"), "click"); await settle(12);
    expect(looks()).toBe(before + 1);
    expect(p.root.querySelector(".hub-join-code")).toBeTruthy(); expect(p.root.textContent).not.toContain("The wait for the confirmation has ended");
  });
  // #4974 r1 P2: a settlement that did not apply may still have started the connection.
  it("a failed claim whose answer carries the operation: this tab follows it to the Hub sign-in", async () => {
    const c = clock(), replace = vi.fn(); let claim: any = view({ totp: "ready", confirm_digest: "d1" });
    server(() => claim, path => path === "/api/hub/member/company-join" && claim.state === "failed"
      ? response({ ok: true, operation: { operationId: handoff, handoffId: handoff, state: "awaiting-sign-in" } }) : undefined);
    const p = await waitingTab(); (globalThis.location as any).replace = replace;
    claim = view({ state: "failed", can_withdraw: false, outcome: { state: "failed", reason_code: "partially_applied", message: "", result: { ok: true, operation: { operationId: handoff, handoffId: handoff, state: "awaiting-sign-in" } } } });
    await c.next(2000);
    expect(replace).toHaveBeenCalledWith("/api/hub/member/company-join/bridge?operationId=" + handoff);
    expect(p.root.textContent).not.toContain("did not start");
  });
  // #4974 r2 P2: a claim confirmed and then out of time settles as expired (settings-confirmation.ts: the handler threw after
  // the deadline); it may have run. Only an expiry while still pending carries no decider and proves it never ran.
  it.each([
    ["failed", { state: "failed", reason_code: "apply_failed", message: "" }],
    ["expired after it was confirmed", { state: "expired", reason_code: "expired", message: "", decided_by_label: "Han" }],
    ["expired with part of it applied and no operation", { state: "expired", reason_code: "partially_applied", message: "", decided_by_label: "Han" }],
  ])("a claim %s with no operation in its answer: unknown, not 'did not start', and this tab keeps checking", async (_n, outcome) => {
    const c = clock(); let claim: any = view({ totp: "ready", confirm_digest: "d1" });
    server(() => claim);
    const p = await waitingTab();
    claim = view({ state: outcome.state, can_withdraw: false, outcome });
    await c.next(2000);
    expect(p.root.textContent).toContain("The wait for the confirmation has ended without a verified connection result.");
    expect(p.root.textContent).not.toContain("did not start"); expect(btn(p, "Start again")).toBeUndefined();
    expect(btn(p, "Check again")).toBeTruthy(); expect(btn(p, "Return to Fleet Settings")).toBeTruthy();
    expect(c.count(1500)).toBe(1);
  });
  // #4974 r3 P2: the wait times out, then this tab's claim settles uncertain, then the operation it started appears: the tab
  // keeps reading the same handoff after the timeout and follows that operation to the Hub sign-in.
  it("deadline, then an uncertain settlement, then the matching operation on a later read: this tab follows it", async () => {
    const c = clock(), replace = vi.fn(); let claim: any = view({ totp: "ready", confirm_digest: "d1" }), visible = false;
    server(() => claim, path => path.startsWith("/api/hub/member/company-join") && visible
      ? response({ ok: true, operation: { operationId: handoff, handoffId: handoff, state: "awaiting-sign-in" } }) : undefined);
    const p = await waitingTab(); (globalThis.location as any).replace = replace;
    await c.next(300000);
    expect(p.root.textContent).toContain("The wait for the confirmation has ended without a verified connection result.");
    claim = view({ state: "failed", can_withdraw: false, outcome: { state: "failed", reason_code: "apply_failed", message: "" } });
    await c.next(2000);
    expect(p.root.textContent).not.toContain("did not start");
    expect(c.count(1500)).toBe(1);   // still reading after the timeout
    await c.next(1500); expect(replace).not.toHaveBeenCalled();
    visible = true;
    await c.next(1500);
    expect(replace).toHaveBeenCalledWith("/api/hub/member/company-join/bridge?operationId=" + handoff);
  });
  it("a card posted to General names where to confirm instead of a code this tab cannot take", async () => {
    clock(); server(() => view({ confirmation: { kind: "chat", code: "x", where: [{ platform: "discord", connection: "discord" }] } }));
    const p = await waitingTab();
    expect(p.root.textContent).toContain("First press Confirm on the card in General on Discord");
    expect(p.root.textContent).not.toContain("cannot be verified");
  });
  it("the original tab offers Apply now as soon as a later read says it may, and follows the waiting tab's confirmation", async () => {
    const c = clock(); let claim: any = null;
    server(() => claim, path => {
      if (path.endsWith("/start")) { claim = view(); return response({ result: "pending_confirmation", pending_change: claim }, 202); }
      if (path.endsWith("/company-join/probe")) return response({ ok: true, hubName: "Acme Hub", webOrigin: "https://hub.example.test", companyJoin: true, identity: "new", separateHosts: true, suggestedLabel: "QA Fleet", features: [] });
    });
    vi.stubGlobal("open", vi.fn()); vi.stubGlobal("crypto", { ...globalThis.crypto, randomUUID: () => handoff });
    const p = page({ url: "http://127.0.0.1:19290/settings/hub", storage: { agend_lang: "en" } }); mounted.push(p);
    await p.mount(h("div", null, h(shell.PendingChanges, { inline: true }), h(panel.CompanyJoinSettings))); await settle(10);
    const el = p.root.querySelector("#hubCompanyAddress"); el.value = "https://hub.example.test"; fire(el, "input"); await settle(4); fire(el, "blur"); await settle(8);
    fire(p.root.querySelector("form"), "submit"); await settle(12);
    expect(btn(p, "Confirm and continue")).toBeUndefined();
    claim = view({ can_self_confirm: true }); await c.next(2000);
    expect(btn(p, "Confirm and continue")).toBeTruthy();
    claim = applied(); await c.next(2000);
    expect(btn(p, "Confirm and continue")).toBeUndefined(); expect(p.root.querySelector(".company-local-wait")).toBeNull();
    expect(calls.filter(x => x.path.endsWith("/start"))).toHaveLength(1);
  });
});
