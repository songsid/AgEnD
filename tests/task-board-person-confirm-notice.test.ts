/**
 * The two together: `defaults.task_board.person_confirms_main` (#4625, a main task an agent opens waits for the person to confirm it)
 * and the task news (#4626, the person is told when a main task finishes by itself or waits for them; `defaults.task_board.person_news`,
 * on by default). Each PR tests its own half; this file needs both.
 *
 *   1. On: when the last sub task is done, the agent's main task is in review under Waiting for you, the Notices page says it waits
 *      for the person's confirmation (with what is still missing), and the Tasks unread says it is to confirm. Its agents cannot
 *      finish it, cancel it or take it back from review, so nothing else is told; the person confirming it ends all three.
 *   2. On, with `person_news: false`: it still waits for the person, but no notice is kept.
 *   3. On, with `needs_you.task_board`: FleetManager's Needs you list carries it (Waiting for you), so it is not told a second time.
 *   4. Off (the default): the same main task finishes by itself, and the person is told that instead.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { Scheduler } from "../src/scheduler/index.js";
import type { Actor } from "../src/scheduler/task-board.js";

const ANN: Actor = { kind: "person", name: "Ann" };
const LEAD: Actor = { kind: "instance", name: "lead" };
const DEV: Actor = { kind: "instance", name: "dev-a" };
const dirs: string[] = [], closers: Array<() => void> = [];
afterEach(() => { for (const c of closers.splice(0)) { try { c(); } catch { /* closed */ } } for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

type TaskBoardDefaults = { person_confirms_main?: boolean; person_news?: boolean };

/** A fleet without a chat connection (so the news is a Notice), two instances, and the board attached as the daemon attaches it. */
function fleet(taskBoard: TaskBoardDefaults, extra: Record<string, unknown> = {}) {
  const d = mkdtempSync(join(tmpdir(), "task-board-confirm-notice-")); dirs.push(d);
  vi.stubEnv("AGEND_HOME", d);
  writeFileSync(join(d, "fleet.yaml"), "defaults: {}\ninstances: {}\n");
  const fm = new FleetManager(d);
  const any = fm as any;
  fm.fleetConfig = { ...extra, defaults: { task_board: taskBoard }, instances: { lead: { working_directory: d }, "dev-a": { working_directory: d } } } as never;
  vi.spyOn(fm, "emitSseEvent").mockImplementation(() => {});
  any.ensureDeliveryOutbox();
  const scheduler = new Scheduler(join(d, "scheduler.db"), () => {}, { max_schedules: 100, default_timezone: "UTC", retry_count: 3, retry_interval_ms: 1000 }, () => false);
  any.scheduler = scheduler;
  any.attachTaskBoard(scheduler.db);
  scheduler.db.board.setCommentRouting({ instances: () => ["lead", "dev-a"], enabled: () => true });
  closers.push(() => { void any.needsYou?.stop(); any.taskBoardWaker?.stop(); fm.stormWindow.shutdown(); fm.spawnGate.shutdown(); scheduler.db.close(); });
  return {
    fm, board: scheduler.db.board, notices: () => any.webNoticeStore().view().items as Array<Record<string, any>>,
    /** FleetManager's Needs you list, as the web reads it (`needsYouItems()`): its hub started as the daemon starts it, which reads the list at once. */
    needsYou: () => { any.startNeedsYou(); return fm.needsYouItems(); },
  };
}

/** The lead opens a main task with one definition-of-done item and one sub task; the person reads the board; dev-a does the sub task. */
const run = (f: ReturnType<typeof fleet>) => {
  const main = f.board.createCards(LEAD, { cards: [{ title: "Publish the report", assignee: "lead", acceptance: ["report attached"] }] }).cards[0]!;
  const sub = f.board.createCards(LEAD, { parent: main.code, cards: [{ title: "Draft", assignee: "dev-a" }] }).cards[0]!;
  f.board.unreadFor("Ann");
  f.board.moveCard(DEV, sub.code, "claimed");
  f.board.moveCard(DEV, sub.code, "done", { result: "drafted" });
  return main;
};
const gap = "Not wrapped up yet: 0 of 1 definition-of-done items ticked, no result. lead is asked to fill that in.";

describe("1. on: the agent's main task waits for the person, and they are told so", () => {
  it("in review under Waiting for you, one Task notice saying it waits for their confirmation, and unread to confirm", () => {
    const f = fleet({ person_confirms_main: true });
    const main = run(f);
    expect(f.board.getCard(main.code).status).toBe("review");
    expect(f.board.waitingForPerson().map((w) => w.card.code)).toEqual([main.code]);
    expect(f.notices().map((n) => [n.kind, n.card, n.text])).toEqual([
      ["task", main.code, `🔔 ${main.code} "Publish the report" waits for your confirmation: every sub task is done. ${gap}`],
    ]);
    expect(f.board.unreadFor("Ann").cards.map((u) => [u.id, u.reasons])).toEqual([[main.code, ["review"]]]);
  });

  it("its agents cannot finish it, cancel it or take it back from review: it stays the person's, and nothing more is told", () => {
    const f = fleet({ person_confirms_main: true });
    const main = run(f);
    // Its opener may cancel what it opened, but not once it has gone to the person (#4625 review); nor can anyone else's agent.
    expect(() => f.board.moveCard(LEAD, main.code, "cancelled", { reason: "never mind" })).toThrow(/sent to the person for confirmation: only they cancel it/);
    expect(() => f.board.moveCard(DEV, main.code, "cancelled", { reason: "never mind" })).toThrow();
    // A main task with sub tasks follows them: no agent moves it to done or back to in progress by hand.
    for (const who of [LEAD, DEV]) {
      expect(() => f.board.moveCard(who, main.code, "done", { result: "published" })).toThrow(/its status follows them/);
      expect(() => f.board.moveCard(who, main.code, "claimed")).toThrow(/its status follows them/);
    }
    expect(f.board.getCard(main.code).status).toBe("review");
    expect(f.board.waitingForPerson().map((w) => w.card.code)).toEqual([main.code]);
    expect(f.notices()).toHaveLength(1);
  });

  it("the person confirming it ends it: no longer waiting, and their own move is not told back to them", () => {
    const f = fleet({ person_confirms_main: true });
    const main = run(f);
    f.board.moveCard(ANN, main.code, "done", { comment: "thanks" });
    expect(f.board.getCard(main.code).status).toBe("done");
    expect(f.board.waitingForPerson()).toEqual([]);
    expect(f.notices()).toHaveLength(1);
  });
});

describe("2. on, with the news switched off (person_news: false)", () => {
  it("it still waits for the person, but no notice is kept", () => {
    const f = fleet({ person_confirms_main: true, person_news: false });
    const main = run(f);
    expect(f.board.getCard(main.code).status).toBe("review");
    expect(f.board.waitingForPerson().map((w) => w.card.code)).toEqual([main.code]);
    expect(f.notices()).toEqual([]);
    expect(f.board.unreadFor("Ann").cards.map((u) => [u.id, u.reasons])).toEqual([[main.code, ["review"]]]);
  });
});

describe("3. on, where Needs you lists the board (needs_you.task_board)", () => {
  it("it waits for the person and Needs you lists it, so it is not told a second time", () => {
    const f = fleet({ person_confirms_main: true }, { needs_you: { task_board: true } });
    const main = run(f);
    expect(f.board.getCard(main.code).status).toBe("review");
    expect(f.board.waitingForPerson().map((w) => w.card.code)).toEqual([main.code]);
    // #4763 review: Needs you is where the person is told, so FleetManager's own list must carry the card (not only the board's).
    expect(f.needsYou().filter((i) => i.type === "task").map((i) => [i.reason, i.instance, i.card?.code])).toEqual([["task_review", "lead", main.code]]);
    expect(f.notices()).toEqual([]);
  });
});

describe("4. off (the default)", () => {
  it("the main task finishes by itself, and the person is told so: a notice, and Finished on the Tasks page", () => {
    const f = fleet({});
    const main = run(f);
    expect(f.board.getCard(main.code).status).toBe("done");
    expect(f.board.waitingForPerson()).toEqual([]);
    expect(f.notices().map((n) => [n.kind, n.card, n.text])).toEqual([
      ["task", main.code, `✅ ${main.code} "Publish the report" finished by itself: every sub task is done, and nobody had to confirm it. ${gap}`],
    ]);
    expect(f.board.unreadFor("Ann").cards.map((u) => [u.id, u.reasons])).toEqual([[main.code, ["finished"]]]);
  });
});
