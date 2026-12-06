/**
 * M-3887 S1: Hub Administration → AgEnD on this Hub, on the real Hub HTTP (s3b rig). The press goes to the host's own
 * update card (here the real UpdateOfferCard with stub launchers): the configured administrator only, CSRF, a label that
 * says who pressed it, the card's own refusals (pin, pre-flight 412) passed through, and held + completed/denied audit
 * records for every press. A delegated hub.admin reads the section without buttons; absent the host, the routes 404.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { HubProtocolError } from "../src/hub/validation.js";
import { UpdateOfferCard, type UpdateCardDeps } from "../src/update-card.js";
import type { UpdatesSettings } from "../src/update-settings.js";
import { createHubWebClient } from "/ui/js/hub-client.js";
import { FleetManager } from "../src/fleet-manager.js";
import { HUB_SELF_UPDATE_FEATURE, hubUpdateLabel, recordHubUpdateOutcome, type HubSelfUpdateHost } from "../src/hub/self-update-api.js";

const dirs: string[] = [], cards: UpdateOfferCard[] = [];
// The cards live as long as the rigs that answer them (the shared one is created in beforeAll).
afterAll(() => {
  for (const c of cards.splice(0)) { try { c.close(); } catch { /* closed */ } }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** The real card with stub launchers, and a host shaped like FleetManager.hubSelfUpdateHost(). */
function realCard() {
  const dir = mkdtempSync(join(tmpdir(), "m3887-")); dirs.push(dir);
  let settings: UpdatesSettings | undefined = {}, blocked: { preflight: unknown } | null = null, agentsIdle = true;
  const launchNow = vi.fn(async (_by: string, _still: () => boolean): Promise<{ ok: true }> => ({ ok: true }));
  const launchIdle = vi.fn(async (_v: string, control: { claim(): boolean }) => control.claim());
  const deps: UpdateCardDeps = { dataDir: dir, now: () => Date.now(), settings: () => settings, busyNames: () => [], agentsIdle: () => agentsIdle,
    externalBusy: () => externalBusy, launchNow, launchHubNow: async () => ({ ok: true }), cancelHub: () => {}, launchIdle, currentVersion: () => "2.4.0-beta.26",
    preflight: () => blocked };
  const card = new UpdateOfferCard(deps); cards.push(card);
  const answers: Array<{ key: string; by: string; body: unknown; still: boolean }> = [];
  let externalBusy = false;
  let pause: Array<{ days: number[]; from: string; to: string }> | undefined;
  let plan: { maxIdleWait?: number; timeZone?: string | null } = {};
  let checks = 0, checkResult: { ok: true } | { ok: false; status: number; error: string } = { ok: true };
  const host: HubSelfUpdateHost = {
    state: () => ({ current: "2.4.0-beta.26", offer: card.view() ? { version: "2.4.0-beta.27", channel: "beta" } : null, checkedAt: 1, checkFailed: false,
      preflight: null, progress: null, card: card.view(), hubOnly: true, ...(pause ? { pause } : {}), ...plan }),
    check: async () => { checks++; return checkResult; },
    answer: async (key, by, body, still) => { answers.push({ key, by, body, still: still() }); return card.answer(key, by, body as never, still) as never; },
  };
  return { card, host, answers, launchNow, launchIdle, get checks() { return checks; },
    offer: () => card.noteOffer({ version: "2.4.0-beta.27", channel: "beta", installable: true }),
    pin: (on: boolean) => { settings = on ? { pin: "2.4.0-beta.26" } as UpdatesSettings : {}; },
    block: (b: { preflight: unknown } | null) => { blocked = b; },
    failCheck: (r: typeof checkResult) => { checkResult = r; },
    setIdle: (v: boolean) => { agentsIdle = v; }, setPause: (p: typeof pause) => { pause = p; }, setPlan: (p: typeof plan) => { plan = p; }, setBusy: (v: boolean) => { externalBusy = v; } };
}

let duringAuthority: (() => Promise<void>) | undefined, rolesCard: ReturnType<typeof realCard>;
let rig: any, rigOff: any, rigRoles: any, admin: any, bo: any, rolesAdmin: any, rolesBo: any, h: ReturnType<typeof realCard>;
beforeAll(async () => {
  h = realCard();
  rig = await s3bRig({ selfUpdate: h.host });
  rig.addPerson("bo", "Bo Wu");
  admin = await rig.signIn("admin"); bo = await rig.signIn("bo");
  rigOff = await s3bRig();
  // A role authority where Bo holds hub.admin (delegated) and the configured administrator holds everything.
  let rolesRig: any;
  const management = { require: async (ctx: any, permission: string) => {
    const person = await ctx.requirePerson();
    const actor = await ctx.current();                       // proven before the wait: only the press's own current() can catch an end during it
    await duringAuthority?.();
    const root = person.objectId === rolesRig.admin.objectId, delegated = person.objectId === rolesRig.people.get("bo")?.key?.objectId;
    if (!root && !(delegated && permission === "hub.admin")) throw new HubProtocolError("denied");
    return { actor, assertCurrent: () => {} };
  } };
  // Roles really mounted (Fable #4864 F1): with roleAdmin + management, the session's requireAdmin is management.require(…, "hub.admin").
  rolesCard = realCard();
  rolesRig = rigRoles = await s3bRig({ selfUpdate: rolesCard.host, management: management as never, roleAdmin: { presentation: async () => ({}) } as never });
  rigRoles.addPerson("bo", "Bo Wu");
  rolesAdmin = await rigRoles.signIn("admin"); rolesBo = await rigRoles.signIn("bo");
});
afterAll(async () => { await rig?.close(); await rigOff?.close(); await rigRoles?.close(); });

const answer = (b: any, body: Record<string, unknown>) => rig.call(b, "POST", "/hub/v1/admin/hub-update/answer", body);
const records = (before: number, action: string) => rig.audits.slice(before).filter((a: any) => a.action === action).map((a: any) => [a.result, a.reasonCode ?? null]);

describe("AgEnD on this Hub: who sees it", () => {
  it("the configured administrator reads it with canPress; the feature is offered only with the host; without it the routes are 404", async () => {
    h.offer();
    const r = await rig.call(admin, "GET", "/hub/v1/admin/hub-update");
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, canPress: true, current: "2.4.0-beta.26", offer: { version: "2.4.0-beta.27" }, hubOnly: true, card: { version: "2.4.0-beta.27" } });
    expect(admin.body.features).toContain(HUB_SELF_UPDATE_FEATURE);
    const off = await rigOff.signIn("admin");
    expect(off.body.features).not.toContain(HUB_SELF_UPDATE_FEATURE);
    expect((await rigOff.call(off, "GET", "/hub/v1/admin/hub-update")).status).toBe(404);
    expect((await rigOff.call(off, "POST", "/hub/v1/admin/hub-update/answer", { action: "not-now", key: "k-00000001" })).status).toBe(404);
  });
  it("the host's Don't update during windows are in the read, as they are (S2 shows them read-only); none is an empty list", async () => {
    expect((await rig.call(admin, "GET", "/hub/v1/admin/hub-update")).json.pause).toEqual([]);
    h.setPause([{ days: [1, 3], from: "09:00", to: "18:00" }]);
    try {
      expect((await rig.call(admin, "GET", "/hub/v1/admin/hub-update")).json.pause).toEqual([{ days: [1, 3], from: "09:00", to: "18:00" }]);
      expect((await rig.call(bo, "GET", "/hub/v1/admin/hub-update")).status).toBe(403);
    } finally { h.setPause(undefined); }
  });
  it("M-4194: the read carries the host's longest wait for idle and time zone (Pick a time's hint); none is null", async () => {
    expect((await rig.call(admin, "GET", "/hub/v1/admin/hub-update")).json).toMatchObject({ maxIdleWait: null, timeZone: null });
    h.setPlan({ maxIdleWait: 6, timeZone: "Asia/Taipei" });
    try {
      expect((await rig.call(admin, "GET", "/hub/v1/admin/hub-update")).json).toMatchObject({ maxIdleWait: 6, timeZone: "Asia/Taipei" });
    } finally { h.setPlan({}); }
  });
  it("someone with no Hub admin right is refused; signed out is 401", async () => {
    expect((await rig.call(bo, "GET", "/hub/v1/admin/hub-update")).status).toBe(403);
    expect((await rig.call(null, "GET", "/hub/v1/admin/hub-update")).status).toBe(401);
  });
  it("with Roles mounted, a delegated hub.admin reads it without buttons and every press of theirs is refused and audited denied; nothing answered", async () => {
    rolesCard.offer();
    const r = await rigRoles.call(rolesBo, "GET", "/hub/v1/admin/hub-update");
    expect(r.status).toBe(200);
    expect(r.json.canPress).toBe(false);
    expect((await rigRoles.call(rolesAdmin, "GET", "/hub/v1/admin/hub-update")).json.canPress).toBe(true);
    const before = rigRoles.audits.length, answers = rolesCard.answers.length, checks = rolesCard.checks;
    expect((await rigRoles.call(rolesBo, "POST", "/hub/v1/admin/hub-update/answer", { action: "when-idle", key: "k-00000002" })).status).toBe(403);
    expect((await rigRoles.call(rolesBo, "POST", "/hub/v1/admin/hub-update/check", {})).status).toBe(403);
    expect(rolesCard.answers.length).toBe(answers);
    expect(rolesCard.checks).toBe(checks);
    expect(rolesCard.launchIdle).not.toHaveBeenCalled();
    expect(rigRoles.audits.slice(before).map((a: any) => [a.action, a.result, a.reasonCode ?? null]))
      .toEqual([["hub.update.when-idle", "denied", "authority"], ["hub.update.check", "denied", "authority"]]);
  });
  it("with Roles mounted, the configured administrator's own check reports canPress true", async () => {
    const r = await rigRoles.call(rolesAdmin, "POST", "/hub/v1/admin/hub-update/check", {});
    expect(r.status).toBe(200);
    expect(r.json.canPress).toBe(true);
  });
  it("a session that ends while authority is being checked is refused before the card", async () => {
    const victim = await rigRoles.signIn("admin"), answers = rolesCard.answers.length;
    duringAuthority = async () => { duringAuthority = undefined; await rigRoles.call(victim, "DELETE", "/hub/v1/session"); };
    try {
      expect((await rigRoles.call(victim, "POST", "/hub/v1/admin/hub-update/answer", { action: "not-now", key: "k-00000009" })).status).not.toBe(200);
      expect(rolesCard.answers.length).toBe(answers);
    } finally { duringAuthority = undefined; }
  });
});

describe("AgEnD on this Hub: a press is the card's own answer", () => {
  it("Update now on a Hub-only host is the card's Update when idle: it starts at once, labelled with who pressed it, keyed apart from the dashboard's", async () => {
    h.offer(); h.setIdle(true);
    const before = rig.audits.length, n = h.answers.length;
    const r = await answer(admin, { action: "when-idle", key: "press-0001", person: { realm: "x", objectId: "y" }, by: "Mallory" });
    expect(r.status).toBe(200);
    expect(r.json.ok).toBe(true);
    const seen = h.answers.slice(n);
    expect(seen).toEqual([{ key: "hub|press-0001", by: "Hub Admin (Hub admin)", body: { action: "when-idle" }, still: true }]);
    expect(h.launchIdle).toHaveBeenCalled();
    expect(records(before, "hub.update.when-idle")).toEqual([["held", "2.4.0-beta.26->2.4.0-beta.27"], ["completed", "2.4.0-beta.26->2.4.0-beta.27"]]);
  });
  it("the same key again is the same answer (the card's idempotency), not a second launch", async () => {
    const launches = h.launchIdle.mock.calls.length;
    const again = await answer(admin, { action: "when-idle", key: "press-0001" });
    expect(again.status).toBe(200);
    expect(h.launchIdle.mock.calls.length).toBe(launches);
  });
  it("Update now needs the card's literal confirm; without it the card refuses (400) and the audit says denied", async () => {
    const fresh = realCard(); fresh.offer();
    const r2 = await s3bRig({ selfUpdate: fresh.host });
    try {
      const a = await r2.signIn("admin"), before = r2.audits.length;
      expect((await r2.call(a, "POST", "/hub/v1/admin/hub-update/answer", { action: "now", key: "press-0002" })).status).toBe(400);
      expect(fresh.launchNow).not.toHaveBeenCalled();
      const ok = await r2.call(a, "POST", "/hub/v1/admin/hub-update/answer", { action: "now", key: "press-0003", confirm: "update-agend" });
      expect(ok.status).toBe(200);
      expect(fresh.launchNow).toHaveBeenCalledWith("Hub Admin (Hub admin)", expect.any(Function));
      expect(r2.audits.slice(before).filter((x: any) => x.action === "hub.update.now").map((x: any) => x.result)).toEqual(["held", "denied", "held", "completed"]);
    } finally { await r2.close(); }
  });
  it("a session that ends before the immediate launch: the card's stillAllowed answers false at the launch", async () => {
    const fresh = realCard(); fresh.offer();
    const r2 = await s3bRig({ selfUpdate: { ...fresh.host, answer: async (key, by, body, still) => {
      await r2.call(victim, "DELETE", "/hub/v1/session");                      // signed out between the press and the launch
      return fresh.host.answer(key, by, body, still);
    } } });
    const victim = await r2.signIn("admin");
    try {
      let atLaunch: boolean | null = null;
      fresh.launchNow.mockImplementation(async (_by: string, still: () => boolean) => { atLaunch = still(); return { ok: true } as const; });
      await r2.call(victim, "POST", "/hub/v1/admin/hub-update/answer", { action: "now", key: "press-0010", confirm: "update-agend" });
      expect(fresh.launchNow).toHaveBeenCalled();
      expect(atLaunch).toBe(false);
    } finally { await r2.close(); }
  });
  it("a pre-flight block is the card's 412 with its reason; the audit records the failing check", async () => {
    const fresh = realCard(); fresh.offer();
    fresh.block({ preflight: { class: "blocked", pressHere: false, checks: [{ id: "P2", ok: true }, { id: "P5", ok: false, code: "linger-off" }] } });
    const r2 = await s3bRig({ selfUpdate: fresh.host });
    try {
      const a = await r2.signIn("admin"), before = r2.audits.length;
      const r = await r2.call(a, "POST", "/hub/v1/admin/hub-update/answer", { action: "when-idle", key: "press-0004" });
      expect(r.status).toBe(412);
      expect(r.json).toMatchObject({ ok: false, key: "preflight", preflight: { checks: expect.any(Array) } });
      expect(fresh.launchIdle).not.toHaveBeenCalled();
      expect(r2.audits.slice(before).filter((x: any) => x.action === "hub.update.when-idle").map((x: any) => [x.result, x.reasonCode ?? null]))
        .toEqual([["held", "2.4.0-beta.26->2.4.0-beta.27"], ["denied", "preflight:linger-off"]]);
    } finally { await r2.close(); }
  });
  it("a pinned host refuses as the card does (409 pinned), audited denied", async () => {
    const fresh = realCard(); fresh.offer(); fresh.pin(true);
    const r2 = await s3bRig({ selfUpdate: fresh.host });
    try {
      const a = await r2.signIn("admin");
      const r = await r2.call(a, "POST", "/hub/v1/admin/hub-update/answer", { action: "pick-time", key: "press-0005", at: Date.now() + 3600_000 });
      expect(r.status).toBe(409);
      expect(r.json).toMatchObject({ ok: false, key: "card_changed", error: "pinned" });
      expect(r2.audits.at(-1)).toMatchObject({ action: "hub.update.pick-time", result: "denied", reasonCode: "pinned" });
    } finally { await r2.close(); }
  });
  it("Fable #4867 F1: the real refusal bodies, through the real Hub web client, keep the card's reason and pre-flight", async () => {
    const fresh = realCard(); fresh.offer();
    const r2 = await s3bRig({ selfUpdate: fresh.host });
    try {
      const a = await r2.signIn("admin");
      const fetchImpl = async (path: string, init: any) => {
        const r = await r2.call(a, init.method, path, init.body === undefined ? undefined : JSON.parse(init.body));
        return { ok: r.status >= 200 && r.status < 300, status: r.status, headers: new Headers(), json: async () => r.json };
      };
      const client: any = createHubWebClient({ fetchImpl } as any);
      fresh.pin(true);
      expect(await client.answerHubUpdate({ action: "not-now", key: "press-0101" })).toMatchObject({ ok: false, status: 409, code: "card_changed", error: "pinned" });
      fresh.pin(false); fresh.setBusy(true);
      expect(await client.answerHubUpdate({ action: "now", confirm: "update-agend", key: "press-0102" })).toMatchObject({ ok: false, status: 409, code: "update_running" });
      fresh.setBusy(false);
      fresh.block({ preflight: { class: "blocked", pressHere: false, checks: [{ id: "P5", ok: false, code: "linger-off" }] } });
      const pf = await client.answerHubUpdate({ action: "when-idle", key: "press-0103" });
      expect(pf).toMatchObject({ ok: false, status: 412, code: "preflight", preflight: { checks: [{ id: "P5", ok: false, code: "linger-off" }] } });
      fresh.block(null);
      expect(await client.answerHubUpdate({ action: "now", key: "press-0104" })).toMatchObject({ ok: false, status: 400, code: "invalid" });
      expect((await client.answerHubUpdate({ action: "now", key: "press-0104" })).error).toBeUndefined();    // a sentence is never passed on
    } finally { await r2.close(); }
  });
  it("Fable #4867 F3: the fleet's host passes its own updates.pause into the Hub's read", () => {
    const dir = mkdtempSync(join(tmpdir(), "m3887-fm-")); dirs.push(dir);
    const fm = new FleetManager(dir) as any;
    Object.defineProperty(fm, "webUpdate", { value: { updateState: () => ({ current: "2.4.2", offer: null, checkedAt: 0, checkFailed: false, preflight: null }), updateProgress: () => null, card: () => null } });
    fm.fleetConfig = { instances: {}, updates: { pause: [{ days: [1, 3], from: "09:00", to: "18:00" }] } };
    const host = fm.hubSelfUpdateHost();
    expect(host.state().pause).toEqual([{ days: [1, 3], from: "09:00", to: "18:00" }]);
    expect(host.state().hubOnly).toBe(true);
    expect([host.state().maxIdleWait, typeof host.state().timeZone]).toEqual([24, "string"]);   // M-4194: Pick a time's hint
    fm.fleetConfig = { instances: {}, updates: { maxIdleWait: 6 } };
    expect(host.state().maxIdleWait).toBe(6);
    fm.fleetConfig = { instances: { a: {} } };
    expect(host.state().pause).toEqual([]);
  });
  it("writes need CSRF and a well-formed key and action; nothing reaches the card otherwise", async () => {
    const n = h.answers.length;
    expect((await rig.call({ cookie: admin.cookie, csrf: "wrong" }, "POST", "/hub/v1/admin/hub-update/answer", { action: "not-now", key: "press-0006" })).status).toBe(403);
    expect((await answer(admin, { action: "install", key: "press-0007" })).json).toEqual({ ok: false, code: "invalid" });
    expect((await answer(admin, { action: "not-now", key: "short" })).json).toEqual({ ok: false, code: "invalid" });
    expect((await answer(admin, { action: "not-now" })).status).toBe(400);
    expect((await rig.call(admin, "GET", "/hub/v1/admin/hub-update/answer")).status).toBe(405);
    expect(h.answers.length).toBe(n);
  });
  it("Check for updates runs the host's own check and answers the fresh view; a refused check is passed through and audited", async () => {
    const before = rig.audits.length, checks = h.checks;
    const r = await rig.call(admin, "POST", "/hub/v1/admin/hub-update/check", {});
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, canPress: true, current: "2.4.0-beta.26" });
    expect(h.checks).toBe(checks + 1);
    h.failCheck({ ok: false, status: 429, error: "too_soon" });
    const t = await rig.call(admin, "POST", "/hub/v1/admin/hub-update/check", {});
    expect(t.status).toBe(429);
    expect(t.json).toEqual({ ok: false, code: "too_soon" });
    h.failCheck({ ok: true });
    expect(records(before, "hub.update.check").map(([r]: any) => r)).toEqual(["held", "completed", "held", "denied"]);
  });
});

describe("hubUpdateLabel", () => {
  it("names the Hub admin, strips control characters, and never stores a bare id", () => {
    expect(hubUpdateLabel("Ada Lovelace")).toBe("Ada Lovelace (Hub admin)");
    expect(hubUpdateLabel("Ada\nX")).toBe("Ada X (Hub admin)");
    expect(hubUpdateLabel("")).toBe("Hub admin");
    expect(hubUpdateLabel(undefined)).toBe("Hub admin");
  });
});

describe("§6: the update's own outcome, into the Hub audit when the restarted Hub starts", () => {
  it("a Hub that comes back from an update records it once, by the host, and marks it recorded", async () => {
    const recorded = vi.fn();
    let offered = 0;
    const host = { ...realCard().host, outcome: () => (recorded.mock.calls.length ? null : (offered++, { version: "2.4.0-beta.27", result: "rolled-back" as const })), outcomeRecorded: recorded };
    const r2 = await s3bRig({ selfUpdate: host });
    try {
      const rows = r2.audits.filter((a: any) => a.action === "hub.update.outcome");
      expect(rows).toEqual([expect.objectContaining({ actor: { kind: "local-host" }, result: "denied", reasonCode: "rolled-back:2.4.0-beta.27" })]);
      expect(recorded).toHaveBeenCalledTimes(1);
      expect(offered).toBe(1);
    } finally { await r2.close(); }
  });
  it("an updated Hub is a completed record; no marker this boot records nothing", async () => {
    const r2 = await s3bRig({ selfUpdate: { ...realCard().host, outcome: () => ({ version: "2.4.0-beta.27", result: "updated" as const }) } });
    const r3 = await s3bRig({ selfUpdate: { ...realCard().host, outcome: () => null } });
    try {
      expect(r2.audits.filter((a: any) => a.action === "hub.update.outcome").map((a: any) => [a.result, a.reasonCode])).toEqual([["completed", "updated:2.4.0-beta.27"]]);
      expect(r3.audits.filter((a: any) => a.action === "hub.update.outcome")).toEqual([]);
    } finally { await r2.close(); await r3.close(); }
  });
  it("an append that fails is retried a bounded number of times, and only a success marks it recorded", () => {
    const recorded = vi.fn(), appends: string[] = [], retries: Array<() => void> = [];
    const host = { outcome: () => ({ version: "1.0.0", result: "failed" as const }), outcomeRecorded: recorded } as unknown as HubSelfUpdateHost;
    let fail = 2;
    recordHubUpdateOutcome(host, o => { appends.push(o.result); if (fail-- > 0) throw new Error("not serving"); }, again => retries.push(again), 5);
    while (retries.length) retries.shift()!();
    expect(appends).toEqual(["failed", "failed", "failed"]);
    expect(recorded).toHaveBeenCalledTimes(1);
    const never = vi.fn(), tries: Array<() => void> = [];
    recordHubUpdateOutcome({ outcome: () => ({ version: "1.0.0", result: "failed" }), outcomeRecorded: never } as unknown as HubSelfUpdateHost, () => { throw new Error("down"); }, again => tries.push(again), 3);
    let n = 0; while (tries.length) { n++; tries.shift()!(); }
    expect(n).toBe(2);
    expect(never).not.toHaveBeenCalled();
  });
});
