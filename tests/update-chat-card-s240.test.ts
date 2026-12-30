import { promptReason } from "../src/prompts/reasons.js";
/**
 * M-3770 slice 1.5 (design #4480 §3.1): the update card in General's chat — one per fleet, following the fleet's card
 * (S-234's UpdateOfferCard): posted with Update when idle / Tonight / Not now when an offer newly qualifies; a fleet
 * admin's press answers the one card (anyone else is told privately; the buttons stay); every later state edits that same
 * message; a newer version replaces it; never on a web-only fleet; never for an offer that can't be installed here.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const spawned = vi.hoisted(() => [] as Array<{ cmd: string; args: string[]; child: any }>);
vi.mock("node:child_process", async importOriginal => {
  const real = await importOriginal<typeof import("node:child_process")>();
  return { ...real, spawn: ((cmd: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { unref: () => {}, pid: 0 }); spawned.push({ cmd, args, child }); return child;
  }) as never };
});
const AGEND = "/home/u/.npm-global/bin/agend";
const installed = vi.hoisted(() => ({ gate: null as Promise<void> | null }));
vi.mock("../src/update-dispatch.js", async importOriginal => {
  const real = await importOriginal<typeof import("../src/update-dispatch.js")>();
  return { ...real, resolveInstalledAgend: vi.fn(async () => { if (installed.gate) await installed.gate; return { ok: true, agend: AGEND, version: "2.3.5-beta.2" }; }) };
});
vi.mock("../src/update-launch.js", async importOriginal => {
  const real = await importOriginal<typeof import("../src/update-launch.js")>();
  return { ...real, resolveUpdateLaunch: (agend: string, _deps: unknown, npmDir?: string, pin?: string) => real.resolveUpdateLaunch(agend, {
    ...real.defaultUpdateLaunchDeps, platform: "darwin",
  }, npmDir, pin) };
});

const { FleetManager } = await import("../src/fleet-manager.js");
const { csrfTokenFor, tokenEpoch } = await import("../src/web-session.js");
const { DELAYED_UPDATE_SCRIPT, DELAYED_UPDATE_SCRIPT_PIN, DELAYED_UPDATE_SCRIPT_NPM_PIN, updateCommand } = await import("../src/update-dispatch.js");
const realLaunch = await vi.importActual<typeof import("../src/update-launch.js")>("../src/update-launch.js");
const { readUpdateProgress, beginUpdateProgress, setUpdateProgressStage } = await import("../src/update-marker.js");
const { hubNoticeDue, hubNoticeKey, HUB_UPDATE_REMIND_MS } = await import("../src/hub-update-notice.js");
const { setLocale } = await import("../src/locale.js");
const { updateTonightAt } = await import("../src/fleet-manager.js");

const dirs: string[] = [];
afterEach(() => { spawned.length = 0; installed.gate = null; vi.useRealTimers(); vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function raw(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const r = request({ host: "127.0.0.1", port, method, path, headers }, res => {
      const chunks: Buffer[] = []; res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => { const text = Buffer.concat(chunks).toString("utf8"); let b: any = text; try { b = JSON.parse(text); } catch { /* text */ } resolve({ status: res.statusCode ?? 0, body: b }); });
    });
    r.on("error", reject); if (body !== undefined) r.write(body); r.end();
  });
}
const ADVICE = null as any;

async function fleet(advice: typeof ADVICE | null = ADVICE) {
  const dir = mkdtempSync(join(tmpdir(), "agend-update-chat-card-")); dirs.push(dir);
  const fm = new FleetManager(dir) as any;
  const quiet = () => {};
  fm.logger = { info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet, fatal: quiet, child: () => fm.logger };
  fm.fleetConfig = { instances: { general: { working_directory: "/tmp", topic_id: 7 } }, defaults: {} };
  vi.spyOn(fm, "runningAgendVersion").mockReturnValue("2.3.5-beta.2");
  let current = advice;
  fm.hubRecommendationRead = () => current;
  fm.initializeWebAuthTokens(); fm.startHealthServer(0);
  await vi.waitFor(() => expect(fm.getDashboardAccess().ready).toBe(true));
  const port = ((fm.healthServer as Server).address() as { port: number }).port, origin = `http://127.0.0.1:${port}`;
  const { sessionId } = fm.webSessions.create({ tier: "admin", surface: "local", label: "t", tokenEpoch: tokenEpoch(fm.webToken), owner: { adapterId: "discord", userId: "1" } });
  const write = (key: string) => ({ cookie: `agend_session=${sessionId}`, origin, "x-agend-csrf": csrfTokenFor(sessionId), "content-type": "application/json", "idempotency-key": key });
  const start = (key: string, recommended?: unknown) => raw(port, "POST", "/ui/update/start", write(key), JSON.stringify({ confirm: "update-agend", ...(recommended !== undefined ? { recommended } : {}) }));
  const stop = async () => { try { (fm as any).updateCard?.close(); } catch { /* already closed */ } fm.stormWindow.shutdown(); fm.spawnGate.shutdown(); await new Promise<void>(r => (fm.healthServer as Server).close(() => r())); };
  return { fm, dir, start, stop, setAdvice: (a: typeof ADVICE | null) => { current = a; } };
}
const settle = () => new Promise(r => setTimeout(r, 30));

async function general(f: Awaited<ReturnType<typeof fleet>>, webOnly = false) {
  const posted: any[] = [], edits: string[] = [], alerts: any[] = [];
  const adapter = { notifyAlert: vi.fn(async (_chat: string, alert: any) => { alerts.push(alert); return { chatId: "-100", threadId: "7", messageId: `m${alerts.length}` }; }),
    editMessage: vi.fn(async (_c: string, _m: string, text: string) => { edits.push(text); }) };
  vi.spyOn(f.fm, "webOnlyPromptPlace").mockReturnValue(webOnly);
  vi.spyOn(f.fm, "findGeneralInstance").mockReturnValue("general");
  vi.spyOn(f.fm, "getInstanceAdapterId").mockReturnValue("tg");
  vi.spyOn(f.fm, "getAdapterForInstance").mockReturnValue(adapter);
  vi.spyOn(f.fm, "getGroupIdForInstance").mockReturnValue("-100");
  vi.spyOn(f.fm, "fleetAdminGate").mockImplementation((...a: unknown[]) => (a[0] === "1" ? "ok" : "denied"));
  const retired: string[] = [];
  vi.spyOn(f.fm, "retireNonceButtons").mockImplementation(async (...a: unknown[]) => { retired.push(String(a[2])); });
  // Agents at work: an answer waits, nothing launches.
  vi.spyOn(f.fm, "hubUpdateIdle").mockReturnValue(false);
  vi.spyOn(f.fm, "launchInstalledUpdate").mockImplementation(async () => { throw new Error("must not launch in this test"); });
  f.fm.updatePreflight = { class: "self", checkedAt: 1, pressHere: true, checks: [{ id: "P3", ok: true }] };
  return { posted, alerts, edits, retired, adapter };
}
const offer = (f: any, version = "2.3.5-beta.3") => f.fm.recordUpdateCheck("2.3.5-beta.2", { target: version, fromChannel: true });
const press = (f: any, g: any, action: string, userId = "1") => {
  const id = g.alerts.at(-1).choices.find((c: any) => c.id.endsWith(`:${action}`)).id as string;
  const ack = vi.fn();
  return { ack, run: f.fm.handleUpdateCardCallback({ callbackData: id, userId, username: userId === "1" ? "Example owner" : "someone", chatId: "-100", threadId: "7", messageId: g.alerts.length ? `m${g.alerts.length}` : "m1", ack }, "tg", g.adapter) };
};

describe("M-3770 1.5: the update card in General's chat", () => {
  it("M-4476 expires an old Update now button without asking or reposting", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      offer(f, "2.4.4-beta.17");
      await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      f.fm.runningAgendVersion.mockReturnValue("2.4.4-beta.19");
      expect(await press(f, g, "now").run).toBe(true);
      expect(g.retired.at(-1)).toMatch(/expired/i);
      await f.fm.syncUpdateChatCard();
      expect(g.alerts).toHaveLength(1);
      expect(f.fm.updateOfferView()).toBeNull();
    } finally { await f.stop(); }
  });

  it("posts once when an offer qualifies: the two sentences, Update when idle / Tonight / Not now; never twice, never web-only", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      offer(f); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      const a = g.alerts[0];
      expect(a.message ?? a.text ?? JSON.stringify(a)).toContain("AgEnD 2.3.5-beta.3 is ready.");
      expect(JSON.stringify(a)).toContain("Your work continues; if the new version won't start, AgEnD tries to roll back to 2.3.5-beta.2.");
      expect(a.choices.map((c: any) => c.label)).toEqual(["Update now", "Update when idle", "Tonight", "Not now"]);   // M-3967: 立即更新 too
      expect(a.choices.map((c: any) => c.id)).toEqual(expect.arrayContaining([expect.stringMatching(/^update-card:[0-9a-f]{32}:when-idle$/)]));
      await f.fm.syncUpdateChatCard(); offer(f); await settle(); await f.fm.syncUpdateChatCard();
      expect(g.alerts).toHaveLength(1);
    } finally { await f.stop(); }
    const w = await fleet();
    try { const g = await general(w, true); offer(w); await settle(); await w.fm.syncUpdateChatCard(); expect(g.alerts).toEqual([]); } finally { await w.stop(); }
  });
  it("a non-admin's press is told privately, the buttons stay; an admin's Update when idle answers the one card and edits the message", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      offer(f); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      const stranger = press(f, g, "when-idle", "9");
      expect(await stranger.run).toBe(true);
      expect(stranger.ack).toHaveBeenCalledWith(expect.stringMatching(/admin/i));
      expect(g.retired).toEqual([]);
      expect(f.fm.updateOfferView().state).toBe("offered");
      expect(await press(f, g, "when-idle").run).toBe(true);
      expect(f.fm.updateOfferView().state).toBe("waiting-idle");
      expect(g.retired.at(-1)).toMatch(/Updating to 2\.3\.5-beta\.3 as soon as your agents are idle\. · answered by Example owner/);
    } finally { await f.stop(); }
  });
  it("Tonight schedules 22:00 (the next one at least 30 min ahead); Not now hides it", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      offer(f); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      expect(await press(f, g, "tonight").run).toBe(true);
      const v = f.fm.updateOfferView();
      expect(v.state).toBe("scheduled");
      const at = new Date(v.scheduledAt);
      expect([at.getHours(), at.getMinutes()]).toEqual([22, 0]);
      expect(v.scheduledAt - Date.now()).toBeGreaterThanOrEqual(30 * 60_000);
    } finally { await f.stop(); }
    const n = await fleet();
    try {
      const g = await general(n);
      offer(n); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      expect(await press(n, g, "not-now").run).toBe(true);
      expect(n.fm.updateOfferView().state).toBe("not-now");
    } finally { await n.stop(); }
  });
  it("a later state edits the same message (a cancel from the web); a newer version replaces the card", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      offer(f); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      expect(await press(f, g, "when-idle").run).toBe(true);
      // M-3967: the wait is a card of its own, with Update now and Cancel.
      await vi.waitFor(() => expect(g.alerts).toHaveLength(2));
      expect(g.alerts[1].choices.map((c: any) => c.label)).toEqual(["Update now", "Cancel"]);
      await f.fm.ensureUpdateCard().answer("web-cancel-1", "Example owner", { action: "cancel" });
      await f.fm.syncUpdateChatCard();
      // Offered again (the same version): a fresh card, the old message says it was cancelled.
      expect(g.alerts).toHaveLength(3);
      expect([...g.edits, ...g.retired].some((t) => /cancelled/.test(t))).toBe(true);
      offer(f, "2.3.5-beta.4"); await vi.waitFor(() => expect(g.alerts).toHaveLength(4));
      expect(g.retired.some((t) => /newer card replaced this one \(2\.3\.5-beta\.4\)/.test(t))).toBe(true);
    } finally { await f.stop(); }
  });
  it("the daily check no longer posts \"Run: /update\" for an offer this install can take: the card, once", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      const topic = vi.spyOn(f.fm, "notifyInstanceTopic").mockImplementation(() => true);
      f.fm.lookUpUpdateTarget = vi.fn(async () => ({ target: "2.3.5-beta.3", fromChannel: true }));
      await f.fm.checkForUpdates(); await f.fm.checkForUpdates();
      await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      expect(topic.mock.calls.map((c) => String(c[1]))).not.toEqual(expect.arrayContaining([expect.stringContaining("Run: /update")]));
    } finally { await f.stop(); }
  });
  // ── #4485 review: lifecycle cases ──
  it("restart or expiry: an offered card with no live buttons is marked expired and a live one is posted; a stale click answers nothing", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      offer(f); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      const oldId = g.alerts[0].choices[0].id as string;
      await vi.waitFor(() => expect(f.fm.readUpdateChatCard()?.nonce).toBeTruthy());
      f.fm.pendingNonceButtons.clear();                                    // a restart (or the week's expiry)
      await f.fm.syncUpdateChatCard();
      await vi.waitFor(() => expect(g.alerts).toHaveLength(2));
      expect(g.edits.at(-1)).toMatch(/expired/);
      // A click on the dead card: nothing is answered.
      const ack = vi.fn();
      await f.fm.handleUpdateCardCallback({ callbackData: oldId, userId: "1", username: "Example owner", chatId: "-100", threadId: "7", messageId: "m1", ack }, "tg", g.adapter);
      expect(f.fm.updateOfferView().state).toBe("offered");
      await f.fm.syncUpdateChatCard();
      expect(g.alerts).toHaveLength(2);                                     // one usable card, not a new one per sync
    } finally { await f.stop(); }
  });
  it("a click while the card is still being posted: answered, recorded, and a later state edits the real message", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
      g.adapter.notifyAlert.mockImplementationOnce(async (_c: string, alert: any) => { g.alerts.push(alert); await gate; return { chatId: "-100", threadId: "7", messageId: "m-real" }; });
      offer(f); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      const id = g.alerts[0].choices.find((c: any) => c.id.endsWith(":when-idle")).id as string;
      await f.fm.handleUpdateCardCallback({ callbackData: id, userId: "1", username: "Example owner", chatId: "-100", threadId: "7", messageId: "m-real", ack: vi.fn() }, "tg", g.adapter);
      expect(f.fm.updateOfferView().state).toBe("waiting-idle");
      release();
      // M-3967: the answer is recorded on the real message, then the wait's own card (Update now / Cancel) follows it.
      await vi.waitFor(() => expect(g.alerts).toHaveLength(2));
      await vi.waitFor(() => expect(f.fm.readUpdateChatCard()).toMatchObject({ state: "waiting-idle", messageId: "m2" }));
      await settle();
      expect(g.edits).toEqual([]);                                          // the "· answered by" reply stands (not re-edited)
      expect(g.retired.filter((t) => /expired|replaced|cancelled/.test(t))).toEqual([]);   // m-real is not called expired
    } finally { await f.stop(); }
  });
  it("a newer version while the card is being posted: the posted one is replaced after, and its button never answers the newer offer", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
      g.adapter.notifyAlert.mockImplementationOnce(async (_c: string, alert: any) => { g.alerts.push(alert); await gate; return { chatId: "-100", threadId: "7", messageId: "mA" }; });
      offer(f, "2.3.5-beta.3"); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      offer(f, "2.3.5-beta.4");                                            // while A is being posted
      release();
      await vi.waitFor(() => expect(g.alerts).toHaveLength(2));
      expect(JSON.stringify(g.alerts[1])).toContain("2.3.5-beta.4");
      expect(g.retired.some((t) => /replaced this one \(2\.3\.5-beta\.4\)/.test(t))).toBe(true);
      // A stale button still live (the card moved on without a sync): pressing it answers nothing.
      const live = g.alerts[1].choices.find((c: any) => c.id.endsWith(":when-idle")).id as string;
      f.fm.ensureUpdateCard().noteOffer({ version: "2.3.5-beta.5", channel: "beta", installable: true });
      await f.fm.handleUpdateCardCallback({ callbackData: live, userId: "1", username: "Example owner", chatId: "-100", threadId: "7", messageId: "m2", ack: vi.fn() }, "tg", g.adapter);
      expect(f.fm.updateOfferView()).toMatchObject({ version: "2.3.5-beta.5", state: "offered" });
      expect(g.retired.at(-1)).toMatch(/replaced this one \(2\.3\.5-beta\.5\)/);
    } finally { await f.stop(); }
  });
  it("#4485 r2: a newer offer and an early click on the older card, both before its post returns: no answer; the current card after", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
      g.adapter.notifyAlert.mockImplementationOnce(async (_c: string, alert: any) => { g.alerts.push(alert); await gate; return { chatId: "-100", threadId: "7", messageId: "mA" }; });
      offer(f, "2.3.5-beta.3"); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      offer(f, "2.3.5-beta.4");                                            // B arrives while A's post is pending
      const aId = g.alerts[0].choices.find((c: any) => c.id.endsWith(":when-idle")).id as string;
      await f.fm.handleUpdateCardCallback({ callbackData: aId, userId: "1", username: "Example owner", chatId: "-100", threadId: "7", messageId: "mA", ack: vi.fn() }, "tg", g.adapter);
      expect(f.fm.updateOfferView()).toMatchObject({ version: "2.3.5-beta.4", state: "offered" });   // B was not answered by A's button
      expect(g.retired.at(-1)).toMatch(/replaced this one \(2\.3\.5-beta\.4\)/);
      release();
      await vi.waitFor(() => expect(g.alerts.some((a: any) => JSON.stringify(a).includes("2.3.5-beta.4"))).toBe(true));
      expect(f.fm.updateOfferView()).toMatchObject({ version: "2.3.5-beta.4", state: "offered" });
    } finally { await f.stop(); }
  });
  it("a press on a card with no version binding answers nothing (fail closed)", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      offer(f); await vi.waitFor(() => expect(f.fm.readUpdateChatCard()?.nonce).toBeTruthy());
      f.fm.updateChatCardVersion.clear();
      expect(await press(f, g, "when-idle").run).toBe(true);
      expect(f.fm.updateOfferView().state).toBe("offered");
      expect(g.retired.at(-1)).toMatch(/expired/);
    } finally { await f.stop(); }
  });
  it("a change while an edit is in flight is not lost: the sync runs again when the edit is done", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      offer(f); await vi.waitFor(() => expect(f.fm.readUpdateChatCard()?.nonce).toBeTruthy());
      expect(await press(f, g, "when-idle").run).toBe(true);
      await vi.waitFor(() => expect(f.fm.readUpdateChatCard()?.state).toBe("waiting-idle"));
      await vi.waitFor(() => expect(f.fm.readUpdateChatCard()?.nonce).toBeTruthy());   // M-3967: the wait's own card, live
      let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
      const retiredBefore = g.retired.length;
      vi.mocked(f.fm.retireNonceButtons).mockImplementationOnce(async (...a: unknown[]) => { g.retired.push(String(a[2])); await gate; });
      // waiting → scheduled (from the web): the wait's card is edited (its buttons retired), held open.
      await f.fm.ensureUpdateCard().answer("web-pick-z", "Example owner", { action: "pick-time", at: Date.now() + 3 * 3600_000 });
      const editing = f.fm.syncUpdateChatCard();
      await vi.waitFor(() => expect(g.retired.length).toBe(retiredBefore + 1));
      // Meanwhile it is cancelled on the web: offered again. This sync is asked for while the edit runs.
      await f.fm.ensureUpdateCard().answer("web-cancel-z", "Example owner", { action: "cancel" });
      await f.fm.syncUpdateChatCard();
      const before = g.alerts.length;
      release(); await editing;
      // The fresh offer's card, without waiting for the minute timer.
      await vi.waitFor(() => expect(g.alerts.slice(before).some((a: any) => a.choices.some((c: any) => c.id.endsWith(":when-idle")))).toBe(true));
    } finally { await f.stop(); }
  });
  it("the second line is Phase 1's best effort: passing P3 → tries to roll back; failing → can't restart itself; none → work continues", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      await general(f);
      const view = { version: "2.3.5-beta.3", state: "offered", installable: true, channel: "beta" };
      f.fm.updatePreflight = { checks: [{ id: "P3", ok: true }] };
      expect(f.fm.updateChatCardText(view, "2.3.5-beta.2")).toBe("🆕 AgEnD 2.3.5-beta.3 is ready.\nYour work continues; if the new version won't start, AgEnD tries to roll back to 2.3.5-beta.2.");
      f.fm.updatePreflight = { checks: [{ id: "P3", ok: false, code: "not-service" }] };
      expect(f.fm.updateChatCardText(view, "2.3.5-beta.2")).toContain("this setup needs AgEnD restarted by hand");
      f.fm.updatePreflight = null;
      expect(f.fm.updateChatCardText(view, "2.3.5-beta.2")).toBe("🆕 AgEnD 2.3.5-beta.3 is ready.\nYour work continues.");
      setLocale("zh-TW");
      f.fm.updatePreflight = { checks: [{ id: "P3", ok: true }] };
      expect(f.fm.updateChatCardText(view, "2.3.5-beta.2")).toContain("新版起不來時，AgEnD 會嘗試退回 2.3.5-beta.2");
      setLocale("en");
    } finally { await f.stop(); }
  });
  it("never posts an offer this install can't take (an alpha's stable)", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      f.fm.recordUpdateCheck("2.4.0-alpha.3", { target: "2.5.0", fromChannel: false });
      await settle(); await f.fm.syncUpdateChatCard();
      expect(g.alerts).toEqual([]);
    } finally { await f.stop(); }
  });
});

describe("M-3864 R1: the chat card offers what this machine allows, and says why when it can't update", () => {
  const STOP = { class: "stop", checkedAt: 1, pressHere: false, checks: [{ id: "P3", ok: true }, { id: "P9", ok: false, code: "container" }] };
  const ADMIN_ONLY = { class: "admin-only", checkedAt: 1, pressHere: true, checks: [{ id: "P3", ok: false, code: "service-unknown" }] };
  it("can't update here (a stop): the reason, and Not now only; an admin-only machine: no Tonight", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      f.fm.updatePreflight = STOP;
      vi.spyOn(f.fm, "refreshUpdatePreflight").mockResolvedValue(undefined);
      offer(f); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      expect(JSON.stringify(g.alerts[0])).toContain("AgEnD can't update here until this is fixed: AgEnD runs in a container; update the image.");
      expect(g.alerts[0].choices.map((c: any) => c.label)).toEqual(["Not now"]);
      await settle();
      f.fm.updatePreflight = ADMIN_ONLY;
      await f.fm.syncUpdateChatCard();
      await vi.waitFor(() => expect(g.alerts).toHaveLength(2));
      expect(g.alerts[1].choices.map((c: any) => c.label)).toEqual(["Update now", "Update when idle", "Not now"]);
      expect(g.retired.at(-1)).toBe("A newer card replaced this one (2.3.5-beta.3).");
      await f.fm.syncUpdateChatCard();
      expect(g.alerts).toHaveLength(2);                                                  // same buttons: not posted again
      setLocale("zh-TW");
      f.fm.updatePreflight = STOP;
      expect(f.fm.updateChatCardText({ version: "2.3.5-beta.3", state: "offered", installable: true, channel: "beta" }, "2.3.5-beta.2")).toContain("這個問題解決前，AgEnD 無法在這裡更新：");
      setLocale("en");
    } finally { await f.stop(); }
  });
  it("a press the machine refuses says why in words, and that text is not overwritten as expired", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      vi.spyOn(f.fm, "refreshUpdatePreflight").mockResolvedValue(undefined);
      offer(f); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      f.fm.updatePreflight = STOP;                                                       // found since the card was posted
      expect(await press(f, g, "when-idle").run).toBe(true);
      expect(g.retired.at(-1)).toBe("The AgEnD computer can't be updated from here: AgEnD runs in a container; update the image. It keeps its current version.");
      expect(f.fm.updateOfferView().state).toBe("offered");
      const before = g.retired.length;
      await f.fm.syncUpdateChatCard();
      await vi.waitFor(() => expect(g.alerts).toHaveLength(2));
      expect(g.alerts[1].choices.map((c: any) => c.label)).toEqual(["Not now"]);
      expect(g.retired.slice(before)).toEqual([]);
      expect(g.edits.join("|")).not.toMatch(/expired/);
    } finally { await f.stop(); }
  });
  it("Prism #4584 (1): a press refused while its card is still being posted keeps its words; the next card follows the machine", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      vi.spyOn(f.fm, "refreshUpdatePreflight").mockResolvedValue(undefined);
      let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
      g.adapter.notifyAlert.mockImplementationOnce(async (_c: string, alert: any) => { g.alerts.push(alert); await gate; return { chatId: "-100", threadId: "7", messageId: "m-real" }; });
      offer(f); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      f.fm.updatePreflight = STOP;
      const id = g.alerts[0].choices.find((c: any) => c.id.endsWith(":when-idle")).id as string;
      await f.fm.handleUpdateCardCallback({ callbackData: id, userId: "1", username: "Example owner", chatId: "-100", threadId: "7", messageId: "m-real", ack: vi.fn() }, "tg", g.adapter);
      expect(g.retired.at(-1)).toBe("The AgEnD computer can't be updated from here: AgEnD runs in a container; update the image. It keeps its current version.");
      const before = g.retired.length;
      release();
      await vi.waitFor(() => expect(g.alerts).toHaveLength(2));                           // posted again, with what the machine allows
      expect(g.alerts[1].choices.map((c: any) => c.label)).toEqual(["Not now"]);
      expect(g.retired.slice(before)).toEqual([]);
      expect(g.edits.join("|")).not.toMatch(/expired/);
    } finally { await f.stop(); }
  });
  it("Prism #4584 (2): another reason it can't update here (same Not now only) posts the card again with the new reason", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      vi.spyOn(f.fm, "refreshUpdatePreflight").mockResolvedValue(undefined);
      f.fm.updatePreflight = STOP;
      offer(f); await vi.waitFor(() => expect(g.alerts).toHaveLength(1)); await settle();
      f.fm.updatePreflight = { class: "stop", checkedAt: 1, pressHere: false, checks: [{ id: "P8", ok: false, code: "update-running", detail: { path: "another-update" } }] };
      await f.fm.syncUpdateChatCard();
      await vi.waitFor(() => expect(g.alerts).toHaveLength(2));
      expect(g.alerts[1].choices.map((c: any) => c.label)).toEqual(["Not now"]);
      expect(JSON.stringify(g.alerts[1])).toContain("another AgEnD update is running here (another-update); wait for it to finish.");
      expect(g.retired.at(-1)).toBe("A newer card replaced this one (2.3.5-beta.3).");
      await settle(); await f.fm.syncUpdateChatCard();
      expect(g.alerts).toHaveLength(2);
    } finally { await f.stop(); }
  });
  it("a fresh pre-flight result brings the card in line by itself", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      const probe = vi.spyOn(f.fm, "probeUpdatePreflight").mockResolvedValue({ class: "self", checkedAt: Date.now(), pressHere: true, checks: ["P1", "P2", "P3", "P4", "P8", "P9"].map(id => ({ id, ok: true })), target: null, install: null });
      offer(f); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      await f.fm.refreshUpdatePreflight(); await settle();
      expect(probe).toHaveBeenCalled();
      expect(g.alerts.at(-1).choices.map((c: any) => c.label)).toEqual(["Update now", "Update when idle", "Tonight", "Not now"]);
      probe.mockResolvedValue({ class: "stop", checkedAt: Date.now(), pressHere: false, checks: [{ id: "P9", ok: false, code: "container" }], target: null, install: null });
      f.fm.updatePreflight = null;
      await f.fm.refreshUpdatePreflight();
      await vi.waitFor(() => expect(g.alerts.at(-1).choices.map((c: any) => c.label)).toEqual(["Not now"]));
    } finally { await f.stop(); }
  });
});

describe("M-3864 R2: the chat card says and picks times in the fleet's zone, not the machine's clock", () => {
  it("Tonight is 22:00 where the fleet is: today's when 30 min or more ahead, else tomorrow's; an unknown zone falls back to UTC", () => {
    const now = Date.parse("2026-11-27T06:00:00Z");                                   // 14:00 in Taipei
    expect(new Date(updateTonightAt(now, "Asia/Taipei")).toISOString()).toBe("2026-11-27T14:00:00.000Z");
    expect(new Date(updateTonightAt(now, "UTC")).toISOString()).toBe("2026-11-27T22:00:00.000Z");
    expect(new Date(updateTonightAt(now, "America/New_York")).toISOString()).toBe("2026-11-28T03:00:00.000Z");
    expect(new Date(updateTonightAt(Date.parse("2026-11-27T13:45:00Z"), "Asia/Taipei")).toISOString()).toBe("2026-11-28T14:00:00.000Z");
    expect(new Date(updateTonightAt(Date.parse("2026-11-27T13:29:00Z"), "Asia/Taipei")).toISOString()).toBe("2026-11-27T14:00:00.000Z");
    expect(new Date(updateTonightAt(now, "Not/AZone")).toISOString()).toBe("2026-11-27T22:00:00.000Z");
    // Prism #4585: the evening before a DST change (Sydney: on 2026-10-04 02:00, off 2026-04-05 03:00) is still 22:00 there.
    expect(new Date(updateTonightAt(Date.parse("2026-10-03T10:00:00Z"), "Australia/Sydney")).toISOString()).toBe("2026-10-03T12:00:00.000Z");
    expect(new Date(updateTonightAt(Date.parse("2026-04-04T09:00:00Z"), "Australia/Sydney")).toISOString()).toBe("2026-04-04T11:00:00.000Z");
    // and the evening of a change, either way (New York: on 2026-03-08, off 2026-11-01).
    expect(new Date(updateTonightAt(Date.parse("2026-03-08T15:00:00Z"), "America/New_York")).toISOString()).toBe("2026-03-09T02:00:00.000Z");
    expect(new Date(updateTonightAt(Date.parse("2026-11-01T15:00:00Z"), "America/New_York")).toISOString()).toBe("2026-11-02T03:00:00.000Z");
  });
  it("with defaults.scheduler.default_timezone set: Tonight schedules its 22:00, and the card and /update say the time with its offset", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone === "Pacific/Kiritimati" ? "Pacific/Pago_Pago" : "Pacific/Kiritimati";   // never the machine's
      f.fm.fleetConfig.defaults = { scheduler: { default_timezone: zone } };
      offer(f); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      expect(await press(f, g, "tonight").run).toBe(true);
      const v = f.fm.updateOfferView();
      expect(v.scheduledAt).toBe(updateTonightAt(v.scheduledAt - 31 * 60_000 >= Date.now() ? Date.now() : Date.now(), zone));
      expect(new Date(v.scheduledAt).toLocaleString("sv-SE", { timeZone: zone, hour12: false }).slice(11, 16)).toBe("22:00");
      const offset = zone === "Pacific/Kiritimati" ? "UTC+14" : "UTC-11";
      expect(g.retired.at(-1)).toMatch(new RegExp(`at \\d{4}-\\d{2}-\\d{2} 22:00 \\(${offset.replace("+", "\\+")}\\), when your agents are idle`));
      expect(f.fm.updateChatCardText(v, "2.3.5-beta.2")).toContain(`22:00 (${offset})`);
      expect(f.fm.describeUpdateOffer()).toContain(`22:00 (${offset})`);                  // /update's reply
    } finally { await f.stop(); }
  });
});

// M-3967 (user 11-30): the chat card offers 立即更新 like the web's; it asks once, naming who works; a wait and a picked
// time keep 立即更新 and 取消, naming who it waits for; a typed /update shows the card itself where it was typed.
describe("M-3967: the chat card's Update now, the wait's buttons, and /update showing the card", () => {
  const nowPress = (f: any, g: any, action: "go" | "keep", userId = "1") => {
    const id = g.alerts.at(-1).choices.find((c: any) => c.id.endsWith(`:${action}`)).id as string;
    const ack = vi.fn();
    return { ack, run: f.fm.handleUpdateNowCallback({ callbackData: id, userId, username: userId === "1" ? "Example owner" : "someone", chatId: "-100", threadId: "7", messageId: `m${g.alerts.length}`, ack }, "tg", g.adapter) };
  };

  it("M-4476 rejects a stale confirmation, cached web start and pinned idle launch", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      offer(f);
      await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      expect(await press(f, g, "now").run).toBe(true);
      await vi.waitFor(() => expect(g.alerts).toHaveLength(2));
      f.fm.runningAgendVersion.mockReturnValue("2.3.5-beta.3");
      expect(await nowPress(f, g, "go").run).toBe(true);
      expect(g.retired.at(-1)).toMatch(/expired/i);
      expect(f.fm.webUpdate.updateState().offer).toBeNull();
      vi.spyOn(f.fm, "refreshUpdateOffer").mockResolvedValue(undefined); // Keep the cached target for the launch check.
      expect(await f.fm.startWebUpdate("admin", () => true)).toMatchObject({ ok: false, status: 409 });
      const control = { current: () => true, claim: vi.fn(() => true) };
      expect(await f.fm.launchHubUpdate({ id: "old", version: "2.3.5-beta.2" }, control)).toBe(false);
      expect(control.claim).not.toHaveBeenCalled();
      expect(f.fm.launchInstalledUpdate).not.toHaveBeenCalled();
    } finally { await f.stop(); }
  });

  it("S-277: one working agent — the question says '1 agent is working (…). It stops …' (singular)", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      vi.spyOn(f.fm, "updateBusyNames").mockReturnValue(["Alpha helper"]);
      vi.spyOn(f.fm, "startWebUpdate").mockResolvedValue({ ok: true });
      offer(f); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      expect(await press(f, g, "now").run).toBe(true);
      await vi.waitFor(() => expect(g.alerts).toHaveLength(2));
      expect(g.alerts[1].message).toBe("Update AgEnD to 2.3.5-beta.3 now?\n1 agent is working (Alpha helper). It stops for a few minutes while AgEnD restarts. You may need to tell it to continue afterwards.");
    } finally { await f.stop(); }
  });

  it("Update now asks once naming who works; the card is not posted again meanwhile; Cancel leaves it, Update now answers the card's Update now", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      vi.spyOn(f.fm, "updateBusyNames").mockReturnValue(["Alpha helper", "Beta helper", "Gamma helper"]);
      const web = vi.spyOn(f.fm, "startWebUpdate").mockResolvedValue({ ok: true });
      offer(f); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      expect(await press(f, g, "now").run).toBe(true);
      expect(g.retired.at(-1)).toMatch(/AgEnD 2\.3\.5-beta\.3 is ready\.[\s\S]*\nUpdate now: asked by Example owner, answer below\.$/);
      await vi.waitFor(() => expect(g.alerts).toHaveLength(2));
      const q = g.alerts[1];
      expect(q.message).toBe("Update AgEnD to 2.3.5-beta.3 now?\n3 agents are working (Alpha helper, Beta helper and 1 more). They stop for a few minutes while AgEnD restarts. Some may need you to tell them to continue afterwards.");
      expect(q.choices.map((c: any) => c.label)).toEqual(["Update now", "Cancel"]);
      expect(q.choices.map((c: any) => c.id)).toEqual([expect.stringMatching(/^update-now:[0-9a-f]{32}:go$/), expect.stringMatching(/^update-now:[0-9a-f]{32}:keep$/)]);
      expect(Buffer.byteLength(q.choices[0].id)).toBeLessThanOrEqual(64);
      await f.fm.syncUpdateChatCard();
      expect(g.alerts).toHaveLength(2);                                                    // the question is open: no second card
      // Someone who is not a fleet admin: told privately, nothing happens.
      const stranger = nowPress(f, g, "go", "9");
      expect(await stranger.run).toBe(true);
      expect(stranger.ack).toHaveBeenCalledWith(expect.stringMatching(/admin/i));
      expect(web).not.toHaveBeenCalled();
      // Through the fleet's callback dispatch, as a platform press arrives.
      const keepId = g.alerts.at(-1).choices.find((c: any) => c.id.endsWith(":keep")).id as string;
      await f.fm.dispatchAdapterCallback({ callbackData: keepId, userId: "1", username: "Example owner", chatId: "-100", threadId: "7", messageId: "m2", ack: vi.fn() }, "tg", g.adapter);
      expect(g.retired.at(-1)).toBe("The update offer is still open.");
      expect(web).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(g.alerts).toHaveLength(3));                          // the card, with its buttons again
      expect(g.alerts[2].choices.map((c: any) => c.label)).toEqual(["Update now", "Update when idle", "Tonight", "Not now"]);
      expect(await press(f, g, "now").run).toBe(true);
      await vi.waitFor(() => expect(g.alerts).toHaveLength(4));
      expect(await nowPress(f, g, "go").run).toBe(true);
      expect(web).toHaveBeenCalledTimes(1);                                                // the card's Update now (the web's start)
      expect(f.fm.ensureUpdateCard().view()?.lastAnswer).toMatchObject({ action: "now", by: "Example owner" });
      expect(g.retired.at(-1)).toMatch(/· answered by Example owner$/);
    } finally { await f.stop(); }
  });

  it("M-4211: Update now's press says the update started before the launch ends; a second press, by anyone, is told so and starts nothing", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      vi.spyOn(f.fm, "updateBusyNames").mockReturnValue([]);
      let release!: (v: { ok: true }) => void;
      const web = vi.spyOn(f.fm, "startWebUpdate").mockImplementation(() => new Promise(r => { release = r as never; }));
      offer(f); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      expect(await press(f, g, "now").run).toBe(true);
      await vi.waitFor(() => expect(g.alerts).toHaveLength(2));
      const goId = g.alerts[1].choices.find((c: any) => c.id.endsWith(":go")).id as string;
      const click = (userId: string) => {
        const ack = vi.fn();
        const run = f.fm.dispatchAdapterCallback({ callbackData: goId, userId, username: userId === "1" ? "Example owner" : "someone", chatId: "-100", threadId: "7", messageId: "m2", ack }, "tg", g.adapter);
        return { ack, run };
      };
      const first = click("1");
      // The launch is still running: the buttons are gone and the message says the update is starting.
      await vi.waitFor(() => expect(web).toHaveBeenCalledTimes(1));
      expect(first.ack).toHaveBeenCalled();
      expect(g.retired.at(-1)).toBe("Updating to 2.3.5-beta.3… · answered by Example owner");
      const before = g.retired.length;
      for (const userId of ["1", "9"]) {
        const again = click(userId);
        expect(await again.run).toBe(true);
        expect(again.ack).toHaveBeenCalledWith(promptReason(userId === "1" ? "busy" : "unknown"));
      }
      expect(g.retired).toHaveLength(before);                                              // the message is not edited (never "expired")
      expect(web).toHaveBeenCalledTimes(1);                                                // nothing else started
      release({ ok: true });
      expect(await first.run).toBe(true);
      expect(g.retired.slice(before)).toEqual([]);                                         // the outcome says the same: no second edit
      // The settled prompt is no longer busy. This rig stubs the card edit.
      const late = click("1");
      expect(await late.run).toBe(true);
      expect(late.ack).toHaveBeenCalledWith(promptReason("unknown"));
    } finally { await f.stop(); }
  });

  it("M-4211: a launch that fails after the early line edits the message with why", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      vi.spyOn(f.fm, "updateBusyNames").mockReturnValue([]);
      vi.spyOn(f.fm, "startWebUpdate").mockRejectedValue(new Error("disk full"));
      offer(f); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      expect(await press(f, g, "now").run).toBe(true);
      await vi.waitFor(() => expect(g.alerts).toHaveLength(2));
      expect(await nowPress(f, g, "go").run).toBe(true);
      expect(g.retired.slice(-2)).toEqual(["Updating to 2.3.5-beta.3… · answered by Example owner", "That didn't work: disk full"]);
    } finally { await f.stop(); }
  });

  it("with nobody at work it says so; a newer version since the question answers nothing", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      vi.spyOn(f.fm, "updateBusyNames").mockReturnValue([]);
      const web = vi.spyOn(f.fm, "startWebUpdate").mockResolvedValue({ ok: true });
      offer(f); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      expect(await press(f, g, "now").run).toBe(true);
      await vi.waitFor(() => expect(g.alerts).toHaveLength(2));
      expect(g.alerts[1].message).toBe("Update AgEnD to 2.3.5-beta.3 now?\nAgEnD restarts for a few minutes; your agents pick up where they were.");
      offer(f, "2.3.5-beta.4"); await settle();
      expect(await nowPress(f, g, "go").run).toBe(true);
      expect(web).not.toHaveBeenCalled();
      expect(g.retired).toContain("A newer card replaced this one (2.3.5-beta.4).");
    } finally { await f.stop(); }
  });

  it("a wait names who it waits for, with Update now and Cancel; Cancel answers the card", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      vi.spyOn(f.fm, "updateBusyNames").mockReturnValue(["Alpha helper", "Beta helper"]);
      offer(f); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      expect(await press(f, g, "when-idle").run).toBe(true);
      await vi.waitFor(() => expect(g.alerts).toHaveLength(2));
      expect(g.alerts[1].message).toBe("Updating to 2.3.5-beta.3 as soon as your agents are idle.\nWaiting for: Alpha helper, Beta helper");
      expect(g.alerts[1].choices.map((c: any) => c.label)).toEqual(["Update now", "Cancel"]);
      await f.fm.syncUpdateChatCard();
      expect(g.alerts).toHaveLength(2);                                                    // live, same state: not posted again
      expect(await press(f, g, "cancel").run).toBe(true);
      expect(f.fm.updateOfferView().state).toBe("offered");
      await vi.waitFor(() => expect(g.alerts).toHaveLength(3));
      expect(g.alerts[2].choices.map((c: any) => c.label)).toEqual(["Update now", "Update when idle", "Tonight", "Not now"]);
      // A picked time: Update now and Cancel too; a machine where only a press can't start it: Cancel only.
      expect(await press(f, g, "tonight").run).toBe(true);
      await vi.waitFor(() => expect(g.alerts).toHaveLength(4));
      expect(g.alerts[3].choices.map((c: any) => c.label)).toEqual(["Update now", "Cancel"]);
      expect((f.fm as any).updateChatCardActions("scheduled", { class: "stop", checkedAt: 1, pressHere: false, checks: [{ id: "P9", ok: false, code: "container" }] })).toEqual(["cancel"]);
      expect((f.fm as any).updateChatCardActions("updating")).toEqual([]);
    } finally { await f.stop(); }
  });

  it("a typed /update posts the card where it was typed (General's earlier one says so); nothing to offer answers in words", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      vi.spyOn(f.fm, "refreshUpdateOffer").mockResolvedValue(undefined);
      offer(f); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      const here: any[] = [];
      const other = { notifyAlert: vi.fn(async (_c: string, alert: any) => { here.push(alert); return { chatId: "-200", threadId: "9", messageId: "h1" }; }), editMessage: vi.fn() };
      expect(await f.fm.showUpdateCard({ adapter: other, adapterId: "tg", chatId: "-200", threadId: "9" })).toBeNull();
      expect(here).toHaveLength(1);
      expect(here[0].choices.map((c: any) => c.label)).toEqual(["Update now", "Update when idle", "Tonight", "Not now"]);
      expect(g.retired.at(-1)).toBe("The update card was posted again where /update was typed.");
      expect(f.fm.readUpdateChatCard()).toMatchObject({ chatId: "-200", messageId: "h1", state: "offered" });
      // The same version's next card (the wait's) follows it there, not back to General.
      f.fm.adapters.set("tg", other);
      const idleId = here[0].choices.find((c: any) => c.id.endsWith(":when-idle")).id;
      await f.fm.handleUpdateCardCallback({ callbackData: idleId, userId: "1", username: "Example owner", chatId: "-200", threadId: "9", messageId: "h1", ack: vi.fn() }, "tg", other);
      await vi.waitFor(() => expect(here).toHaveLength(2));
      expect(here[1].choices.map((c: any) => c.label)).toEqual(["Update now", "Cancel"]);
      expect(other.notifyAlert.mock.calls[1]?.[0]).toBe("-200");
      f.fm.adapters.delete("tg");
      await f.fm.ensureUpdateCard().answer("web-cancel-m3967", "Example owner", { action: "cancel" });
      // A Discord slash: its own public reply carries the card.
      const respondButtons = vi.fn(async () => "s1"), respond = vi.fn();
      vi.spyOn(f.fm, "fleetAdminGate").mockReturnValue("ok");
      f.fm.adapters.set("discord-main", other);
      await f.fm.handleUpdateSlash({ command: "update", channelId: "c1", userId: "1", respond, respondButtons }, "discord-main");
      expect(respondButtons).toHaveBeenCalledWith(expect.stringContaining("is ready."), expect.arrayContaining([expect.objectContaining({ label: "Update now" })]));
      expect(respond).not.toHaveBeenCalled();
      expect(f.fm.readUpdateChatCard()).toMatchObject({ chatId: "c1", messageId: "s1", adapterId: "discord-main" });
      f.fm.adapters.delete("discord-main");
      // Nothing offered (current): the words, no card.
      f.fm.recordUpdateCheck("2.3.5-beta.2", { target: "2.3.5-beta.2", fromChannel: true });
      expect(await f.fm.showUpdateCard({ adapter: other, adapterId: "tg", chatId: "-200" })).toBe("AgEnD v2.3.5-beta.2 is already current.");
      expect(here).toHaveLength(2);
    } finally { await f.stop(); }
  });

  it("zh-TW: 立即更新 / 閒置時更新 / 今晚 / 先不要, and the question", async () => {
    setLocale("zh-TW");
    const f = await fleet();
    try {
      const g = await general(f);
      vi.spyOn(f.fm, "updateBusyNames").mockReturnValue(["Alpha helper", "Beta helper", "Gamma helper"]);
      offer(f); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      expect(g.alerts[0].choices.map((c: any) => c.label)).toEqual(["立即更新", "閒置時更新", "今晚", "先不要"]);
      expect(await press(f, g, "now").run).toBe(true);
      await vi.waitFor(() => expect(g.alerts).toHaveLength(2));
      expect(g.alerts[1].message).toBe("現在就把 AgEnD 更新到 2.3.5-beta.3？\n有 3 個 Agent 正在工作（Alpha helper、Beta helper，另有 1 個）。AgEnD 重新啟動時會停下幾分鐘。更新後，有些可能需要你請它繼續。");
      expect(g.alerts[1].choices.map((c: any) => c.label)).toEqual(["立即更新", "取消"]);
    } finally { await f.stop(); setLocale("en"); }
  });
});

// M-4000: on Discord, /update's card refused every press with "wrong place". The slash recorded the card at the bare
// channel (chatId = channel), while a Discord button press reports the configured guild as chatId and the channel as
// threadId — so the chatId check failed. The card is now recorded the way a press reports it, in a channel or a thread,
// and a version check slower than Discord's 3 s window does not change that.
describe("M-4000: a Discord slash /update's card takes its presses", () => {
  const GUILD = "900000000000000001";
  async function slashCard(where: { channelId: string }, slowMs = 0) {
    setLocale("en");
    const f = await fleet();
    const g = await general(f);
    f.fm.fleetConfig.channels = [{ id: "discord-main", type: "discord", group_id: GUILD }];
    vi.spyOn(f.fm, "fleetAdminGate").mockImplementation((...a: unknown[]) => (a[0] === "1" ? "ok" : "denied"));
    vi.spyOn(f.fm, "refreshUpdateOffer").mockImplementation(() => new Promise(r => setTimeout(r, slowMs)));
    offer(f); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
    // The Discord adapter's own shape: notifyAlert/editMessage address (guild, channel as thread).
    const discordAlerts: any[] = [];
    const discord = { notifyAlert: vi.fn(async (chat: string, alert: any, opts?: { threadId?: string }) => { discordAlerts.push(alert); return { chatId: chat, threadId: opts?.threadId, messageId: `d${discordAlerts.length}` }; }),
      editMessage: vi.fn(async () => {}), editMessageRemoveButtons: vi.fn(async () => {}) };
    f.fm.adapters.set("discord-main", discord);
    let card: any = null;
    const respondButtons = vi.fn(async (_text: string, choices: any[]) => { card = { choices }; return "reply1"; }), respond = vi.fn();
    await f.fm.handleUpdateSlash({ command: "update", guildId: GUILD, channelId: where.channelId, userId: "1", respond, respondButtons }, "discord-main");
    expect(respond).not.toHaveBeenCalled();
    expect(card?.choices.map((c: any) => c.label)).toEqual(["Update now", "Update when idle", "Tonight", "Not now"]);
    // A press, exactly as src/channel/adapters/discord.ts emits it for a guild channel or thread.
    const press = (action: string, userId = "1") => {
      const ack = vi.fn();
      const id = card.choices.find((c: any) => c.id.endsWith(`:${action}`)).id as string;
      return { ack, run: f.fm.handleUpdateCardCallback({ callbackData: id, userId, username: "Example owner", chatId: GUILD, threadId: where.channelId, messageId: "reply1", ack }, "discord-main", discord) };
    };
    return { f, g, press, discordAlerts };
  }

  it.each([
    ["a guild channel", { channelId: "800000000000000002" }],
    ["a thread", { channelId: "800000000000000003" }],
  ])("in %s: the card is recorded at (guild, channel), and Update when idle is accepted", async (_where, where) => {
    const { f, press } = await slashCard(where);
    try {
      expect(f.fm.readUpdateChatCard()).toMatchObject({ adapterId: "discord-main", chatId: GUILD, threadId: where.channelId, messageId: "reply1" });
      const { ack, run } = press("when-idle");
      expect(await run).toBe(true);
      expect(ack).not.toHaveBeenCalledWith(expect.stringContaining("does not match"));
      await vi.waitFor(() => expect(f.fm.updateOfferView()?.state).toBe("waiting-idle"));
    } finally { await f.stop(); }
  });

  it.each(["tonight", "not-now"])("%s is accepted from the slash card", async action => {
    const { f, press } = await slashCard({ channelId: "800000000000000002" });
    try {
      const { ack, run } = press(action);
      expect(await run).toBe(true);
      expect(ack).not.toHaveBeenCalledWith(expect.stringContaining("does not match"));
      await vi.waitFor(() => expect(f.fm.updateOfferView()?.state).toBe(action === "tonight" ? "scheduled" : "not-now"));
    } finally { await f.stop(); }
  });

  it("Update now is accepted: its one question is asked in the same channel", async () => {
    const { f, press, discordAlerts } = await slashCard({ channelId: "800000000000000002" });
    try {
      vi.spyOn(f.fm, "updateBusyNames").mockReturnValue(["Alpha helper"]);
      const { ack, run } = press("now");
      expect(await run).toBe(true);
      expect(ack).not.toHaveBeenCalledWith(expect.stringContaining("does not match"));
      await vi.waitFor(() => expect(discordAlerts.at(-1)?.message).toContain("Update AgEnD to 2.3.5-beta.3 now?"));
    } finally { await f.stop(); }
  });

  it("a version check slower than Discord's 3 s window: the card still posts and its press is accepted", async () => {
    const { f, press } = await slashCard({ channelId: "800000000000000002" }, 3_200);
    try {
      const { ack, run } = press("when-idle");
      expect(await run).toBe(true);
      expect(ack).not.toHaveBeenCalledWith(expect.stringContaining("does not match"));
      await vi.waitFor(() => expect(f.fm.updateOfferView()?.state).toBe("waiting-idle"));
    } finally { await f.stop(); }
  }, 15_000);

  it("/update again in another channel replaces the card cleanly: the first is retired at (guild, channel) as moved, the new one takes its press (M-4120: in the same channel it is kept)", async () => {
    const { f, press } = await slashCard({ channelId: "800000000000000002" });
    try {
      const retire = vi.mocked(f.fm.retireNonceButtons);
      retire.mockClear();
      let second: any = null;
      const respondButtons = vi.fn(async (_t: string, choices: any[]) => { second = { choices }; return "reply2"; });
      // M-4120: in the card's own channel the card is kept (no second card; the reply links to it).
      const same = vi.fn();
      await f.fm.handleUpdateSlash({ command: "update", guildId: GUILD, channelId: "800000000000000002", userId: "1", respond: same, respondButtons }, "discord-main");
      expect(respondButtons).not.toHaveBeenCalled();
      expect(same).toHaveBeenCalledWith(expect.stringContaining(`/${GUILD}/800000000000000002/reply1`));
      expect(retire).not.toHaveBeenCalled();
      // In another channel it moves there.
      await f.fm.handleUpdateSlash({ command: "update", guildId: GUILD, channelId: "800000000000000009", userId: "1", respond: vi.fn(), respondButtons }, "discord-main");
      expect(second?.choices).toHaveLength(4);
      const [entry, messageId, text] = retire.mock.calls.at(-1) as [any, string, string];
      expect({ chatId: entry.chatId, threadId: entry.threadId, messageId, text })
        .toEqual({ chatId: GUILD, threadId: "800000000000000002", messageId: "reply1", text: "The update card was posted again where /update was typed." });
      expect(f.fm.readUpdateChatCard()).toMatchObject({ chatId: GUILD, threadId: "800000000000000009", messageId: "reply2" });
      // The first card's button is spent; the second card's is accepted.
      const old = press("when-idle");
      expect(await old.run).toBe(true);
      expect(old.ack).toHaveBeenCalledWith(promptReason("unknown"));
      const ack = vi.fn();
      const id = second.choices.find((c: any) => c.id.endsWith(":when-idle")).id as string;
      expect(await f.fm.handleUpdateCardCallback({ callbackData: id, userId: "1", username: "Example owner", chatId: GUILD, threadId: "800000000000000009", messageId: "reply2", ack }, "discord-main", f.fm.adapters.get("discord-main"))).toBe(true);
      expect(ack).not.toHaveBeenCalledWith(expect.stringContaining("does not match"));
      await vi.waitFor(() => expect(f.fm.updateOfferView()?.state).toBe("waiting-idle"));
    } finally { await f.stop(); }
  });

  it("a non-admin's press is told privately and the buttons stay (the gate is unchanged)", async () => {
    const { f, press } = await slashCard({ channelId: "800000000000000002" });
    try {
      const { ack, run } = press("when-idle", "2");
      expect(await run).toBe(true);
      expect(ack).toHaveBeenCalledWith(expect.stringMatching(/admin/i));
      expect(f.fm.updateOfferView()?.state).toBe("offered");
    } finally { await f.stop(); }
  });
});

// M-4001 (Fable on #4658): with no `group_id` configured, /update now's progress recorded (channel, channel) while the
// card recorded (guild, channel). One address for both now: the command's own guild and its channel.
describe("M-4001: a slash /update's card and /update now's progress share one address", () => {
  it("no group_id: the card and the progress are both at (the command's guild, its channel)", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      const GUILD = "900000000000000009", CHANNEL = "800000000000000009";
      f.fm.fleetConfig.channels = [{ id: "discord-main", type: "discord" }];   // no group_id
      vi.spyOn(f.fm, "fleetAdminGate").mockReturnValue("ok");
      vi.spyOn(f.fm, "refreshUpdateOffer").mockResolvedValue(undefined);
      offer(f); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      const discord = { notifyAlert: vi.fn(), editMessage: vi.fn(), editMessageRemoveButtons: vi.fn(async () => {}) };
      f.fm.adapters.set("discord-main", discord);
      await f.fm.handleUpdateSlash({ command: "update", guildId: GUILD, channelId: CHANNEL, userId: "1", respond: vi.fn(), respondButtons: vi.fn(async () => "card1") }, "discord-main");
      expect(f.fm.readUpdateChatCard()).toMatchObject({ chatId: GUILD, threadId: CHANNEL, messageId: "card1" });
      // /update now: its progress message is recorded at the same address.
      vi.spyOn(f.fm, "refuseImmediateUpdate").mockReturnValue(null);
      // S-315: the launch takes the progress message's address (it writes the claimed marker there, or begins a plain one).
      const launch = vi.spyOn(f.fm, "launchChatUpdate").mockResolvedValue(undefined);
      vi.spyOn(f.fm, "beginUpdateRun").mockImplementation(() => {});
      await f.fm.handleUpdateSlash({ command: "update", guildId: GUILD, channelId: CHANNEL, userId: "1", options: { now: true }, respond: vi.fn(async () => "prog1") }, "discord-main");
      expect(launch.mock.calls[0]?.[1]).toEqual({ adapter: discord, chatId: GUILD, threadId: CHANNEL, messageId: "prog1" });
    } finally { await f.stop(); }
  });
});

// M-4041: on HanBot, `/update now` posted its progress line — and, in the same minute, a whole update card for the
// newer version its own re-check had just found (M-3964's look before an unpinned run). That check's sync posted the
// offer under the run. A run's re-check now holds new card posts until the run has begun (the card then says the run);
// plain `/update` still posts the card. Through the real Discord adapter: its interactionCreate handler emits the slash.
describe("M-4041: /update now posts only its progress; /update still posts the card", () => {
  async function discordSlash(f: any) {
    const { DiscordAdapter } = await import("../src/channel/adapters/discord.js");
    const { AccessManager } = await import("../src/channel/access-manager.js");
    const dir = mkdtempSync(join(tmpdir(), "agend-m4041-")); dirs.push(dir);
    const adapter = new DiscordAdapter({ id: "discord", botToken: "test-token", inboxDir: dir, guildId: "900000000000000041", registerCommands: false,
      accessManager: new AccessManager({ mode: "open", allowed_users: [], max_pending_codes: 0, code_expiry_minutes: 10 }, join(dir, "access.json")) } as any);
    f.fm.adapters.set("discord", adapter);
    f.fm.fleetConfig.channels = [{ id: "discord", type: "discord", group_id: "900000000000000041" }];
    const handled: Promise<unknown>[] = [];
    adapter.on("slash_command", (data: any) => { handled.push(f.fm.handleUpdateSlash(data, "discord")); });
    const run = async (now: boolean) => {
      const editReply = vi.fn(async (_o: unknown) => ({ id: `reply-${now ? "now" : "card"}` }));
      (adapter as any).client.emit("interactionCreate", {
        isButton: () => false, isStringSelectMenu: () => false, isChatInputCommand: () => true,
        commandName: "update", guildId: "900000000000000041", channelId: "800000000000000041", createdTimestamp: Date.now() - 50,
        channel: { name: "general", send: vi.fn() }, user: { id: "1", username: "owner", bot: false },
        options: { data: now ? [{ name: "now", value: true }] : [], getString: () => null },
        deferReply: vi.fn(async () => undefined), followUp: vi.fn(async () => undefined), editReply, deleteReply: vi.fn(),
      });
      await vi.waitFor(() => expect(handled.length).toBeGreaterThan(0));
      await Promise.all(handled.splice(0));
      return editReply;
    };
    return { adapter, run };
  }

  it("/update now: its re-check finds a newer version; only the progress line, no card (the card then says the run)", async () => {
    setLocale("en");
    const f = await fleet();
    const { adapter, run } = await discordSlash(f);
    try {
      const g = await general(f);
      offer(f, "2.3.5-beta.3"); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));    // the day's card, in General
      vi.spyOn(f.fm, "fleetAdminGate").mockReturnValue("ok");
      vi.spyOn(f.fm, "refuseImmediateUpdate").mockReturnValue(null);
      // The run's own re-check finds beta.4 (as HanBot's found beta.39).
      vi.spyOn(f.fm, "checkUpdateNow").mockImplementation(async () => { f.fm.recordUpdateCheck("2.3.5-beta.2", { target: "2.3.5-beta.4", fromChannel: true }); return { ok: true }; });
      vi.spyOn(f.fm, "beginUpdateProgress").mockImplementation(() => {});
      vi.spyOn(f.fm, "launchInstalledUpdate").mockResolvedValue(undefined);
      const reply = await run(true);
      await settle(); await settle();
      // The slash's reply is the progress line, with no buttons; no card was posted anywhere.
      expect(reply).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(reply.mock.calls[0]![0])).not.toContain("custom_id");
      expect(g.alerts).toHaveLength(1);
      expect(f.fm.updateOfferView()).toMatchObject({ state: "updating", version: "2.3.5-beta.4" });
    } finally { await adapter.stop(); await f.stop(); }
  });

  it("plain /update: the card is the slash's reply, with its buttons", async () => {
    setLocale("en");
    const f = await fleet();
    const { adapter, run } = await discordSlash(f);
    try {
      const g = await general(f);
      offer(f, "2.3.5-beta.3"); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      vi.spyOn(f.fm, "fleetAdminGate").mockReturnValue("ok");
      vi.spyOn(f.fm, "checkUpdateNow").mockImplementation(async () => { f.fm.recordUpdateCheck("2.3.5-beta.2", { target: "2.3.5-beta.4", fromChannel: true }); return { ok: true }; });
      const reply = await run(false);
      await settle();
      expect(JSON.stringify(reply.mock.calls.at(-1)![0])).toContain("update-card:");
      expect(JSON.stringify(reply.mock.calls.at(-1)![0])).toContain("2.3.5-beta.4");
    } finally { await adapter.stop(); await f.stop(); }
  });

  it("the web's Update now re-checks as a run too (forRun)", async () => {
    setLocale("en");
    const f = await fleet();
    try {
      await general(f);
      const refresh = vi.spyOn(f.fm, "refreshUpdateOffer").mockResolvedValue(undefined);
      await f.fm.startWebUpdate("Example owner", () => true).catch(() => undefined);
      expect(refresh).toHaveBeenCalledWith({ forRun: true });
    } finally { await f.stop(); }
  });

  // M-4042 (Fable on #4681): the 30 s timer alone would also let the card go, but late; the run's start lets it go at once.
  it("the run's start lets the held card go at once, not after the 30 s fallback", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      offer(f, "2.3.5-beta.3"); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      vi.spyOn(f.fm, "checkUpdateNow").mockImplementation(async () => { f.fm.recordUpdateCheck("2.3.5-beta.2", { target: "2.3.5-beta.4", fromChannel: true }); return { ok: true }; });
      await f.fm.refreshUpdateOffer({ forRun: true });
      await vi.advanceTimersByTimeAsync(100);
      expect([g.alerts.length, g.edits.length, g.retired.length]).toEqual([1, 0, 0]);   // held while the run is launched
      f.fm.beginUpdateRun();
      await vi.advanceTimersByTimeAsync(100);                              // far inside the 30 s fallback
      expect(g.retired).toEqual(["Updating to 2.3.5-beta.4…"]);            // the card says the run now
      expect(g.alerts).toHaveLength(1);                                    // and the newer offer is never posted under it
      await vi.advanceTimersByTimeAsync(30_000);
      expect([g.alerts.length, g.retired.length]).toEqual([1, 1]);         // the fallback adds nothing later
    } finally { vi.useRealTimers(); await f.stop(); }
  });

  it("a run that never starts lets the card go by itself", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    setLocale("en");
    const f = await fleet();
    try {
      const g = await general(f);
      offer(f, "2.3.5-beta.3"); await vi.waitFor(() => expect(g.alerts).toHaveLength(1));
      vi.spyOn(f.fm, "checkUpdateNow").mockImplementation(async () => { f.fm.recordUpdateCheck("2.3.5-beta.2", { target: "2.3.5-beta.4", fromChannel: true }); return { ok: true }; });
      await f.fm.refreshUpdateOffer({ forRun: true });          // …and then the run is refused (say, the machine changed)
      await vi.advanceTimersByTimeAsync(100);
      expect(g.alerts).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(30_000);
      await vi.waitFor(() => expect(g.alerts).toHaveLength(2));
      expect(g.alerts[1].message).toContain("2.3.5-beta.4");
    } finally { vi.useRealTimers(); await f.stop(); }
  });
});

describe("bare chat update after an earlier run (M-4707)", () => {
  const current = "2.3.5-beta.2", next = "2.3.5-beta.3";
  async function setup() {
    setLocale("en");
    const f = await fleet();
    await general(f);
    f.fm.lookUpUpdateTarget = vi.fn(async () => ({ target: next, fromChannel: true }));
    vi.spyOn(f.fm, "refreshUpdatePreflight").mockResolvedValue(undefined);
    const card = f.fm.ensureUpdateCard();
    card.beginRun(current);
    return { f, card };
  }

  it.each(["telegram", "discord"])("%s shows buttons without a web visit when the previous run completed", async platform => {
    const { f } = await setup();
    try {
      beginUpdateProgress(f.dir, { adapterId: "tg", chatId: "-200", messageId: "old" });
      setUpdateProgressStage(f.dir, "complete", { version: current });
      const sendText = vi.fn(), notifyAlert = vi.fn(async (_id: string, _alert: any) => ({ messageId: "new" }));
      const adapter = { id: platform, type: platform, sendText, notifyAlert };
      f.fm.adapters.set(platform, adapter);
      let choices;
      if (platform === "telegram") {
        const { TopicCommands } = await import("../src/topic-commands.js");
        vi.spyOn(f.fm, "hasFleetAdmins").mockReturnValue(true);
        vi.spyOn(f.fm, "isFleetAdmin").mockReturnValue(true);
        const commands = new TopicCommands(f.fm);
        expect(await commands.handleGeneralCommand({ text: "/update@Example_bot", adapterId: platform,
          chatId: "-200", threadId: "9", userId: "1", messageId: "menu", timestamp: new Date() } as any)).toBe(true);
        choices = notifyAlert.mock.calls[0]?.[1].choices;
      } else {
        const respondButtons = vi.fn(async (_text: string, _choices: any[]) => "new");
        await f.fm.handleUpdateSlash({ command: "update", channelId: "900000000000000002", userId: "1", respond: sendText, respondButtons }, platform);
        choices = respondButtons.mock.calls[0]?.[1];
      }
      expect(sendText).not.toHaveBeenCalled();
      expect(choices?.map((c: any) => c.label)).toEqual(["Update now", "Update when idle", "Tonight", "Not now"]);
      expect(f.fm.updateOfferView()).toMatchObject({ version: next, state: "offered" });
      expect(f.fm.launchInstalledUpdate).not.toHaveBeenCalled();
    } finally { await f.stop(); }
  });

  it("does not claim progress in the first-marker gap and recovers a missed offer on a throttled check", async () => {
    const { f, card } = await setup();
    try {
      const words = await f.fm.describeFreshUpdateOffer();
      expect(words).toBe("AgEnD couldn't confirm the update status. Try /update again in a moment.");
      expect(card.view().state).toBe("updating");
      beginUpdateProgress(f.dir, { adapterId: "tg", chatId: "-200", messageId: "old" });
      setUpdateProgressStage(f.dir, "failed", { version: current });
      expect(await f.fm.describeFreshUpdateOffer()).toContain(next);
      expect(f.fm.lookUpUpdateTarget).toHaveBeenCalledTimes(1);
      expect(card.view().state).toBe("offered");
    } finally { await f.stop(); }
  });

  it.each(["live", "owned", "unreadable", "missing", "reopened"])("handles a %s receipt after the launch grace", async state => {
    const { f, card } = await setup();
    try {
      const start = Date.now();
      vi.useFakeTimers({ toFake: ["Date"] });
      if (state === "reopened") {
        vi.setSystemTime(start + 1000);
        card.close();
        f.fm.updateCard = undefined;
        expect(f.fm.updateOfferView().state).toBe("updating");
      }
      vi.setSystemTime(start + 121_000);
      if (state === "live") beginUpdateProgress(f.dir, { adapterId: "tg", chatId: "-200", messageId: "live" });
      if (state === "owned") f.fm.webUpdateOwned = { startedAt: start };
      if (state === "unreadable") writeFileSync(join(f.dir, "update-in-progress.json"), "{");
      const words = await f.fm.describeFreshUpdateOffer();
      if (state === "missing" || state === "reopened") {
        expect(f.fm.updateOfferView()).toMatchObject({ state: "offered", version: next });
        expect(words).toContain(next);
      } else {
        expect(f.fm.updateOfferView().state).toBe("updating");
        if (state === "live") expect(words).toBe("AgEnD is updating to v2.3.5-beta.2.");
        else expect(words).toContain("couldn't confirm");
      }
      expect(f.fm.launchInstalledUpdate).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); await f.stop(); }
  });
});
