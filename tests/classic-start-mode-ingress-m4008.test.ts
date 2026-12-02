/**
 * M-4008 (Prism's pre-2.4.0 scan, M-4004): ClassicBot `/start` in a NEW channel of an allowed secondary Discord guild
 * showed the Restricted / Free menu, but neither button created the room. The menu's ids carried a 12-hex nonce; the
 * Discord adapter lets a button from outside the primary guild (or a channel it does not know yet) through only when it
 * is a nonce prompt button, `<prefix>:<32 hex>:<action>` — so the click was dropped at ingress. The M-3682 tests called
 * the fleet's handler directly and never met that gate.
 *
 * This goes through the REAL DiscordAdapter: its interactionCreate handler emits the click, and the fleet's production
 * callback dispatch receives it. The pending menu's identity and place checks stay: another user, another channel and a
 * stale menu create nothing.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import yaml from "js-yaml";
import { DiscordAdapter } from "../src/channel/adapters/discord.js";
import { AccessManager } from "../src/channel/access-manager.js";
import { FleetManager } from "../src/fleet-manager.js";
import { ClassicChannelManager } from "../src/classic-channel-manager.js";
import { setLocale } from "../src/locale.js";

const PRIMARY = "100000000000000001";
const SECONDARY = "200000000000000002";
const NEW_ROOM = "300000000000000003";
const USER = "42";
const dirs: string[] = [];
const fleets: any[] = [];
const adapters: DiscordAdapter[] = [];

afterEach(async () => {
  for (const fm of fleets.splice(0)) for (const pending of fm.pendingClassicStarts.values()) clearTimeout(pending.timer);
  await Promise.all(adapters.splice(0).map(a => a.stop()));
  vi.useRealTimers();
  vi.restoreAllMocks();
  setLocale("en");
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function rig() {
  setLocale("en");
  const dir = mkdtempSync(join(tmpdir(), "agend-m4008-"));
  dirs.push(dir);
  writeFileSync(join(dir, "classicBot.yaml"), yaml.dump({ defaults: { admin_users: [USER] }, channels: {} }));
  const adapter = new DiscordAdapter({
    id: "discord",
    botToken: "test-token",
    accessManager: new AccessManager({ mode: "open", allowed_users: [], max_pending_codes: 0, code_expiry_minutes: 10 }, join(dir, "access.json")),
    inboxDir: dir,
    guildId: PRIMARY,
    registerCommands: false,
  });
  adapters.push(adapter);
  const fm = new FleetManager(dir) as any;
  fleets.push(fm);
  fm.logger = { info() {}, warn() {}, error() {}, debug() {} };
  const channel = { id: "discord", type: "discord", group_id: PRIMARY,
    access: { mode: "locked", allowed_users: [USER], max_pending_codes: 0, code_expiry_minutes: 0 } };
  fm.fleetConfig = { channels: [channel], defaults: { backend: "codex" }, instances: {} };
  fm.worlds.set("discord", { id: "discord", adapter, channelConfig: channel });
  fm.adapter = adapter;
  const classic = new ClassicChannelManager(dir, fm.logger);
  classic.setPrimaryAdapterId("discord");
  classic.configureAdapters([channel as any]);
  fm.classicChannels = classic;
  const start = vi.spyOn(fm, "startClassicInstance").mockResolvedValue(undefined);
  vi.spyOn(fm, "reregisterClassicChannels").mockImplementation(() => {});
  vi.spyOn(fm, "getMissingBackendWarning").mockReturnValue(undefined);
  // The production dispatch: the adapter's every callback_query reaches the fleet's callback router.
  const handled: Promise<unknown>[] = [];
  adapter.on("callback_query", data => { handled.push(fm.receiveAdapterCallback(data, "discord", adapter, () => true)); });
  const dropped = vi.spyOn(console, "info").mockImplementation(() => {});
  const shown: { text: string; choices: { id: string; label: string }[] }[] = [];
  const respondButtons = vi.fn(async (text: string, choices: { id: string; label: string }[]) => { shown.push({ text, choices }); return "menu-msg"; });
  const respond = vi.fn().mockResolvedValue(undefined);
  /** `/start` in a brand-new channel of the secondary guild (not one of the adapter's open channels). */
  const slash = () => fm.handleClassicStartSlash({ command: "start", channelId: NEW_ROOM, channelName: "new-room", guildId: SECONDARY,
    userId: USER, options: { backend: "codex" }, respond, respondButtons }, "discord");
  /** A real button interaction, through the adapter's own interactionCreate handler. */
  const click = async (customId: string, where: { channelId?: string; userId?: string } = {}) => {
    const deferUpdate = vi.fn().mockResolvedValue(undefined);
    (adapter as any).client.emit("interactionCreate", {
      isButton: () => true, isStringSelectMenu: () => false, isChatInputCommand: () => false,
      customId, guildId: SECONDARY, channelId: where.channelId ?? NEW_ROOM,
      message: { id: "menu-msg", flags: null }, user: { id: where.userId ?? USER, username: "owner", bot: false },
      deferUpdate, followUp: vi.fn().mockResolvedValue({ id: "f" }), editReply: vi.fn().mockResolvedValue(undefined),
    });
    await vi.waitFor(() => expect(deferUpdate).toHaveBeenCalledOnce());
    await new Promise(r => setTimeout(r, 0));
    await Promise.all(handled.splice(0));
  };
  const button = (kind: "restricted" | "free") => shown.at(-1)!.choices.find(c => c.id.endsWith(`:${kind}`))!.id;
  return { fm, adapter, start, slash, click, button, shown, dropped };
}

describe("M-4008: /start's mode menu in a new channel of a secondary guild, through the real Discord adapter", () => {
  it("the menu's buttons are nonce prompt ids the adapter lets through (<prefix>:<32 hex>:<action>)", async () => {
    const r = rig();
    await r.slash();
    expect(r.shown).toHaveLength(1);
    for (const choice of r.shown[0]!.choices) expect(choice.id).toMatch(/^classic-mode:[0-9a-f]{32}:(free|restricted)$/);
  });

  it.each(["restricted", "free"] as const)("%s: the click reaches the fleet and the room is created", async kind => {
    const r = rig();
    await r.slash();
    await r.click(r.button(kind));
    expect(r.dropped).not.toHaveBeenCalledWith(expect.stringContaining("ignored a button outside the primary guild"));
    expect(r.start).toHaveBeenCalledOnce();
    expect(r.fm.pendingClassicStarts.size).toBe(0);
  });

  it("another user's click creates nothing, and the menu stays for its owner", async () => {
    const r = rig();
    await r.slash();
    await r.click(r.button("restricted"), { userId: "99" });
    expect(r.start).not.toHaveBeenCalled();
    expect(r.fm.pendingClassicStarts.size).toBe(1);
    await r.click(r.button("restricted"));
    expect(r.start).toHaveBeenCalledOnce();
  });

  it("the same button from another channel creates nothing", async () => {
    const r = rig();
    await r.slash();
    await r.click(r.button("restricted"), { channelId: "300000000000000099" });
    expect(r.start).not.toHaveBeenCalled();
    expect(r.fm.pendingClassicStarts.size).toBe(1);
  });

  it("a stale menu (already answered) creates nothing more", async () => {
    const r = rig();
    await r.slash();
    const id = r.button("restricted");
    await r.click(id);
    await r.click(id);
    expect(r.start).toHaveBeenCalledOnce();
  });

  it("any other button from that channel is still dropped at ingress", async () => {
    const r = rig();
    await r.slash();
    await r.click("cancel:some-instance");
    expect(r.dropped).toHaveBeenCalledWith(expect.stringContaining("ignored a button outside the primary guild"));
    expect(r.start).not.toHaveBeenCalled();
  });
});
