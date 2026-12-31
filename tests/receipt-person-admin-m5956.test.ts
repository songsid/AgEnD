/**
 * M-5956: a chat receipt's administrator is the person (chat app + user id), whichever of the fleet's bots carried the
 * message. One rule when the receipt is written and each time it is read; commands keep the owning bot's list (#754).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { AccessManager } from "../src/channel/access-manager.js";
import { nativeHumanOrigin, webHumanOrigin } from "../src/human-delivery-receipts.js";
import type { HumanAuthority } from "../src/authority/web-authority.js";

const cleanups: (() => void)[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const done of cleanups.splice(0).reverse()) done(); });
const tmp = () => { const dir = mkdtempSync(join(tmpdir(), "agend-m5956-")); cleanups.push(() => rmSync(dir, { recursive: true, force: true })); return dir; };

type Platform = "discord" | "telegram";
const channel = (id: string | undefined, type: Platform, users?: unknown[], mode = "locked") =>
  ({ ...(id ? { id } : {}), type, mode: "topic", ...(users ? { access: { mode, allowed_users: users } } : {}) });

function rig(channels: unknown[], single = false) {
  const dir = tmp();
  const outbox = new DeliveryOutbox(join(dir, "outbox.db"), "m"); cleanups.push(() => outbox.close());
  const fm: any = Object.assign(Object.create(FleetManager.prototype), { dataDir: dir, managerBootId: "m", deliveryOutbox: outbox, worlds: new Map(),
    eventLog: { insert: vi.fn() }, logger: { info: vi.fn(), warn: vi.fn() },
    fleetConfig: { instances: {}, ...(single ? { channel: channels[0] } : { channels }) },
    lifecycle: { isPaused: () => false, daemons: new Map() }, ensureDeliveryOutbox: () => {} });
  const receive = (adapterId: string, userId: string, platform: Platform = "discord") =>
    fm.humanReceiptPayload("worker", { type: "fleet_inbound", content: "ship it", meta: {} },
      nativeHumanOrigin(platform, adapterId, userId, "example", false, "1")!, "ship it").meta.verification_id as string;
  const read = (id: string) => fm.queryDurableDeliveryStatus("worker", { messageId: id }).items[0].authority;
  const stored = (id: string) => JSON.parse(outbox.getHumanReceipt(id.replace(/^hmsg-/, ""))!.authority_json!);
  return { fm, outbox, receive, read, stored };
}

describe("the person decides a chat receipt's tier, not the bot that carried it", () => {
  it.each(["discord", "telegram"] as const)("%s: an administrator listed on one bot is one through a sibling with no list, an empty list or another list", platform => {
    const h = rig([channel("main", platform, ["7"]), channel("no-list", platform), channel("empty", platform, []), channel("other", platform, ["9"])]);
    for (const bot of ["main", "no-list", "empty", "other"]) {
      const id = h.receive(bot, "7", platform);
      expect(h.stored(id), bot).toMatchObject({ kind: "platform", tier: "admin", actor: { adapter_id: bot, user_id: "7" } });
      expect(h.read(id), bot).toEqual(h.stored(id));                 // the evidence still names the bot that carried it
      expect(h.read(h.receive(bot, "8", platform)).tier, bot).toBe("guest");
    }
  });
  it("the same number on the other chat app is another person", () => {
    const h = rig([channel("dc", "discord", ["7"]), channel("tg", "telegram", ["9"])]);
    expect(h.read(h.receive("tg", "7", "telegram")).tier).toBe("guest");
    expect(h.read(h.receive("dc", "9")).tier).toBe("guest");
    expect(h.read(h.receive("dc", "7")).tier).toBe("admin");
  });
  it("every list empty: nobody is an administrator", () => {
    const h = rig([channel("main", "discord", []), channel("persona", "discord", [])]);
    expect(h.read(h.receive("persona", "7")).tier).toBe("guest");
  });
  it("only access.allowed_users in fleet.yaml counts: open mode, a paired user and a ClassicBot admin do not", () => {
    const h = rig([channel("main", "discord", ["9"], "open"), channel("persona", "discord", [], "open")]);
    h.fm.classicChannels = { isAdmin: () => true };
    h.fm.worlds.set("main", { channelConfig: channel("main", "discord", ["7"]), accessManager: { isAllowed: () => true } });
    expect(h.read(h.receive("persona", "7")).tier).toBe("guest");
    expect(h.read(h.receive("main", "7")).tier).toBe("guest");
  });
  it("a connection that is not in fleet.yaml, or a running one that was removed from it, carries no administrator", () => {
    const h = rig([channel("main", "discord", ["7"])]);
    h.fm.worlds.set("gone", { channelConfig: channel("gone", "discord", ["7"]) });
    for (const bot of ["gone", "unknown"]) expect(h.read(h.receive(bot, "7")).tier, bot).toBe("guest");
  });
  it("the single channel form, a connection without an id, and ids written as numbers", () => {
    expect((h => h.read(h.receive("discord", "7")).tier)(rig([channel(undefined, "discord", [7])], true))).toBe("admin");
    const h = rig([channel(undefined, "discord", [7]), channel("persona", "discord")]);
    expect(h.read(h.receive("discord", "7")).tier).toBe("admin");
    expect(h.read(h.receive("persona", "7")).tier).toBe("admin");
  });
  it("no other platform gets the rule, even with a matching connection and list", () => {
    const h = rig([channel("main", "slack" as Platform, ["7"])]);
    expect(h.fm.platformReceiptTier({ platform: "slack", adapter_id: "main", user_id: "7" })).toBe("guest");
  });
  it("commands are unchanged: the owning bot's own list", () => {
    const h = rig([channel("main", "discord", ["7"]), channel("persona", "discord", ["9"])]);
    expect(h.fm.adminGate("7", "persona")).toBe("denied");
    expect(h.fm.adminGate("7", "main")).toBe("ok");
  });
});

describe("read again, the receipt follows fleet.yaml as it is now", () => {
  it("stays while any bot of the app lists the person, and ends when none does — no restart", () => {
    const h = rig([channel("main", "discord", ["7"]), channel("persona", "discord", ["7"])]);
    const id = h.receive("persona", "7"), [main, persona] = h.fm.fleetConfig.channels;
    persona.access.allowed_users = [];
    expect(h.read(id).tier).toBe("admin");
    main.access.allowed_users = ["9"];
    expect(h.read(id)).toMatchObject({ kind: "none", actor: null, downgraded: "revoked" });
  });
  it("a receipt stored as guest never becomes an administrator's; one without a tier never gains one", () => {
    const h = rig([channel("main", "discord", ["9"]), channel("persona", "discord")]);
    const id = h.receive("persona", "7");
    h.fm.fleetConfig.channels[0].access.allowed_users = ["7"];
    expect(h.read(id).tier).toBe("guest");
    const old: HumanAuthority = { kind: "platform", actor: { adapter_id: "main", user_id: "7" }, authority_epoch: 0 };
    expect(h.fm.receiptAuthorityNow(old, undefined, "worker", "discord")).toEqual(old);
  });
  it("a connection removed, or its id reused for the other chat app, ends it", () => {
    const h = rig([channel("main", "discord", ["7"]), channel("persona", "discord")]);
    const id = h.receive("persona", "7");
    h.fm.fleetConfig.channels = [channel("main", "discord", ["7"]), channel("persona", "telegram", ["7"])];
    expect(h.read(id).downgraded).toBe("revoked");
    h.fm.fleetConfig.channels = [channel("main", "discord", ["7"])];
    expect(h.read(id).downgraded).toBe("revoked");
  });
  it("without the stored origin's platform an administrator's receipt reads as none", () => {
    const h = rig([channel("main", "discord", ["7"])]);
    expect(h.fm.receiptAuthorityNow(h.stored(h.receive("main", "7"))).downgraded).toBe("revoked");
  });
});

describe("web receipts are judged by their own connection, as before", () => {
  const web = (kind: "web-verified" | "web-guest", adapterId: string): HumanAuthority => ({ kind, actor: { adapter_id: adapterId, user_id: "7" }, authority_epoch: 1,
    ...(kind === "web-verified" ? { tier: "admin" as const } : {}),
    session: { handle: "a1b2c3d4e5f60718", peer: "loopback", signed_in_at: "2026-10-18T09:00:00.000Z", authorized_at: "2026-10-18T09:05:00.000Z" } });
  it("web-verified asks only the sign-in connection's list; a web guest stays a guest", () => {
    const h = rig([channel("main", "discord", ["7"]), channel("persona", "discord")]);
    h.fm.webAuthorityState();
    const read = (a: HumanAuthority) => h.fm.receiptAuthorityNow({ ...a, authority_epoch: h.fm.webAuthorityState().epoch }, undefined, "worker", "web");
    expect(read(web("web-verified", "main")).kind).toBe("web-verified");
    expect(read(web("web-verified", "persona")).downgraded).toBe("revoked");
    expect(read(web("web-guest", "main")).tier).not.toBe("admin");
    expect(h.read(h.fm.humanReceiptPayload("worker", { type: "fleet_inbound", content: "x", meta: {} }, webHumanOrigin(), "x").meta.verification_id).kind).toBe("none");
  });
});

it("the request-context writer stores the same tier", () => {
  const dir = tmp(), outbox = new DeliveryOutbox(join(dir, "outbox.db"), "boot", { requestContextDispatchVersion: 1 }); cleanups.push(() => outbox.close());
  outbox.activateRequestContextBarrier();
  const fm: any = Object.assign(Object.create(FleetManager.prototype), { deliveryOutbox: outbox, managerBootId: "boot", ensureDeliveryOutbox: () => {},
    requestContextPolicy: { installedMode: () => "active" }, adapters: new Map([["persona", { id: "persona", type: "discord" }]]), worlds: new Map(),
    fleetConfig: { instances: {}, channels: [channel("main", "discord", ["7"]), channel("persona", "discord")] },
    contactRoom: () => null, contactGeneration: () => "agent-incarnation" });
  fm.requestContextHumanAdmission = fm.makeRequestContextHumanAdmission();
  const tier = (userId: string) => {
    const origin = nativeHumanOrigin("discord", "persona", userId, "example", false, "m" + userId, undefined, { kind: "guild", id: "guild", roomId: "topic" })!;
    const payload = fm.humanReceiptPayload("worker", { type: "fleet_inbound", content: "x", meta: { chat_id: "guild", thread_id: "topic" } }, origin, "x");
    return JSON.parse(outbox.getHumanReceipt(payload.meta.human_receipt_id)!.authority_json!).tier;
  };
  expect(tier("7")).toBe("admin");
  expect(tier("8")).toBe("guest");
});

it("a room's contact rules read the same tier, with the speaker's chat app", () => {
  const h = rig([channel("main", "discord", ["7"]), channel("persona", "discord")]);
  Object.assign(h.fm, { policyRoom: () => null, contactGeneration: () => "gen", contactService: () => ({ canManage: () => false }) });
  h.fm.classicContactRestricted = () => true; h.fm.hubContactRestricted = () => false;
  Object.defineProperty(h.fm.deliveryOutbox, "roomContacts", { value: { consumed: () => false }, configurable: true });
  const { authority } = h.fm.roomContactContext("worker"), proof = h.stored(h.receive("persona", "7"));
  const speaker = (platform: Platform) => ({ platform, adapterId: "persona", userId: "7", label: "example" });
  expect(authority.fleetAdmin("worker", speaker("discord"), proof)).toBe(true);
  expect(authority.fleetAdmin("worker", speaker("telegram"), proof)).toBe(false);
  expect(authority.fleetAdmin("worker", speaker("discord"), h.stored(h.receive("persona", "8")))).toBe(false);
});

describe("the real inbound path with two bots in one server", () => {
  function inbound(mainUsers: string[], personaUsers: string[] | undefined) {
    const dir = tmp(), fm: any = new FleetManager(dir);
    const outbox = new DeliveryOutbox(join(dir, "outbox.db"), "m"); cleanups.push(() => outbox.close());
    const limits = { max_pending_codes: 5, code_expiry_minutes: 10 };
    const mk = (id: string, users?: string[]) => {
      const access = { mode: "locked" as const, allowed_users: users ?? [], ...limits };
      const config = { id, type: "discord", mode: "topic", group_id: "guild", ...(users ? { access } : {}) };
      const adapter = { id, type: "discord", react: vi.fn(async () => {}), editMessage: vi.fn(async () => {}), sendText: vi.fn(async () => ({ messageId: "m", chatId: "guild" })) };
      fm.worlds.set(id, { id, adapter, channelConfig: config, groupId: "guild", accessManager: new AccessManager(access, join(dir, id + ".json")) });
      return config;
    };
    const channels = [mk("main", mainUsers), mk("persona", personaUsers)];
    fm.adapter = fm.worlds.get("main").adapter;
    fm.fleetConfig = { defaults: {}, channels, instances: { worker: { working_directory: dir, topic_id: "topic-1", channel_id: "main" } } };
    fm.routing.rebuild(fm.fleetConfig);
    fm.deliveryOutbox = outbox; fm.managerBootId = "m"; fm.ensureDeliveryOutbox = () => {};
    vi.spyOn(fm.topicCommands, "handleInstanceCommand").mockResolvedValue(false);
    vi.spyOn(fm.topicCommands, "handleGeneralCommand").mockResolvedValue(false);
    vi.spyOn(fm, "sendCancelButton").mockResolvedValue(undefined);
    const deliver = vi.spyOn(fm, "deliverToInstance").mockResolvedValue(true);
    const feed = async (order: string[], userId: string) => {
      for (const adapterId of order) await fm.handleInboundMessage({ source: "discord", adapterId, chatId: "guild", threadId: "topic-1", messageId: "one-" + userId,
        userId, username: "someone", isBotMessage: false, text: "go ahead", timestamp: new Date(),
        humanOrigin: nativeHumanOrigin("discord", adapterId, userId, "someone", false, "one-" + userId) });
      return deliver.mock.calls.map(call => fm.queryDurableDeliveryStatus("worker", { messageId: (call[1] as any).meta.verification_id }).items[0]);
    };
    return { feed };
  }
  it.each([[["main", "persona"]], [["persona", "main"]]])("%j: the owner's one message is an administrator's whichever copy arrives first", async order => {
    const items = await inbound(["7"], undefined).feed(order, "7");
    expect(items).toHaveLength(1);
    expect(items[0].origin.adapter_id).toBe(order[0]);
    expect(items[0].authority).toMatchObject({ kind: "platform", tier: "admin", actor: { adapter_id: order[0], user_id: "7" } });
  });
  it("admission is unchanged: a person only the sibling bot lists, whom the owning bot does not let in, gets no receipt", async () => {
    for (const order of [["main", "persona"], ["persona", "main"]]) expect(await inbound(["7"], ["8"]).feed(order, "8")).toEqual([]);
  });
});
