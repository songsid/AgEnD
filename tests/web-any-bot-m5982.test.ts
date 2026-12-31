/**
 * M-5982: an administrator's browser, signed in and verified through one connection, counts for the agents of every
 * connection of the same chat app — never for the other app's. The sign-in connection's own list stays what decides, and the
 * chat app its account confirmed through stays with the authorization, so an id given to another app carries nothing over.
 * The real web routes on a real FleetManager with no fleet.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
vi.mock("node:child_process", async original => ({ ...await original<typeof import("node:child_process")>(),
  spawn: () => { throw Error("No process"); }, execFileSync: () => { throw Error("No CLI"); }, execSync: () => { throw Error("No CLI"); }, spawnSync: () => { throw Error("No CLI"); } }));
vi.mock("node:inspector", () => ({ Session: class { constructor() { throw Error("No inspector"); } } }));
vi.mock("../src/backend/index.js", async original => ({ ...await original<typeof import("../src/backend/index.js")>(), createBackend: () => { throw Error("No backend"); } }));
vi.mock("../src/tmux-manager.js", async original => ({ ...await original<typeof import("../src/tmux-manager.js")>(), TmuxManager: new Proxy({}, { get: () => () => { throw Error("No tmux"); } }) }));
vi.mock("../src/logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), child() { return this; } }) }));
import { FleetManager } from "../src/fleet-manager.js";
import { handleWebRequest } from "../src/web-api.js";
import { csrfTokenFor, tokenEpoch } from "../src/web-session.js";
import { AgentSecretStore } from "../src/agent-secret-store.js";
import { HubSecretPartition } from "../src/hub-secret-partition.js";
import { hubSecretManagement } from "../src/hub-secret-store.js";
import { SessionAuthorizations } from "../src/authority/session-authorizations.js";
import { setLocale } from "../src/locale.js";

const TOKEN = "c".repeat(48), EPOCH = tokenEpoch(TOKEN), HOUR = 3_600_000;
const HOST = "127.0.0.1:19280", ORIGIN = `http://${HOST}`;
const dirs: string[] = [];
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "agend-5982-")); dirs.push(d); return d; };
beforeEach(() => { setLocale("en"); });
afterEach(() => { vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const channel = (id: string, type: "discord" | "telegram", users: string[]) => ({ id, type, group_id: id + "-place", bot_token_env: "NONE", access: { mode: "locked", allowed_users: users } });
type Owner = { adapterId: string; userId: string };
const BOSS: Owner = { adapterId: "one", userId: "7" };

/** Discord bots "one" (lists 7) and "two" (lists only 9), Telegram bot "tg" (lists 7: there, another person). */
function rig() {
  const dir = scratch(), fm = new FleetManager(dir), s = fm as any;
  const channels: any[] = [channel("one", "discord", ["7"]), channel("two", "discord", ["9"]), channel("tg", "telegram", ["7"])];
  const agent = (channel_id: string, topic_id: string) => ({ working_directory: scratch(), topic_id, channel_id });
  fm.fleetConfig = { defaults: {}, channel: channels[0], channels, health_port: 19280, web: { verified_authority: { enabled: true } }, instances: {
    first: agent("one", "T1"), second: agent("two", "T2"), other: agent("tg", "T3"),
    boxed: { working_directory: scratch(), runtime: "windows", topic_id: "T4" },
  } } as never;
  s.classicChannels = { isClassicChannel: () => false, hasChannel: () => false, getAll: () => [], isCollab: () => false,
    getChannelIdByInstance: (name: string) => name.startsWith("classic-") ? "C9" : undefined, getAdapterIdByInstance: (name: string) => name.slice("classic-".length) };
  writeFileSync(join(dir, "web.token"), TOKEN, { mode: 0o600 }); s.initializeWebSessions();
  const got: Array<{ name: string; payload: any; origin: any }> = [];
  for (const name of ["first", "second", "other"]) s.instanceIpcClients.set(name, { send: () => true });
  s.deliverHumanToInstance = vi.fn(async (name: string, payload: any, origin: any) => { got.push({ name, payload, origin }); return true; });
  return { dir, fm, s, got, channels };
}
type Rig = ReturnType<typeof rig>;
type Who = { cookie: string; sessionId: string; record: any };
/** A browser signed in as `owner`, and verified by the account the way a Confirm or a private code does it. */
function signIn(h: Rig, owner: Owner = BOSS, verify = true): Who {
  const { sessionId, record } = h.s.webSessions.create({ tier: "admin", surface: "local", label: "Firefox", tokenEpoch: EPOCH, owner });
  if (verify) expect(h.s.authorizeWebSession(record, "loopback", false).ok).toBe(true);
  return { cookie: `agend_session=${sessionId}`, sessionId, record };
}
async function web(h: Rig, method: string, path: string, who: Who, body?: unknown) {
  const headers = { host: HOST, origin: ORIGIN, "content-type": "application/json", cookie: who.cookie, "x-agend-csrf": csrfTokenFor(who.sessionId) };
  const req = Object.assign(new EventEmitter(), { method, url: path, headers, destroy: vi.fn(), socket: { destroy() {}, remoteAddress: "127.0.0.1" } });
  let status = 0, out = "", ended: () => void = () => {};
  const done = new Promise<void>(r => { ended = r; });
  const res = Object.assign(new EventEmitter(), { destroyed: false, headersSent: false, statusCode: 200, setHeader() {}, writeHead: (c: number) => { status = c; },
    end(d?: unknown) { if (d != null) out += String(d); ended(); }, write(d?: unknown) { if (d != null) out += String(d); return true; }, destroy: vi.fn() });
  expect(handleWebRequest(req as never, res as never, new URL(path, ORIGIN), h.fm as never)).toBe(true);
  if (method !== "GET") { req.emit("data", Buffer.from(JSON.stringify(body))); req.emit("end"); }
  await done;
  return { status: status || res.statusCode, body: out ? JSON.parse(out) : null };
}
const judge = (h: Rig, who: Who, instance: string) => h.s.webAuthority({ session: who.record, gateway: false, peer: "loopback", instance }).refusal;

describe("one verified browser, every bot of its chat app", () => {
  it.each([["first", null], ["second", null], ["classic-one", null], ["classic-two", null], ["other", "other_namespace"], ["classic-tg", "other_namespace"], ["boxed", "other_namespace"]])(
    "for the agent %s: %s", (instance, refusal) => {
      const h = rig();
      expect(judge(h, signIn(h), instance)).toBe(refusal);
    });
  it("the sign-in bot's own list decides: listed only by the other bot is not enough, and the Telegram number is another person", () => {
    const h = rig();
    const only = signIn(h, { adapterId: "one", userId: "9" }, false);
    for (const instance of ["first", "second"]) expect(judge(h, only, instance)).toBe("not_admin");
    const tg = signIn(h, { adapterId: "tg", userId: "7" });
    expect([judge(h, tg, "other"), judge(h, tg, "first"), judge(h, tg, "second")]).toEqual([null, "other_namespace", "other_namespace"]);
  });
  it("a sign-in that its account has not confirmed counts for no bot's agents", () => {
    const h = rig(), who = signIn(h, BOSS, false);
    for (const instance of ["first", "second"]) expect(judge(h, who, instance)).toBe("not_authorized");
  });
  it("a guest's browser stays with the bot it signed in through", () => {
    const h = rig();
    const { record } = h.s.webSessions.create({ tier: "guest", surface: "local", label: "Phone", tokenEpoch: EPOCH, owner: { adapterId: "one", userId: "20" } });
    expect(h.s.webAuthority({ session: record, gateway: false, peer: "loopback", instance: "second" }).authority.kind).not.toBe("web-verified");
  });
});

describe("the chat app its account confirmed through stays with the authorization", () => {
  it("taken off the sign-in bot's list, or that bot removed: over for every agent at the next check", () => {
    const h = rig(), who = signIn(h);
    h.channels[0].access.allowed_users = [];
    for (const instance of ["first", "second"]) expect(judge(h, who, instance)).toBe("not_admin");
    h.channels[0].access.allowed_users = ["7"];
    expect(judge(h, who, "second")).toBeNull();
    // Removed from fleet.yaml while it still runs, with its list.
    h.s.worlds.set("one", { id: "one", adapter: { type: "discord" }, channelConfig: h.channels[0] });
    h.s.fleetConfig.channels = h.channels.slice(1);
    for (const instance of ["first", "second", "classic-two"]) expect(judge(h, who, instance)).toBe(instance === "first" ? "not_authorized" : "other_namespace");
  });
  it("its id given to the other app, listing the same number: nothing carries over", () => {
    const h = rig(), who = signIn(h);
    h.s.fleetConfig.channels = [channel("one", "telegram", ["7"]), h.channels[1], h.channels[2]];
    expect(judge(h, who, "first")).toBe("not_authorized");
    expect(judge(h, who, "other")).toBe("not_authorized");
    expect(judge(h, who, "second")).toBe("other_namespace");
    expect(h.s.webAuthority({ session: who.record, gateway: false, peer: "loopback" }).refusal).toBe("not_authorized");
  });
  it("one from before AgEnD kept the app: the sign-in bot's own agents only, until it is verified again", () => {
    const h = rig(), who = signIn(h, BOSS, false), now = Date.now();
    h.s.sessionAuthorizationStore().authorize(who.record.handle, BOSS, now, h.s.webAuthorityState().epoch, now + 48 * HOUR);
    expect([judge(h, who, "first"), judge(h, who, "second")]).toEqual([null, "not_authorized"]);
    expect(h.s.authorizeWebSession(who.record, "loopback", false)).toMatchObject({ ok: true, authorization: { app: "discord" } });
    expect(judge(h, who, "second")).toBeNull();
  });
  it("a bot that still runs but left fleet.yaml verifies nobody anew, with a card or a private code", async () => {
    const h = rig(), who = signIn(h, BOSS, false);
    h.s.worlds.set("one", { id: "one", adapter: { type: "discord" }, channelConfig: h.channels[0] });
    h.s.fleetConfig.channels = h.channels.slice(1);
    expect(h.s.adminGate("7", "one")).toBe("ok");                       // its running copy still lists the person
    expect(h.s.authorizeWebSession(who.record, "loopback", false)).toEqual({ ok: false, refusal: "not_admin" });
    h.s.authorizeSignedInSession(who.record, "loopback", false, "discord");
    const request = { session: who.record, gateway: false, peer: "loopback" as const };
    expect(await h.s.requestSessionAuthorization(request)).toMatchObject({ ok: false, refusal: "not_admin" });
    expect(h.s.webSessionAuthorization(request)).toEqual({ state: "none", reason: "not_admin" });
    expect(h.s.sessionAuthorizationStore().get(who.record.handle)).toBeNull();
  });
  /** The person asks for a card; the bot "one" sends it to their DM. */
  async function card(h: Rig, who: Who) {
    // Whole milliseconds: a card saved with a fraction of one is not read back (M-5997).
    const clock = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => Math.floor(clock()));
    const sendDirect = vi.fn(async (user: string, _text: string, _opts: any) => ({ chatId: user, messageId: "dm1" }));
    const adapter = { id: "one", type: "discord", sendDirect, editMessage: vi.fn(async () => {}), editMessageRemoveButtons: vi.fn(async () => {}) };
    h.s.adapters.set("one", adapter);
    expect(await h.s.requestSessionAuthorization({ session: who.record, gateway: false, peer: "loopback" })).toMatchObject({ ok: true });
    const id = sendDirect.mock.calls[0]![2].choices[0].id as string;
    return () => h.s.sessionAuthorizationRequests().handleCallback({ callbackData: id, userId: "7", chatId: "7", messageId: "dm1", ack: vi.fn() }, "one");
  }
  /** A new process reads the card from disk. */
  const restart = (h: Rig, edit = (raw: string) => raw) => {
    const path = join(h.dir, "web-authorization-cards.json"), raw = edit(readFileSync(path, "utf8"));
    writeFileSync(path, raw);
    h.s.authorizationRequests = null;
    expect(h.s.sessionAuthorizationRequests().pending(JSON.parse(raw).cards[0].handle)).not.toBeNull();
  };
  const moveId = (h: Rig) => { h.s.fleetConfig.channels = [channel("one", "telegram", ["7"]), h.channels[1], h.channels[2]]; };
  it.each([[false], [true]])("a card sent on Discord, confirmed after the bot's id went to Telegram (AgEnD restarted meanwhile: %s): refused", async restarted => {
    const h = rig(), who = signIn(h, BOSS, false), confirm = await card(h, who);
    expect(JSON.parse(readFileSync(join(h.dir, "web-authorization-cards.json"), "utf8")).cards[0].owner).toEqual({ ...BOSS, app: "discord" });
    if (restarted) restart(h);
    moveId(h);
    await confirm();
    expect(h.s.sessionAuthorizationStore().get(who.record.handle)).toBeNull();
    expect(judge(h, who, "first")).toBe("not_authorized");
  });
  it("the same card with the bot unchanged, after a restart too: verified", async () => {
    const h = rig(), who = signIn(h, BOSS, false), confirm = await card(h, who);
    restart(h);
    await confirm();
    expect([judge(h, who, "first"), judge(h, who, "second")]).toEqual([null, null]);
  });
  it("a card that names no app (sent by the version before) is refused", async () => {
    const h = rig(), who = signIn(h, BOSS, false), confirm = await card(h, who);
    restart(h, raw => raw.replace(',"app":"discord"', ""));
    await confirm();
    expect(h.s.sessionAuthorizationStore().get(who.record.handle)).toBeNull();
  });
  it("is kept on disk; a record naming anything but a chat app is dropped", () => {
    const dir = scratch(), log = { warn: vi.fn() }, path = join(dir, "web-authorizations.json"), handle = "a1b2c3d4e5f60718", now = Date.now();
    const open = () => new SessionAuthorizations(path, log as never);
    open().authorize(handle, BOSS, now, 1, now + HOUR, "loopback", "discord");
    expect(open().get(handle)).toMatchObject({ app: "discord", peer: "loopback" });
    writeFileSync(path, readFileSync(path, "utf8").replace('"app":"discord"', '"app":"slack"'));
    expect(open().get(handle)).toBeNull();
  });
  it("stays with the browser that keeps itself verified through a revocation", () => {
    const h = rig(), who = signIn(h);
    h.s.revokeWebAuthority({ session: who.record, gateway: false, peer: "loopback" });
    expect(h.s.sessionAuthorizationStore().get(who.record.handle)).toMatchObject({ app: "discord" });
    expect(judge(h, who, "second")).toBeNull();
  });
});

describe("what it opens on the web, through each bot", () => {
  const through = [["first", true], ["second", true], ["other", false]] as const;
  it.each(through)("a message to %s, and sending it again: verified %s", async (instance, ok) => {
    const h = rig(), who = signIn(h);
    const sent = await web(h, "POST", "/ui/send", who, { instance, message: "ship it" });
    expect(sent.status).toBe(200);
    expect(h.got[0]!.origin.authority.kind).toBe(ok ? "web-verified" : "none");
    const row = h.s.webChatHistory.list(instance).find((m: any) => m.messageId === sent.body.messageId);
    h.s.finishDeliveryStatus(instance, "web", row.messageId, "failed");
    expect((await web(h, "POST", "/ui/resend", who, { instance, boot: row.boot, id: row.id, attempt: row.retry.attempt })).status).toBe(200);
    expect(h.got[1]!.origin.authority.kind).toBe(ok ? "web-verified" : "none");
  });
  it.each(through)("a button and a command for %s: verified %s", async (instance, ok) => {
    const h = rig(), who = signIn(h), kind = ok ? "web-verified" : "none";
    const click = vi.spyOn(h.fm, "clickWebReplyButton").mockResolvedValue({ status: 200 });
    const run = vi.spyOn(h.fm, "webCommand").mockResolvedValue({ status: 200, body: {} } as never);
    await web(h, "POST", "/ui/reply-button", who, { instance, id: "f".repeat(32), index: 0 });
    await web(h, "POST", "/ui/command", who, { instance, command: "steer", args: "look here" });
    expect(click.mock.calls[0]![3]!.authority!.kind).toBe(kind);
    expect(run.mock.calls[0]![1].authority!.kind).toBe(kind);
  });
  it("a card is told which chat app the browser was verified through, and none for one from before AgEnD kept it", async () => {
    const h = rig(), who = signIn(h), old = signIn(h, BOSS, false), now = Date.now();
    h.s.sessionAuthorizationStore().authorize(old.record.handle, BOSS, now, h.s.webAuthorityState().epoch, now + 48 * HOUR);
    h.s.adapters.set("one", { id: "one", type: "discord" });
    const shown = vi.spyOn(h.fm, "projectWebPrompts").mockReturnValue([]);
    for (const w of [who, old]) await web(h, "POST", "/ui/prompt", w, { instance: "second", nonce: "a".repeat(32), action: "opt-1" });
    const seen = shown.mock.calls.map(c => c[0]);
    expect(seen).toMatchObject([{ actor: { adapterId: "one", userId: "7" }, signInApp: "discord" }, { actor: { adapterId: "one", userId: "7" } }]);
    expect(seen[1]).not.toHaveProperty("signInApp");
  });
  it.each(["first", "second"])("the Secrets page of %s: list, save, level, Hub reception and delete", async instance => {
    const h = rig(), who = signIn(h), list = () => web(h, "GET", "/ui/secrets?instance=" + instance, who);
    const post = async (path: string, body: object) => (await web(h, "POST", "/ui/secrets" + path, who, { instance, ...body })).status;
    h.s.hubSecretProofs = () => ({ directProof: true, roomProof: true });
    h.s.resetHubReception(instance, h.fm.fleetConfig!.instances[instance]!);
    expect(await post("", { name: "gh", value: "synthetic-value" })).toBe(200);
    const { secrets: [row], hubReception: { policy } } = (await list()).body;
    expect(await post("/level", { name: "gh", revision: row.revision, level: "secret", confirm: true })).toBe(200);
    const scope = new HubSecretPartition({ issuer: "issuer", realm: "r", person: "Alice", generation: policy.generation, membership: 1 }, () => {}, "Alice");
    const saved = hubSecretManagement(h.dir, h.fm.fleetConfig!.instances, instance, scope).save("tok", "synthetic-value", randomUUID())!;
    expect(await post("/hub-delete", { segment: scope.segment, name: "tok", revision: saved.revision })).toBe(200);
    expect(await post("/hub-mode", { policy: { ...policy, mode: "direct" } })).toBe(200);
    expect(await post("/delete", { name: "gh" })).toBe(200);
    expect((await list()).body.secrets).toEqual([]);
  });
  it("the Secrets page of the other app's agent: refused, every part of it", async () => {
    const h = rig(), who = signIn(h), instance = "other", store = new AgentSecretStore(h.dir, instance);
    store.put("gh", "synthetic-value", { savedBy: "tg:7" });
    expect(await web(h, "GET", "/ui/secrets?instance=other", who)).toMatchObject({ status: 403, body: { error: "secret_not_verified" } });
    for (const path of ["", "/level", "/hub-mode", "/hub-delete", "/delete"]) {
      expect(await web(h, "POST", "/ui/secrets" + path, who, { instance, name: "gh", value: "x", replace: true }), path).toMatchObject({ status: 403, body: { error: "secret_not_verified" } });
    }
    expect(store.use("gh").fields.raw).toBe("synthetic-value");
  });
});
