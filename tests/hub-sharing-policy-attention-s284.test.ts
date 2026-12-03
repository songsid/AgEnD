import { describe, expect, it, vi } from "vitest";
import {
  POLICY_NOTICE_PREFIX, POLICY_REMINDER_ATTEMPTS, POLICY_REMINDER_MS, POLICY_REMINDER_RETRY_MS, POLICY_RETRY_MS, SharingPolicyAttention,
  policyNoticeKey, policyNoticeText,
  type PolicyAttentionDeps, type PolicyFallback, type PolicyHold, type PolicyOffer,
} from "../src/hub-sharing-policy-attention.js";

function rig(start: { holds?: PolicyHold[]; rooms?: string[] } = {}) {
  let holds: PolicyHold[] | null = start.holds ?? [];
  const rooms = new Set(start.rooms ?? []);
  const unavailable = new Set<string>();
  const offers = new Map<string, PolicyOffer>();
  const fallbacks = new Map<string, PolicyFallback>();
  const reminded = new Set<string>();
  const timers: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
  let now = 1_000_000;
  const deps = {
    holds: () => holds,
    isRoom: (a: string) => rooms.has(a),
    unavailable: (a: string) => unavailable.has(a),
    offerFor: (a: string) => offers.get(a) ?? null,
    fallbackFor: (a: string) => fallbacks.get(a) ?? null,
    admitNotice: vi.fn(),
    withdrawStale: vi.fn((_open: ReadonlySet<string>) => {}),
    remind: vi.fn(async (): Promise<"sent" | "unavailable"> => "sent"),
    now: () => now,
    wasReminded: (n: string) => reminded.has(n),
    markReminded: (n: string) => { reminded.add(n); },
    setTimer: (fn: () => void, ms: number) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimer: (h: unknown) => { (h as { cleared: boolean }).cleared = true; },
    poke: vi.fn(),
  } satisfies PolicyAttentionDeps;
  const w = new SharingPolicyAttention(deps);
  return {
    w, deps, timers, offers, fallbacks, rooms, unavailable, reminded,
    setHolds: (h: PolicyHold[] | null) => { holds = h; },
    /** The last sweep's open keys. */
    swept: () => [...((deps.withdrawStale.mock.calls.at(-1)?.[0] ?? new Set()) as ReadonlySet<string>)],
    advance: (ms: number) => { now += ms; },
    live: () => timers.filter(t => !t.cleared),
  };
}
const hold = (over: Partial<PolicyHold> = {}): PolicyHold =>
  ({ agent: "web-dev", holdId: "h1", since: 1_000, expiresAt: 1_000 + 86_400_000, count: 1, ...over });
const offer = (over: Partial<PolicyOffer> = {}): PolicyOffer =>
  ({ nonce: "n1", holdId: "h1", messageId: "m1", adapterId: "dc", chatId: "c1", postedAt: 1_000_000, fallback: false, ...over });

describe("M-4097 P3: the agent is told once per hold", () => {
  it("a new hold admits one notice; the same hold with more questions admits nothing more", () => {
    const r = rig({ holds: [hold()] });
    r.w.reconcile();
    r.setHolds([hold({ count: 3 })]);
    r.w.reconcile();
    r.w.reconcile();
    expect(r.deps.admitNotice).toHaveBeenCalledTimes(1);
    expect(r.deps.admitNotice).toHaveBeenCalledWith("web-dev", policyNoticeKey("web-dev", "h1"), policyNoticeText(1));
    expect(policyNoticeKey("web-dev", "h1").startsWith(POLICY_NOTICE_PREFIX)).toBe(true);
  });

  it("a new holdId for the same agent is a new hold and a new notice", () => {
    const r = rig({ holds: [hold()] });
    r.w.reconcile();
    r.setHolds([]);
    r.w.reconcile();
    r.setHolds([hold({ holdId: "h2" })]);
    r.w.reconcile();
    expect(r.deps.admitNotice.mock.calls.map(c => c[1])).toEqual([policyNoticeKey("web-dev", "h1"), policyNoticeKey("web-dev", "h2")]);
  });

  it("the notice names neither the question nor who asked, and says how many wait", () => {
    expect(policyNoticeText(1)).toContain("A question is waiting");
    expect(policyNoticeText(4)).toContain("4 questions are waiting");
    expect(policyNoticeText(1)).toContain("hub-sharing-policy");
    expect(policyNoticeText(1)).toMatch(/^\[Hub sharing policy\] Someone asked you/);
  });

  it("a ClassicBot room is never told; it is listed in Needs you", () => {
    const r = rig({ holds: [hold({ agent: "room-1" })], rooms: ["room-1"] });
    r.w.reconcile();
    expect(r.deps.admitNotice).not.toHaveBeenCalled();
    expect(r.w.items().map(i => i.agent)).toEqual(["room-1"]);
  });

  it("every readable snapshot sweeps the notices whose hold is not open; a hold that ends leaves Needs you", () => {
    const r = rig({ holds: [hold()] });
    r.w.reconcile();
    expect(r.swept()).toEqual([policyNoticeKey("web-dev", "h1")]);
    r.setHolds([]);
    r.w.reconcile();
    expect(r.swept()).toEqual([]);
    expect(r.w.items()).toEqual([]);
    expect(r.deps.poke).toHaveBeenCalled();
  });

  it("an unreadable or unavailable snapshot is not an empty one: nothing ends, nothing is swept", () => {
    for (const unreadable of [() => { throw Error("store closed"); }, () => null]) {
      const r = rig({ holds: [hold()] });
      r.w.reconcile();
      (r.deps as { holds: () => PolicyHold[] | null }).holds = unreadable;
      r.w.reconcile();
      expect(r.deps.withdrawStale).toHaveBeenCalledTimes(1);
      expect(r.w.items()).toHaveLength(1);
    }
  });

  it("a failed admission is retried until it is durable, then never again (Prism #4752 1)", () => {
    const r = rig({ holds: [hold()] });
    r.deps.admitNotice.mockImplementationOnce(() => { throw Error("outbox busy"); });
    r.w.reconcile();
    const retry = r.live().find(t => t.ms === POLICY_RETRY_MS)!;
    expect(retry).toBeTruthy();
    retry.fn();
    r.w.reconcile();
    expect(r.deps.admitNotice).toHaveBeenCalledTimes(2);
    expect(r.deps.admitNotice.mock.calls.map(c => c[1])).toEqual([policyNoticeKey("web-dev", "h1"), policyNoticeKey("web-dev", "h1")]);
  });

  it("a failed sweep is retried on its own; the next readable snapshot cleans up (Prism #4752 2)", () => {
    const r = rig({ holds: [hold()] });
    r.w.reconcile();
    r.setHolds([]);
    r.deps.withdrawStale.mockImplementationOnce(() => { throw Error("outbox busy"); });
    r.w.reconcile();
    const retry = r.live().find(t => t.ms === POLICY_RETRY_MS)!;
    retry.fn();
    expect(r.deps.withdrawStale).toHaveBeenCalledTimes(3);
    expect(r.swept()).toEqual([]);
  });

  it("a restarted watcher sweeps an old hold's notice and tells the new hold (Prism #4752 2)", () => {
    const r = rig({ holds: [hold({ holdId: "h2" })] });
    r.w.reconcile();
    expect(r.swept()).toEqual([policyNoticeKey("web-dev", "h2")]);
    expect(r.deps.admitNotice.mock.calls.map(c => c[1])).toEqual([policyNoticeKey("web-dev", "h2")]);
  });
});

describe("M-4097 P3: the 30-minute reminder", () => {
  it("fires once, 30 minutes after the offer was posted, under that offer", async () => {
    const r = rig({ holds: [hold()] });
    r.offers.set("web-dev", offer());
    r.w.reconcile();
    expect(r.live()).toHaveLength(1);
    expect(r.live()[0]!.ms).toBe(POLICY_REMINDER_MS);
    r.live()[0]!.fn();
    expect(r.deps.remind).toHaveBeenCalledWith("web-dev", offer(), 1);
    r.w.reconcile();
    expect(r.timers).toHaveLength(1); // no new timer for the same offer
    r.timers[0]!.fn();
    expect(r.deps.remind).toHaveBeenCalledTimes(1);
  });

  it("a re-offer starts the 30 minutes again; the old offer's timer is cancelled", () => {
    const r = rig({ holds: [hold()] });
    r.offers.set("web-dev", offer());
    r.w.reconcile();
    r.advance(20 * 60_000);
    r.offers.set("web-dev", offer({ nonce: "n2", postedAt: 1_000_000 + 20 * 60_000 }));
    r.w.reconcile();
    expect(r.timers[0]!.cleared).toBe(true);
    expect(r.live()).toHaveLength(1);
    expect(r.live()[0]!.ms).toBe(POLICY_REMINDER_MS);
  });

  it("after a restart, an offer posted earlier is timed from when it was posted, and one already reminded is not reminded again", () => {
    const r = rig({ holds: [hold()] });
    r.offers.set("web-dev", offer({ postedAt: 1_000_000 - 10 * 60_000 }));
    r.w.reconcile();
    expect(r.live()[0]!.ms).toBe(20 * 60_000);
    const again = rig({ holds: [hold()] });
    again.reminded.add("n1");
    again.offers.set("web-dev", offer());
    again.w.reconcile();
    expect(again.live()).toHaveLength(0);
    const unknown = rig({ holds: [hold()] });
    unknown.offers.set("web-dev", offer({ postedAt: undefined }));
    unknown.w.reconcile();
    expect(unknown.live()[0]!.ms).toBe(POLICY_REMINDER_MS);
  });

  it("no reminder when the offer was answered, replaced or belongs to another hold", () => {
    const r = rig({ holds: [hold()] });
    r.offers.set("web-dev", offer());
    r.w.reconcile();
    const fire = r.live()[0]!.fn;
    r.offers.delete("web-dev");
    fire();
    expect(r.deps.remind).not.toHaveBeenCalled();
    const other = rig({ holds: [hold()] });
    other.offers.set("web-dev", offer({ holdId: "old-hold" }));
    other.w.reconcile();
    expect(other.live()).toHaveLength(0);
    const outside = rig({ holds: [hold()] });
    outside.offers.set("web-dev", offer({ holdId: undefined }));
    outside.w.reconcile();
    expect(outside.live()).toHaveLength(0);
  });

  it("a reminder that certainly was not sent is retried, bounded, and recorded once delivered (Prism #4752 3)", async () => {
    const r = rig({ holds: [hold()] });
    r.offers.set("web-dev", offer());
    r.w.reconcile();
    r.deps.remind.mockResolvedValueOnce("unavailable").mockResolvedValueOnce("unavailable");
    r.live()[0]!.fn(); await Promise.resolve(); await Promise.resolve();
    expect(r.reminded.has("n1")).toBe(false);
    const second = r.live().at(-1)!;
    expect(second.ms).toBe(POLICY_REMINDER_RETRY_MS);
    second.fn(); await Promise.resolve(); await Promise.resolve();
    expect(r.reminded.has("n1")).toBe(false);
    r.live().at(-1)!.fn(); await Promise.resolve(); await Promise.resolve();
    expect(r.deps.remind).toHaveBeenCalledTimes(3);
    expect(r.reminded.has("n1")).toBe(true);
    const spent = rig({ holds: [hold()] });
    spent.offers.set("web-dev", offer());
    spent.w.reconcile();
    spent.deps.remind.mockResolvedValue("unavailable");
    for (let i = 0; i < POLICY_REMINDER_ATTEMPTS; i++) { spent.live().at(-1)!.fn(); await Promise.resolve(); await Promise.resolve(); }
    expect(spent.deps.remind).toHaveBeenCalledTimes(POLICY_REMINDER_ATTEMPTS);
    expect(spent.reminded.has("n1")).toBe(true);
    expect(spent.live()).toHaveLength(POLICY_REMINDER_ATTEMPTS); // no further timer was armed after the last attempt
  });

  it("a send that failed may have landed: it is the one reminder, never posted again (Prism #4752 re-review)", async () => {
    for (const fail of [(r: ReturnType<typeof rig>) => r.deps.remind.mockRejectedValueOnce(Error("response lost")),
      (r: ReturnType<typeof rig>) => r.deps.remind.mockImplementationOnce(() => { throw Error("threw at once"); })]) {
      const r = rig({ holds: [hold()] });
      r.offers.set("web-dev", offer());
      r.w.reconcile();
      fail(r);
      r.live()[0]!.fn(); await Promise.resolve(); await Promise.resolve();
      expect(r.deps.remind).toHaveBeenCalledTimes(1);
      expect(r.reminded.has("n1")).toBe(true);
      expect(r.live()).toHaveLength(1); // the fired timer only: no retry armed
      r.w.reconcile();
      expect(r.timers).toHaveLength(1);
    }
  });

  it("one post at a time; a retry rechecks the hold and the offer", async () => {
    const r = rig({ holds: [hold()] });
    r.offers.set("web-dev", offer());
    r.w.reconcile();
    let finish!: (v: "sent" | "unavailable") => void;
    r.deps.remind.mockImplementationOnce(() => new Promise(res => { finish = res; }));
    const fire = r.live()[0]!.fn;
    fire(); fire();
    expect(r.deps.remind).toHaveBeenCalledTimes(1);
    r.setHolds([]);
    r.w.reconcile();
    finish("unavailable"); await Promise.resolve(); await Promise.resolve();
    expect(r.live()).toHaveLength(0);
  });

  it("the hold ending cancels the reminder", () => {
    const r = rig({ holds: [hold()] });
    r.offers.set("web-dev", offer());
    r.w.reconcile();
    r.setHolds([]);
    r.w.reconcile();
    expect(r.live()).toHaveLength(0);
  });
});

describe("M-4097 P3: the Needs-you item", () => {
  const fb: PolicyFallback = { id: "fb1", holdId: "h1", choices: [{ level: 2, title: "t", text: "x" }] };

  it("an agent that can converse gets the item without choices", () => {
    const r = rig({ holds: [hold({ count: 2 })] });
    r.fallbacks.set("web-dev", fb);
    r.w.reconcile();
    expect(r.w.items()).toEqual([{ agent: "web-dev", holdId: "h1", since: 1_000, expiresAt: 1_000 + 86_400_000, count: 2 }]);
  });

  it("choices appear for a room, an unavailable agent, or P2's fallback, bound to this hold", () => {
    for (const make of [
      (r: ReturnType<typeof rig>) => r.rooms.add("web-dev"),
      (r: ReturnType<typeof rig>) => r.unavailable.add("web-dev"),
      (r: ReturnType<typeof rig>) => r.offers.set("web-dev", offer({ fallback: true })),
    ]) {
      const r = rig({ holds: [hold()] });
      r.fallbacks.set("web-dev", fb);
      make(r);
      r.w.reconcile();
      expect(r.w.items()[0]!.fallback).toEqual(fb);
    }
    const stale = rig({ holds: [hold()] });
    stale.unavailable.add("web-dev");
    stale.fallbacks.set("web-dev", { ...fb, holdId: "old-hold" });
    stale.w.reconcile();
    expect(stale.w.items()[0]!.fallback).toBeUndefined();
  });
});
