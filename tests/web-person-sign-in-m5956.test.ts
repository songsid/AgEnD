/**
 * M-5956, part 2: `/web`, and an administrator's steer, follow the person rather than the bot they wrote to. An
 * administrator listed on one of the fleet's bots signs in through that bot, whichever sibling they asked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
vi.mock("node:child_process", async original => ({ ...await original<typeof import("node:child_process")>(),
  spawn: () => { throw Error("No process"); }, execFile: () => { throw Error("No CLI"); }, execFileSync: () => { throw Error("No CLI"); }, execSync: () => { throw Error("No CLI"); }, spawnSync: () => { throw Error("No CLI"); } }));
vi.mock("../src/logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), child() { return this; } }) }));
import { FleetManager } from "../src/fleet-manager.js";
import { nativeHumanOrigin } from "../src/human-delivery-receipts.js";
import { setLocale, t } from "../src/locale.js";
import { tokenEpoch } from "../src/web-session.js";

const CODE = /[A-Z0-9]{4}-[A-Z0-9]{4}/, TOKEN = "c".repeat(48);
const cleanups: (() => void)[] = [];
beforeEach(() => setLocale("en"));
afterEach(() => { vi.restoreAllMocks(); for (const done of cleanups.splice(0)) done(); });

/** Two bots of one app: `main` lists the administrator "7", `persona` lists nobody. The agent's topic is persona's. */
function fleet(platform: "discord" | "telegram", o: { dm?: boolean; guests?: boolean; personaType?: "discord" | "telegram" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "agend-m5956-web-")); cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const fm = new FleetManager(dir), s = fm as any;
  const bot = (id: string, type: string) => ({ id, type, sendText: vi.fn(async (chatId: string, _text: string) => ({ chatId, messageId: "x" })), notifyAlert: vi.fn(async (chatId: string) => ({ chatId, messageId: "menu" })),
    sendDirect: vi.fn(async (user: string, _text: string) => { if (o.dm === false) throw Error("no DM"); return { chatId: user, messageId: "d" }; }), stop: vi.fn(async () => {}) });
  const channels = [{ id: "main", type: platform, group_id: "G", access: { mode: "locked", allowed_users: ["7"] } },
    { id: "persona", type: o.personaType ?? platform, group_id: "G2" }];
  fm.fleetConfig = { defaults: {}, channels, web: { guests: { enabled: o.guests === true } },
    instances: { general: { working_directory: dir, general_topic: true, topic_id: "T0", channel_id: "persona" }, worker: { working_directory: dir, topic_id: "T1", channel_id: "persona" } } } as never;
  fm.routing.rebuild(fm.fleetConfig!);
  const main = bot("main", platform), persona = bot("persona", o.personaType ?? platform);
  for (const [adapter, config] of [[main, channels[0]], [persona, channels[1]]] as const) {
    s.adapters.set(adapter.id, adapter);
    s.worlds.set(adapter.id, { id: adapter.id, adapter, groupId: config!.group_id, channelConfig: config, accessManager: { isAllowed: () => true }, stop: async () => {} });
  }
  s.adapter = main;
  s.classicChannels = { isClassicChannel: () => false, hasChannel: () => false, isUserAllowed: () => true, isAdmin: () => false,
    isGroupAllowed: () => true, isGuildAllowed: () => true, getInstanceByChannel: () => undefined, getChannelIdByInstance: () => undefined, deriveInstanceName: () => "", getAll: () => [] };
  writeFileSync(join(dir, "web.token"), TOKEN, { mode: 0o600 }); s.initializeWebSessions();
  const answers: string[] = [];
  const slash = async (userId: string, channelId = "T1", options?: Record<string, string>) => {
    await s.dispatchSlash({ command: "web", channelId, channelName: "x", guildId: "G2", userId, username: "u", options, respond: async (text: string) => { answers.push(text); return "r"; } }, "persona", persona);
    return answers;
  };
  const typed = (userId: string, text: string, chatId = "G2", threadId: string | undefined = "T0") =>
    ({ source: "telegram", adapterId: "persona", chatId, threadId, userId, username: "u", text, messageId: "m" + Math.random(), timestamp: new Date() });
  const redeem = (texts: string[]) => { const code = texts.map(x => CODE.exec(x)?.[0]).find(Boolean); return code ? s.webLoginCodes.redeem(code, tokenEpoch(TOKEN), "local") : null; };
  const texts = (fn: { mock: { calls: unknown[][] } }) => fn.mock.calls.map(c => String(c[1]));
  return { s, main, persona, answers, slash, typed, redeem, texts };
}

/** A ClassicBot room of persona's, where other commands take an administrator from any bot of the app (#5711). */
function classicRoom(h: ReturnType<typeof fleet>): string {
  const room = (id: string) => id === "C1";
  Object.assign(h.s.classicChannels, { isClassicChannel: room, hasChannel: room, getInstanceByChannel: (id: string) => room(id) ? "classic-c1" : undefined });
  return "C1";
}

describe("Discord /web asked through a bot that does not list the administrator", () => {
  it("signs in with the bot that lists them: its account, its DM, and no code in the room", async () => {
    const h = fleet("discord");
    const answers = await h.slash("7");
    expect(h.redeem(h.texts(h.main.sendDirect))).toMatchObject({ kind: "ok", tier: "admin", private: true, recipient: { adapterId: "main", userId: "7" } });
    expect(h.main.sendDirect.mock.calls.every(c => c[0] === "7")).toBe(true);
    expect(h.persona.sendDirect).not.toHaveBeenCalled();
    expect(answers).toEqual([t("dashboard.private_sent_dm")]);
  });
  it("DMs closed: the code is in the command's own private answer", async () => {
    const h = fleet("discord", { dm: false });
    expect(h.redeem(await h.slash("7"))).toMatchObject({ kind: "ok", recipient: { adapterId: "main", userId: "7" } });
  });
  it("with guest sign-in on, they are an administrator, not a guest", async () => {
    const h = fleet("discord", { guests: true });
    expect([h.s.isGuestWebAsk("persona", "7", ""), h.s.isGuestWebAsk("persona", "8", "")]).toEqual([false, true]);
    await h.slash("7");
    expect(h.redeem(h.texts(h.main.sendDirect))).toMatchObject({ tier: "admin" });
  });
  it("someone no bot lists, or listed only on the other app, gets nothing", async () => {
    const h = fleet("discord");
    expect(await h.slash("8")).not.toContain(t("dashboard.private_sent_dm"));
    const cross = fleet("telegram", { personaType: "discord" });
    await cross.slash("7");
    for (const x of [h, cross]) { expect(x.main.sendDirect).not.toHaveBeenCalled(); expect(x.persona.sendDirect).not.toHaveBeenCalled(); }
  });
  it("in a ClassicBot room a plain /web signs them in too", async () => {
    const h = fleet("discord");
    await h.slash("7", classicRoom(h));
    expect(h.redeem(h.texts(h.main.sendDirect))).toMatchObject({ kind: "ok", tier: "admin", recipient: { adapterId: "main", userId: "7" } });
  });
  it("other commands keep the owning bot's list", async () => {
    const h = fleet("discord"), handler = vi.spyOn(h.s, "handleRestartSlash").mockResolvedValue(undefined);
    await h.s.dispatchSlash({ command: "restart", channelId: "T1", channelName: "x", guildId: "G2", userId: "7", respond: async () => "r" }, "persona", h.persona);
    expect(handler).not.toHaveBeenCalled();
  });
  it("a list that changed while the DM was going out withdraws the code", async () => {
    const h = fleet("discord");
    h.main.sendDirect.mockImplementationOnce(async (user: string) => { h.s.fleetConfig.channels[0].access.allowed_users = []; return { chatId: user, messageId: "d" }; });
    await h.slash("7");
    expect(h.redeem(h.texts(h.main.sendDirect))?.kind).not.toBe("ok");
    expect(h.answers).toEqual([t("dashboard.private_failed")]);
  });
});

describe("Telegram /web asked through a bot that does not list the administrator", () => {
  it("in its General: the code by the listed bot's DM, only a short line in the group", async () => {
    const h = fleet("telegram");
    await h.s.topicCommands.handleGeneralCommand(h.typed("7", "/web"), "general");
    expect(h.redeem(h.texts(h.main.sendDirect))).toMatchObject({ kind: "ok", tier: "admin", recipient: { adapterId: "main", userId: "7" } });
    expect(h.texts(h.persona.sendText)).toEqual([t("dashboard.private_sent_dm")]);
  });
  it("no DM possible: no code is ever posted in the group", async () => {
    const h = fleet("telegram", { dm: false });
    await h.s.topicCommands.handleGeneralCommand(h.typed("7", "/web"), "general");
    expect(h.texts(h.persona.sendText)).toEqual([t("dashboard.private_failed")]);
    expect([...h.texts(h.persona.sendText), ...h.texts(h.main.sendText)].some(x => CODE.test(x))).toBe(false);
  });
  it("/start web in that bot's DM; someone listed nowhere gets no code", async () => {
    const h = fleet("telegram");
    await h.s.startWebInDm(h.typed("8", "/start web", "8", undefined), h.persona);
    expect(h.main.sendDirect).not.toHaveBeenCalled();
    await h.s.startWebInDm(h.typed("7", "/start web", "7", undefined), h.persona);
    expect(h.redeem(h.texts(h.main.sendDirect))).toMatchObject({ kind: "ok", recipient: { adapterId: "main", userId: "7" } });
  });
});

/** `/web revoke` signs everyone out and closes the public link, so it never follows the person: the asked bot's list decides. */
describe.each([["discord", "a worker's topic"], ["discord", "a ClassicBot room"], ["telegram", "General"]] as const)("%s /web revoke in %s, asked through a bot that does not list the administrator", (platform, place) => {
  const setup = (guests: boolean) => {
    const h = fleet(platform, { guests }), channelId = place === "a ClassicBot room" ? classicRoom(h) : "T1", everyone = vi.spyOn(h.s, "revokeWebSessions");
    const session = (tier: "admin" | "guest", adapterId: string, userId: string) => h.s.webSessions.create({ tier, surface: "local", label: "x", tokenEpoch: tokenEpoch(TOKEN), owner: { adapterId, userId } }).sessionId as string;
    const ids = { admin: session("admin", "main", "9"), own: session("guest", "persona", "7"), other: session("guest", "persona", "8") };
    const alive = () => Object.entries(ids).filter(([, id]) => h.s.webSessions.authenticate(id, tokenEpoch(TOKEN), { touch: false })).map(([who]) => who);
    const ask = async (text: string) => {
      if (platform === "discord") return h.slash("7", channelId, { action: text.split(" ")[1]! });
      await h.s.topicCommands.handleGeneralCommand(h.typed("7", text), "general");
      return h.texts(h.persona.sendText);
    };
    return { h, everyone, alive, ask };
  };
  it("guest sign-in off: refused, and everyone stays signed in", async () => {
    const x = setup(false);
    const answers = await x.ask("/web revoke");
    expect(x.everyone).not.toHaveBeenCalled();
    expect(x.alive()).toEqual(["admin", "own", "other"]);
    expect(answers).toHaveLength(1);
    expect(answers).not.toContain(t("dashboard.revoked", 3));
  });
  it("guest sign-in on: only their own guest sessions end", async () => {
    const x = setup(true);
    expect(await x.ask("/web revoke")).toEqual([t("web.guest_revoked", 1)]);
    expect(x.everyone).not.toHaveBeenCalled();
    expect(x.alive()).toEqual(["admin", "other"]);
  });
  it.each([false, true])("listed on the asked bot itself (guest sign-in %s): everyone is signed out, as before", async guests => {
    const x = setup(guests);
    x.h.s.fleetConfig.channels[1].access = { mode: "locked", allowed_users: ["7"] };
    expect(await x.ask("/web revoke")).toEqual([t("dashboard.revoked", 3)]);
    expect(x.alive()).toEqual([]);
  });
});

it("Telegram /web revoke in a worker's topic, or with the bot's name, is no way around it", async () => {
  for (const text of ["/web revoke", "/web@persona_bot revoke", "/WEB  Revoke", "/dashboard revoke"]) {
    const h = fleet("telegram"), everyone = vi.spyOn(h.s, "revokeWebSessions");
    await h.s.topicCommands.handleGeneralCommand(h.typed("7", text), "general");
    await h.s.topicCommands.handleInstanceCommand(h.typed("7", text, "G2", "T1"), "worker");
    expect(everyone, text).not.toHaveBeenCalled();
  }
});

describe("through the fleet's real Telegram door", () => {
  const inbound = async (h: ReturnType<typeof fleet>, text: string, chatId: string, threadId?: string, adapterId = "persona") => {
    h.s.worlds.get("persona").botUsername = "persona_bot"; h.s.worlds.get("main").botUsername = "main_bot";
    await h.s.handleInboundMessage({ ...h.typed("7", text, chatId, threadId), adapterId });
  };
  /** ClassicBot's own start, watched and never run. */
  const classicStart = (h: ReturnType<typeof fleet>) => {
    vi.spyOn(h.s, "validateClassicStart").mockReturnValue(null);
    return vi.spyOn(h.s, "beginClassicBackendSelection").mockResolvedValue(undefined);
  };
  it("/web in the asked bot's General", async () => {
    const h = fleet("telegram");
    await inbound(h, "/web", "G2", "T0");
    expect(h.redeem(h.texts(h.main.sendDirect))).toMatchObject({ kind: "ok", tier: "admin", recipient: { adapterId: "main", userId: "7" } });
  });
  it("/web@bot in a ClassicBot group signs in; revoke there ends nobody else's session", async () => {
    const h = fleet("telegram"), everyone = vi.spyOn(h.s, "revokeWebSessions");
    await inbound(h, "/web@persona_bot", "-100");
    expect(h.redeem(h.texts(h.main.sendDirect))).toMatchObject({ kind: "ok", recipient: { adapterId: "main", userId: "7" } });
    expect(h.texts(h.persona.sendText)).toEqual([t("dashboard.private_sent_dm")]);
    for (const guests of [false, true]) {
      h.s.fleetConfig.web.guests.enabled = guests;
      await inbound(h, "/web@persona_bot revoke", "-100");
    }
    expect(everyone).not.toHaveBeenCalled();
    expect(h.texts(h.persona.sendText).at(-1)).toBe(t("web.guest_revoked", 0));
  });
  it("/start web in the bot's DM; a bare /start is one only once, right after a failed /web", async () => {
    const h = fleet("telegram"), classic = classicStart(h);
    await inbound(h, "/start web", "7");
    expect(h.main.sendDirect).toHaveBeenCalled();
    h.main.sendDirect.mockClear();
    h.s.openTgWebStartWindow("persona", "7");
    await inbound(h, "/start", "7");
    expect(h.redeem(h.texts(h.main.sendDirect))).toMatchObject({ kind: "ok", recipient: { adapterId: "main", userId: "7" } });
    expect(classic).not.toHaveBeenCalled();
    h.main.sendDirect.mockClear();
    await inbound(h, "/start", "7");
    expect(h.main.sendDirect).not.toHaveBeenCalled();
    expect(classic).toHaveBeenCalledTimes(1);
  });
});

describe("which bot sends the code", () => {
  const spare = (h: ReturnType<typeof fleet>, first: boolean) => {
    const config = { id: "spare", type: "telegram", group_id: "G3", access: { mode: "locked", allowed_users: ["7"] } };
    if (first) h.s.fleetConfig.channels.unshift(config); else h.s.fleetConfig.channels.push(config);
    const adapter = { ...h.main, id: "spare", sendDirect: vi.fn(async (user: string, _text: string) => ({ chatId: user, messageId: "s" })) };
    h.s.adapters.set("spare", adapter);
    h.s.worlds.set("spare", { id: "spare", adapter, groupId: "G3", channelConfig: config, accessManager: { isAllowed: () => true }, stop: async () => {} });
    return adapter;
  };
  const ask = (h: ReturnType<typeof fleet>) => h.s.topicCommands.handleGeneralCommand(h.typed("7", "/web"), "general");
  it.each([true, false])("two list the person: exactly one of them does, and the one that runs (spare first: %s)", async first => {
    const h = fleet("telegram"), other = spare(h, first);
    await ask(h);
    const senders = [h.main, other].filter(b => b.sendDirect.mock.calls.length > 0);
    expect(senders).toHaveLength(1);
    const id = senders[0]!.id, left = id === "main" ? other : h.main;
    expect(h.redeem(h.texts(senders[0]!.sendDirect))).toMatchObject({ recipient: { adapterId: id, userId: "7" } });
    h.s.adapters.delete(id);
    await ask(h);
    expect(h.redeem(h.texts(left.sendDirect))).toMatchObject({ kind: "ok", recipient: { adapterId: left.id, userId: "7" } });
  });
  it("the only bot that lists the person is not running: the group learns the message failed, nothing more", async () => {
    const h = fleet("telegram");
    h.s.adapters.delete("main");
    await ask(h);
    expect(h.texts(h.persona.sendText)).toEqual([t("dashboard.private_failed")]);
  });
});

describe("Discord /web typed as a message", () => {
  const ask = async (h: ReturnType<typeof fleet>, list: "main" | "persona") => {
    if (list === "persona") h.s.fleetConfig.channels[1].access = { mode: "locked", allowed_users: ["7"] };
    await h.s.topicCommands.handleGeneralCommand({ ...h.typed("7", "/web"), source: "discord" }, "general");
  };
  it.each(["main", "persona"] as const)("listed on %s: the address and the code go by DM, one short line in the channel", async list => {
    const h = fleet("discord");
    await ask(h, list);
    expect(h.redeem(h.texts(h[list].sendDirect))).toMatchObject({ kind: "ok", tier: "admin", recipient: { adapterId: list, userId: "7" } });
    expect(h.texts(h.persona.sendText)).toEqual([t("dashboard.private_sent_dm")]);
  });
  it.each(["DMs closed", "that bot not running", "no web token yet"])("%s: still no address and no code in the channel", async why => {
    const h = fleet("discord", { dm: why !== "DMs closed" });
    if (why === "that bot not running") h.s.adapters.delete("main");
    if (why === "no web token yet") rmSync(join(h.s.dataDir, "web.token"));
    await ask(h, "main");
    expect(h.texts(h.persona.sendText)).toEqual([t(why === "no web token yet" ? "dashboard.starting" : "dashboard.private_failed")]);
  });
});

it("the real /steer path marks an administrator through any bot of the app, and no one else", () => {
  const h = fleet("discord"), sent: any[] = [];
  h.s.instanceIpcClients.set("worker", { connected: true, send: (p: unknown) => { sent.push(p); return true; } });
  vi.spyOn(h.s, "humanReceiptPayload").mockImplementation((_n: unknown, p: unknown) => p);
  const steer = (userId: string, adapterId: string) => {
    h.s.sendHumanControl("worker", { type: "steer", content: "hi", meta: { user_id: userId, actor_admin: "1" } }, nativeHumanOrigin("discord", adapterId, userId, "u", false, "1"), "hi");
    return sent.at(-1)?.meta.actor_admin;
  };
  expect([steer("7", "persona"), steer("7", "main"), steer("8", "persona")]).toEqual(["1", "1", undefined]);
  // A restricted ClassicBot room: a guest's steer waits like a message, an administrator's interjects.
  const c = h.s.topicCommands;
  vi.spyOn(c, "runsAcp").mockReturnValue(true);
  vi.spyOn(h.s, "classicContactRestricted").mockReturnValue(true);
  const control = vi.spyOn(h.s, "sendHumanControl").mockReturnValue(true);
  for (const userId of ["7", "8"]) c.sendSteer("worker", "hi", { chatId: "T1", messageId: "m", username: "u", userId, adapterId: "persona", source: "discord", humanOrigin: nativeHumanOrigin("discord", "persona", userId, "u", false, "1") });
  expect(control.mock.calls.map(x => (x[1] as { type: string }).type)).toEqual(["steer", "fleet_inbound"]);
});

it("an administrator's steer counts through any bot of the app, as their chat receipt does", () => {
  const h = fleet("discord"), from = (adapterId: string, userId: string, platform: "discord" | "telegram" = "discord") =>
    h.s.humanOriginIsAdmin(nativeHumanOrigin(platform, adapterId, userId, "u", false, "1"));
  expect([from("main", "7"), from("persona", "7"), from("persona", "8"), from("persona", "7", "telegram"), h.s.humanOriginIsAdmin(undefined)]).toEqual([true, true, false, false, false]);
});
