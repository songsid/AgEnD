/**
 * M-5655 (from M-5641 audit G5 + G9 + G10):
 * 1. G5 — mcp_missing items enter renderLiveMessage's ackable set so Discord/Telegram live messages mint Acknowledge
 *    buttons and handleCallback dismisses them cleanly (without changing webItems / webAcknowledge).
 * 2. G9 — flushDms delivers owner-matched global items (instance: "") and laned tasks, while preserving live
 *    ownerOf re-verification when an instance or lane moves worlds before flush.
 * 3. G10 — "hub-policy:" maps in PROMPT_REASON to "hub_policy_setup" so chat live messages link to promptAt,
 *    while webPromptNeeds still yields one deduplicated card for authorized Hub policy admins and zero for others.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deriveNeedsYou, renderLiveMessage, type InstanceInput, type MissedOfflineInput, type NeedsYouItem, type PromptInput, type TaskInput } from "../src/needs-you.js";
import { NeedsYouHub, type NeedsYouHubContext } from "../src/needs-you-hub.js";
import { HUB_POLICY_CALLBACK_PREFIX } from "../src/prompts/registry.js";
import { handleWebRequest } from "../src/web-api.js";
import { WebSessionStore, tokenEpoch } from "../src/web-session.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function makeAdapter(name: string, type: "discord" | "telegram" = "discord") {
  let seq = 0;
  const posts: Array<{ op: "post" | "edit"; messageId: string; text: string; choices: Array<{ id: string; label: string }> }> = [];
  const dms: Array<{ userId: string; text: string }> = [];
  return {
    posts,
    dms,
    a: {
      type,
      notifyAlert: vi.fn(async (chatId: string, alert: { message: string; choices?: Array<{ id: string; label: string }> }, opts?: { threadId?: string }) => {
        const messageId = `${name}-m${++seq}`;
        posts.push({ op: "post", messageId, text: alert.message, choices: [...(alert.choices ?? [])] });
        return { messageId, chatId, ...(opts?.threadId !== undefined ? { threadId: opts.threadId } : {}) };
      }),
      editAlert: vi.fn(async (_c: string, messageId: string, alert: { message: string; choices?: Array<{ id: string; label: string }> }) => {
        posts.push({ op: "edit", messageId, text: alert.message, choices: [...(alert.choices ?? [])] });
      }),
      deleteMessage: vi.fn(async () => {}),
      sendDirect: vi.fn(async (userId: string, text: string) => {
        dms.push({ userId, text });
        return { messageId: `dm-${++seq}`, chatId: userId };
      }),
      isGroupMember: vi.fn(async () => true),
    } as any,
  };
}

function makeHubRig() {
  const dir = mkdtempSync(join(tmpdir(), "m5655-"));
  dirs.push(dir);
  let wall = 1_700_000_000_000;
  let mono = 0;
  const timers: Array<{ at: number; fn: () => void; id: number }> = [];
  let tid = 0;
  const A = makeAdapter("A", "discord");
  const B = makeAdapter("B", "telegram");

  const state = {
    prompts: [] as PromptInput[],
    instances: [] as InstanceInput[],
    tasks: [] as TaskInput[],
    missedOffline: [] as MissedOfflineInput[],
    configIssues: [] as NonNullable<import("../src/needs-you.js").NeedsYouInputs["configIssues"]>,
    signInKeepAlive: [] as NonNullable<import("../src/needs-you.js").NeedsYouInputs["signInKeepAlive"]>,
    owners: { alpha: "dcA", beta: "tgB", leadA: "dcA" } as Record<string, string | undefined>,
    admins: { dcA: ["100"], tgB: ["200"] } as Record<string, string[]>,
    mcpDismissed: new Set<string>(),
    settings: { liveMessage: true, dm: false },
  };

  const ctx: NeedsYouHubContext = {
    dataDir: dir,
    now: () => wall,
    mono: () => mono,
    setTimer: (fn, ms) => { const h = ++tid; timers.push({ at: mono + ms, fn, id: h }); return h; },
    clearTimer: h => { const i = timers.findIndex(t => t.id === h); if (i >= 0) timers.splice(i, 1); },
    prompts: () => state.prompts,
    instances: () => state.instances.map(inst => state.mcpDismissed.has(inst.name) ? { ...inst, mcpMissing: null } : inst),
    deliveries: () => [],
    tasks: () => state.tasks,
    missedOffline: () => state.missedOffline,
    configIssues: () => state.configIssues,
    signInKeepAlive: () => state.signInKeepAlive,
    ownerOf: name => state.owners[name],
    worlds: () => [
      { id: "dcA", place: { type: "discord", groupId: "111111" }, adapter: A.a },
      { id: "tgB", place: { type: "telegram", groupId: "-100222222" }, adapter: B.a },
    ],
    noticeTarget: w => (w === "dcA" ? { chatId: "111111", threadId: "900001" } : { chatId: "-100222222" }),
    laneTarget: inst => (inst === "leadA" ? { chatId: "111111", threadId: "800001" } : null),
    instanceTopic: inst => (inst === "alpha" ? "700001" : inst === "beta" ? "42" : undefined),
    isFleetAdmin: (u, w) => (state.admins[w] ?? []).includes(u),
    fleetAdmins: w => state.admins[w] ?? [],
    emitSse: () => {},
    acknowledge: () => false,
    acknowledgeMcpMissing: inst => {
      if (state.mcpDismissed.has(inst)) return false;
      state.mcpDismissed.add(inst);
      return true;
    },
    settings: () => ({ ...state.settings }),
    stopping: () => false,
    t: (key, ...args) => (args.length ? `${key}(${args.join(",")})` : key),
    log: () => {},
  };

  const hub = new NeedsYouHub(ctx);
  const advance = async (ms: number) => {
    mono += ms;
    wall += ms;
    while (true) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > mono) break;
      timers.shift();
      next.fn();
      await Promise.resolve();
    }
    for (let i = 0; i < 6; i++) await Promise.resolve();
  };

  return { hub, state, A, B, advance, now: () => wall };
}

describe("M-5655 G5: mcp_missing Acknowledge button in chat live message", () => {
  it("renderLiveMessage includes mcp_missing items in ackable", () => {
    const item: NeedsYouItem = {
      id: "mcp-missing:alpha:100", type: "instance", instance: "alpha", owner: "dcA",
      reason: "mcp_missing", detail: "github (default → work)", since: 100,
      mcpMissing: { names: ["github"], from: "default", to: "work" },
    };
    const rendered = renderLiveMessage([{ item, title: "MCP missing" }], 200, (k, ...a) => `${k}(${a.join(",")})`);
    expect(rendered.ackable).toEqual([item]);
  });

  it("NeedsYouHub mints Acknowledge button for mcp_missing on Discord/Telegram and dismisses on admin click without changing webItems", async () => {
    const r = makeHubRig();
    r.state.instances = [
      { name: "alpha", mcpMissing: { names: ["github"], from: "default", to: "work", since: r.now() - 60_000 } },
      { name: "beta", mcpMissing: { names: ["linear"], from: "default", to: "work", since: r.now() - 60_000 } },
    ];
    r.hub.start();
    await r.advance(3_000);

    // Web item shape stays unchanged.
    expect(r.hub.webItems()).toMatchObject([
      { id: expect.stringMatching(/^mcp-missing:alpha:/), type: "instance", instance: "alpha", reason: "mcp_missing" },
      { id: expect.stringMatching(/^mcp-missing:beta:/), type: "instance", instance: "beta", reason: "mcp_missing" },
    ]);

    // Both Discord and Telegram live messages get an Acknowledge button.
    const dcPost = r.A.posts.at(-1)!;
    const tgPost = r.B.posts.at(-1)!;
    expect(dcPost.choices).toHaveLength(1);
    expect(dcPost.choices[0]!.label).toBe("needs.ack_button(alpha)");
    expect(tgPost.choices).toHaveLength(1);
    expect(tgPost.choices[0]!.label).toBe("needs.ack_button(beta)");

    // Non-admin click is refused.
    const deniedAck = vi.fn();
    expect(r.hub.handleCallback({
      callbackData: dcPost.choices[0]!.id, chatId: "111111", threadId: "900001", messageId: dcPost.messageId,
      userId: "999", ack: deniedAck,
    }, "dcA")).toBe(true);
    expect(deniedAck).toHaveBeenCalledWith("buttons.admin_only");
    expect(r.state.mcpDismissed.has("alpha")).toBe(false);

    // Fleet admin click dismisses mcp_missing and clears it everywhere.
    const okAck = vi.fn();
    expect(r.hub.handleCallback({
      callbackData: dcPost.choices[0]!.id, chatId: "111111", threadId: "900001", messageId: dcPost.messageId,
      userId: "100", ack: okAck,
    }, "dcA")).toBe(true);
    expect(okAck).toHaveBeenCalledWith("needs.ack_done");
    expect(r.state.mcpDismissed.has("alpha")).toBe(true);
    await r.advance(3_000);
    expect(r.hub.webItems().map(i => i.instance)).toEqual(["beta"]);
  });
});

describe("M-5655 G9: flushDms delivers fleet-wide, owner-matched empty-instance, and laned items with no duplicates", () => {
  it("delivers fleet-wide items (config + keepAlive) once per admin world with no duplicate DMs, and scopes owner-matched empty-instance items to their world", async () => {
    const r = makeHubRig();
    r.state.settings = { liveMessage: false, dm: true };
    r.hub.start();
    await r.advance(0);

    r.state.configIssues = [
      { file: "fleet.yaml", line: 3, column: 1, reason: "invalid", mode: "fallback", time: "10:00", since: r.now(), detail: "Bad YAML" },
    ];
    r.state.signInKeepAlive = [
      { backend: "claude-code", profile: null, kind: "needs_sign_in", since: r.now(), detail: "Claude Code needs sign-in", signIn: true },
    ];
    r.state.missedOffline = [
      { id: "missed:dc-only:1", instance: "", owner: "dcA", username: "han", place: "General", preview: "Missed while down", since: r.now() },
    ];
    r.hub.recompute();
    await r.advance(65_000);

    // Each admin world gets exactly 1 DM containing the fleet-wide items; dcA also gets its world-owned missed item.
    expect(r.A.dms).toHaveLength(1);
    expect(r.A.dms[0]!.userId).toBe("100");
    expect(r.A.dms[0]!.text).toContain("Bad YAML");
    expect(r.A.dms[0]!.text).toContain("Claude Code needs sign-in");
    expect(r.A.dms[0]!.text).toContain("Missed while down");

    expect(r.B.dms).toHaveLength(1);
    expect(r.B.dms[0]!.userId).toBe("200");
    expect(r.B.dms[0]!.text).toContain("Bad YAML");
    expect(r.B.dms[0]!.text).toContain("Claude Code needs sign-in");
    expect(r.B.dms[0]!.text).not.toContain("Missed while down");

    // Repeated recomputes and timer advances produce ZERO duplicate DMs for the same fleet-wide items.
    r.hub.recompute();
    r.hub.poke();
    await r.advance(65_000);
    r.hub.recompute();
    await r.advance(65_000);
    expect(r.A.dms).toHaveLength(1);
    expect(r.B.dms).toHaveLength(1);
  });

  it("never DMs fleet-wide items to a world with no fleet admins", async () => {
    const r = makeHubRig();
    r.state.admins.tgB = [];
    r.state.settings = { liveMessage: false, dm: true };
    r.hub.start();
    await r.advance(0);

    r.state.configIssues = [
      { file: "fleet.yaml", line: 3, column: 1, reason: "invalid", mode: "fallback", time: "10:00", since: r.now(), detail: "Bad YAML" },
    ];
    r.hub.recompute();
    await r.advance(65_000);

    expect(r.A.dms).toHaveLength(1);
    expect(r.B.dms).toHaveLength(0);
  });

  it("delivers DMs for laned tasks whose lane belongs to the world, and still drops moved instances/lanes before flush", async () => {
    const r = makeHubRig();
    r.state.settings = { liveMessage: false, dm: true };
    r.hub.start();
    await r.advance(0);

    // Seed one DM first so the next DM waits in the 60s throttle window, letting us move ownership before flushDms.
    r.state.instances = [{ name: "alpha", crashedAt: r.now() }];
    r.hub.recompute();
    await r.advance(0);
    expect(r.A.dms).toHaveLength(1);

    // Queue a laned task (assignee beta in tgB, lane leadA in dcA) AND a second instance-owned item on alpha.
    r.state.tasks = [{
      uuid: "t1", code: "M-10", title: "Review PR", status: "review", version: 1,
      assignee: "beta", lane: "leadA", since: r.now(), note: "",
    }];
    r.state.instances = [
      { name: "alpha", crashedAt: r.now() - 10_000, pauseReason: "auth", pausedAt: r.now() },
    ];
    r.hub.recompute();

    // Move alpha to tgB BEFORE the 60s DM timer flushes (#1398 review r2 must still hold!).
    r.state.owners.alpha = "tgB";
    await r.advance(65_000);

    // Only the laned task (whose lane leadA is still in dcA) is DMed to dcA; moved alpha is NOT.
    expect(r.A.dms).toHaveLength(2);
    expect(r.A.dms[1]!.text).toContain("M-10 Review PR");
    expect(r.A.dms[1]!.text).not.toContain("auth_paused");
  });
});

describe("M-5655 G10: hub-policy: in PROMPT_REASON with unchanged web projection", () => {
  it("deriveNeedsYou maps hub-policy: to hub_policy_setup and chat live message links directly to promptAt", async () => {
    const r = makeHubRig();
    const nonce = "a".repeat(32);
    r.state.prompts = [{
      nonce, prefix: HUB_POLICY_CALLBACK_PREFIX, instance: "alpha",
      text: "Choose how alpha answers on the Hub",
      actions: [{ id: "level-1", label: "Level 1" }, { id: "level-2", label: "Level 2" }],
      createdAt: r.now() - 30_000,
      adapterId: "dcA", chatId: "111111", threadId: "700001", messageId: "555555",
    }];

    const derived = deriveNeedsYou({ prompts: r.state.prompts, instances: [], deliveries: [], ownerOf: i => r.state.owners[i] });
    expect(derived).toMatchObject([{
      id: `prompt:${nonce}`, type: "prompt", instance: "alpha", owner: "dcA", reason: "hub_policy_setup",
      nonce, promptAt: { adapterId: "dcA", chatId: "111111", threadId: "700001", messageId: "555555" },
    }]);

    r.hub.start();
    await r.advance(3_000);
    const dcPost = r.A.posts.at(-1)!;
    expect(dcPost.text).toContain("alpha — needs.reason.hub_policy_setup");
    expect(dcPost.text).toContain("https://discord.com/channels/111111/700001/555555");
  });

  it("web /ui/poll shows one deduplicated hub-policy prompt for authorized admins and zero for unauthorized viewers", async () => {
    const r = makeHubRig();
    const nonce = "b".repeat(32);
    r.state.prompts = [{
      nonce, prefix: HUB_POLICY_CALLBACK_PREFIX, instance: "alpha",
      text: "Choose sharing policy",
      actions: [{ id: "level-1", label: "Level 1" }],
      createdAt: r.now() - 30_000,
      adapterId: "dcA", chatId: "111111", threadId: "700001", messageId: "555556",
    }];
    r.hub.start();
    await r.advance(0);

    const token = "t".repeat(48);
    const local = "http://127.0.0.1:19280";
    const store = new WebSessionStore();
    const session = store.create({ tier: "admin", surface: "local", label: "admin", tokenEpoch: tokenEpoch(token) });
    const projectedPrompt = {
      kind: "answer" as const, instance: "alpha", nonce, text: "Choose sharing policy",
      actions: [{ id: "level-1", label: "Level 1" }], expiresAt: r.now() + 60_000, since: r.now() - 30_000,
    };

    const poll = async (authorized: boolean) => {
      const req = Object.assign(new EventEmitter(), {
        method: "GET", url: "/ui/poll",
        headers: { host: "127.0.0.1:19280", cookie: `agend_session=${session.sessionId}` },
        destroy: vi.fn(), socket: { destroy: vi.fn() },
      });
      let body = "";
      const res = Object.assign(new EventEmitter(), {
        destroyed: false, headersSent: false, writableEnded: false,
        setHeader() {}, writeHead() {}, end: (chunk = "") => { body = chunk; }, write: () => true, destroy: vi.fn(),
      });
      handleWebRequest(req as never, res as never, new URL("/ui/poll", local), {
        webToken: token, webSessions: store,
        logger: { info() {}, debug() {}, error() {}, warn() {} },
        sseClients: new Set(),
        getUiStatus: () => ({ instances: [] }),
        listWebPrompts: () => [],
        needsYouItems: () => r.hub.webItems(),
        projectWebPrompts: () => (authorized ? [projectedPrompt] : []),
      } as never);
      for (let i = 0; i < 20; i++) await Promise.resolve();
      return JSON.parse(body) as { needs: Array<{ id: string; type: string; nonce?: string; prompt?: unknown }> };
    };

    // Authorized Hub policy admin: exactly 1 prompt item (no duplicate with webPromptNeeds).
    const ok = await poll(true);
    const prompts = ok.needs.filter(n => n.type === "prompt");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatchObject({ id: `prompt:${nonce}`, nonce, prompt: projectedPrompt });

    // Unauthorized viewer: 0 prompt items (filtered out cleanly by webPromptNeeds).
    const denied = await poll(false);
    expect(denied.needs.filter(n => n.type === "prompt")).toHaveLength(0);
  });
});
