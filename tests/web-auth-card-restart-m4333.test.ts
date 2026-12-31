/**
 * M-4333 (design m4328 D4, slice P4): the web-authorization card after a restart. A live card is kept on disk, so Not me
 * on a confirmed card still signs the session out, and a pending card can still be confirmed (judged at the tap) or
 * refused. A press on a card that is unknown or spent says so and loses its buttons, text kept.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
vi.mock("node:child_process", async original => ({ ...await original<typeof import("node:child_process")>(),
  spawn: () => { throw Error("No process"); }, execFile: () => { throw Error("No CLI"); }, execFileSync: () => { throw Error("No CLI"); }, execSync: () => { throw Error("No CLI"); }, spawnSync: () => { throw Error("No CLI"); } }));
vi.mock("node:inspector", () => ({ Session: class { constructor() { throw Error("No inspector"); } } }));
vi.mock("../src/backend/index.js", async original => ({ ...await original<typeof import("../src/backend/index.js")>(), createBackend: () => { throw Error("No backend"); } }));
vi.mock("../src/tmux-manager.js", async original => ({ ...await original<typeof import("../src/tmux-manager.js")>(), TmuxManager: new Proxy({}, { get: () => () => { throw Error("No tmux"); } }) }));
vi.mock("../src/logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), child() { return this; } }) }));
import { AUTHORIZATION_CARD_TTL_MS, SessionAuthorizationRequests, fileAuthorizationCardStore, type PersistedAuthorizationCard, type SessionAuthorizationDeps } from "../src/web-session-authorization.js";
import { FleetManager } from "../src/fleet-manager.js";
import { tokenEpoch } from "../src/web-session.js";
import { setLocale, t } from "../src/locale.js";

const OWNER = { adapterId: "owner", userId: "admin" };
const H = "a1b2c3d4e5f60718";
const dirs: string[] = [];
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** One process's card service over a shared disk (`disk`) and shared clocks: a "restart" is a new rig on the same disk. */
function rig(disk: { cards: PersistedAuthorizationCard[] }, clock: { mono: number; wall: number }, over: Partial<SessionAuthorizationDeps> = {}) {
  const sent: Array<{ choices: string[] }> = [], edits: Array<{ text: string; choices: string[] }> = [], signedOut: string[] = [], authorized: string[] = [], removed: Array<[string, any]> = [];
  const deps: SessionAuthorizationDeps = {
    now: () => clock.mono, wallNow: () => clock.wall, maxSessionMs: () => 48 * 3_600_000,
    sendDirect: async (_o, _text, choices) => { sent.push({ choices: choices.map(c => c.id) }); return { chatId: "dm", messageId: `m${sent.length}` }; },
    sendGeneralHint: async () => {},
    editCard: async (_o, _w, text, choices) => { edits.push({ text, choices: choices.map(c => c.id) }); },
    authorize: (handle) => { authorized.push(handle); return { ok: true, until: clock.wall + 48 * 3_600_000 }; },
    signOut: (handle) => { signedOut.push(handle); return { durable: true, authorizationDurable: true }; },
    event: () => {},
    store: { load: () => structuredClone(disk.cards), save: (cards) => { disk.cards = structuredClone(cards); } },
    removeButtons: async (adapterId, at) => { removed.push([adapterId, at]); },
    text: { ask: () => "ASK", confirmed: () => "OK", denied: () => "DENIED", signedIn: () => "SIGNED IN", signedInHint: () => "HINT", expired: () => "EXPIRED",
      refused: () => "REFUSED", revoked: () => "REVOKED", notSaved: () => "NOT SAVED", ended: () => "ENDED", generalHint: () => "GH",
      confirmLabel: () => "Confirm", notMeLabel: () => "Not me", notYours: () => "NOT YOURS", spent: () => "SPENT" },
    log: { warn: vi.fn() }, ...over,
  };
  const r = new SessionAuthorizationRequests(deps);
  const press = async (callbackData: string, userId = "admin", messageId = "m1") => {
    const ack = vi.fn();
    expect(await r.handleCallback({ callbackData, userId, chatId: "dm", messageId, ack }, "owner")).toBe(true);
    return ack;
  };
  return { r, sent, edits, signedOut, authorized, removed, press };
}
const clockAt = () => ({ mono: 1_000_000, wall: Date.UTC(2026, 9, 18, 9, 0, 0) });
const ask = (h: ReturnType<typeof rig>) => h.r.ask({ handle: H, owner: OWNER, label: "Firefox on Mac", peer: "loopback", sessionEnd: Date.UTC(2026, 9, 25) });
/** A restart: the monotonic clock starts over; wall-clock time moves on by `downMs`. */
const restart = (clock: { mono: number; wall: number }, downMs: number) => { clock.mono = 5_000; clock.wall += downMs; };

describe("a confirmed card after a restart", () => {
  it("Not me still signs the session out, and the card says so with its buttons gone", async () => {
    const disk = { cards: [] as PersistedAuthorizationCard[] }, clock = clockAt();
    const before = rig(disk, clock);
    await ask(before);
    await before.press(before.sent[0]!.choices[0]!);
    expect(disk.cards).toEqual([expect.objectContaining({ handle: H, state: "confirmed", until: clock.wall + 48 * 3_600_000, where: { chatId: "dm", messageId: "m1" } })]);
    restart(clock, 60_000);
    const after = rig(disk, clock);
    after.r.restore();
    const ack = await after.press(before.sent[0]!.choices[1]!);
    expect(after.signedOut).toEqual([H]);
    expect(ack).toHaveBeenCalledWith();
    expect(after.edits.at(-1)).toEqual({ text: "REVOKED", choices: [] });
    expect(disk.cards).toEqual([]);
  });
  it("only the account it was sent to may press it", async () => {
    const disk = { cards: [] as PersistedAuthorizationCard[] }, clock = clockAt();
    const before = rig(disk, clock);
    await ask(before); await before.press(before.sent[0]!.choices[0]!);
    restart(clock, 1000);
    const after = rig(disk, clock);
    const ack = await after.press(before.sent[0]!.choices[1]!, "someone-else");
    expect(ack).toHaveBeenCalledWith("NOT YOURS");
    expect(after.signedOut).toEqual([]);
    expect(disk.cards).toHaveLength(1);
  });
  it("one whose authorization ended while AgEnD was down is marked ended at restore, and a press then is told it is spent", async () => {
    const disk = { cards: [] as PersistedAuthorizationCard[] }, clock = clockAt();
    const before = rig(disk, clock);
    await ask(before); await before.press(before.sent[0]!.choices[0]!);
    restart(clock, 49 * 3_600_000);
    const after = rig(disk, clock);
    after.r.restore();
    expect(after.edits).toEqual([{ text: "ENDED", choices: [] }]);
    expect(disk.cards).toEqual([]);
    const ack = await after.press(before.sent[0]!.choices[1]!);
    expect(ack).toHaveBeenCalledWith("SPENT");
    expect(after.signedOut).toEqual([]);
    expect(after.removed).toEqual([["owner", { chatId: "dm", messageId: "m1" }]]);
  });
});

describe("a pending card after a restart", () => {
  it("keeps the time it had left: Confirm is still judged at the tap", async () => {
    const disk = { cards: [] as PersistedAuthorizationCard[] }, clock = clockAt();
    const before = rig(disk, clock);
    await ask(before);
    expect(disk.cards).toEqual([expect.objectContaining({ state: "pending", expiresAtWall: clock.wall + AUTHORIZATION_CARD_TTL_MS })]);
    restart(clock, 60_000);
    const after = rig(disk, clock);
    after.r.restore();
    expect(after.r.pending(H)).toEqual({ expiresInMs: AUTHORIZATION_CARD_TTL_MS - 60_000 });
    await after.press(before.sent[0]!.choices[0]!);
    expect(after.authorized).toEqual([H]);
    expect(disk.cards).toEqual([expect.objectContaining({ state: "confirmed" })]);
  });
  it.each([["an hour", 3_600_000], ["a year", 365 * 86_400_000]])("M-6002: the host's clock set back by %s across the restart: five minutes at most, then it expires", async (_name, back) => {
    vi.useFakeTimers();
    const dir = mkdtempSync(join(tmpdir(), "agend-m6002-")); dirs.push(dir);
    const path = join(dir, "cards.json"), clock = clockAt(), store = () => ({ store: fileAuthorizationCardStore(path, { warn: vi.fn() }) });
    const before = rig({ cards: [] }, clock, store());
    await ask(before);
    clock.mono += 60_000; clock.wall += 60_000;
    restart(clock, -back);
    const after = rig({ cards: [] }, clock, store());
    after.r.restore();
    expect(after.r.pending(H)).toEqual({ expiresInMs: AUTHORIZATION_CARD_TTL_MS });
    // What is kept for the next restart is capped too.
    expect(JSON.parse(readFileSync(path, "utf8")).cards[0].expiresAtWall).toBe(clock.wall + AUTHORIZATION_CARD_TTL_MS);
    clock.mono += AUTHORIZATION_CARD_TTL_MS; clock.wall += AUTHORIZATION_CARD_TTL_MS;
    await vi.advanceTimersByTimeAsync(AUTHORIZATION_CARD_TTL_MS);
    expect(after.edits).toEqual([{ text: "EXPIRED", choices: [] }]);
    expect(await after.press(before.sent[0]!.choices[0]!)).toHaveBeenCalledWith("SPENT");
    expect(after.authorized).toEqual([]);
  });
  it("Not me still signs the session out", async () => {
    const disk = { cards: [] as PersistedAuthorizationCard[] }, clock = clockAt();
    const before = rig(disk, clock);
    await ask(before);
    restart(clock, 60_000);
    const after = rig(disk, clock);
    await after.press(before.sent[0]!.choices[1]!);
    expect(after.signedOut).toEqual([H]);
    expect(after.edits.at(-1)).toEqual({ text: "DENIED", choices: [] });
  });
  it("one that expired while AgEnD was down is marked expired; Confirm on it is told it is spent and authorizes nothing", async () => {
    const disk = { cards: [] as PersistedAuthorizationCard[] }, clock = clockAt();
    const before = rig(disk, clock);
    await ask(before);
    restart(clock, AUTHORIZATION_CARD_TTL_MS + 1000);
    const after = rig(disk, clock);
    after.r.restore();
    expect(after.edits).toEqual([{ text: "EXPIRED", choices: [] }]);
    expect(after.r.pending(H)).toBeNull();
    const ack = await after.press(before.sent[0]!.choices[0]!);
    expect(ack).toHaveBeenCalledWith("SPENT");
    expect(after.authorized).toEqual([]);
  });
});

describe("Confirm authorizes only the session of the account the card was sent to (Fable)", () => {
  it("the owner is handed to authorize, which judges it", async () => {
    const seen: unknown[] = [];
    const h = rig({ cards: [] }, clockAt(), { authorize: (_h, _p, owner) => { seen.push(owner); return { ok: false, refusal: "session_gone" }; } });
    await ask(h);
    await h.press(h.sent[0]!.choices[0]!);
    expect(seen).toEqual([OWNER]);
    expect(h.edits.at(-1)).toEqual({ text: "REFUSED", choices: [] });
  });
});

describe("a press on a card nobody holds", () => {
  it("is told so, and the buttons come off with the text kept", async () => {
    const h = rig({ cards: [] }, clockAt());
    const ack = await h.press(`wauth:${"f".repeat(32)}:notme`, "admin", "m9");
    expect(ack).toHaveBeenCalledWith("SPENT");
    expect(h.removed).toEqual([["owner", { chatId: "dm", messageId: "m9" }]]);
    expect(h.signedOut).toEqual([]);
  });
  it("a Confirm pressed twice: the second is told the card is spent", async () => {
    const h = rig({ cards: [] }, clockAt());
    await ask(h);
    await h.press(h.sent[0]!.choices[0]!);
    const ack = await h.press(h.sent[0]!.choices[0]!);
    expect(ack).toHaveBeenCalledWith("SPENT");
    expect(h.authorized).toEqual([H]);
  });
});

describe("web-authorization-cards.json", () => {
  const card = (over: Record<string, unknown> = {}) => ({ nonce: "a".repeat(32), handle: H, owner: OWNER, label: "Firefox on Mac", peer: "loopback", state: "confirmed",
    where: { chatId: "dm", messageId: "m1" }, until: Date.UTC(2026, 9, 20), ...over });
  it("is written 0600 and keeps only what a card needs (the session's handle, never a cookie)", () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-m4333-")); dirs.push(dir);
    const path = join(dir, "web-authorization-cards.json"), log = { warn: vi.fn() };
    const store = fileAuthorizationCardStore(path, log);
    store.save([card() as PersistedAuthorizationCard]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(Object.keys(JSON.parse(readFileSync(path, "utf8")).cards[0]).sort()).toEqual(["handle", "label", "nonce", "owner", "peer", "state", "until", "where"]);
    expect(store.load()).toEqual([card()]);
  });
  it("M-5997: with the real clocks, a pending card saved to disk is read back after a restart, and Confirm still works", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-m5997-")); dirs.push(dir);
    const path = join(dir, "cards.json"), log = { warn: vi.fn() };
    const real = () => ({ now: () => performance.now(), wallNow: () => Date.now(), store: fileAuthorizationCardStore(path, log) });
    for (let n = 0; n < 20; n++) {                     // the clock's fraction differs each time
      const before = rig({ cards: [] }, clockAt(), real());
      expect(await before.r.ask({ handle: H, owner: { ...OWNER, userId: `admin${n}` }, label: "Firefox", peer: "loopback", sessionEnd: Date.now() + 3_600_000 })).toMatchObject({ ok: true });
      const saved = JSON.parse(readFileSync(path, "utf8")).cards[0].expiresAtWall;
      expect(Number.isSafeInteger(saved)).toBe(true);
      const after = rig({ cards: [] }, clockAt(), real());
      const left = after.r.pending(H)!.expiresInMs;
      expect(left).toBeGreaterThan(AUTHORIZATION_CARD_TTL_MS - 60_000); expect(left).toBeLessThanOrEqual(AUTHORIZATION_CARD_TTL_MS);
      await after.press(before.sent[0]!.choices[0]!, `admin${n}`);
      expect(after.authorized).toEqual([H]);
      writeFileSync(path, JSON.stringify({ v: 1, cards: [] }));
    }
  });
  it("M-5997: a pending card an earlier version saved with a fraction is read too, never longer than it said; no number at all is not", () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-m5997-")); dirs.push(dir);
    const path = join(dir, "cards.json"), end = Date.now() + 60_000;
    const read = (expiresAtWall: unknown) => {
      writeFileSync(path, JSON.stringify({ v: 1, cards: [{ nonce: "a".repeat(32), handle: H, owner: OWNER, label: "x", peer: "loopback", state: "pending", where: { chatId: "dm", messageId: "m" }, expiresAtWall }] }));
      return fileAuthorizationCardStore(path, { warn: vi.fn() }).load().map(c => c.expiresAtWall);
    };
    expect([read(end + 0.734), read(end), read(0.5), read(-1.5), read(2 ** 53 + 2), read(String(end)), read(null)]).toEqual([[end], [end], [], [], [], [], []]);
  });
  it("drops anything malformed, and an unreadable file keeps no card", () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-m4333-")); dirs.push(dir);
    const path = join(dir, "web-authorization-cards.json"), log = { warn: vi.fn() };
    writeFileSync(path, JSON.stringify({ v: 1, cards: [card(), card({ nonce: "x" }), card({ handle: "../etc" }), card({ state: "pending" }), card({ peer: "anywhere" }), card({ state: "revoked" })] }));
    expect(fileAuthorizationCardStore(path, log).load()).toEqual([card()]);
    writeFileSync(path, "{nope");
    expect(fileAuthorizationCardStore(path, log).load()).toEqual([]);
    expect(log.warn).toHaveBeenCalled();
  });
});

describe("the FleetManager wiring across a restart (two real managers on one data directory)", () => {
  const TOKEN = "c".repeat(48);
  function manager(dir: string) {
    setLocale("en");
    const fm = new FleetManager(dir), s = fm as any;
    const dms: Array<{ user: string; choices: Array<{ id: string; label: string }> }> = [];
    const adapter = { id: "owner", type: "telegram", sendText: vi.fn(async () => ({ chatId: "G", messageId: "g" })),
      sendDirect: vi.fn(async (user: string, _text: string, opts: any) => { dms.push({ user, choices: opts.choices }); return { chatId: `dm-${user}`, messageId: `m${dms.length}` }; }),
      editMessage: vi.fn(async () => {}), replaceMessageButtons: vi.fn(async () => {}), editMessageRemoveButtons: vi.fn(async () => {}), removeMessageButtons: vi.fn(async () => {}), stop: vi.fn(async () => {}) };
    const owner = { id: "owner", type: "telegram", group_id: "G", bot_token_env: "NONE", access: { mode: "open", allowed_users: ["admin"] } };
    fm.fleetConfig = { defaults: {}, channel: owner, channels: [owner], instances: { general: { working_directory: dir, general_topic: true, topic_id: "T0", channel_id: "owner" } } } as never;
    s.adapters.set("owner", adapter);
    s.initializeWebSessions();
    return { fm, s, adapter, dms, close: () => { fm.stormWindow.shutdown(); fm.spawnGate.shutdown(); } };
  }
  it("Confirm before the restart, Not me after it: the session is signed out and its authorization ends", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-m4333-fm-")); dirs.push(dir);
    writeFileSync(join(dir, "web.token"), TOKEN, { mode: 0o600 });
    const a = manager(dir);
    const { sessionId, record } = a.s.webSessions.create({ tier: "admin", surface: "local", label: "Firefox on Mac", tokenEpoch: tokenEpoch(TOKEN), owner: OWNER });
    expect(await a.fm.requestSessionAuthorization({ session: record, gateway: false, peer: "loopback" })).toMatchObject({ ok: true });
    const [confirm, notMe] = a.dms[0]!.choices;
    await a.s.dispatchAdapterCallback({ callbackData: confirm!.id, chatId: "dm-admin", messageId: "m1", userId: "admin", ack: vi.fn() }, "owner", a.adapter);
    expect(a.s.webAuthority({ session: record, gateway: false, peer: "loopback", instance: "general" }).authority.kind).toBe("web-verified");
    a.close();

    const b = manager(dir);                                      // the restart: a new process, the same ~/.agend

    const again = b.s.webSessions.authenticate(sessionId, tokenEpoch(TOKEN), { touch: false });
    expect(again, "the session survived the restart").not.toBeNull();
    expect(b.s.webAuthority({ session: again, gateway: false, peer: "loopback", instance: "general" }).authority.kind, "and so did its authorization").toBe("web-verified");
    const ack = vi.fn();
    await b.s.dispatchAdapterCallback({ callbackData: notMe!.id, chatId: "dm-admin", messageId: "m1", userId: "admin", ack }, "owner", b.adapter);
    expect(b.s.webSessions.authenticate(sessionId, tokenEpoch(TOKEN), { touch: false }), "Not me signed it out").toBeNull();
    expect(b.adapter.editMessageRemoveButtons).toHaveBeenCalledWith("dm-admin", "m1", expect.stringContaining("signed out"));
    expect(JSON.parse(readFileSync(join(dir, "web-authorization-cards.json"), "utf8")).cards).toEqual([]);
    b.close();
  });
  it("a stored card naming a session owned by another account authorizes nothing (Fable)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-m4333-fm-")); dirs.push(dir);
    writeFileSync(join(dir, "web.token"), TOKEN, { mode: 0o600 });
    const b = manager(dir);
    (b.fm.fleetConfig as any).channel.access.allowed_users.push("admin2");              // another admin: §3 alone would pass
    const { sessionId, record } = b.s.webSessions.create({ tier: "admin", surface: "local", label: "Firefox on Mac", tokenEpoch: tokenEpoch(TOKEN), owner: { adapterId: "owner", userId: "admin2" } });
    const nonce = "d".repeat(32);
    writeFileSync(join(dir, "web-authorization-cards.json"), JSON.stringify({ v: 1, cards: [{ nonce, handle: record.handle, owner: OWNER, label: "Firefox on Mac", peer: "loopback",
      state: "pending", where: { chatId: "dm-admin", messageId: "m5" }, expiresAtWall: Date.now() + 60_000 }] }), { mode: 0o600 });
    await b.s.dispatchAdapterCallback({ callbackData: `wauth:${nonce}:confirm`, chatId: "dm-admin", messageId: "m5", userId: "admin", ack: vi.fn() }, "owner", b.adapter);
    expect(b.adapter.editMessageRemoveButtons, "the card says it was not authorized").toHaveBeenCalledWith("dm-admin", "m5", expect.stringContaining("Not authorized"));
    const again = b.s.webSessions.authenticate(sessionId, tokenEpoch(TOKEN), { touch: false });
    expect(b.s.webAuthority({ session: again, gateway: false, peer: "loopback", instance: "general" }).authority.kind).not.toBe("web-verified");
    b.close();
  });
  it("a press on a card from before storage (unknown here) is answered in the person's language and its buttons removed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agend-m4333-fm-")); dirs.push(dir);
    writeFileSync(join(dir, "web.token"), TOKEN, { mode: 0o600 });
    const b = manager(dir), ack = vi.fn();
    await b.s.dispatchAdapterCallback({ callbackData: `wauth:${"e".repeat(32)}:notme`, chatId: "dm-admin", messageId: "m7", userId: "admin", ack }, "owner", b.adapter);
    expect(ack).toHaveBeenCalledWith(t("web_auth.card_spent"));
    expect(b.adapter.removeMessageButtons).toHaveBeenCalledWith("dm-admin", "m7", undefined);
    expect(b.adapter.editMessage).not.toHaveBeenCalled();
    b.close();
  });
});
