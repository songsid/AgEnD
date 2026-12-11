import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { DispatcherLiveness, livenessSettings, type AssigneeFacts, type LivenessCard } from "../src/dispatcher-liveness.js";
import { SchedulerDb } from "../src/scheduler/db.js";

const minute = 60_000;
const start = Date.UTC(2026, 11, 11);
const settings = livenessSettings({ defaults: { task_board: { liveness: { prompt_minutes: 2, quiet_minutes: 3 } } } });
const promptText = "[Request liveness] reviewer has been waiting at a prompt for 2 min, and your request to it still needs a reply. A person has to answer that prompt; it's listed under Needs you. Don't resend your request.";
const quietText = "[Request liveness] reviewer has been quiet for 3 min, and your request to it still needs a reply. You can ask it how it's going with send_to_instance or wake it with wake_instance. Don't resend your request.";

let dir: string;
let outbox: DeliveryOutbox;
let scheduler: SchedulerDb;
let sequence: number;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);
  dir = mkdtempSync(join(tmpdir(), "request-liveness-"));
  outbox = new DeliveryOutbox(join(dir, "delivery.db"), "manager");
  scheduler = new SchedulerDb(join(dir, "scheduler.db"));
  sequence = 0;
});
afterEach(() => {
  scheduler?.close();
  outbox?.close();
  rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

function admit(sender: string, target: string, cid: string, requiresReply: boolean, kind = "fleet_inbound") {
  const id = String(++sequence);
  return outbox.admit({
    operationId: id, sourceKey: id, sourceInstance: sender, sourceDaemonBootId: sender,
    targetInstance: target, kind, correlationId: cid,
    payload: { type: kind, content: "private subject", meta: { requires_reply: String(requiresReply) } },
  }).delivery;
}

function deliver(id: string, outcome: "delivered" | "failed" = "delivered") {
  const row = outbox.claimNext("manager", target => target, new Set(), item => item.deliveryId === id);
  expect(row?.deliveryId).toBe(id);
  const { targetInstance: target, attemptNo } = row!;
  expect(outbox.begin(id, target, attemptNo, {
    backend: "codex", windowId: "@test", transcriptPath: null, transcriptOffset: null,
    transcriptSessionId: null, submissionMode: "idle_submit",
  })).toBe("begun");
  expect(outbox.complete(id, target, attemptNo, outcome)).toBe(true);
}

function rig(isInstance: (name: string) => boolean = () => true) {
  const cards: LivenessCard[] = [];
  const facts: AssigneeFacts = { process: "running", execution: { state: "idle", since: start } };
  const sent: string[] = [];
  const backgroundBusy = vi.fn(async (_target: string) => false);
  const deps = {
    settings: () => settings, plannedRestart: () => false, startedAt: () => start - 10 * minute,
    claimedCards: () => cards, facts: (name: string) => name === "reviewer" ? facts : null,
    backgroundBusy, isInstance,
    deliver: vi.fn((to: string, content: string, key: string) => {
      if (outbox.admitSystemNotice(to, key, content)) sent.push(content);
      return true;
    }),
    withdraw: (key: string) => outbox.withdrawWaitingNotices(key, item => item === key, "withdrawn").length,
    noticeState: (key: string) => outbox.noticeStateByKey(key),
    ledger: scheduler.liveness,
    requests: { waits: () => outbox.requestLivenessWaits(), ledger: scheduler.requestLiveness },
    log: () => {},
  };
  return { cards, facts, sent, backgroundBusy, deps, sweep: new DispatcherLiveness(deps) };
}

it("notifies once at the prompt threshold even while the request is queued, then withdraws on recovery", async () => {
  const r = rig();
  r.facts.prompt = { since: start };
  const request = admit("sender", "reviewer", "review", true);
  admit("sender", "reviewer", "also-waiting", true);
  admit("observer", "reviewer", "has-a-correlation-id", false);
  expect(outbox.openReplyObligations("reviewer")).toEqual([]);
  vi.setSystemTime(start + 2 * minute - 1);
  await r.sweep.tick();
  expect(r.sent).toEqual([]);
  vi.setSystemTime(start + 2 * minute);
  await r.sweep.tick();
  expect(r.sent).toEqual([promptText]);
  const episode = scheduler.requestLiveness.listOpen()[0]!;
  expect(episode.dispatcher).toBe("sender");
  expect(scheduler.liveness.listOpen()).toEqual([]);

  deliver(request.deliveryId);
  scheduler.close();
  scheduler = new SchedulerDb(join(dir, "scheduler.db"));
  const restarted = new DispatcherLiveness({ ...r.deps, ledger: scheduler.liveness,
    requests: { ...r.deps.requests, ledger: scheduler.requestLiveness } });
  await restarted.tick();
  expect(r.sent).toEqual([promptText]);
  expect(r.deps.deliver).toHaveBeenCalledTimes(1);
  r.facts.prompt = null;
  await restarted.tick();
  expect(outbox.noticeStateByKey(episode.noticeKey!)).toBe("cancelled");
  expect(scheduler.requestLiveness.listOpen()).toEqual([]);
});

it("waits the quiet threshold after delivery and withdraws an undelivered notice when the reply is admitted", async () => {
  const r = rig();
  const request = admit("sender", "reviewer", "review", true);
  vi.setSystemTime(start + 5 * minute);
  await r.sweep.tick();
  expect(r.sent).toEqual([]);
  deliver(request.deliveryId);
  vi.setSystemTime(start + 8 * minute - 1);
  await r.sweep.tick();
  expect(r.sent).toEqual([]);
  vi.setSystemTime(start + 8 * minute);
  await r.sweep.tick();
  expect(r.sent).toEqual([quietText]);
  const episode = scheduler.requestLiveness.listOpen()[0]!;
  admit("reviewer", "sender", "review", false);
  await r.sweep.tick();
  expect(outbox.noticeStateByKey(episode.noticeKey!)).toBe("cancelled");
  expect(scheduler.requestLiveness.listOpen()).toEqual([]);
});

it("suppresses quiet for background work and rechecks obligations after the probe", async () => {
  const r = rig();
  deliver(admit("sender", "reviewer", "review", true).deliveryId);
  vi.setSystemTime(start + 3 * minute);
  r.backgroundBusy.mockResolvedValueOnce(true).mockImplementationOnce(async () => {
    admit("reviewer", "sender", "review", false);
    return false;
  });
  await r.sweep.tick();
  await r.sweep.tick();
  expect(r.backgroundBusy).toHaveBeenCalledTimes(2);
  expect(r.sent).toEqual([]);
});

it("covers the wait with a claimed card for the same pair and ignores failed requests and broadcasts", async () => {
  const r = rig();
  const request = admit("sender", "reviewer", "review", true);
  admit("broadcast-sender", "reviewer", "broadcast", true, "broadcast");
  r.cards.push({ uuid: "card", code: "M-1", title: "Review", assignee: "reviewer",
    dispatcher: { kind: "instance", name: "sender" }, claimedAt: start, updatedAt: start });
  r.facts.prompt = { since: start };
  vi.setSystemTime(start + 2 * minute);
  await r.sweep.tick();
  expect(r.sent).toHaveLength(1);
  expect(r.sent[0]).toMatch(/^\[Task board\] M-1/);
  expect(scheduler.requestLiveness.listOpen()).toEqual([]);

  r.cards.pop();
  deliver(request.deliveryId, "failed");
  await r.sweep.tick();
  expect(r.sent).toHaveLength(1);
});

it.each(["prompt", "quiet"])("keeps a %s notice from a non-instance sender", async kind => {
  const r = rig(name => name !== "agend-hub");
  const request = admit("agend-hub", "reviewer", "person-request", true);
  if (kind === "prompt") r.facts.prompt = { since: start };
  else deliver(request.deliveryId);
  vi.setSystemTime(start + 4 * minute);
  expect(outbox.requestLivenessWaits()).toEqual([{
    sender: "agend-hub", target: "reviewer", deliveredAt: kind === "prompt" ? null : start,
  }]);

  await r.sweep.tick();
  expect(r.deps.deliver).not.toHaveBeenCalled();
  expect(scheduler.requestLiveness.listOpen()).toEqual([]);
});

it("ignores a pending request when its reply arrived before the sweep", async () => {
  const r = rig();
  r.facts.prompt = { since: start };
  const request = admit("sender", "reviewer", "early-answer", true);
  admit("reviewer", "sender", "early-answer", false);
  vi.setSystemTime(start + 4 * minute);
  expect(outbox.get(request.deliveryId)?.state).toBe("queued");

  await r.sweep.tick();
  expect(r.deps.deliver).not.toHaveBeenCalled();
  expect(scheduler.requestLiveness.listOpen()).toEqual([]);
});
