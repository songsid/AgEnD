/**
 * M-4220 (user 12-07): a main task that the board finishes by itself is no news on the Tasks page. #4626 had a reason for it, `finished`,
 * and a card that finished overnight kept "1 task card has new replies" up for 15 hours until it was opened. Now:
 *   1. A main task the board finished adds nothing: no card in the answer (the strip and the card's dot), no count (the sidebar).
 *   2. A board that the older release left with such a card unread (finished, never opened) answers nothing once it is opened by this
 *      release: unread is worked out from the history, so nothing stored has to be cleared and the card need not be opened.
 *   3. The other reasons stand as they were, on a finished card too: review, blocked, reply, answer and mention.
 *
 * Isolation: temp databases.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SchedulerDb } from "../src/scheduler/db.js";
import type { Actor, TaskBoard } from "../src/scheduler/task-board.js";
import { UNREAD_REASONS } from "../src/scheduler/task-board-unread.js";

const ANN: Actor = { kind: "person", name: "Ann" };
const LEAD: Actor = { kind: "instance", name: "lead" };
const DEV: Actor = { kind: "instance", name: "dev-a" };
const QA: Actor = { kind: "instance", name: "qa" };

const dirs: string[] = [], dbs: SchedulerDb[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) { try { db.close(); } catch { /* closed */ } }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
function openAt(file: string): TaskBoard {
  const db = new SchedulerDb(file); dbs.push(db);
  db.board.setCommentRouting({ instances: () => ["lead", "dev-a", "qa"], enabled: () => true });
  return db.board;
}
function open(): { board: TaskBoard; file: string } {
  const d = mkdtempSync(join(tmpdir(), "task-board-unread-m4220-")); dirs.push(d);
  const file = join(d, "scheduler.db");
  const board = openAt(file);
  board.unreadFor("Ann");                                     // the floor: nothing before this is news
  return { board, file };
}
function plan(board: TaskBoard, by: Actor = LEAD) {
  const main = board.createCards(by, { cards: [{ title: "Publish the report", assignee: "lead", acceptance: ["a"] }] }).cards[0]!;
  const [draft, review] = board.createCards(by, { parent: main.code, cards: [{ title: "Draft", assignee: "dev-a" }, { title: "Review", assignee: "qa" }] }).cards;
  return { main, draft: draft!, review: review! };
}
function finishBoth(board: TaskBoard, p: ReturnType<typeof plan>) {
  board.moveCard(DEV, p.draft.code, "claimed");
  board.moveCard(DEV, p.draft.code, "done", { result: "drafted" });
  board.moveCard(QA, p.review.code, "claimed");
  board.moveCard(QA, p.review.code, "done", { result: "no blocking issues" });
}
const unread = (board: TaskBoard) => board.unreadFor("Ann").cards.map((u) => [u.id, u.reasons, u.n]);
const lastEntry = (board: TaskBoard, code: string) => board.detail(code).comments.at(-1)!.id;

describe("the reasons", () => {
  it("are the five that ask something of the person, strongest first", () => {
    expect(UNREAD_REASONS).toEqual(["review", "blocked", "reply", "answer", "mention"]);
  });
});

describe("1. a main task the board finished is no news", () => {
  it("no card, no count", () => {
    const { board } = open();
    const p = plan(board);
    finishBoth(board, p);
    expect(board.getCard(p.main.code).status).toBe("done");
    expect(board.unreadFor("Ann")).toEqual({ cards: [], total: 0 });
  });

  it("nor after a reopen and a second finish", () => {
    const { board } = open();
    const p = plan(board);
    finishBoth(board, p);
    board.moveCard(ANN, p.main.code, "claimed", { reason: "one more thing" });
    const extra = board.createCards(ANN, { parent: p.main.code, cards: [{ title: "One more", assignee: "dev-a" }] }).cards[0]!;
    board.moveCard(DEV, extra.code, "claimed");
    board.moveCard(DEV, extra.code, "done", { result: "ok" });
    expect(board.getCard(p.main.code).status).toBe("done");
    expect(board.unreadFor("Ann").total).toBe(0);
  });
});

describe("2. after the upgrade", () => {
  it("a card the older release counted as finished, never opened, is gone with nothing opened", () => {
    const { board, file } = open();
    const p = plan(board);
    board.markRead("Ann", p.main.code);                       // an older mark, from before it finished
    finishBoth(board, p);
    const reopened = openAt(file);                             // the restart onto this release: same database, nothing cleared
    expect(reopened.unreadFor("Ann")).toEqual({ cards: [], total: 0 });
  });
});

describe("3. the other reasons stand", () => {
  it("answer, on a card that then finished: counted once, for the answer only", () => {
    const { board } = open();
    const p = plan(board);
    board.updateCard(ANN, p.main.code, { comment: "How is it going?" });
    board.updateCard(LEAD, p.main.code, { comment: "On it." });
    finishBoth(board, p);
    expect(unread(board)).toEqual([[p.main.code, ["answer"], 1]]);
  });

  it("reply and mention, on a finished card", () => {
    const { board } = open();
    const p = plan(board);
    finishBoth(board, p);
    board.updateCard(ANN, p.main.code, { comment: "Thanks, all good?" });
    board.updateCard(QA, p.main.code, { comment: "Yes", replyTo: lastEntry(board, p.main.code) });
    board.updateCard(DEV, p.main.code, { comment: "@Ann the draft is in the folder" });
    expect(unread(board)).toEqual([[p.main.code, ["reply", "mention"], 2]]);
  });

  it("review: a main task that waits for the person says so", () => {
    const { board } = open();
    const p = plan(board, ANN);
    finishBoth(board, p);
    expect(board.getCard(p.main.code).status).toBe("review");
    expect(unread(board)).toEqual([[p.main.code, ["review"], 1]]);
  });

  it("blocked: a card the person handed out that waits for their answer", () => {
    const { board } = open();
    const p = plan(board, ANN);
    board.moveCard(DEV, p.draft.code, "claimed");
    board.moveCard(DEV, p.draft.code, "blocked", { reason: "which colour?" });
    expect(unread(board)).toEqual([[p.draft.code, ["blocked"], 1]]);
  });
});
