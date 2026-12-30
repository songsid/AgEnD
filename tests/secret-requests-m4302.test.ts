/**
 * M-4302 P2 (docs/design/agent-secrets.md §4): an agent asks a person for a secret (`reply { secret_request }`). The
 * store limits, private button instructions, the web-only save and a real
 * FleetManager with a scratch agent folder; the web chat's answer route; the history's live-only card. A canary value
 * is checked to be nowhere but the file.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hubReception } from "../src/hub-secret-policy.js";
import { queueAgentSecretNotice } from "../src/agent-secret-notice.js";
import { AgentSecretStore } from "../src/agent-secret-store.js";
const logged: unknown[] = [];
vi.mock("node:child_process", async original => ({ ...await original<typeof import("node:child_process")>(),
  spawn: () => { throw Error("No process"); }, execFileSync: () => { throw Error("No CLI"); }, execSync: () => { throw Error("No CLI"); }, spawnSync: () => { throw Error("No CLI"); } }));
vi.mock("node:inspector", () => ({ Session: class { constructor() { throw Error("No inspector"); } } }));
vi.mock("../src/backend/index.js", async original => ({ ...await original<typeof import("../src/backend/index.js")>(), createBackend: () => { throw Error("No backend"); } }));
vi.mock("../src/tmux-manager.js", async original => ({ ...await original<typeof import("../src/tmux-manager.js")>(), TmuxManager: new Proxy({}, { get: () => () => { throw Error("No tmux"); } }) }));
vi.mock("../src/logger.js", () => {
  const log = (...a: unknown[]) => { logged.push(a); };
  return { createLogger: () => ({ info: log, warn: log, debug: log, error: log, trace: log, fatal: log, child() { return this; } }) };
});
import { FleetManager } from "../src/fleet-manager.js";
import { handleWebRequest } from "../src/web-api.js";
import { isPublicWebRoute } from "../src/public-web-gateway.js";
import { csrfTokenFor, tokenEpoch } from "../src/web-session.js";
import { setLocale } from "../src/locale.js";
import { AdapterWorld } from "../src/adapter-world.js";
import { AccessManager } from "../src/channel/access-manager.js";
import { DiscordAdapter, SECRET_ASK_BUTTON_PREFIX, SECRET_ASK_MODAL_PREFIX } from "../src/channel/adapters/discord.js";
import { SECRETS_DIR, agentSecretSavedLine, ownerOnly, shellQuoted } from "../src/agent-secrets.js";
import { SECRET_ASKS_PER_HOUR, SECRET_REQUEST_TTL_MS, SecretRequests, type SecretRequest } from "../src/secret-requests.js";
import { WebChatHistory } from "../src/web-chat-history.js";
import type { ChannelAdapter } from "../src/channel/types.js";
import type { ChannelConfig } from "../src/types.js";

const CANARY = "CANARY-4302-ask-7d2e";
const dirs: string[] = [];
const scratch = () => { const d = mkdtempSync(join(tmpdir(), "agend-4302p2-")); dirs.push(d); return d; };
const fleets: FleetManager[] = [];
const adapters: DiscordAdapter[] = [];
beforeEach(() => { setLocale("en"); });
afterEach(async () => {
  vi.useRealTimers(); vi.restoreAllMocks();
  for (const fm of fleets.splice(0)) { (fm as any).secretRequestsStore?.close(); (fm as any).replyButtonsCtl?.stop(); (fm as any).replyButtonsStore?.close(); }
  await Promise.all(adapters.splice(0).map(a => a.stop()));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  logged.length = 0;
});

// ── the store ──

describe("§4.1 the store", () => {
  const person = { adapterId: "dc", userId: "u1", name: "Ann" }, place = { adapterId: "dc", chatId: "g", threadId: "t" };
  function store(now = { t: 1_000_000 }) {
    const expired: SecretRequest[] = [];
    const timers: Array<() => void> = [];
    const s = new SecretRequests({ now: () => now.t, onExpired: r => expired.push(r), setTimer: (fn) => { timers.push(fn); return {}; }, clearTimer: () => {} });
    return { s, expired, timers, now };
  }
  it("one open ask per agent and person; another person may be asked", () => {
    const { s } = store();
    const one = s.create({ instance: "w", name: "gh", person, place, replaces: false }) as SecretRequest;
    expect(one.id).toMatch(/^[0-9a-f]{32}$/);
    expect(s.create({ instance: "w", name: "other", person, place, replaces: false })).toEqual({ refused: "pending" });
    expect("id" in s.create({ instance: "w", name: "gh", person: { ...person, userId: "u2" }, place, replaces: false })).toBe(true);
    expect("id" in s.create({ instance: "x", name: "gh", person, place, replaces: false }), "another agent").toBe(true);
  });
  it(`at most ${SECRET_ASKS_PER_HOUR} asks an hour per agent; a discarded ask (never sent) does not count`, () => {
    const { s, now } = store();
    const made = Array.from({ length: SECRET_ASKS_PER_HOUR }, (_, i) => s.create({ instance: "w", name: "gh", person: { ...person, userId: `p${i}` }, place, replaces: false }) as SecretRequest);
    expect(s.create({ instance: "w", name: "gh", person: { ...person, userId: "late" }, place, replaces: false })).toEqual({ refused: "limit" });
    s.discard(made[0]!.id);
    expect("id" in s.create({ instance: "w", name: "gh", person: { ...person, userId: "late" }, place, replaces: false })).toBe(true);
    now.t += 60 * 60_000;
    expect("id" in s.create({ instance: "w", name: "gh", person: { ...person, userId: "later" }, place, replaces: false })).toBe(true);
  });
  it("only its person may claim it, once; a failed save releases it; settle ends it", () => {
    const { s } = store();
    const r = s.create({ instance: "w", name: "gh", person, place, replaces: false }) as SecretRequest;
    expect(s.claim(r.id, { adapterId: "dc", userId: "u2" })).toMatchObject({ refused: "not_for_you" });
    expect(s.claim(r.id, { adapterId: "tg", userId: "u1" }), "the same id on another platform").toMatchObject({ refused: "not_for_you" });
    expect(s.claim(r.id, { adapterId: "dc", userId: "u1" })).toBe(r);
    expect(s.claim(r.id, { adapterId: "dc", userId: "u1" }), "a second submit while the first saves").toEqual({ refused: "gone" });
    s.release(r.id);
    expect(s.claim(r.id, { adapterId: "dc", userId: "u1" })).toBe(r);
    expect(s.settle(r.id)?.state).toBe("saved");
    expect(s.claim(r.id, { adapterId: "dc", userId: "u1" })).toEqual({ refused: "gone" });
    expect(s.claim("nope", { adapterId: "dc", userId: "u1" })).toEqual({ refused: "gone" });
  });
  it(`ends after ${SECRET_REQUEST_TTL_MS / 60_000} minutes: told once; one being saved then is decided by the save`, () => {
    const h = store();
    const r = h.s.create({ instance: "w", name: "gh", person, place, replaces: false }) as SecretRequest;
    h.now.t += SECRET_REQUEST_TTL_MS;
    expect(h.s.check(r.id, { adapterId: "dc", userId: "u1" }), "past its deadline before the timer").toEqual({ refused: "gone" });
    h.timers[0]!();
    expect(h.expired.map(x => [x.id, x.state])).toEqual([[r.id, "expired"]]);
    h.timers[0]!();
    expect(h.expired).toHaveLength(1);

    const k = store();
    const q = k.s.create({ instance: "w", name: "gh", person, place, replaces: false }) as SecretRequest;
    expect(k.s.claim(q.id, { adapterId: "dc", userId: "u1" })).toBe(q);
    k.now.t += SECRET_REQUEST_TTL_MS; k.timers[0]!();
    expect(k.expired, "not while its save runs").toEqual([]);
    k.s.release(q.id);
    expect(k.expired.map(x => x.state), "the save failed, its time is up").toEqual(["expired"]);
  });
});

describe("Fable's P1 follow-ups", () => {
  it("ownerOnly: this user's and open to no one else", () => {
    expect(ownerOnly({ uid: 7, mode: 0o100600 }, 7)).toBe(true);
    expect(ownerOnly({ uid: 7, mode: 0o100400 }, 7)).toBe(true);
    expect(ownerOnly({ uid: 7, mode: 0o100640 }, 7), "group read").toBe(false);
    expect(ownerOnly({ uid: 7, mode: 0o100604 }, 7), "other read").toBe(false);
    expect(ownerOnly({ uid: 7, mode: 0o100610 }, 7), "group exec").toBe(false);
    expect(ownerOnly({ uid: 8, mode: 0o100600 }, 7), "another user's").toBe(false);
    expect(ownerOnly({ uid: 8, mode: 0o100600 }, null), "no uids here").toBe(true);
  });
  it("the agent notice points to the CLI and preserves the secret name", () => {
    expect(shellQuoted("/a/b c")).toBe("'/a/b c'");
    expect(shellQuoted("/a/b'c")).toBe("'/a/b'\\''c'");
    expect(agentSecretSavedLine("Ann", "gh", "top_secret")).toContain("agend secret exec --env VAR=gh.<field> -- cmd");
  });
});

// ── Discord: the button opens a form; the form's value goes to the fleet only ──

describe("§4.3 the Discord adapter", () => {
  function adapter() {
    const dir = scratch();
    const a = new DiscordAdapter({ id: "dc", botToken: "test-token", accessManager: new AccessManager({ mode: "open", allowed_users: [], max_pending_codes: 0, code_expiry_minutes: 10 }, join(dir, "access.json")),
      inboxDir: dir, guildId: "g", registerCommands: false });
    adapters.push(a);
    return a;
  }
  const button = (id: string, over: Record<string, unknown> = {}) => ({
    isButton: () => true, isModalSubmit: () => false, isStringSelectMenu: () => false, isChatInputCommand: () => false,
    customId: `${SECRET_ASK_BUTTON_PREFIX}${id}`, guildId: "g", channelId: "t", message: { id: "m1" }, user: { id: "u1" },
    deferUpdate: vi.fn().mockResolvedValue(undefined), showModal: vi.fn().mockResolvedValue(undefined), reply: vi.fn().mockResolvedValue(undefined), ...over,
  });
  it("answers privately without opening a modal", async () => {
    const a = adapter();
    a.on("secret_request_click", (e: any) => { expect(e.showModal).toBeUndefined(); e.notice("Open the dashboard"); });
    const i = button("ab".repeat(16));
    (a as any).client.emit("interactionCreate", i);
    await vi.waitFor(() => expect(i.reply).toHaveBeenCalledWith({ content: "Open the dashboard", flags: 64 }));
    expect(i.showModal).not.toHaveBeenCalled();
  });
  it("someone else's click: told privately; nobody listening: acknowledged so Discord does not show a failure", async () => {
    const a = adapter();
    a.on("secret_request_click", (e: any) => e.notice("This ask is for Ann."));
    const i = button("cd".repeat(16));
    (a as any).client.emit("interactionCreate", i);
    await vi.waitFor(() => expect(i.reply).toHaveBeenCalledOnce());
    expect(i.reply.mock.calls[0]![0]).toMatchObject({ content: "This ask is for Ann.", flags: 64 });
    expect(i.showModal).not.toHaveBeenCalled();

    const b = adapter();
    const j = button("ef".repeat(16));
    (b as any).client.emit("interactionCreate", j);
    await vi.waitFor(() => expect(j.deferUpdate).toHaveBeenCalledOnce());
  });
  it("ignores the fields of a legacy modal", async () => {
    const a = adapter(), read = vi.fn(() => CANARY), submit = vi.fn();
    a.on("secret_request_submit", submit);
    const i = button("", { isButton: () => false, isModalSubmit: () => true,
      customId: SECRET_ASK_MODAL_PREFIX + "ab".repeat(16), fields: { getTextInputValue: read } });
    (a as any).client.emit("interactionCreate", i);
    await vi.waitFor(() => expect(i.reply).toHaveBeenCalled());
    expect(read).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });
});

// ── the fleet: the reply path and the answer ──

interface Rec { sends: Array<{ chatId: string; text: string; opts: any }>; edits: Array<{ chatId: string; messageId: string; text: string; threadId?: string }> }
function discordLike(rec: Rec): ChannelAdapter {
  let n = 0;
  return {
    id: "dc", type: "discord", supportsReplyButtons: true,
    sendText: async (chatId: string, text: string, o: any) => { rec.sends.push({ chatId, text, opts: o }); const mid = `msg-${++n}`; return { messageId: mid, chatId, ...(o?.replyButtons ? { buttonsMessageId: `${mid}-last` } : {}) }; },
    sendFile: async () => ({ messageId: "f", chatId: "x" }),
    editMessageRemoveButtons: async (chatId: string, messageId: string, text: string, threadId?: string) => { rec.edits.push({ chatId, messageId, text, threadId }); },
    on() { return this; },
  } as unknown as ChannelAdapter;
}
function fleet(opts: { windows?: boolean; instance?: string } = {}) {
  const instance = opts.instance ?? "w";
  const dir = scratch(), work = scratch();
  const fm = new FleetManager(dir);
  fleets.push(fm);
  const any = fm as any;
  const rec: Rec = { sends: [], edits: [] };
  const adapter = discordLike(rec);
  const channel = { id: "dc", type: "discord", mode: "topic", bot_token_env: "X", group_id: "guild", access: { mode: "locked", allowed_users: ["ann", "bob"], max_pending_codes: 0, code_expiry_minutes: 0 } } as unknown as ChannelConfig;
  any.fleetConfig = { channels: [channel], defaults: {}, instances: { [instance]: { working_directory: work, topic_id: "42", channel_id: "dc", ...(opts.windows ? { runtime: "windows" } : {}) } } };
  const world = new AdapterWorld("dc", adapter, new AccessManager(channel.access as any, join(dir, "access.json")), channel);
  world.botUserId = "bot-self";
  any.worlds.set("dc", world);
  any.adapter = adapter;
  const answers: any[] = [];
  any.instanceIpcClients.set(instance, { send: (m: unknown) => { answers.push(m); return true; } });
  any.getInstanceIdle = () => true; any.clearCancelButton = () => {}; any.reactDone = () => {};
  any.deliverToInstance = vi.fn(async () => true);
  const notices: Array<{ set: any; key: string; text: string }> = [];
  any.admitPollResults = (set: any, key: string, text: string) => { notices.push({ set, key, text }); return true; };
  const sse: Array<{ event: string; data: any }> = [];
  const realEmit = any.emitSseEvent.bind(fm);
  any.emitSseEvent = (event: string, data: any) => { sse.push({ event, data }); realEmit(event, data); };
  const reply = async (args: Record<string, unknown>) => {
    const before = answers.length;
    await any.handleOutboundFromInstance(instance, { tool: "reply", args: { chat_id: "guild", ...args }, fleetRequestId: `r${before}` });
    await vi.waitFor(() => expect(answers.length).toBeGreaterThan(before));
    return answers[answers.length - 1];
  };
  return { fm, any, rec, sse, notices, reply, work, dir, instance };
}
const askIdOf = (rec: Rec) => String(rec.sends.at(-1)!.opts.replyButtons[0].id).slice(SECRET_ASK_BUTTON_PREFIX.length);
function everywhere(h: ReturnType<typeof fleet>) {
  for (const [what, v] of [["sends", h.rec.sends], ["edits", h.rec.edits], ["sse", h.sse], ["notices", h.notices], ["logs", logged]] as const) expect(JSON.stringify(v), what).not.toContain(CANARY);
  const history = join(h.dir, "workspaces", h.instance, "web-chat.json");
  if (existsSync(history)) expect(readFileSync(history, "utf8")).not.toContain(CANARY);
}

describe("§4.1 the fleet: reply { secret_request }", () => {
  it("a Discord person: the reply carries the ask's line and one button; the web chat's copy shows the ask, open", async () => {
    const h = fleet();
    const answer = await h.reply({ text: "I need a token.", secret_request: { name: "gh", for: "Ann@dc#ann" } });
    expect(answer.error).toBeUndefined();
    const sent = h.rec.sends[0]!;
    expect(sent.text).toBe("I need a token.\n\n🔒 w asks Ann for the secret \"gh\". AgEnD saves it encrypted for w.");
    expect(sent.opts.replyButtons).toEqual([{ id: expect.stringMatching(/^sr:[0-9a-f]{32}$/), label: "Open web form" }]);
    const id = askIdOf(h.rec);
    expect(h.any.secretRequests().get(id)).toMatchObject({ messageId: "msg-1-last", person: { adapterId: "dc", userId: "ann", name: "Ann" }, place: { adapterId: "dc", chatId: "guild" } });
    const msg = h.sse.find(e => e.event === "message" && e.data.role === "agent")!.data;
    expect(msg.secretRequest).toEqual({ id, name: "gh", for: "Ann", replaces: false, state: "open", where: "discord" });
    expect(h.fm.webChatHistory.list("w").at(-1)!.secretRequest).toEqual(msg.secretRequest);
  });
  it("does not treat a suggested level as permission or re-use an old replacement approval", async () => {
    const h = fleet(), store = new AgentSecretStore(h.fm.dataDir, "w");
    store.put("gh", "original", { level: "secret", savedBy: "person:dc:ann" });
    const ask = { name: "gh", for: "Ann@dc#ann", level: "secret" };
    expect((await h.reply({ text: "x", secret_request: ask })).error).toContain("reason");
    await h.reply({ text: "x", secret_request: { ...ask, reason: "fill form" } });
    expect(h.fm.webChatHistory.list("w").at(-1)?.secretRequest).toMatchObject({ replaces: true, level: "secret" });
    store.put("gh", "replaced", { level: "secret", savedBy: "person:dc:ann", replace: true });
    const result = await h.fm.answerSecretRequest(askIdOf(h.rec), { adapterId: "web", userId: "ann", ownerAdapter: "dc" }, CANARY);
    expect(result).toHaveProperty("refused");
    expect(store.get("gh", "raw")).toBe("replaced");
  });
  it("a saved name: the line says it replaces it", async () => {
    const h = fleet();
    new AgentSecretStore(h.fm.dataDir, "w").put("gh", "old", { savedBy: "fixture" });
    await h.reply({ text: "x", secret_request: { name: "gh", for: "Ann@dc#ann" } });
    expect(h.rec.sends[0]!.text).toContain("It replaces the saved \"gh\".");
  });
  it("the host operator on a web-only fleet may be asked (S-372)", async () => {
    const h = fleet();
    h.any.isWebOnlyFleet = () => true;
    await h.reply({ text: "x", secret_request: { name: "gh", for: "web-user@web:v#web-user" } });
    const msg = h.sse.find(e => e.event === "message" && e.data.role === "agent")!.data;
    expect(msg.secretRequest).toMatchObject({ where: "web", state: "open" });
  });
  it("a web person, asked from a Discord topic: no button; the line says to answer in the web chat", async () => {
    const h = fleet();
    await h.reply({ text: "x", secret_request: { name: "gh", for: "Ann@web:v#ann" } });
    expect(h.rec.sends[0]!.opts?.replyButtons).toBeUndefined();
    expect(h.rec.sends[0]!.text).toMatch(/Answer it in the web chat\.$/);
    const msg = h.sse.find(e => e.event === "message" && e.data.role === "agent")!.data;
    expect(msg.secretRequest).toMatchObject({ for: "Ann", where: "web", state: "open" });
  });
  it.each([
    ["no for", { name: "gh" }, /secret_request for:/],
    ["a bad name", { name: "../x", for: "Ann@dc#ann" }, /secret_request name:/],
    ["a Telegram person, from a Discord chat", { name: "gh", for: "Ann@tg#1" }, /goes in a Telegram chat/],
    ["someone who can't talk to the agent here", { name: "gh", for: "Eve@dc#eve" }, /can't talk to you here/],
    ["a web guest (S-372)", { name: "gh", for: "Ann@web:g#ann" }, /can't send a secret from the web \(only a verified administrator can\)/],
    ["a web account that is no administrator (S-372)", { name: "gh", for: "Eve@web#eve" }, /Eve can't send a secret from the web/],
    ["the host operator on a fleet with a chat (S-372)", { name: "gh", for: "web-user@web#web-user" }, /web-user can't send a secret from the web/],
    ["a fleet bot", { name: "gh", for: "Bot@dc#bot-self" }, /can't talk to you here/],
  ])("refused, %s: the reply's error, nothing sent or asked", async (_n, ask, error) => {
    const h = fleet();
    const answer = await h.reply({ text: "x", secret_request: ask });
    expect(answer.error).toMatch(error);
    expect(h.rec.sends).toEqual([]);
    expect(h.any.secretRequestsStore?.open?.size ?? 0).toBe(0);
  });
  it("an agent with a ClassicBot room: a bystander there can still not be asked (no room shortcut); an allowed person can", async () => {
    const h = fleet();
    h.any.classicChannels = { isClassicChannel: () => true, hasChannel: () => true, getAll: () => [], getChannelIdByInstance: (i: string) => (i === "w" ? "room" : undefined), isCollab: () => false };
    expect(h.any.mayAnswerReplyButtons("w", "dc", "eve")).toBe(true);
    const answer = await h.reply({ text: "x", secret_request: { name: "gh", for: "Eve@dc#eve" } });
    expect(answer.error).toMatch(/Eve can't talk to you here/);
    expect(h.rec.sends).toEqual([]);
    expect(h.any.secretRequestsStore?.open?.size ?? 0).toBe(0);
    expect((await h.reply({ text: "x", secret_request: { name: "gh", for: "Bot@dc#bot-self" } })).error).toMatch(/can't talk to you here/);
    expect((await h.reply({ text: "x", secret_request: { name: "gh", for: "Ann@dc#ann" } })).error).toBeUndefined();
    expect(h.rec.sends).toHaveLength(1);
  });
  it("refused with buttons, and for a Windows agent", async () => {
    const h = fleet();
    expect((await h.reply({ text: "x", buttons: [{ label: "a" }], secret_request: { name: "gh", for: "Ann@dc#ann" } })).error).toMatch(/can't be combined/);
    const w = fleet({ windows: true });
    expect((await w.reply({ text: "x", secret_request: { name: "gh", for: "Ann@dc#ann" } })).error).toMatch(/can't keep secrets here/);
  });
  it("a second ask of the same person while one is open: refused; a send that fails leaves no ask", async () => {
    const h = fleet();
    await h.reply({ text: "x", secret_request: { name: "gh", for: "Ann@dc#ann" } });
    expect((await h.reply({ text: "y", secret_request: { name: "npm", for: "Ann@dc#ann" } })).error).toMatch(/hasn't answered your last ask/);
    const f = fleet();
    (f.any.adapter as any).sendText = async () => { throw new Error("Discord said no"); };
    expect((await f.reply({ text: "x", secret_request: { name: "gh", for: "Ann@dc#ann" } })).error).toBe("Discord said no");
    expect(f.any.secretRequestsStore.open.size).toBe(0);
  });
});

describe("§4.1 the fleet: the answer", () => {
  it("requests, uses and retires a secret for a mixed-script instance", async () => {
    const instance = "demo-開發-t123", h = fleet({ instance });
    const answer = await h.reply({ text: "Token", secret_request: { name: "gh", for: "Ann@dc#ann" } });
    expect(answer.error).toBeUndefined();
    expect(await h.fm.answerSecretRequest(askIdOf(h.rec), { adapterId: "dc", userId: "ann" }, CANARY)).toMatchObject({ ok: true });
    const store = new AgentSecretStore(h.dir, instance);
    expect(store.use("gh").fields.raw).toBe(CANARY);
    const policy = hubReception(store, () => ({ directProof: true, roomProof: false }));
    const prior = policy.reset();
    policy.update({ ...prior, mode: "direct" }, () => true);
    h.fm.resetHubReception(instance, h.any.fleetConfig.instances[instance]);
    expect(policy.current()).toMatchObject({ mode: "off", generation: expect.not.stringMatching(prior.generation) });
    h.any.updateTrial = {};
    expect(() => h.fm.assertInstanceRemovable(instance)).toThrow();
    h.any.updateTrial = null;
    h.fm.commitInstanceRemoval(instance, () => {});
    expect(existsSync(store.directory)).toBe(false);
    everywhere(h);
  });

  it("drains notices once and stays quiet on idle ticks for Chinese and mixed IDs", () => {
    const instance = "測試", h = fleet({ instance });
    h.any.fleetConfig.instances["qa-審查-t456"] = {};
    new AgentSecretStore(h.dir, "ascii").put("key", CANARY, { savedBy: "owner" });
    const deliver = vi.fn();
    h.any.deliverOwnerNotice = deliver;
    vi.useFakeTimers();
    h.any.startAgentSecrets(h.any.fleetConfig);
    try {
      vi.advanceTimersByTime(10_000);
      expect(JSON.stringify(logged)).not.toContain("could not send an agent secret notice");
      const store = new AgentSecretStore(h.dir, instance);
      store.put("key", CANARY, { savedBy: "owner" });
      queueAgentSecretNotice(store, { kind: "split", name: "key", fields: ["value"] });
      vi.advanceTimersByTime(20_000);
      expect(deliver).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(instance), "info");
      expect(JSON.stringify(deliver.mock.calls)).not.toContain(CANARY);
      expect(JSON.stringify(logged)).not.toContain("could not send an agent secret notice");
    } finally {
      clearInterval(h.any.secretNoticeTimer);
    }
  });

  it("its person answers: saved 0600, the agent told how to use it, the card edited, the web chat's ask saved", async () => {
    const h = fleet();
    await h.reply({ text: "I need a token.", secret_request: { name: "gh", for: "Ann@dc#ann" } });
    const id = askIdOf(h.rec);
    expect(await h.fm.answerSecretRequest(id, { adapterId: "dc", userId: "ann" }, CANARY)).toEqual({ ok: true, name: "gh" });
    const store = new AgentSecretStore(h.fm.dataDir, "w"), path = join(store.directory, "gh.enc");
    expect(store.use("gh").fields.raw).toBe(CANARY);
    expect(lstatSync(path).mode & 0o777).toBe(0o600);
    expect(h.notices).toEqual([{ set: { instance: "w", adapterId: "dc", chatId: "guild", threadId: "42" }, key: `secret:${id}`,
      text: expect.stringContaining("agend secret exec --env VAR=gh.<field> -- cmd") }]);
    expect(h.rec.edits).toEqual([{ chatId: "guild", messageId: "msg-1-last", threadId: "42", text: "I need a token.\n\n🔒 Ann saved \"gh\". Top secret" }]);
    expect(h.fm.webChatHistory.list("w").at(-1)!.secretRequest?.state).toBe("saved");
    expect(await h.fm.answerSecretRequest(id, { adapterId: "dc", userId: "ann" }, "again"), "answered once").toEqual({ refused: "gone" });
    expect(store.use("gh").fields.raw).toBe(CANARY);
    everywhere(h);
  });
  it("anyone else, or a bad value: refused, nothing saved, the ask still open", async () => {
    const h = fleet();
    await h.reply({ text: "x", secret_request: { name: "gh", for: "Ann@dc#ann" } });
    const id = askIdOf(h.rec);
    expect(await h.fm.answerSecretRequest(id, { adapterId: "dc", userId: "bob" }, CANARY)).toEqual({ refused: "not_for_you" });
    expect(await h.fm.answerSecretRequest(id, { adapterId: "web", userId: "ann" }, CANARY), "the same id on the web").toEqual({ refused: "not_for_you" });
    expect(await h.fm.answerSecretRequest(id, { adapterId: "dc", userId: "ann" }, "x".repeat(4001) + CANARY)).toEqual({ refused: "invalid_value" });
    expect(await h.fm.answerSecretRequest(id, { adapterId: "dc", userId: "ann" }, "")).toEqual({ refused: "invalid_value" });
    expect(existsSync(join(h.work, SECRETS_DIR, "gh"))).toBe(false);
    expect(h.notices).toEqual([]);
    expect(h.any.secretRequests().get(id)?.state).toBe("open");
    everywhere(h);
  });
  it("15 minutes unanswered: the agent is told, the card says it ended, the web chat's ask ended", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const h = fleet();
    await h.reply({ text: "x", secret_request: { name: "gh", for: "Ann@dc#ann" } });
    const id = askIdOf(h.rec);
    await vi.advanceTimersByTimeAsync(SECRET_REQUEST_TTL_MS);
    expect(h.notices.map(n => n.text)).toEqual(["🔒 Ann didn't answer your ask for the secret \"gh\" within 15 minutes."]);
    expect(h.rec.edits.map(e => e.text)).toEqual(["x\n\n🔒 This ask for \"gh\" ended."]);
    expect(h.fm.webChatHistory.list("w").at(-1)!.secretRequest?.state).toBe("expired");
    expect(await h.fm.answerSecretRequest(id, { adapterId: "dc", userId: "ann" }, CANARY)).toEqual({ refused: "gone" });
  });
  it("gives private instructions and binds a web answer to the original platform", async () => {
    const h = fleet(), bus = new EventEmitter();
    h.any.bindSecretRequestEvents(bus, "dc", () => true);
    await h.reply({ text: "x", secret_request: { name: "gh", for: "Ann@dc#ann", purpose: "upload", level: "secret", reason: "fill form", expects: ["Account ID"] } });
    const id = askIdOf(h.rec), notice = vi.fn();
    bus.emit("secret_request_click", { id, userId: "ann", notice });
    expect(notice).toHaveBeenCalledWith(expect.stringContaining("dashboard"));
    expect(bus.listenerCount("secret_request_submit")).toBe(0);
    expect(h.fm.webChatHistory.list("w").at(-1)?.secretRequest).toMatchObject({ purpose: "upload", reason: "fill form", expects: ["Account ID"] });
    const actor = { adapterId: "web", userId: "ann", savedBy: "person:dc:ann" };
    expect(await h.fm.answerSecretRequest(id, { ...actor, ownerAdapter: "tg" }, CANARY)).toEqual({ refused: "not_for_you" });
    expect(await h.fm.answerSecretRequest(id, { ...actor, ownerAdapter: "dc" }, CANARY)).toMatchObject({ ok: true });
    expect(new AgentSecretStore(h.fm.dataDir, "w").use("gh").level).toBe("top_secret");
    everywhere(h);
  });
});

// ── the web chat: its answer route, and the card in the history ──

const TOKEN = "c".repeat(48), EPOCH = tokenEpoch(TOKEN), HOUR = 3_600_000;
const LOCAL_HOST = "127.0.0.1:19281", LOCAL_ORIGIN = `http://${LOCAL_HOST}`;
function webRig() {
  const dir = scratch(), work = scratch();
  const fm = new FleetManager(dir), s = fm as any;
  fleets.push(fm);
  const owner = { id: "owner", type: "telegram", group_id: "G", bot_token_env: "NONE", access: { mode: "open", allowed_users: ["admin"] } };
  fm.fleetConfig = { defaults: {}, channel: owner, channels: [owner], health_port: 19281, web: { verified_authority: { enabled: true } }, instances: {
    general: { working_directory: work, general_topic: true, topic_id: "T0", channel_id: "owner" },
  } } as never;
  s.classicChannels = { isClassicChannel: () => false, hasChannel: () => false, getAll: () => [], getChannelIdByInstance: () => undefined, isCollab: () => false };
  writeFileSync(join(dir, "web.token"), TOKEN, { mode: 0o600 }); s.initializeWebSessions();
  const notices: string[] = [];
  s.admitPollResults = (_set: unknown, _key: string, text: string) => { notices.push(text); return true; };
  return { dir, work, fm, s, notices };
}
function webSession(h: ReturnType<typeof webRig>, over: { authorized?: boolean; tier?: "admin" | "guest" } = {}) {
  const owner = { adapterId: "owner", userId: "admin" };
  const { sessionId, record } = h.s.webSessions.create({ tier: over.tier ?? "admin", surface: "local", label: "Firefox", tokenEpoch: EPOCH, owner });
  if (over.authorized !== false) h.s.sessionAuthorizationStore().authorize(record.handle, owner, Date.now(), h.s.webAuthorityState().epoch, Date.now() + 48 * HOUR);
  return { cookie: `agend_session=${sessionId}`, sessionId };
}
async function post(h: ReturnType<typeof webRig>, who: { cookie: string; sessionId: string }, body: unknown) {
  const headers = { host: LOCAL_HOST, origin: LOCAL_ORIGIN, "content-type": "application/json", cookie: who.cookie, "x-agend-csrf": csrfTokenFor(who.sessionId) };
  const req = Object.assign(new EventEmitter(), { method: "POST", url: "/ui/secret-request", headers, destroy: vi.fn(), socket: { destroy() {}, remoteAddress: "127.0.0.1" } });
  let status = 0, out = "", ended: () => void = () => {};
  const done = new Promise<void>((r) => { ended = r; });
  const res = Object.assign(new EventEmitter(), { destroyed: false, headersSent: false, statusCode: 200, setHeader() {}, writeHead: (c: number) => { status = c; },
    end(d?: unknown) { if (d != null) out += String(d); ended(); }, write(d?: unknown) { if (d != null) out += String(d); return true; }, destroy: vi.fn() });
  expect(handleWebRequest(req as never, res as never, new URL("/ui/secret-request", LOCAL_ORIGIN), h.fm as never)).toBe(true);
  req.emit("data", Buffer.from(JSON.stringify(body))); req.emit("end");
  await Promise.race([done, new Promise((r) => setTimeout(r, 5000))]);
  return { status: status || res.statusCode, body: out ? JSON.parse(out) : null, out };
}
function webAsk(h: ReturnType<typeof webRig>, userId = "admin") {
  return h.s.secretRequests().create({ instance: "general", name: "gh", replaces: false, person: { adapterId: "web", userId, name: "Admin" }, place: { adapterId: "web", chatId: "" } }) as SecretRequest;
}

describe("§4.2 POST /ui/secret-request", () => {
  it("refuses answers during the trial without creating a key or consuming the request", async () => {
    const h = webRig(), r = webAsk(h), who = webSession(h);
    const body = { instance: "general", id: r.id, value: CANARY };
    h.s.updateTrial = { attemptId: "trial" };
    expect(await post(h, who, body)).toMatchObject({ status: 503, body: { error: "secret_request_updating" } });
    expect(existsSync(join(h.fm.dataDir, "agent-secrets"))).toBe(false);
    expect(existsSync(join(h.fm.dataDir, "secret-keys"))).toBe(false);
    expect(h.notices).toEqual([]);
    h.s.updateTrial = null;
    expect(await post(h, who, body)).toMatchObject({ status: 200, body: { saved: true, name: "gh" } });
  });
  it("an answered ask keeps a replacement top secret even if the submission includes a lower level", async () => {
    const h = webRig(), who = webSession(h), r = webAsk(h);
    const store = new AgentSecretStore(h.fm.dataDir, "general");
    store.put("gh", "existing-fixture", { savedBy: "owner", level: "top_secret" });

    const response = await post(h, who, { instance: "general", id: r.id, value: CANARY, level: "secret" });

    // An intervening save cannot be overwritten by an outstanding ask.
    expect(response.status).not.toBe(200);
    expect(store.use("gh")).toMatchObject({ level: "top_secret", fields: { raw: "existing-fixture" } });
    expect(() => store.get("gh", "raw")).toThrow("refused");
    expect(h.notices).toHaveLength(0);
    expect(response.out + JSON.stringify(h.notices)).not.toContain(CANARY);
  });
  it("is on the public link's route list (the handler's authority decides)", () => {
    expect(isPublicWebRoute("POST", "/ui/secret-request")).toBe(true);
  });
  it("the person asked, web-verified: saved, the agent told, the answer names it only", async () => {
    const h = webRig(), r = webAsk(h);
    const a = await post(h, webSession(h), { instance: "general", id: r.id, value: CANARY });
    expect(a).toMatchObject({ status: 200, body: { saved: true, name: "gh" } });
    expect(new AgentSecretStore(h.fm.dataDir, "general").use("gh").fields.raw).toBe(CANARY);
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]).toContain("agend secret exec --env VAR=gh.<field> -- cmd");
    expect(a.out + JSON.stringify(h.notices) + JSON.stringify(logged)).not.toContain(CANARY);
  });
  it.each([
    ["not web-verified", { authorized: false }, "admin", 403, "secret_not_verified"],
    ["a guest", { tier: "guest" as const }, "admin", 403, null],
    ["an ask for someone else", {}, "someone", 403, "secret_request_not_for_you"],
  ])("%s: refused, nothing saved", async (_n, who, asked, status, error) => {
    const h = webRig(), r = webAsk(h, asked);
    const a = await post(h, webSession(h, who), { instance: "general", id: r.id, value: CANARY });
    expect(a.status).toBe(status);
    if (error) expect(a.body.error).toBe(error);
    expect(existsSync(join(h.work, SECRETS_DIR, "gh"))).toBe(false);
    expect(a.out + JSON.stringify(logged)).not.toContain(CANARY);
  });
  it("an ended or unknown ask: 410; a bad value: 400", async () => {
    const h = webRig(), r = webAsk(h), who = webSession(h);
    expect((await post(h, who, { instance: "general", id: "0".repeat(32), value: CANARY })).status).toBe(410);
    expect(await post(h, who, { instance: "general", id: r.id, value: "" })).toMatchObject({ status: 400, body: { error: "secret_request_invalid_value" } });
    await post(h, who, { instance: "general", id: r.id, value: CANARY });
    expect((await post(h, who, { instance: "general", id: r.id, value: "again" })).status).toBe(410);
  });
});

describe("§4.2 the web chat's history", () => {
  it("an ask shows on its reply, ends (never reopens), and is not written to web-chat.json", () => {
    const h = new WebChatHistory();
    const id = "ab".repeat(16);
    h.record({ instance: "w", sender: "w", role: "agent", text: "x", ts: new Date().toISOString(), secretRequest: { id, name: "gh", for: "Ann", replaces: false, state: "open", where: "web", value: CANARY } });
    expect(h.list("w").at(-1)!.secretRequest).toEqual({ id, name: "gh", for: "Ann", replaces: false, state: "open", where: "web" });
    expect(h.updateSecretRequest("w", { id, name: "gh", for: "Ann", state: "open" })).toBeNull();
    expect(h.updateSecretRequest("w", { id, name: "gh", for: "Ann", state: "saved" })?.secretRequest?.state).toBe("saved");
    h.updateSecretRequest("w", { id, name: "gh", for: "Ann", state: "expired" });
    expect(h.list("w").at(-1)!.secretRequest?.state).toBe("saved");
    expect(JSON.stringify((h as any).stored(h.list("w").at(-1)))).not.toContain("secretRequest");
    h.record({ instance: "w", sender: "u", role: "user", text: "y", ts: new Date().toISOString(), secretRequest: { id, name: "gh", for: "Ann" } });
    expect(h.list("w").at(-1)!.secretRequest, "agent messages only").toBeUndefined();
  });
});
