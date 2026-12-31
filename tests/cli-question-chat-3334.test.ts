import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Daemon } from "../src/daemon.js";
import { FleetManager } from "../src/fleet-manager.js";
import { setLocale } from "../src/locale.js";
import { codexPrecaution } from "../src/backend/codex-precaution.js";
import { selectionCard } from "../src/selection-card.js";
import { answerRemoteCard, type RemoteCardAction, type RemoteCardIo } from "../src/remote-card-answer.js";

const pane = readFileSync(join(import.meta.dirname, "fixtures/claude-2.1.318-bash-permission-prompt.pane.txt"), "utf8");
const permission = () => selectionCard(pane, "Claude Code")!;
const owned: Array<{ fm: FleetManager; dir: string }> = [];
beforeEach(() => setLocale("en"));
afterEach(() => {
  for (const { fm, dir } of owned.splice(0)) {
    fm.retireRemoteCard("worker", null);
    fm.stormWindow.shutdown(); fm.spawnGate.shutdown();
    rmSync(dir, { recursive: true, force: true });
  }
  vi.unstubAllEnvs(); vi.restoreAllMocks();
});

// The real card reader/answer walk runs against a scripted pane. No CLI, model or network is started.
function fleet(type: "telegram" | "discord" | "web", classic = false, rawPane = pane) {
  const dir = mkdtempSync(join(tmpdir(), "agend-question-3334-"));
  vi.stubEnv("AGEND_HOME", dir);
  const fm = new FleetManager(dir); owned.push({ fm, dir });
  const adapterId = `${type}-owner`, chatId = "owned-group", threadId = classic ? undefined : "worker-topic";
  const channel = { id: adapterId, type, mode: "topic", group_id: chatId, bot_token_env: "DUMMY_TOKEN",
    access: { mode: "open", allowed_users: ["owner-admin"] } };
  const adapter = { id: adapterId, type,
    notifyAlert: vi.fn().mockResolvedValue({ messageId: "card-message", chatId, threadId }),
    sendText: vi.fn().mockResolvedValue({ messageId: "outcome", chatId, threadId }),
    editMessageRemoveButtons: vi.fn().mockResolvedValue(undefined),
  } as any;
  fm.fleetConfig = { defaults: {}, ...(type === "web" ? {} : { channels: [channel] }),
    instances: { worker: { topic_id: "worker-topic", working_directory: dir } } } as any;
  if (type !== "web") {
    fm.adapter = adapter;
    fm.worlds.set(adapterId, { id: adapterId, adapter, groupId: chatId, channelConfig: channel,
      accessManager: { isAllowed: () => true } } as any);
  }
  if (classic) (fm as any).classicChannels = {
    getChannelIdByInstance: () => chatId, getAdapterIdByInstance: () => adapterId,
  };
  vi.spyOn(fm, "emitSseEvent").mockImplementation(() => {});
  let cursor = 1, closed = false, changed = false, time = 0, livePane = rawPane;
  const keys: string[] = [];
  const screen = () => closed ? "\n> \n" : (changed ? livePane.replaceAll("perm-probe.txt", "another-request.txt") : livePane)
    .replace(/^([ \t]*)(?:❯[ \t]*)?(\d)\. (.*)$/gm, (_row, _indent, n, title) => `${Number(n) === cursor ? " ❯ " : "   "}${n}. ${title}`);
  const io: RemoteCardIo = {
    locked: fn => fn(), read: async () => screen(), paste: async () => false,
    sleep: async ms => { time += ms; }, now: () => time,
    key: async key => { keys.push(key); if (key === "Down") cursor++; if (key === "Up") cursor--; if (key === "Enter") closed = true; return true; },
  };
  const answer = vi.fn((identity: string, action: RemoteCardAction) => answerRemoteCard(io, p => selectionCard(p, "Claude Code"), identity, action));
  const repost = vi.fn();
  fm.lifecycle.daemons.set("worker", { answerRemoteCard: answer, repostRemoteCard: repost } as any);
  const currentPrompt = () => fm.listWebPrompts()[0]!;
  const click = (action = "opt-1", userId = "owner-admin", overrides = {}) => ({
    callbackData: `card-answer:${currentPrompt().nonce}:${action}`, chatId, threadId, messageId: "card-message",
    userId, username: userId, ack: vi.fn(), ...overrides,
  });
  const dispatch = (data: ReturnType<typeof click>, id = adapterId, receiver = adapter) => (fm as any).dispatchAdapterCallback(data, id, receiver);
  const reply = (userId: string) => ({ source: type, adapterId, chatId, threadId, messageId: "reply-1", replyTo: "card-message", userId, text: "Yes" });
  return { fm, adapter, adapterId, channel, keys, answer, repost, currentPrompt, click, dispatch, reply,
    changeQuestion: () => { changed = true; }, replacePane: (next: string) => { livePane = next; },
    card: () => selectionCard(rawPane, "Claude Code")! };
}

describe("sub-topic CLI prompts", () => {
  const notice = "A sub-topic is waiting for an answer. Open Needs you on the dashboard.";
  function childFleet(type: "discord" | "telegram" = "discord") {
    const h = fleet(type);
    const fm = h.fm as any;
    const cfg = fm.fleetConfig;
    cfg.channels.unshift({ ...h.channel, id: "other" });
    cfg.instances = {
      parent: { topic_id: "parent-topic", channel_id: h.adapterId },
      worker: { parent: "parent", sub_topic: { title: "private", state: "open", started_at: "2026-01-01" } },
      other: { general_topic: true, topic_id: "other-general" },
      general: { general_topic: true, topic_id: "own-general", channel_id: h.adapterId },
    };
    const world = fm.worlds.get(h.adapterId);
    world.type = type;
    fm.adapters.set(h.adapterId, h.adapter);
    h.adapter.subTopicChannel = () => ({});
    const threadOf = vi.fn().mockReturnValue("bound-thread");
    fm.discordChildren = { threadOf };
    const viewer = (userId = "owner-admin", adapterId = h.adapterId) => ({
      actor: { userId, adapterId, platform: type, label: userId },
    });
    return { ...h, cfg, viewer, world, threadOf };
  }

  it("posts only a generic notice to the shared thread and checks the parent's admin on display and press", async () => {
    const h = childFleet();
    await h.fm.postRemoteCard("worker", permission());
    expect(h.threadOf).toHaveBeenCalledWith("worker", expect.objectContaining({ adapter: h.adapterId }));
    expect(h.adapter.sendText.mock.calls).toEqual([["owned-group", notice, { threadId: "bound-thread" }]]);
    expect(h.adapter.notifyAlert).not.toHaveBeenCalled();
    const prompt = h.currentPrompt();
    expect((h.fm as any).needsYouPrompts()).toMatchObject([{ instance: "worker", nonce: prompt.nonce }]);
    expect(h.fm.projectWebPrompts(h.viewer())).toMatchObject([{ text: expect.stringContaining("perm-probe.txt") }]);
    for (const viewer of [h.viewer("visitor"), h.viewer("owner-admin", "gone"), { actor: null }]) {
      expect(h.fm.projectWebPrompts(viewer)).toEqual([]);
      expect((await h.fm.clickWebPrompt("worker", prompt.nonce, "opt-1", undefined, true, undefined, "", () => viewer)).status).toBe(409);
    }
    await h.dispatch(h.click());
    h.channel.access.allowed_users = [];
    expect(h.fm.projectWebPrompts(h.viewer())).toEqual([]);
    expect(h.keys).toEqual([]);
    h.channel.access.allowed_users = ["owner-admin"];
    expect((await h.fm.clickWebPrompt("worker", prompt.nonce, "opt-1", undefined, true, undefined, "", h.viewer)).status).toBe(200);
    expect(h.keys).toEqual(["Enter"]);
  });

  it("takes an answer signed in through another bot of the same app, by the parent bot's own list, and never the other app's (M-5982)", async () => {
    const h = childFleet();
    h.cfg.channels[0].access = { ...h.channel.access, allowed_users: ["other-admin"] };
    h.cfg.channels.push({ ...h.channel, id: "tg", type: "telegram" });
    await h.fm.postRemoteCard("worker", permission());
    const { nonce } = h.currentPrompt();
    const telegram = { actor: { userId: "owner-admin", adapterId: "tg", platform: "telegram", label: "x" }, signInApp: "telegram" };
    const sibling = (userId = "owner-admin") => ({ ...h.viewer(userId, "other"), signInApp: "discord" as const });
    // The third: verified before AgEnD kept the chat app, so it counts for its own sign-in bot only.
    for (const viewer of [sibling("other-admin"), telegram, h.viewer("owner-admin", "other"), { ...telegram, actor: { ...telegram.actor, platform: "discord" } }]) {
      expect(h.fm.projectWebPrompts(viewer as any)).toEqual([]);
      expect((await h.fm.clickWebPrompt("worker", nonce, "opt-1", undefined, true, undefined, "", () => viewer as any)).status).toBe(409);
    }
    expect(h.keys).toEqual([]);
    expect(h.fm.projectWebPrompts(sibling())).toMatchObject([{ nonce }]);
    expect((await h.fm.clickWebPrompt("worker", nonce, "opt-1", undefined, true, undefined, "", () => sibling())).status).toBe(200);
    expect(h.keys).toEqual(["Enter"]);
  });

  it("keeps the same card answerable after fleet.yaml is reparsed", async () => {
    const h = childFleet();
    await h.fm.postRemoteCard("worker", permission());
    const { nonce } = h.currentPrompt();
    h.fm.fleetConfig = structuredClone(h.cfg);
    expect(h.fm.projectWebPrompts(h.viewer())).toMatchObject([{ nonce }]);
    expect((await h.fm.clickWebPrompt("worker", nonce, "opt-1", undefined, true, undefined, "", h.viewer)).status).toBe(200);
    expect(h.keys).toEqual(["Enter"]);
  });

  it.each(["nonce", "started_at", "parent"] as const)("rejects a different child after reload (%s)", async field => {
    const h = childFleet();
    await h.fm.postRemoteCard("worker", permission());
    const { nonce } = h.currentPrompt();
    const config = structuredClone(h.cfg);
    if (field === "nonce") config.instances.worker.agent_nonce = "new";
    if (field === "started_at") config.instances.worker.sub_topic.started_at = "2026-01-02";
    if (field === "parent") {
      config.instances.another = { ...config.instances.parent };
      config.instances.worker.parent = "another";
    }
    h.fm.fleetConfig = config;
    expect(h.fm.projectWebPrompts(h.viewer())).toEqual([]);
    expect((await h.fm.clickWebPrompt("worker", nonce, "opt-1", undefined, true, undefined, "", h.viewer)).status).toBe(409);
    expect(h.keys).toEqual([]);
  });

  it.each(["telegram", "unbound", "refused"] as const)("uses only the owner's General when the thread is unavailable (%s)", async why => {
    const h = childFleet(why === "telegram" ? "telegram" : "discord");
    if (why === "unbound") h.threadOf.mockReturnValue(undefined);
    if (why === "refused") h.adapter.sendText.mockRejectedValueOnce(new Error("gone"));
    await h.fm.postRemoteCard("worker", permission());
    expect(h.adapter.sendText.mock.calls).toEqual([
      ...(why === "refused" ? [["owned-group", notice, { threadId: "bound-thread" }]] : []),
      ["owned-group", notice, { threadId: "own-general" }],
    ]);
    expect(h.adapter.notifyAlert).not.toHaveBeenCalled();
    expect(h.fm.projectWebPrompts(h.viewer())).toHaveLength(1);
  });

  it("keeps the ordinary channel check, never guesses another General, and invalidates a moved owner", async () => {
    const h = childFleet();
    h.cfg.instances.worker.sub_topic.discord = false;
    delete h.cfg.instances.general;
    h.world.accessManager.isAllowed = (id: string) => id === "member";
    await h.fm.postRemoteCard("worker", { ...permission(), webOnly: undefined });
    expect(h.adapter.sendText).not.toHaveBeenCalled();
    expect(h.fm.projectWebPrompts(h.viewer("member"))).toHaveLength(1);
    expect(h.fm.projectWebPrompts(h.viewer("visitor"))).toEqual([]);
    h.cfg.instances.parent.channel_id = "other";
    expect(h.fm.projectWebPrompts(h.viewer("member"))).toEqual([]);
  });
});

describe.each(["telegram", "discord"] as const)("#3334 CLI permission on a %s fleet", type => {
  it("posts the exact question and choices in the worker's topic and Needs-you, without answering automatically", async () => {
    const h = fleet(type);
    await h.fm.postRemoteCard("worker", permission());
    expect(h.adapter.notifyAlert).toHaveBeenCalledOnce();
    const [chat, alert, opts] = h.adapter.notifyAlert.mock.calls[0];
    expect([chat, opts]).toEqual(["owned-group", { threadId: "worker-topic" }]);
    expect(alert.message).toContain("touch perm-probe.txt");
    expect(alert.message).toContain(permission().options.map(o => `${o.n}. ${o.title}`).join("\n"));
    expect(alert.choices.map((c: any) => c.label)).toEqual(["1. Yes", expect.stringMatching(/^2\. Yes, and always allow access/),
      expect.stringMatching(/^3\. Yes, and switch to auto mode/), "4. No"]);
    expect(alert.choices.map((c: any) => c.id)).toEqual([1, 2, 3, 4].map(n => `card-answer:${h.currentPrompt().nonce}:opt-${n}`));
    expect(h.currentPrompt().actions.map(a => a.id)).toEqual(["opt-1", "opt-2", "opt-3", "opt-4"]);
    expect(h.keys).toEqual([]); expect(h.answer).not.toHaveBeenCalled();
  });

  it("refuses a matching long command once and sends only the rewrite note", async () => {
    const h = fleet(type, false, pane.replace("\n touch perm-probe.txt", "\n echo " + "arg ".repeat(1300)));
    const card = h.card();
    const note = vi.spyOn(h.fm, "deliverToInstance").mockResolvedValue(true);
    h.fm.lifecycle.daemons.get("worker")!.currentRemoteCardIdentity = () => card.identity;
    await h.fm.postRemoteCard("worker", card);
    expect(h.keys).toEqual(["Down", "Down", "Down", "Enter"]);
    expect(h.adapter.notifyAlert).not.toHaveBeenCalled();
    expect(h.currentPrompt()).toBeUndefined();
    expect(note).toHaveBeenCalledExactlyOnceWith("worker", expect.objectContaining({
      content: "AgEnD refused this command: its permission prompt was too long for a person to review in full. Rewrite it more briefly or split it into smaller steps, then try again.",
    }), expect.objectContaining({ waitForIdle: true }));
  });

  it.each(["changed", "ambiguous", "short", "unmarked"])("does not guess a refusal for a %s request", async mode => {
    const h = fleet(type, false, mode === "short" ? pane : pane.replace("\n touch ", "\n echo " + "arg ".repeat(1300)));
    const card = h.card();
    const note = vi.spyOn(h.fm, "deliverToInstance").mockResolvedValue(true);
    h.fm.lifecycle.daemons.get("worker")!.currentRemoteCardIdentity = () => card.identity;
    if (mode === "changed") h.changeQuestion();
    if (mode === "ambiguous") card.options[1]!.title = "No, deny";
    if (mode === "unmarked") { delete card.approval; card.humanOnly = true; }
    await h.fm.postRemoteCard("worker", card);
    expect(h.keys).toEqual([]);
    expect(note).not.toHaveBeenCalled();
    expect(h.currentPrompt().actions).toHaveLength(4);
    if (mode === "short" || mode === "unmarked") {
      expect(h.adapter.notifyAlert.mock.calls[0][1].choices).toHaveLength(mode === "short" ? 4 : 1);
    } else expect(h.adapter.notifyAlert).not.toHaveBeenCalled();
  });

  it("checks later pages for overflow before offering approval on the first page", async () => {
    const h = fleet(type);
    const card = permission();
    // Two refusals mean no unique safe choice. Only the final page overflows.
    card.options = Array.from({ length: 22 }, (_, i) => ({
      n: i + 1, title: i < 20 ? "Allow once" : "No, cancel", recommended: false,
      description: i === 21 ? "details ".repeat(650) : null,
    }));
    h.fm.lifecycle.daemons.get("worker")!.currentRemoteCardIdentity = () => card.identity;
    await h.fm.postRemoteCard("worker", card);
    expect(h.adapter.notifyAlert).not.toHaveBeenCalled();
    expect(h.currentPrompt().actions).toHaveLength(22);
    expect(h.answer).not.toHaveBeenCalled();
  });

  it("recognises complete refusal labels from the agy fixtures without accepting a No prefix", async () => {
    const h = fleet(type);
    const titles = [
      ["agy-1.6.4-m5656/permission-command", "No, cancel"],
      ["agy-1.6.2-audit/allow-until-exit", "No, deny"],
      ["agy-1.5.32-audit/permission-allow-once", "No, deny access"],
    ].map(([file, title]) => {
      expect(readFileSync(join(import.meta.dirname, "fixtures", file + ".pane.txt"), "utf8")).toContain(title);
      return title!;
    });
    const card = permission();
    card.question = "long ".repeat(1000);
    card.options.forEach((o, i) => { o.title = titles[i] ?? "No, cancel and allow"; });
    await h.fm.postRemoteCard("worker", card);
    expect(h.adapter.notifyAlert.mock.calls[0][1].choices.map((c: { label: string }) => c.label))
      .toEqual(["1. No, cancel", "2. No, deny", "3. No, deny access"]);
  });

  it("keeps only No in a clipped command and blocks hidden actions without consuming the dashboard prompt", async () => {
    const marker = "important middle";
    const long = pane.replace("\n touch perm-probe.txt", "\n echo " + "word ".repeat(500) + marker + " end".repeat(650));
    const h = fleet(type, false, long);
    await h.fm.postRemoteCard("worker", h.card());
    const web = h.currentPrompt();
    expect(web.text).toContain(marker);
    expect(web.actions.map(a => a.id)).toEqual(["opt-1", "opt-2", "opt-3", "opt-4"]);
    expect(h.adapter.notifyAlert.mock.calls[0][1]).toMatchObject({
      clippedApproval: true, choices: [{ id: `card-answer:${web.nonce}:opt-4`, label: "4. No" }],
    });
    for (const id of ["opt-1", "opt-2", "opt-3"]) await h.dispatch(h.click(id));
    expect(await (h.fm as any).takeRemoteCardReply(h.reply("owner-admin"))).toBe(true);
    expect(await (h.fm as any).takeRemoteCardReply(h.reply("owner-admin"))).toBe(true);
    expect(h.adapter.sendText).toHaveBeenCalledExactlyOnceWith("owned-group",
      "This reply wasn’t sent. Review the full prompt on the dashboard.", { threadId: "worker-topic" });
    expect(h.answer).not.toHaveBeenCalled();
    expect((await h.fm.clickWebPrompt("worker", web.nonce, "opt-1")).status).toBe(200);
    expect(h.keys).toEqual(["Enter"]);
  });

  it.each([false, true])("carries tmux dangerous-command classification to chat (clipped=%s)", async clipped => {
    const h = fleet(type);
    const raw = clipped ? pane.replace("\n touch perm-probe.txt", "\n echo " + "arg ".repeat(1300)) : pane;
    const daemon = Object.create(Daemon.prototype);
    daemon.logger = { info: vi.fn() };
    // Exercise the runtime marker independently of the shell-header marker.
    const dialog = { interactionKind: "dangerous_command", remoteCard: (text: string) =>
      ({ ...selectionCard(text, "Claude Code")!, approval: undefined }) };
    const posted = vi.fn();
    daemon.on("remote_card", posted);
    daemon.trackRemoteCard(dialog, raw, 1);
    daemon.remoteCardShown.since -= 5000;
    daemon.trackRemoteCard(dialog, raw, 2);
    await h.fm.postRemoteCard("worker", posted.mock.calls[0][0].card);
    const alert = h.adapter.notifyAlert.mock.calls[0][1];
    expect(alert.choices.map((c: { label: string }) => c.label)).toEqual(clipped
      ? ["4. No"] : ["1. Yes", expect.stringMatching(/^2\. Yes/), expect.stringMatching(/^3\. Yes/), "4. No"]);
    expect(h.currentPrompt().actions).toHaveLength(4);
  });

  it("uses whole refusal titles, preserves their option numbers and keeps ordinary questions intact", async () => {
    const h = fleet(type);
    const options = ["Allow once", "No, approve later", "Deny", "Cancel the turn"].map((title, i) =>
      ({ n: i + 1, title, recommended: false, description: null }));
    const card = { ...permission(), question: "choose ".repeat(800), approval: undefined, options };
    await h.fm.postRemoteCard("worker", card);
    expect(h.adapter.notifyAlert.mock.calls[0][1].choices).toHaveLength(4);
    await h.fm.postRemoteCard("worker", { ...card, acpPermission: true, question: "Use this tool?" });
    expect(h.adapter.notifyAlert.mock.calls[1][1].choices).toHaveLength(4);
    await h.fm.postRemoteCard("worker", { ...card, acpPermission: true });
    expect(h.currentPrompt().actions).toHaveLength(4);
    expect(h.adapter.notifyAlert.mock.calls[2][1].choices.map((c: { label: string }) => c.label))
      .toEqual(["3. Deny", "4. Cancel the turn"]);
    await h.dispatch(h.click("opt-3"));
    expect(h.answer).toHaveBeenCalledWith(card.identity, { kind: "option", n: 3 });
  });

  it("only the owning adapter's current admin can answer, once, even when ordinary chat is open", async () => {
    const h = fleet(type);
    await h.fm.postRemoteCard("worker", permission());
    const denied = h.click("opt-1", "chat-member");
    await h.dispatch(denied);
    expect(denied.ack).toHaveBeenCalledWith(expect.stringContaining("admin"));
    expect(h.answer).not.toHaveBeenCalled(); expect(h.keys).toEqual([]);
    expect(h.fm.listWebPrompts()).toHaveLength(1);
    const allowed = h.click();
    await h.dispatch(allowed);
    expect(h.answer).toHaveBeenCalledWith(permission().identity, { kind: "option", n: 1 });
    expect(h.keys).toEqual(["Enter"]);
    await h.dispatch(allowed);
    expect(h.answer).toHaveBeenCalledTimes(1);
    expect(h.fm.listWebPrompts()).toEqual([]);
  });

  it("a different adapter's admin or a callback from another place cannot claim the answer", async () => {
    const h = fleet(type);
    h.fm.fleetConfig!.channels!.unshift({ ...h.channel, id: "other-adapter", access: { mode: "locked", allowed_users: ["other-admin"] } } as any);
    h.fm.fleetConfig!.instances.worker.channel_id = h.adapterId;
    await h.fm.postRemoteCard("worker", permission());
    await h.dispatch(h.click("opt-1", "other-admin"));
    expect(h.answer).not.toHaveBeenCalled();
    const mismatches = [{ chatId: "other-group" }, { threadId: "other-topic" }, { messageId: "other-message" }];
    for (const wrong of mismatches) {
      await h.dispatch(h.click("opt-1", "owner-admin", wrong));
      expect(h.keys).toEqual([]);
      expect(h.fm.listWebPrompts()).toHaveLength(1);
    }
    await h.dispatch(h.click(), "other-adapter");
    expect(mismatches).toHaveLength(3);
    expect(h.answer).not.toHaveBeenCalled(); expect(h.keys).toEqual([]);
    expect(h.fm.listWebPrompts()).toHaveLength(1);
    await h.dispatch(h.click("opt-4"));
    expect(h.keys).toEqual(["Down", "Down", "Down", "Enter"]);
  });

  it("rechecks admin revocation after posting and does not consume a refused click", async () => {
    const h = fleet(type);
    await h.fm.postRemoteCard("worker", permission());
    h.channel.access.allowed_users = [];
    await h.dispatch(h.click());
    expect(h.answer).not.toHaveBeenCalled(); expect(h.keys).toEqual([]);
    expect(h.fm.listWebPrompts()).toHaveLength(1);
    h.channel.access.allowed_users = ["owner-admin"];
    await h.dispatch(h.click());
    expect(h.keys).toEqual(["Enter"]);
  });

  it.each(["button", "text", "web"] as const)("retires an old CLI prompt after its worker transfers to another connection (%s)", async surface => {
    const h = fleet(type);
    await h.fm.postRemoteCard("worker", permission());
    const originalClick = h.click();
    const nonce = h.currentPrompt().nonce;
    h.fm.fleetConfig!.channels!.push({ ...h.channel, id: "new-owner", group_id: "new-group",
      access: { mode: "locked", allowed_users: ["new-admin"] } } as any);
    h.fm.fleetConfig!.instances.worker.channel_id = "new-owner";
    expect(h.fm.getInstanceAdapterId("worker")).toBe("new-owner");
    if (surface === "button") await h.dispatch(originalClick);
    else if (surface === "text") await (h.fm as any).takeRemoteCardReply(h.reply("owner-admin"));
    else await h.fm.clickWebPrompt("worker", nonce, "opt-1");
    expect(h.answer).not.toHaveBeenCalled();
    expect(h.keys).toEqual([]);
    expect(h.fm.listWebPrompts()).toEqual([]);
    expect(h.repost).not.toHaveBeenCalled();
  });

  it("a typed reply cannot bypass admin authority or invent an answer the dialog does not offer", async () => {
    const h = fleet(type);
    await h.fm.postRemoteCard("worker", permission());
    expect(await (h.fm as any).takeRemoteCardReply(h.reply("chat-member"))).toBe(false);
    expect(h.answer).not.toHaveBeenCalled(); expect(h.fm.listWebPrompts()).toHaveLength(1);
    expect(await (h.fm as any).takeRemoteCardReply(h.reply("owner-admin"))).toBe(true);
    expect(h.answer).toHaveBeenCalledWith(permission().identity, { kind: "text", text: "Yes" });
    expect(h.keys).toEqual([]);
    expect(h.repost).toHaveBeenCalledOnce();
  });

  it("an answer to a replaced live question sends no key", async () => {
    const h = fleet(type);
    await h.fm.postRemoteCard("worker", permission());
    h.changeQuestion();
    await h.dispatch(h.click());
    expect(h.answer).toHaveBeenCalledOnce();
    expect(h.keys).toEqual([]);
    expect(h.repost).not.toHaveBeenCalled();
  });

  function privateRoom(origin: string | null) {
    const h = fleet(type, true);
    const fm = h.fm as any;
    fm.fleetConfig.instances.general = { general_topic: true, topic_id: "admin-topic", channel_id: h.adapterId };
    fm.fleetConfig.web = { public_link: { hostname: "dashboard.example.org" } };
    fm.publicWebLink = { openDashboardOrigin: () => origin };
    return h;
  }

  it("points General to /web without publishing the open dashboard URL", async () => {
    const h = privateRoom("https://dashboard.example.org");
    await h.fm.postRemoteCard("worker", permission());
    expect(h.adapter.sendText).toHaveBeenCalledExactlyOnceWith("owned-group",
      "A CLI dialog is waiting for a fleet admin. Open Needs you on the dashboard. Send /web for a sign-in link.",
      expect.objectContaining({ threadId: "admin-topic" }));
    expect(h.adapter.notifyAlert).not.toHaveBeenCalled();
    expect(h.currentPrompt().text).toContain("perm-probe.txt");
    expect(h.keys).toEqual([]);
  });

  it("falls back to the primary General when the room connection has no General", async () => {
    const h = privateRoom(null);
    (h.fm as any).fleetConfig.instances.worker.channel_id = "room-only";
    expect(h.fm.getInstanceAdapterId("worker")).toBe("room-only");
    await h.fm.postRemoteCard("worker", permission());
    expect(h.adapter.sendText).toHaveBeenCalledExactlyOnceWith("owned-group",
      "A CLI dialog is waiting for a fleet admin. Open Needs you on the dashboard. Send /web for a sign-in link.",
      expect.objectContaining({ threadId: "admin-topic" }));
  });

  it("refuses General when it would post outside a fleet topic", async () => {
    const h = privateRoom(null);
    delete (h.fm as any).fleetConfig.instances.general.topic_id;
    expect(h.fm.instanceNoticeRoute("general")).not.toBe("topic");
    const notify = vi.spyOn(h.fm, "notifyInstanceTopic");
    await h.fm.postRemoteCard("worker", permission());
    expect(notify).not.toHaveBeenCalled();
    expect(h.adapter.sendText).not.toHaveBeenCalled();
    expect(h.currentPrompt().text).toContain("perm-probe.txt");
  });

  it("keeps the web card usable if chat fails and sends nothing for a failed web post", async () => {
    const h = privateRoom(null);
    h.adapter.sendText.mockRejectedValueOnce(new Error("offline"));
    await h.fm.postRemoteCard("worker", permission());
    expect(h.adapter.sendText.mock.calls[0]?.[1]).toBe("A CLI dialog is waiting for a fleet admin. Open Needs you on the dashboard. Send /web for a sign-in link.");
    expect(h.currentPrompt().actions).toHaveLength(4);
    vi.spyOn(h.fm as any, "postNonceButtonPrompt").mockResolvedValueOnce(null);
    await h.fm.postRemoteCard("worker", permission());
    expect(h.adapter.sendText).toHaveBeenCalledTimes(1);
  });

  it("a Classic room receives no CLI dialog body or buttons; the admin dashboard retains the exact answer", async () => {
    const h = fleet(type, true);
    await h.fm.postRemoteCard("worker", permission());
    expect(h.adapter.notifyAlert).not.toHaveBeenCalled();
    expect(h.adapter.sendText).not.toHaveBeenCalled();
    expect(h.fm.listWebPrompts()).toHaveLength(1);
    expect(h.currentPrompt().text).toContain("touch perm-probe.txt");
    expect(h.currentPrompt().actions.map(a => a.id)).toEqual(["opt-1", "opt-2", "opt-3", "opt-4"]);
    const nonce = h.currentPrompt().nonce;
    await h.dispatch(h.click()); // even an admin's fabricated room callback is not the private web prompt
    expect(h.answer).not.toHaveBeenCalled(); expect(h.keys).toEqual([]);
    expect((await h.fm.clickWebPrompt("worker", nonce, "opt-1")).status).toBe(200);
    expect(h.keys).toEqual(["Enter"]);
    expect(h.adapter.editMessageRemoveButtons).not.toHaveBeenCalled();
  });

  it("redacts chat text, labels before clipping and the selected answer, while preserving the raw request identity", async () => {
    const value = "fixture-private-" + "x".repeat(90);
    const raw = pane.replaceAll("touch perm-probe.txt", `API_KEY="${value}" curl -H "Authorization: Bearer ${value}" https://example.invalid`)
      .replace("❯ 1. Yes", `❯ 1. Yes TOKEN="${value}"`);
    const h = fleet(type, false, raw);
    const card = h.card();
    await h.fm.postRemoteCard("worker", card);
    const wire = JSON.stringify(h.adapter.notifyAlert.mock.calls);
    expect(wire).toContain("[REDACTED]");
    expect(wire).not.toContain("fixture-private-");
    expect(h.currentPrompt().text).not.toContain(value);
    expect(h.currentPrompt().actions[0].label).toBe("1. Yes TOKEN=[REDACTED]");
    expect(card.question).toContain(value); // presentation never mutates the raw request
    await h.dispatch(h.click());
    expect(h.answer).toHaveBeenCalledWith(card.identity, { kind: "option", n: 1 });
    expect(h.keys).toEqual(["Enter"]);
    expect(JSON.stringify(h.adapter.editMessageRemoveButtons.mock.calls)).not.toContain("fixture-private-");
    expect(JSON.stringify(h.adapter.editMessageRemoveButtons.mock.calls)).toContain("[REDACTED]");
  });

  it("different secret-bearing requests remain different live cards even when their chat presentation is masked", async () => {
    const first = "fixture-private-" + "a".repeat(20), second = "fixture-private-" + "b".repeat(20);
    const raw = pane.replaceAll("touch perm-probe.txt", `TOKEN=${first} curl https://example.invalid`);
    const h = fleet(type, false, raw), original = h.card();
    await h.fm.postRemoteCard("worker", original);
    expect(h.fm.listWebPrompts()).toHaveLength(1);
    h.replacePane(raw.replaceAll(first, second));
    expect(selectionCard(raw.replaceAll(first, second), "Claude Code")!.identity).not.toBe(original.identity);
    await h.dispatch(h.click());
    expect(h.answer).toHaveBeenCalledWith(original.identity, { kind: "option", n: 1 });
    expect(h.keys).toEqual([]);
  });

  it("ordinary agent questions retain the Classic room's conversation authority", async () => {
    const h = fleet(type, true);
    await h.fm.postRemoteCard("worker", { ...permission(), webOnly: undefined });
    await h.dispatch(h.click("opt-1", "chat-member"));
    expect(h.answer).toHaveBeenCalledWith(permission().identity, { kind: "option", n: 1 });
    expect(h.keys).toEqual(["Enter"]);
  });
});

it("#3334 the web-only control retains the same choices, exact instance binding and one-shot answer", async () => {
  const h = fleet("web");
  await h.fm.postRemoteCard("worker", permission());
  expect(h.currentPrompt().actions.map(a => a.id)).toEqual(["opt-1", "opt-2", "opt-3", "opt-4"]);
  expect(h.adapter.notifyAlert).not.toHaveBeenCalled(); expect(h.keys).toEqual([]);
  const nonce = h.currentPrompt().nonce;
  expect((await h.fm.clickWebPrompt("other-worker", nonce, "opt-4")).status).toBe(409);
  expect((await h.fm.clickWebPrompt("worker", nonce, "skip")).status).toBe(400);
  expect((await h.fm.clickWebPrompt("worker", nonce, "opt-4")).status).toBe(200);
  expect(h.keys).toEqual(["Down", "Down", "Down", "Enter"]);
  expect((await h.fm.clickWebPrompt("worker", nonce, "opt-1")).status).toBe(409);
});

describe("precaution cards require a person", () => {
  it("does not let an ordinary web-token click claim a safety decision", async () => {
    const h = fleet("web");
    const pane = readFileSync(new URL("./fixtures/codex-0169-precaution-confirm.pane.txt", import.meta.url), "utf8");
    const card = codexPrecaution(pane)!.card;
    h.answer.mockResolvedValue({ outcome: "answered" });
    await h.fm.postRemoteCard("worker", card);
    const nonce = h.currentPrompt().nonce;
    expect(h.fm.webPromptNeedsHuman("worker", nonce)).toBe(true);
    expect((await h.fm.clickWebPrompt("worker", nonce, "opt-1")).status).toBe(403);
    expect(h.answer).not.toHaveBeenCalled();
    expect(h.fm.listWebPrompts()).toHaveLength(1);
    expect((await h.fm.clickWebPrompt("worker", nonce, "opt-1", undefined, true)).status).toBe(200);
    expect(h.answer).toHaveBeenCalledOnce();
    expect(h.answer).toHaveBeenCalledWith(card.identity, { kind: "option", n: 1 });
  });
  it("offers a person-only fresh-chat action with explicit context-loss confirmation", async () => {
    const h = fleet("web");
    const pane = readFileSync(new URL("./fixtures/codex-0169-precaution-stopped.pane.txt", import.meta.url), "utf8");
    await h.fm.postRemoteCard("worker", codexPrecaution(pane)!.card);
    expect(h.currentPrompt().text).toContain("cannot continue");
    expect(h.currentPrompt().actions).toMatchObject([{ id: "opt-1", confirmation: { confirmLabel: "Start a new chat" } }]);
    const nonce = h.currentPrompt().nonce;
    expect((await h.fm.clickWebPrompt("worker", nonce, "opt-1")).status).toBe(403);
    expect(h.answer).not.toHaveBeenCalled();
  });
});
