/**
 * M-4863 (#5607): Needs you — quota-paused agents grouped as one line per account,
 * with a "Got it" button that hides the line until state changes, reset passes,
 * resume fails, or 24 hours pass.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deriveNeedsYou, quotaDigest, quotaStateHash, renderLiveMessage, type InstanceInput, type UsageAccountInfo } from "../src/needs-you.js";
import { NeedsYouHub, QUOTA_ACK_CEILING_MS, type NeedsYouHubContext } from "../src/needs-you-hub.js";
import { cachedAccountResetAt, getUsageSnapshot, setUsageFetcherForTests } from "../src/usage/usage-api.js";
import { setLocale, t } from "../src/locale.js";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const dirs: string[] = [];
afterEach(() => {
  setLocale("en");
  setUsageFetcherForTests(null);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeAdapter(name: string) {
  let n = 0;
  const posts: Array<{ message: string; choices: Array<{ id: string; label: string }> }> = [];
  const edits: Array<{ messageId: string; message: string; choices: Array<{ id: string; label: string }> }> = [];
  const dms: Array<{ user: string; text: string }> = [];
  return {
    posts,
    edits,
    dms,
    a: {
      type: "discord",
      notifyAlert: vi.fn(async (chatId: string, alert: { message: string; choices?: Array<{ id: string; label: string }> }, opts?: { threadId?: string }) => {
        posts.push({ message: alert.message, choices: alert.choices ?? [] });
        return { messageId: `${name}-m${++n}`, chatId, threadId: opts?.threadId };
      }),
      editAlert: vi.fn(async (_c: string, messageId: string, alert: { message: string; choices?: Array<{ id: string; label: string }> }) => {
        edits.push({ messageId, message: alert.message, choices: alert.choices ?? [] });
      }),
      deleteMessage: vi.fn(async () => {}),
      sendDirect: vi.fn(async (user: string, text: string) => {
        dms.push({ user, text });
        return { messageId: "dm", chatId: user };
      }),
      isGroupMember: vi.fn(async () => true),
    } as any,
  };
}

function makeRig(dir = mkdtempSync(join(tmpdir(), "hub-m4863-"))) {
  if (!dirs.includes(dir)) dirs.push(dir);
  let wall = Date.UTC(2026, 11, 20, 10, 0, 0);
  let mono = 0;
  const timers: Array<{ at: number; fn: () => void; id: number }> = [];
  let tid = 0;
  const A = makeAdapter("A");
  const B = makeAdapter("B");
  const state = {
    instances: [] as InstanceInput[],
    owners: { alpha: "dcA", beta: "dcA", gamma: "dcA", delta: "dcA", eps: "dcA", b1: "dcB" } as Record<string, string | undefined>,
    admins: { dcA: ["100"], dcB: ["200"] } as Record<string, string[]>,
    displayNames: {} as Record<string, string>,
    settings: { liveMessage: true, dm: false },
    sse: [] as Array<{ event: string; data: any }>,
  };
  const ctx: NeedsYouHubContext = {
    dataDir: dir,
    now: () => wall,
    mono: () => mono,
    setTimer: (fn, ms) => { const h = ++tid; timers.push({ at: mono + ms, fn, id: h }); return h; },
    clearTimer: h => { const i = timers.findIndex(x => x.id === h); if (i >= 0) timers.splice(i, 1); },
    prompts: () => [],
    instances: () => state.instances,
    deliveries: () => [],
    ownerOf: i => state.owners[i],
    worlds: () => [
      { id: "dcA", place: { type: "discord", groupId: "111" }, adapter: A.a },
      { id: "dcB", place: { type: "discord", groupId: "222" }, adapter: B.a },
    ],
    noticeTarget: w => (w === "dcA" ? { chatId: "111", threadId: "901" } : { chatId: "222", threadId: "902" }),
    instanceTopic: () => undefined,
    instanceName: i => state.displayNames[i] ?? i,
    isFleetAdmin: (u, w) => (state.admins[w] ?? []).includes(u),
    fleetAdmins: w => state.admins[w] ?? [],
    emitSse: (event, data) => state.sse.push({ event, data }),
    acknowledge: () => false,
    settings: () => state.settings,
    stopping: () => false,
    t: (k, ...a) => t(k, ...a),
    log: () => {},
  };
  const hub = new NeedsYouHub(ctx);
  const advance = async (ms: number, wallDelta = ms) => {
    const endMono = mono + ms;
    const startMono = mono;
    const startWall = wall;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const next = timers[0];
      if (!next || next.at > endMono) break;
      timers.shift();
      mono = next.at;
      if (ms > 0) wall = startWall + Math.round(((mono - startMono) / ms) * wallDelta);
      next.fn();
      for (let i = 0; i < 6; i++) await Promise.resolve();
    }
    mono = endMono;
    wall = startWall + wallDelta;
    for (let i = 0; i < 6; i++) await Promise.resolve();
  };
  return { dir, hub, state, A, B, advance, getWall: () => wall, setWall: (v: number) => { wall = v; } };
}

const quotaInst = (name: string, since: number, account: UsageAccountInfo): InstanceInput => ({
  name,
  pauseReason: "quota",
  pausedAt: since,
  usageHold: { model: account.label, since, account },
});

describe("quotaDigest and quotaStateHash (pure derivation)", () => {
  it("groups 3 agents on one account into one line and keeps a second account separate", () => {
    const now = Date.UTC(2026, 11, 20, 12, 0, 0);
    const oc: UsageAccountInfo = { key: "opencode2:google-ai", label: "OpenCode · Google AI", resetsAt: null };
    const agy: UsageAccountInfo = { key: "antigravity:Han", label: "Antigravity · Han", resetsAt: now + 3_600_000 };
    const raw = deriveNeedsYou({
      prompts: [],
      deliveries: [],
      ownerOf: () => "dcA",
      instances: [
        quotaInst("gamma", now - 60_000, oc),
        quotaInst("alpha", now - 300_000, oc),
        quotaInst("beta", now - 120_000, oc),
        quotaInst("dev1", now - 30_000, agy),
      ],
    });
    expect(raw).toHaveLength(4);
    const digested = quotaDigest(raw, now);
    expect(digested).toHaveLength(2);
    const ocRow = digested.find(i => i.quotaGroup?.accountKey === "opencode2:google-ai")!;
    expect(ocRow.type).toBe("backend");
    expect(ocRow.instance).toBe("");
    expect(ocRow.since).toBe(now - 300_000);
    expect(ocRow.quotaGroup).toMatchObject({
      accountKey: "opencode2:google-ai",
      accountLabel: "OpenCode · Google AI",
      agents: ["alpha", "beta", "gamma"],
      resetsAt: null,
      resetPassed: false,
      resumeFailedAgents: [],
    });
    const agyRow = digested.find(i => i.quotaGroup?.accountKey === "antigravity:Han")!;
    expect(agyRow.quotaGroup?.agents).toEqual(["dev1"]);
    expect(agyRow.quotaGroup?.resetsAt).toBe(now + 3_600_000);
    expect(agyRow.quotaGroup?.resetPassed).toBe(false);
  });

  it("excludes resetsAt from stateHash so rolling vendor windows do not churn the hash", () => {
    const h1 = quotaStateHash("claude:default", ["b", "a"], []);
    const h2 = quotaStateHash("claude:default", ["a", "b"], []);
    const h3 = quotaStateHash("claude:default", ["a", "b", "c"], []);
    const h4 = quotaStateHash("claude:default", ["a", "b"], ["a"]);
    expect(h1).toBe(h2);
    expect(h3).not.toBe(h1);
    expect(h4).not.toBe(h1);
  });

  it("leaves legacy usageHold without usageAccount untouched", () => {
    const now = 5_000_000;
    const raw = deriveNeedsYou({
      prompts: [],
      deliveries: [],
      ownerOf: () => "dcA",
      instances: [{ name: "worker", usageHold: { model: "Claude", since: now - 10_000 } }],
    });
    const digested = quotaDigest(raw, now);
    expect(digested).toHaveLength(1);
    expect(digested[0]!.id).toBe(`usage:worker:${now - 10_000}`);
    expect(digested[0]!.quotaGroup).toBeUndefined();
  });
});

describe("NeedsYouHub quota account grouping, persistence, and 4 return triggers", () => {
  it("renders 3 agents on one account as 1 chat line with header count 1 and 1 Got it button (EN and zh-TW)", async () => {
    const r = makeRig();
    const oc: UsageAccountInfo = { key: "opencode2:google-ai", label: "OpenCode · Google AI", resetsAt: null };
    r.state.instances = [
      quotaInst("alpha", r.getWall() - 300_000, oc),
      quotaInst("beta", r.getWall() - 180_000, oc),
      quotaInst("gamma", r.getWall() - 60_000, oc),
    ];
    r.hub.start();
    await r.advance(3_000, 0);

    expect(r.A.posts).toHaveLength(1);
    const post = r.A.posts[0]!;
    expect(post.message).toContain("Needs you — 1");
    expect(post.message).toContain("OpenCode · Google AI: 3 agents out of quota · reset time unknown · alpha, beta, gamma");
    expect(post.choices).toHaveLength(1);
    expect(post.choices[0]!.label).toBe("Got it · OpenCode · Google AI");

    // 5 agents compact to 3 + "+2 more" in EN and "另有 2 個" in zh-TW.
    setLocale("zh-TW");
    r.state.instances.push(
      quotaInst("delta", r.getWall() - 30_000, oc),
      quotaInst("eps", r.getWall() - 10_000, oc),
    );
    r.hub.recompute();
    await r.advance(10_000, 0);
    const latest = r.A.edits[r.A.edits.length - 1] ?? r.A.posts[r.A.posts.length - 1]!;
    expect(latest.message).toContain("等你處理 — 1");
    expect(latest.message).toContain("OpenCode · Google AI：5 個 Agent 用量已達上限 · 恢復時間未知 · alpha、beta、delta、另有 2 個");
    expect(latest.choices[0]!.label).toBe("知道了 · OpenCode · Google AI");
  });

  it("persists Got it in mode 0o600 across restart, ignores rolling reset drift, and fires all 4 return triggers", async () => {
    const r = makeRig();
    const t0 = r.getWall();
    const resetAt = t0 + 2 * 3_600_000;
    const acct = (resetsAt: number | null, resumeFailed?: true): UsageAccountInfo => ({
      key: "claude:default",
      label: "Claude",
      resetsAt,
      ...(resumeFailed ? { resumeFailed } : {}),
    });
    r.state.instances = [
      quotaInst("alpha", t0 - 120_000, acct(resetAt)),
      quotaInst("beta", t0 - 60_000, acct(resetAt)),
    ];
    r.hub.start();
    await r.advance(3_000, 0);

    const webBefore = r.hub.webItems();
    expect(webBefore).toHaveLength(1);
    expect((webBefore[0] as any).usageAccount).toBeUndefined();
    expect(webBefore[0]!.quotaGroup?.agents).toEqual(["alpha", "beta"]);

    // Press "Got it" from web.
    const ackRes = r.hub.webAcknowledge(webBefore[0]!.id, "web:owner");
    expect(ackRes).toEqual({ status: 200, message: "Hidden until something changes." });
    await r.advance(3_000, 0);
    expect(r.hub.webItems()).toHaveLength(0);

    // File exists on disk with mode 0o600.
    const ackPath = join(r.dir, "needs-you-quota-acks.json");
    expect(statSync(ackPath).mode & 0o777).toBe(0o600);
    const saved = JSON.parse(readFileSync(ackPath, "utf8"));
    expect(saved["claude:default"]?.agents).toEqual(["alpha", "beta"]);

    // Survives restart on the same dataDir.
    const r2 = makeRig(r.dir);
    r2.setWall(t0 + 60_000);
    r2.state.instances = [
      // Rolling vendor window shifted +8 minutes — must NOT un-hide!
      quotaInst("alpha", t0 - 120_000, acct(resetAt + 8 * 60_000)),
      quotaInst("beta", t0 - 60_000, acct(resetAt + 8 * 60_000)),
    ];
    r2.hub.start();
    expect(r2.hub.webItems()).toHaveLength(0);

    // Trigger 1: another agent on that account runs out of quota -> returns!
    r2.state.instances.push(quotaInst("gamma", t0 + 60_000, acct(resetAt + 8 * 60_000)));
    r2.hub.recompute();
    const afterT1 = r2.hub.webItems();
    expect(afterT1).toHaveLength(1);
    expect(afterT1[0]!.quotaGroup?.agents).toEqual(["alpha", "beta", "gamma"]);

    // Dismiss again at t0 + 60_000 (with resetsAt = resetAt + 8m).
    expect(r2.hub.webAcknowledge(afterT1[0]!.id, "web:owner").status).toBe(200);
    r2.hub.recompute();
    expect(r2.hub.webItems()).toHaveLength(0);

    // Trigger 2: known reset time passes while agents are still paused -> returns!
    r2.setWall(resetAt + 10 * 60_000);
    r2.hub.recompute();
    const afterT2 = r2.hub.webItems();
    expect(afterT2).toHaveLength(1);
    expect(afterT2[0]!.quotaGroup?.resetPassed).toBe(true);

    // Pressing "Got it" again AFTER reset passed hides it again cleanly.
    expect(r2.hub.webAcknowledge(afterT2[0]!.id, "web:owner").status).toBe(200);
    r2.hub.recompute();
    expect(r2.hub.webItems()).toHaveLength(0);

    // Trigger 3: resume fails on one agent -> returns!
    r2.state.instances[0] = quotaInst("alpha", t0 - 120_000, acct(resetAt + 8 * 60_000, true));
    r2.hub.recompute();
    const afterT3 = r2.hub.webItems();
    expect(afterT3).toHaveLength(1);
    expect(afterT3[0]!.quotaGroup?.resumeFailedAgents).toEqual(["alpha"]);

    // Dismiss again, then test Trigger 4 (24 h ceiling).
    expect(r2.hub.webAcknowledge(afterT3[0]!.id, "web:owner").status).toBe(200);
    r2.hub.recompute();
    expect(r2.hub.webItems()).toHaveLength(0);

    const dismissedAt = r2.getWall();
    r2.setWall(dismissedAt + QUOTA_ACK_CEILING_MS - 60_000);
    r2.hub.recompute();
    expect(r2.hub.webItems()).toHaveLength(0);

    r2.setWall(dismissedAt + QUOTA_ACK_CEILING_MS);
    r2.hub.recompute();
    expect(r2.hub.webItems()).toHaveLength(1);
  });

  it("auto-prunes on recovery and re-surfaces on a fresh outage or after partial recovery + re-pause", () => {
    const r = makeRig();
    const t0 = r.getWall();
    const oc: UsageAccountInfo = { key: "opencode2:google-ai", label: "OpenCode · Google AI", resetsAt: null };
    r.state.instances = [quotaInst("alpha", t0, oc), quotaInst("beta", t0, oc)];
    r.hub.start();
    expect(r.hub.webAcknowledge(r.hub.webItems()[0]!.id, "web:owner").status).toBe(200);
    r.hub.recompute();
    expect(r.hub.webItems()).toHaveLength(0);

    // Partial recovery: alpha resumes, beta stays paused -> stays hidden.
    r.state.instances = [quotaInst("beta", t0, oc)];
    r.hub.recompute();
    expect(r.hub.webItems()).toHaveLength(0);

    // alpha runs out again while beta is still paused -> returns!
    r.state.instances = [quotaInst("alpha", t0 + 10_000, oc), quotaInst("beta", t0, oc)];
    r.hub.recompute();
    expect(r.hub.webItems()).toHaveLength(1);

    // Dismiss again, then full recovery -> line disappears and persisted ack prunes.
    expect(r.hub.webAcknowledge(r.hub.webItems()[0]!.id, "web:owner").status).toBe(200);
    r.hub.recompute();
    expect(r.hub.webItems()).toHaveLength(0);

    r.state.instances = [];
    r.hub.recompute();
    const saved = JSON.parse(readFileSync(join(r.dir, "needs-you-quota-acks.json"), "utf8"));
    expect(saved).toEqual({});

    // Future outage on the exact same agents re-appears fresh.
    r.state.instances = [quotaInst("alpha", t0 + 60_000, oc), quotaInst("beta", t0 + 60_000, oc)];
    r.hub.recompute();
    expect(r.hub.webItems()).toHaveLength(1);
  });

  it("handles chat Got it callbacks with admin + world scoping and keeps other worlds visible", async () => {
    const r = makeRig();
    const t0 = r.getWall();
    const oc: UsageAccountInfo = { key: "opencode2:google-ai", label: "OpenCode · Google AI", resetsAt: null };
    // alpha & beta belong to dcA; b1 belongs to dcB on the same account.
    r.state.instances = [
      quotaInst("alpha", t0 - 60_000, oc),
      quotaInst("beta", t0 - 30_000, oc),
      quotaInst("b1", t0 - 20_000, oc),
    ];
    r.hub.start();
    await r.advance(3_000, 0);

    const btnA = r.A.posts[0]!.choices[0]!;
    expect(btnA.label).toBe("Got it · OpenCode · Google AI");

    // Non-admin is refused.
    const ackNonAdmin = vi.fn();
    expect(r.hub.handleCallback({ callbackData: btnA.id, chatId: "111", threadId: "901", messageId: "A-m1", userId: "999", ack: ackNonAdmin }, "dcA")).toBe(true);
    expect(ackNonAdmin).toHaveBeenCalledWith(t("buttons.admin_only"));

    // Admin in dcA dismisses dcA's agents [alpha, beta].
    const ackAdmin = vi.fn();
    expect(r.hub.handleCallback({ callbackData: btnA.id, chatId: "111", threadId: "901", messageId: "A-m1", userId: "100", ack: ackAdmin }, "dcA")).toBe(true);
    expect(ackAdmin).toHaveBeenCalledWith("Hidden until something changes.");
    await r.advance(10_000, 0);

    // dcA's live message becomes empty and is removed (#2804), while dcB still shows b1 (since b1 was not in dcA's ack).
    expect(r.A.a.deleteMessage).toHaveBeenCalledWith("111", "A-m1", "901");
    expect(r.B.posts[0]!.message).toContain("OpenCode · Google AI: 1 agent out of quota · reset time unknown · b1");
    expect(r.B.edits).toHaveLength(0);
    expect(r.B.a.deleteMessage).not.toHaveBeenCalled();

    // If b1 moves out of dcB before dcB clicks, dcB gets ack_not_this_world.
    const btnB = r.B.posts[0]!.choices[0]!;
    r.state.owners.b1 = "dcA";
    const ackMoved = vi.fn();
    expect(r.hub.handleCallback({ callbackData: btnB.id, chatId: "222", threadId: "902", messageId: "B-m1", userId: "200", ack: ackMoved }, "dcB")).toBe(true);
    expect(ackMoved).toHaveBeenCalledWith(t("needs.ack_not_this_world"));
  });

  it("scopes chat Got it click to agents still owned by that world when one agent moved after minting", async () => {
    const r = makeRig();
    const t0 = r.getWall();
    const oc: UsageAccountInfo = { key: "opencode2:google-ai", label: "OpenCode · Google AI", resetsAt: null };
    // Initially alpha and beta are both in dcA.
    r.state.instances = [quotaInst("alpha", t0 - 60_000, oc), quotaInst("beta", t0 - 30_000, oc)];
    r.hub.start();
    await r.advance(3_000, 0);

    const btnA = r.A.posts[0]!.choices[0]!;
    // Before admin in dcA clicks, beta moves to dcB.
    r.state.owners.beta = "dcB";
    const ackA = vi.fn();
    expect(r.hub.handleCallback({ callbackData: btnA.id, chatId: "111", threadId: "901", messageId: "A-m1", userId: "100", ack: ackA }, "dcA")).toBe(true);
    expect(ackA).toHaveBeenCalledWith("Hidden until something changes.");

    // Only alpha was dismissed; beta (now in dcB) must still appear in dcB's digest!
    r.hub.recompute();
    await r.advance(10_000, 0);
    expect(r.B.posts[0]!.message).toContain("OpenCode · Google AI: 1 agent out of quota · reset time unknown · beta");
    const saved = JSON.parse(readFileSync(join(r.dir, "needs-you-quota-acks.json"), "utf8"));
    expect(saved["opencode2:google-ai"]?.agents).toEqual(["alpha"]);
  });

  it("groups quota-paused agents into one clean DM line without an empty instance prefix", async () => {
    const r = makeRig();
    r.state.settings.dm = true;
    r.hub.start();
    await r.advance(1_000, 1_000);

    const oc: UsageAccountInfo = { key: "opencode2:google-ai", label: "OpenCode · Google AI", resetsAt: null };
    r.state.instances = [
      quotaInst("alpha", r.getWall(), oc),
      quotaInst("beta", r.getWall(), oc),
      quotaInst("gamma", r.getWall(), oc),
    ];
    r.hub.recompute();
    await r.advance(65_000, 65_000);

    expect(r.A.dms).toHaveLength(1);
    expect(r.A.dms[0]!.text).toContain("1 new thing(s) need you:");
    expect(r.A.dms[0]!.text).toContain("• OpenCode · Google AI: 3 agents out of quota · reset time unknown · alpha, beta, gamma");
    expect(r.A.dms[0]!.text).not.toContain("•  — ");
  });
});

describe("cachedAccountResetAt (zero vendor API calls)", () => {
  it("returns null on empty cache without calling fetcher, and returns latest exhausted reset ignoring expiry", async () => {
    const fetchSpy = vi.fn(async () => ({
      fetchedAt: "2026-12-20T10:00:00.000Z",
      providers: [{
        id: "claude",
        name: "Claude",
        status: "ok" as const,
        metrics: [
          { label: "Session", type: "percent" as const, used: 100, resetsAt: "2026-12-20T14:00:00.000Z" },
          { label: "Weekly", type: "percent" as const, used: 100, resetsAt: "2026-12-25T14:00:00.000Z" },
          { label: "Bonus", type: "count" as const, value: 0, resetsAt: "2026-12-31T00:00:00.000Z", resetKind: "expiry" as const },
        ],
      }],
    }));
    setUsageFetcherForTests(fetchSpy);

    expect(cachedAccountResetAt("claude")).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();

    // Populate cache once via normal usage read.
    await getUsageSnapshot(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Read-only lookup hits cache only and chooses the latest exhausted non-expiry reset (Weekly).
    expect(cachedAccountResetAt("claude")).toBe(Date.parse("2026-12-25T14:00:00.000Z"));
    expect(cachedAccountResetAt("unknown")).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe("Web NeedsPanel rendering for quota account groups (EN and zh-TW)", () => {
  let p: AppPage;
  let N: any, app: any, i18n: any;
  let reqs: Array<{ url: string; method: string; body: any }> = [];

  beforeAll(async () => {
    p = page({ url: "http://127.0.0.1:19280/ui/needs", storage: { agend_tour_done: "1" } });
    (globalThis as any).fetch = async (url: string, init: any = {}) => {
      const body = init.body ? JSON.parse(init.body) : null;
      reqs.push({ url, method: init.method || "GET", body });
      return { ok: true, status: 200, json: async () => ({ message: "Hidden until something changes." }) };
    };
    app = await import("/assets/app-store.js");
    app.appStore.set({ proposals: [] });
    i18n = await import("/assets/app-i18n.js");
    const nav = await import("/assets/app-nav.js");
    N = await import("/ui/js/panel-needs.js");
    nav.startRouter(p.window);
  });

  afterAll(() => { p.restore(); delete (globalThis as any).fetch; });

  beforeEach(async () => {
    await p.unmount();
    reqs = [];
    i18n.setLang("en");
  });

  it("renders account line under AI accounts with expandable paused agents and Got it button in EN and zh-TW", async () => {
    const now = Date.now();
    const item = {
      id: "quota-ack:opencode2:google-ai:abc123",
      type: "backend",
      instance: "",
      reason: "usage_limit",
      detail: "OpenCode · Google AI",
      since: now - 300_000,
      quotaGroup: {
        accountKey: "opencode2:google-ai",
        accountLabel: "OpenCode · Google AI",
        agents: ["alpha", "beta", "gamma"],
        resetsAt: null,
        resetPassed: false,
        resumeFailedAgents: ["beta"],
        stateHash: "abc123",
      },
    };
    const unassignedTask = {
      id: "task:u1:review:1",
      type: "task",
      instance: "",
      reason: "task_review",
      detail: "M-100 Check me",
      since: now - 10_000,
      card: { code: "M-100", version: 1, title: "Check me" },
    };
    app.appStore.set({
      ready: true,
      needsLoaded: true,
      needs: [item, unassignedTask],
      instances: [
        { name: "alpha", display_name: "Alpha Dev" },
        { name: "beta", display_name: "Beta Dev" },
        { name: "gamma" },
      ],
    });

    await p.mount(h(N.NeedsPanel, { route: { panel: "needs" }, navKey: "needs:|1|en" }));
    await settle(4);

    // Separate section headings: AI accounts vs Task board (nobody assigned).
    const headings = p.root.querySelectorAll("h2.n-group-head").map((el: any) => el.textContent);
    expect(headings).toContain("AI accounts");
    expect(headings).toContain("Task board (nobody assigned)");

    const card = p.root.querySelector('[data-quota-account="opencode2:google-ai"]');
    expect(card).toBeTruthy();
    expect(card.textContent).toContain("OpenCode · Google AI: 3 agents out of quota · reset time unknown");
    expect(card.textContent).toContain("resume failed: Beta Dev");
    expect(card.textContent).toContain("Show 3 paused agents");
    expect(card.textContent).toContain("Alpha Dev");
    expect(card.textContent).toContain("Beta Dev");
    expect(card.textContent).toContain("(resume failed)");
    expect(card.textContent).toContain("gamma");

    // Clicking Got it posts POST /ui/needs/ack with the item's id.
    const gotIt = card.querySelectorAll("button").find((b: any) => b.textContent.includes("Got it"));
    expect(gotIt).toBeTruthy();
    fire(gotIt, "click");
    await settle(4);
    expect(reqs).toEqual([{ url: "/ui/needs/ack", method: "POST", body: { id: item.id } }]);

    // zh-TW rendering uses exact approved strings and 24-hour reset wording.
    await p.unmount();
    i18n.setLang("zh-TW");
    const passedItem = {
      ...item,
      id: "quota-ack:claude:default:def456",
      quotaGroup: {
        accountKey: "claude:default",
        accountLabel: "Claude",
        agents: ["alpha", "beta"],
        resetsAt: now - 60_000,
        resetPassed: true,
        resumeFailedAgents: [],
        stateHash: "def456",
      },
    };
    app.appStore.set({ ready: true, needsLoaded: true, needs: [passedItem] });
    await p.mount(h(N.NeedsPanel, { route: { panel: "needs" }, navKey: "needs:|2|zh-TW" }));
    await settle(4);
    const zhCard = p.root.querySelector('[data-quota-account="claude:default"]');
    expect(zhCard.textContent).toContain("Claude：2 個 Agent 用量已達上限 · 已過預計恢復時間");
    expect(zhCard.textContent).toContain("顯示 2 個暫停中的 Agent");
    expect(zhCard.textContent).toContain("知道了");
  });
});
