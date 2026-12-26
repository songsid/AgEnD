/**
 * M-5657: items about the fleet as a whole, or about an agent without a chat of its own, reach every chat whose bot has
 * fleet admins — and no other. Before, they were the web's only, or the first bot's.
 *
 * Isolation: a fake clock and timers, fake adapters that record every call, scratch folders; the FleetManager part starts
 * no daemon, tmux or network.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NeedsYouHub, type NeedsYouHubContext, type TaskAction } from "../src/needs-you-hub.js";
import { FleetManager } from "../src/fleet-manager.js";
import { setLocale, t as realT } from "../src/locale.js";
import type { DeliveryInput, InstanceInput, MissedOfflineInput, NeedsYouItem, PromptInput, TaskInput } from "../src/needs-you.js";

const dirs: string[] = [];
const fleets: any[] = [];
afterEach(async () => {
  for (const fm of fleets.splice(0)) await fm.stopNeedsYou();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  setLocale("en");
});

interface Choice { id: string; label: string }
function adapterFor(name: string, type: "discord" | "telegram") {
  let n = 0;
  const shown: { text: string; choices: Choice[]; messageId: string; chatId: string; threadId?: string } = { text: "", choices: [], messageId: "", chatId: "" };
  const dms: Array<{ user: string; text: string }> = [];
  const a = {
    type,
    notifyAlert: vi.fn(async (chatId: string, alert: { message: string; choices?: Choice[] }, opts?: { threadId?: string }) => {
      Object.assign(shown, { text: alert.message, choices: alert.choices ?? [], messageId: `${name}-m${++n}`, chatId, threadId: opts?.threadId });
      return { messageId: shown.messageId, chatId, threadId: opts?.threadId };
    }),
    editAlert: vi.fn(async (_c: string, _m: string, alert: { message: string; choices?: Choice[] }) => { Object.assign(shown, { text: alert.message, choices: alert.choices ?? [] }); }),
    deleteMessage: vi.fn(async () => { Object.assign(shown, { text: "", choices: [] }); }),
    sendText: vi.fn(async (chatId: string) => ({ messageId: `${name}-s${++n}`, chatId })),
    sendDirect: vi.fn(async (user: string, text: string) => { dms.push({ user, text }); return { messageId: "dm", chatId: user }; }),
    isGroupMember: vi.fn(async () => true),
  };
  return { a, shown, dms };
}

const NATIVE = "win-agent", ORPHAN = "orphan";

/** dc and tg have fleet admins; `open` is a third bot without any; `alpha` is dc's agent and `beta` is tg's. */
function rig() {
  const dir = mkdtempSync(join(tmpdir(), "needs-m5657-")); dirs.push(dir);
  let mono = 0, id = 0;
  const timers: Array<{ at: number; fn: () => void; id: number }> = [];
  const dc = adapterFor("dc", "discord"), tg = adapterFor("tg", "telegram"), open = adapterFor("open", "telegram");
  const state = {
    worlds: [
      { id: "dc", place: { type: "discord", groupId: "111111" }, adapter: dc.a as any },
      { id: "tg", place: { type: "telegram", groupId: "-100200" }, adapter: tg.a as any },
      { id: "open", place: { type: "telegram", groupId: "-100300" }, adapter: open.a as any },
    ],
    targets: { dc: { chatId: "111111", threadId: "900001" }, tg: { chatId: "-100200", threadId: "7" }, open: { chatId: "-100300", threadId: "7" } } as Record<string, { chatId: string; threadId?: string } | null>,
    admins: { dc: ["100"], tg: ["200"], open: [] } as Record<string, string[]>,
    owners: { alpha: "dc", beta: "tg" } as Record<string, string | undefined>,
    prompts: [] as PromptInput[], instances: [] as InstanceInput[], deliveries: [] as DeliveryInput[], tasks: [] as TaskInput[], missed: [] as MissedOfflineInput[],
    global: false, host: [] as NeedsYouItem[], update: null as string | null, dm: false,
    actions: [] as TaskAction[], acked: [] as string[], sse: [] as any[],
  };
  const ctx: NeedsYouHubContext = {
    dataDir: dir, now: () => 1_000_000, mono: () => mono,
    setTimer: (fn, ms) => { const h = ++id; timers.push({ at: mono + ms, fn, id: h }); return h; },
    clearTimer: h => { const i = timers.findIndex(x => x.id === h); if (i >= 0) timers.splice(i, 1); },
    prompts: () => state.prompts, instances: () => state.instances, deliveries: () => state.deliveries, tasks: () => state.tasks, missedOffline: () => state.missed,
    ownerOf: i => state.owners[i],
    withoutChat: i => i === NATIVE,
    worlds: () => state.worlds,
    noticeTarget: w => state.targets[w] ?? null,
    instanceTopic: i => ({ alpha: "700001", beta: "70", [NATIVE]: "700009" })[i],
    isFleetAdmin: (u, w) => (state.admins[w] ?? []).includes(u),
    fleetAdmins: w => state.admins[w] ?? [],
    emitSse: (_e, data) => { state.sse.push(data); },
    acknowledge: d => { state.acked.push(d); return true; },
    acknowledgeMissed: d => { state.acked.push(d); return true; },
    taskAction: a => { state.actions.push(a); return { ok: true, message: "done" }; },
    backendSignIns: () => state.global ? [{ backend: "codex", since: 1, browser: true }] : [],
    signInKeepAlive: () => state.global ? [{ backend: "claude-code", profile: "work", kind: "transient", detail: "KEEP-DETAIL", since: 2, signIn: true }] : [],
    configIssues: () => state.global ? [{ file: "fleet.yaml", line: 1, column: 1, reason: "bad", mode: "fallback", time: "", since: 3, detail: "CONFIG-DETAIL" } as never] : [],
    hubAccess: () => state.global ? { id: "req", since: 4, url: "https://dash.example/ui/hub?view=notices&request=req" } : undefined,
    hubHolds: () => state.global ? [{ side: "server", code: "x", since: 5, detail: "SERVER-DETAIL" }, { side: "member", code: "y", since: 6, detail: "MEMBER-DETAIL" }] : [],
    runtimeUpdates: () => state.global ? [{ key: "k", since: 7, detail: "RUNTIME-DETAIL" }] : [],
    tmuxHolds: () => [...(state.global ? [{ instance: null, key: "server:1", since: 8, detail: "TMUX-DETAIL" }] : []),
      ...(state.update ? [{ instance: null, key: `update:${state.update}`, since: 9, detail: "UPDATE-DETAIL" }] : [])],
    compatibilityUpdates: () => state.global ? [{ id: "compatibility:p:1", type: "config", reason: "compatibility", instance: "", since: 10, detail: "COMPAT-DETAIL" }] : [],
    hostAlerts: () => state.host,
    settings: () => ({ liveMessage: true, dm: state.dm }),
    stopping: () => false,
    t: (k, ...a) => realT(k, ...a),
    log: () => {},
  };
  const hub = new NeedsYouHub(ctx);
  const advance = async (ms: number) => {
    const end = mono + ms;
    for (;;) {
      timers.sort((x, y) => x.at - y.at);
      const next = timers[0];
      if (!next || next.at > end) break;
      timers.shift(); mono = next.at; next.fn();
      for (let i = 0; i < 12; i++) await Promise.resolve();
    }
    mono = end;
    for (let i = 0; i < 12; i++) await Promise.resolve();
  };
  const click = (world: "dc" | "tg" | "open", label: string, userId: string) => {
    const { shown } = { dc, tg, open }[world];
    const choice = shown.choices.find(c => c.label.includes(label));
    if (!choice) throw Error(`no button "${label}" in ${world}: ${shown.choices.map(c => c.label).join(", ")}`);
    const acks: string[] = [];
    hub.handleCallback({ callbackData: choice.id, chatId: shown.chatId, threadId: shown.threadId, messageId: shown.messageId, userId, ack: n => { acks.push(n ?? ""); } }, world);
    return acks[0];
  };
  return { hub, dc, tg, open, state, advance, click };
}

const hostAlert = (value: number, over: Record<string, unknown> = {}): NeedsYouItem => ({
  id: "host:cpu:11", type: "host", reason: "host_health", instance: "", detail: "Urgent · CPU", since: 11, hostAlert: { key: "cpu", kind: "cpu", level: "urgent", value, ...over } as never,
});
const card = (over: Partial<TaskInput> = {}): TaskInput => ({ uuid: "u1", code: "M-1", title: "Weekly report", status: "review", version: 4, assignee: null, note: "", since: 20, ...over });
const lines = (text: string) => text.split("\n").filter(l => l.startsWith("•"));

describe("M-5657: the fleet's own items in chat", () => {
  it("every world with fleet admins lists all of them, each with what it is about; a world without an admin lists none", async () => {
    const r = rig();
    r.state.global = true; r.state.host = [hostAlert(99)];
    r.hub.start(); await r.advance(0);
    expect(r.hub.webItems()).toHaveLength(10);
    for (const w of [r.dc, r.tg]) {
      expect(lines(w.shown.text)).toHaveLength(10);
      for (const part of ["AI account needs connecting: Codex", "KEEP-DETAIL", "CONFIG-DETAIL", "Hub: an access request is waiting", "Hub not running: SERVER-DETAIL",
        "Hub connection not ready: MEMBER-DETAIL", "RUNTIME-DETAIL", "TMUX-DETAIL", "COMPAT-DETAIL", "Host health: Urgent · CPU"]) expect(w.shown.text).toContain(part);
      expect(w.shown.text).not.toContain("needs.");
      expect(w.shown.text).not.toContain("dash.example");
    }
    expect(r.open.a.notifyAlert).not.toHaveBeenCalled();
  });

  it("the web list is the same list, without the routing mark", async () => {
    const r = rig();
    r.state.global = true;
    r.hub.start(); await r.advance(0);
    for (const item of [...r.hub.webItems(), ...r.state.sse.at(-1).items]) {
      expect(item).not.toHaveProperty("fleetWide");
      expect(item).not.toHaveProperty("owner");
    }
  });

  it("an owned item stays in its own world, and one whose bot is gone stays on the web", async () => {
    const r = rig();
    r.state.instances = ["alpha", "beta", ORPHAN, NATIVE].map((name, i) => ({ name, crashedAt: 100 + i }));
    r.hub.start(); await r.advance(0);
    expect(r.hub.webItems().map(i => i.instance)).toEqual(["alpha", "beta", ORPHAN, NATIVE]);
    expect(lines(r.dc.shown.text).map(l => l.split(" — ")[0])).toEqual(["• alpha", `• ${NATIVE}`]);
    expect(lines(r.tg.shown.text).map(l => l.split(" — ")[0])).toEqual(["• beta", `• ${NATIVE}`]);
    expect(r.open.a.notifyAlert).not.toHaveBeenCalled();
    // No link on it: neither platform has a place for this agent.
    expect(r.dc.shown.text).not.toContain("700009");
    expect(r.dc.shown.text).toContain("700001");
  });

  it("a prompt posted in one world is not linked from another", async () => {
    const r = rig();
    r.state.prompts = [{ nonce: "n", prefix: "exit-restart:", instance: NATIVE, text: "x", actions: [], createdAt: 5, adapterId: "dc", chatId: "111111", threadId: "900001", messageId: "500001" }];
    r.hub.start(); await r.advance(0);
    expect(lines(r.tg.shown.text)).toHaveLength(1);
    expect(r.tg.shown.text).not.toContain("500001");
  });

  it("stays on the web: the offer to turn on host monitoring, and an update's own hold", async () => {
    const r = rig();
    r.state.host = [{ ...hostAlert(1), id: "host:monitoring-suggestion", hostAlert: undefined }]; r.state.update = "a1";
    r.hub.start(); await r.advance(0);
    expect(r.hub.webItems()).toHaveLength(2);
    expect(r.dc.a.notifyAlert).not.toHaveBeenCalled();
    expect(r.tg.a.notifyAlert).not.toHaveBeenCalled();
  });

  it("a kind nobody chose for chat stays on the web", async () => {
    const r = rig();
    r.state.host = [{ id: "request-context-cutover", type: "config", reason: "request_context_cutover", instance: "", detail: "NEW-KIND", since: 1 }];
    r.hub.start(); await r.advance(0);
    expect(r.hub.webItems()).toHaveLength(1);
    expect(r.dc.a.notifyAlert).not.toHaveBeenCalled();
  });

  it("a card shows its number and why it waits; its title, its question and Answer stay on the web", async () => {
    const r = rig();
    r.state.dm = true;
    r.hub.start(); await r.advance(0);
    r.state.tasks = [card({ status: "blocked", note: "SECRET-QUESTION" }), card({ uuid: "u2", code: "M-2", assignee: NATIVE }), card({ uuid: "u3", code: "M-3", assignee: "alpha" })];
    r.hub.poke(); await r.advance(10_000);
    for (const text of [r.tg.shown.text, r.tg.dms[0]!.text]) {
      expect(text).toContain("Blocked: asks you: M-1");
      expect(text).toContain("Waiting for your confirmation: M-2");
      expect(text).not.toMatch(/Weekly report|SECRET-QUESTION|M-3/);
    }
    expect(r.tg.shown.choices.map(c => c.label).join()).not.toContain("M-1");
    expect(r.tg.shown.choices.map(c => c.label).join()).toContain("M-2");
    expect(r.dc.shown.text).toContain("M-3 Weekly report");   // an agent's own card, in its own bot's chat, as before
    expect(r.hub.webItems().find(i => i.card?.code === "M-1")!.card).toMatchObject({ title: "Weekly report", question: "SECRET-QUESTION" });
  });

  it("a world gains them with its first admin and loses them with its last", async () => {
    const r = rig();
    r.state.host = [hostAlert(99)];
    r.hub.start(); await r.advance(0);
    r.state.admins.open = ["300"]; r.state.admins.tg = [];
    r.hub.poke(); await r.advance(120_000);
    expect(r.open.shown.text).toContain("Urgent · CPU");
    expect(r.tg.shown.text).toBe("");
  });

  it("two bots in one room list them there once", async () => {
    const r = rig();
    r.state.admins.open = ["300"]; r.state.targets.open = { ...r.state.targets.tg! };
    r.state.host = [hostAlert(99)];
    r.hub.start(); await r.advance(0);
    expect(r.tg.shown.text).toContain("Urgent · CPU");
    expect(r.open.a.notifyAlert).not.toHaveBeenCalled();
  });

  it("a new reading of an open alert does not edit the chat's list; a new level does", async () => {
    const r = rig();
    // A list with a button: every render mints a new one, so a needless render is an edit.
    r.state.host = [hostAlert(99)]; r.state.tasks = [card()];
    r.hub.start(); await r.advance(0);
    const before = r.dc.a.editAlert.mock.calls.length + r.dc.a.notifyAlert.mock.calls.length;
    for (let i = 0; i < 5; i++) { r.state.host = [hostAlert(90 + i)]; r.hub.poke(); await r.advance(30_000); }
    expect(r.dc.a.editAlert.mock.calls.length + r.dc.a.notifyAlert.mock.calls.length).toBe(before);
    expect(r.hub.webItems().find(i => i.hostAlert)!.hostAlert).toMatchObject({ value: 94 });
    r.state.host = [{ ...hostAlert(80), detail: "Warning · CPU" }]; r.hub.poke(); await r.advance(30_000);
    expect(r.dc.shown.text).toContain("Warning · CPU");
  });
});

it("M-5657: the new chat lines in zh-TW", async () => {
  setLocale("zh-TW");
  const r = rig();
  r.state.global = true; r.state.host = [{ ...hostAlert(99), detail: "緊急 · CPU" }];
  r.hub.start(); await r.advance(0);
  for (const part of ["需要連接 AI 帳號：Codex", "Hub：有一則開通申請在等你回覆。請開啟儀表板（/web）→ Hub。", "Hub 未在執行：SERVER-DETAIL", "主機狀態：緊急 · CPU"]) expect(r.tg.shown.text).toContain(part);
});

describe("M-5657: buttons and replies on them", () => {
  it("a card nobody is assigned: each world's admin can press its button, another world's admin cannot", async () => {
    const r = rig();
    r.state.tasks = [card()];
    r.hub.start(); await r.advance(0);
    expect(r.click("tg", "Confirm", "100")).toBe(realT("buttons.admin_only"));
    expect(r.state.actions).toEqual([]);
    expect(r.click("tg", "Confirm", "200")).toBe("done");
    expect(r.click("dc", "Confirm", "100")).toBe("done");
    expect(r.state.actions.map(a => [a.verb, a.code, a.version, a.by.platform])).toEqual([["confirm", "M-1", 4, "telegram"], ["confirm", "M-1", 4, "discord"]]);
  });

  it("Send back asks in the world it was pressed in and takes that person's reply", async () => {
    const r = rig();
    r.state.tasks = [card()];
    r.hub.start(); await r.advance(0);
    r.click("tg", "Send back", "200"); await r.advance(0);
    const { messageId } = await r.tg.a.sendText.mock.results[0]!.value;
    const reply = { adapterId: "tg", chatId: "-100200", threadId: "7", replyTo: messageId, messageId: "m9", text: "redo the table" };
    expect(r.hub.handleReply({ ...reply, userId: "100" })).toBe(false);
    expect(r.hub.handleReply({ ...reply, userId: "200" })).toBe(true);
    expect(r.state.actions).toMatchObject([{ verb: "back", code: "M-1", text: "redo the table" }]);
  });

  it("a delivery to an agent without a chat can be acknowledged from every admin world", async () => {
    const r = rig();
    r.state.deliveries = [{ deliveryId: "d1", state: "failed", source: "alpha", target: NATIVE, kind: "x", finishedAt: 5 }];
    r.hub.start(); await r.advance(0);
    r.click("tg", "Ack", "200");
    expect(r.state.acked).toEqual(["d1"]);
  });

  it("a missed message without an instance stays its own bot's, and its button works there", async () => {
    const r = rig();
    r.state.missed = [{ id: "missed:tg:9", instance: "", owner: "tg", username: "u", place: "p", preview: "hi", since: 5 }];
    r.hub.start(); await r.advance(0);
    expect(r.dc.a.notifyAlert).not.toHaveBeenCalled();
    r.click("tg", "Ack", "200");
    expect(r.state.acked).toEqual(["missed:tg:9"]);
  });

  it("asked again at the click: an agent that got its own bot meanwhile is no longer everyone's", async () => {
    const r = rig();
    r.state.deliveries = [{ deliveryId: "d1", state: "failed", source: "alpha", target: NATIVE, kind: "x", finishedAt: 5 }];
    r.hub.start(); await r.advance(0);
    r.state.owners[NATIVE] = "dc";
    expect(r.click("tg", "Ack", "200")).toBe(realT("needs.ack_not_this_world"));
    expect(r.state.acked).toEqual([]);
  });

  it("a quota pause of an agent without a chat is one line in every admin world, and its button works there", async () => {
    const r = rig();
    r.state.instances = [{ name: NATIVE, usageHold: { model: "m", since: 5, account: { key: "codex:default", label: "Codex", resetsAt: null } } }];
    r.hub.start(); await r.advance(0);
    expect(lines(r.dc.shown.text)).toHaveLength(1);
    expect(r.click("tg", "Codex", "200")).toBe(realT("needs.quota_ack_done"));
  });
});

describe("M-5657: DMs", () => {
  it("a new fleet-wide item is sent to every admin world's admins; an owned one only to its own", async () => {
    const r = rig();
    r.state.dm = true;
    r.hub.start(); await r.advance(0);
    r.state.host = [hostAlert(99)]; r.state.instances = [{ name: "alpha", crashedAt: 100 }];
    r.hub.poke(); await r.advance(1_000);
    expect(r.dc.dms.map(d => d.user)).toEqual(["100"]);
    expect(r.tg.dms.map(d => d.user)).toEqual(["200"]);
    expect(r.dc.dms[0]!.text).toContain("alpha");
    expect(r.tg.dms[0]!.text).toContain("Urgent · CPU");
    expect(r.tg.dms[0]!.text).not.toContain("alpha");
    expect(r.open.dms).toEqual([]);
  });

  it("asked again when it is sent: an item that names another bot by then is not sent by the first", async () => {
    const r = rig();
    const missed = (id: string, owner: string): MissedOfflineInput => ({ id, instance: "", owner, username: "u", place: "p", preview: id, since: 5 });
    r.state.dm = true;
    r.hub.start(); await r.advance(0);
    r.state.missed = [missed("missed:tg:1", "dc")]; r.hub.poke(); await r.advance(1_000);
    expect(r.dc.dms).toHaveLength(1);
    // The next one waits out the minute between two DMs; its bot changes meanwhile.
    r.state.missed = [missed("missed:tg:2", "dc")]; r.hub.poke(); await r.advance(1_000);
    r.state.missed = [missed("missed:tg:2", "tg")]; r.hub.poke(); await r.advance(120_000);
    expect(r.dc.dms).toHaveLength(1);
    expect(r.tg.dms).toHaveLength(1);
  });
});

describe("M-5657 through the real FleetManager", () => {
  it("both bots with admins get the configuration, account, host and unassigned items; the web list has each once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "needs-m5657-fm-")); dirs.push(dir);
    const fm = new FleetManager(dir) as any; fleets.push(fm);
    const quiet = () => {};
    fm.logger = { info: quiet, warn: quiet, error: quiet, debug: quiet, trace: quiet, fatal: quiet, child: () => fm.logger };
    vi.spyOn(fm, "notifyFleetError").mockImplementation(() => true);
    const channel = (id: string, users: string[]) => ({ id, type: "telegram", mode: "topic", group_id: `-100${id.length}${users.length}`, access: { allowed_users: users } });
    const channels = [channel("one", ["1"]), channel("second", ["2", "3"]), channel("noadmin", [])];
    fm.fleetConfig = { defaults: {}, channels, instances: {
      win: { working_directory: dir, runtime: "windows", native_adapter: "exec", native_agent_id: "12345678-1234-4321-abcd-123456789012" },
      gen: { working_directory: dir, topic_id: "9", channel_id: "one", general_topic: true },
    } };
    const bots = Object.fromEntries(channels.map(c => [c.id, adapterFor(c.id, "telegram")]));
    for (const c of channels) fm.worlds.set(c.id, { id: c.id, adapter: bots[c.id]!.a, type: "telegram", groupId: c.group_id, channelConfig: c });
    // A bot that is still connected after its channel left fleet.yaml: its own (empty) list, never the primary's.
    const gone = adapterFor("gone", "telegram");
    fm.worlds.set("gone", { id: "gone", adapter: gone.a, type: "telegram", groupId: "-100999", channelConfig: channel("gone", []) });
    fm.configHistory = { currentIssues: () => [{ file: "fleet.yaml", line: 2, column: 1, reason: "bad", mode: "fallback", time: "", since: 1 }] };
    fm.signInKeepAlive = { attention: () => [{ backend: "codex", profile: null, kind: "transient", since: 2 }] };
    fm.hostAlerts = { stop: quiet, snapshot: () => ({ state: "ready", needsYou: true, active: [{ key: "cpu", kind: "cpu", level: "urgent", revision: 1, value: 99, openedAt: 3 }], resolved: [] }) };
    fm.needsYouTaskItems = () => [card({ since: 4 })];
    vi.spyOn(fm, "needsYouInstances").mockReturnValue([{ name: "win", crashedAt: 5 }]);
    fm.startNeedsYou();
    await vi.waitFor(() => { for (const id of ["one", "second"]) expect(bots[id]!.shown.text).not.toBe(""); }, { timeout: 8_000 });
    expect(fm.needsYouItems()).toHaveLength(5);
    for (const id of ["one", "second"]) {
      const text = bots[id]!.shown.text;
      expect(lines(text)).toHaveLength(5);
      for (const part of ["Running on stored configuration", "Codex · default sign-in", "Host health: Urgent · CPU", "Waiting for your confirmation: M-1", "win — Crashed"]) expect(text).toContain(part);
      expect(text).not.toContain("Weekly report");
    }
    expect(bots.noadmin!.a.notifyAlert).not.toHaveBeenCalled();
    expect(gone.a.notifyAlert).not.toHaveBeenCalled();
  }, 15_000);
});
