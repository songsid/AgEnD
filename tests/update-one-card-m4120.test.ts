/**
 * M-4120: one /update leaves one update card in General. General already shows the current card (posted when the offer
 * came); a fleet admin types /update there, on Telegram (text) or Discord (slash). Before: a second card was posted and
 * the first edited to "posted again where /update was typed" — two cards. Now the card already there is kept and the
 * answer points at it; /update now posts only its progress (M-4041).
 *
 * Each case records every message it posts or edits; with M4120_LOG=<file> they are written there ("M4120 <case> <json>"),
 * so the same file run on an older checkout lists what that version does.
 */
import { EventEmitter } from "node:events";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("node:child_process", async importOriginal => {
  const real = await importOriginal<typeof import("node:child_process")>();
  return { ...real, spawn: (() => Object.assign(new EventEmitter(), { unref: () => {}, pid: 0 })) as never };
});
const { FleetManager } = await import("../src/fleet-manager.js");
const { TopicCommands } = await import("../src/topic-commands.js");
const { setLocale } = await import("../src/locale.js");

const dirs: string[] = [];
afterEach(() => { vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 }); });
const GUILD = "900000000000000001", CHANNEL = "800000000000000002";

/** A fleet whose General is on `platform`, with its update card already posted there (message "card1"). */
async function generalWithCard(platform: "telegram" | "discord") {
  setLocale("en");
  const dir = mkdtempSync(join(tmpdir(), "agend-m4120-")); dirs.push(dir);
  const fm = new FleetManager(dir) as any;
  const quiet = () => {};
  fm.logger = { info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet, fatal: quiet, child: () => fm.logger };
  const adapterId = platform === "telegram" ? "tg" : "discord-main";
  const chatId = platform === "telegram" ? "-100" : GUILD, threadId = platform === "telegram" ? "7" : CHANNEL;
  fm.fleetConfig = { instances: { general: { working_directory: "/tmp", topic_id: threadId, general_topic: true } }, defaults: {},
    channels: [{ id: adapterId, type: platform, ...(platform === "discord" ? { group_id: GUILD } : {}) }] };
  vi.spyOn(fm, "runningAgendVersion").mockReturnValue("2.3.5-beta.2");
  fm.hubRecommendationRead = () => null;
  const log: Array<Record<string, unknown>> = [];
  let n = 0;
  const adapter = {
    id: adapterId, type: platform,
    notifyAlert: vi.fn(async (chat: string, alert: any, opts?: { threadId?: string }) => {
      const messageId = `card${++n}`;
      log.push({ op: "post-card", chat, thread: opts?.threadId, messageId, text: alert.message.split("\n")[0], buttons: (alert.choices ?? []).map((c: any) => c.label) });
      return { chatId: chat, threadId: opts?.threadId ?? threadId, messageId };
    }),
    sendText: vi.fn(async (chat: string, text: string, opts?: { threadId?: string; replyTo?: string }) => {
      log.push({ op: "send-text", chat, thread: opts?.threadId, replyTo: opts?.replyTo, text }); return { chatId: chat, threadId: opts?.threadId, messageId: `t${++n}` };
    }),
    editMessage: vi.fn(async (chat: string, messageId: string, text: string) => { log.push({ op: "edit", chat, messageId, text }); }),
    editMessageRemoveButtons: vi.fn(async (chat: string, messageId: string, text: string) => { log.push({ op: "edit-drop-buttons", chat, messageId, text }); }),
  };
  vi.spyOn(fm, "webOnlyPromptPlace").mockReturnValue(false);
  vi.spyOn(fm, "findGeneralInstance").mockReturnValue("general");
  vi.spyOn(fm, "getInstanceAdapterId").mockReturnValue(adapterId);
  vi.spyOn(fm, "getAdapterForInstance").mockReturnValue(adapter);
  vi.spyOn(fm, "getGroupIdForInstance").mockReturnValue(chatId);
  vi.spyOn(fm, "fleetAdminGate").mockReturnValue("ok");
  vi.spyOn(fm, "hasFleetAdmins").mockReturnValue(true);
  vi.spyOn(fm, "isFleetAdmin").mockReturnValue(true);
  vi.spyOn(fm, "retireNonceButtons").mockImplementation(async (...a: unknown[]) => { log.push({ op: "retire-card", messageId: a[1], text: a[2] }); });
  vi.spyOn(fm, "hubUpdateIdle").mockReturnValue(false);
  vi.spyOn(fm, "refreshUpdateOffer").mockResolvedValue(undefined);
  vi.spyOn(fm, "launchInstalledUpdate").mockResolvedValue(null);
  fm.updatePreflight = { class: "self", checkedAt: 1, pressHere: true, checks: [{ id: "P3", ok: true }] };
  fm.adapters.set(adapterId, adapter);
  fm.recordUpdateCheck("2.3.5-beta.2", { target: "2.3.5-beta.3", fromChannel: true });
  await vi.waitFor(() => expect(log.filter(e => e.op === "post-card")).toHaveLength(1));
  // The post's own sync is done (it records the card after the post returns).
  await vi.waitFor(() => { expect(fm.readUpdateChatCard()?.messageId).toBe("card1"); expect(fm.updateChatCardBusy).toBe(false); });
  log.length = 0;   // what follows is the /update's own
  const stop = () => { try { fm.updateCard?.close(); } catch { /* closed */ } fm.stormWindow.shutdown(); fm.spawnGate.shutdown(); (fm.healthServer as Server | undefined)?.close(); };
  return { fm, adapter, adapterId, chatId, threadId, log, stop };
}
/** With M4120_LOG=<file>, each case's messages are appended there (the repro listing for a given checkout). */
const report = (name: string, log: unknown[]) => { if (process.env.M4120_LOG) appendFileSync(process.env.M4120_LOG, `M4120 ${name} ${JSON.stringify(log)}\n`); };

describe("M-4120: /update in General leaves exactly one update card", () => {
  it("Telegram, text /update in General: no second card; a reply to the card points at it", async () => {
    const g = await generalWithCard("telegram");
    try {
      const commands = new TopicCommands(g.fm);
      await commands.handleGeneralCommand({ text: "/update", chatId: g.chatId, threadId: g.threadId, messageId: "u1", userId: "1", adapterId: g.adapterId, username: "op", timestamp: new Date() } as any);
      await new Promise(r => setTimeout(r, 50));
      report("telegram:/update", g.log);
      expect(g.log.filter(e => e.op === "post-card")).toEqual([]);
      expect(g.log.filter(e => /retire|edit/.test(String(e.op)))).toEqual([]);
      expect(g.log).toEqual([{ op: "send-text", chat: "-100", thread: "7", replyTo: "card1", text: "The update card is above, and it is current: use its buttons." }]);
      expect(g.fm.readUpdateChatCard()).toMatchObject({ messageId: "card1", state: "offered" });
    } finally { g.stop(); }
  });

  it("Discord, slash /update in General's channel: no second card; the slash's reply links to the card", async () => {
    const g = await generalWithCard("discord");
    try {
      const respond = vi.fn(async (text: string) => { g.log.push({ op: "slash-reply", text }); return "r1"; });
      const respondButtons = vi.fn(async (text: string, choices: any[]) => { g.log.push({ op: "post-card", via: "slash-reply", text: text.split("\n")[0], buttons: choices.map(c => c.label) }); return "r1"; });
      await g.fm.handleUpdateSlash({ command: "update", guildId: GUILD, channelId: CHANNEL, channelName: "general", userId: "1", respond, respondButtons }, g.adapterId);
      report("discord:/update", g.log);
      expect(respondButtons).not.toHaveBeenCalled();
      expect(g.log.filter(e => /retire|edit|post-card/.test(String(e.op)))).toEqual([]);
      expect(g.log).toEqual([{ op: "slash-reply", text: `The update card is above, and it is current: use its buttons. https://discord.com/channels/${GUILD}/${CHANNEL}/card1` }]);
    } finally { g.stop(); }
  });

  it.each(["telegram", "discord"] as const)("%s, /update now in General: its progress only, never a second card", async platform => {
    const g = await generalWithCard(platform);
    try {
      if (platform === "telegram") {
        await new TopicCommands(g.fm).handleGeneralCommand({ text: "/update now", chatId: g.chatId, threadId: g.threadId, messageId: "u1", userId: "1", adapterId: g.adapterId, username: "op", timestamp: new Date() } as any);
      } else {
        const respond = vi.fn(async (text: string) => { g.log.push({ op: "slash-reply", text }); return "r1"; });
        await g.fm.handleUpdateSlash({ command: "update", guildId: GUILD, channelId: CHANNEL, channelName: "general", userId: "1", options: { now: true }, respond, respondButtons: vi.fn() }, g.adapterId);
      }
      await new Promise(r => setTimeout(r, 100));
      report(`${platform}:/update now`, g.log);
      expect(g.log.filter(e => e.op === "post-card")).toEqual([]);
      expect(g.fm.readUpdateChatCard()).toMatchObject({ messageId: "card1" });
    } finally { g.stop(); }
  });

  it("not kept: /update in another topic still moves the card there (General's says so) — one live card", async () => {
    const g = await generalWithCard("telegram");
    try {
      await new TopicCommands(g.fm).handleGeneralCommand({ text: "/update", chatId: g.chatId, threadId: "99", messageId: "u1", userId: "1", adapterId: g.adapterId, username: "op", timestamp: new Date() } as any);
      await vi.waitFor(() => expect(g.log.some(e => e.op === "post-card")).toBe(true));
      expect(g.log.filter(e => e.op === "post-card")).toEqual([expect.objectContaining({ thread: "99" })]);
      expect(g.log).toContainEqual(expect.objectContaining({ op: "retire-card", text: "The update card was posted again where /update was typed." }));
    } finally { g.stop(); }
  });

  it.each([["an older version", { version: "2.3.5-beta.1" }], ["another state", { state: "waiting-idle" }]])("not kept: General's card shows %s: the current card is posted", async (_what, stale) => {
    const g = await generalWithCard("telegram");
    try {
      g.fm.writeUpdateChatCard({ ...g.fm.readUpdateChatCard(), ...stale });
      await new TopicCommands(g.fm).handleGeneralCommand({ text: "/update", chatId: g.chatId, threadId: g.threadId, messageId: "u1", userId: "1", adapterId: g.adapterId, username: "op", timestamp: new Date() } as any);
      await vi.waitFor(() => expect(g.log.filter(e => e.op === "post-card")).toHaveLength(1));
      expect(g.fm.readUpdateChatCard()).toMatchObject({ messageId: "card2", version: "2.3.5-beta.3", state: "offered" });
    } finally { g.stop(); }
  });

  it("not kept: General's card has no live buttons (a restart): a card with live buttons is posted", async () => {
    const g = await generalWithCard("telegram");
    try {
      g.fm.pendingNonceButtons.clear();
      await new TopicCommands(g.fm).handleGeneralCommand({ text: "/update", chatId: g.chatId, threadId: g.threadId, messageId: "u1", userId: "1", adapterId: g.adapterId, username: "op", timestamp: new Date() } as any);
      await vi.waitFor(() => expect(g.log.filter(e => e.op === "post-card")).toHaveLength(1));
      expect(g.fm.readUpdateChatCard()).toMatchObject({ messageId: "card2" });
    } finally { g.stop(); }
  });
});
