/**
 * M-5654: in Discord and Telegram a choice that spends usage credits, or carries a chat to another account, takes a
 * second tap. The first tap shows what happens (the words the dashboard asks with) and answers nothing; only the
 * confirm button on that step answers. Also in chat: the plan hint beside each choice, a way to answer in words that
 * says how, and every option of a long list. Clicks go through the fleet's real callback dispatch.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claudeUsageCreditsPrompt } from "../src/backend/claude-usage-credits.js";
import { claudeAccountOwnerCard } from "../src/backend/claude-code.js";
import type { RemoteQuestionCard } from "../src/backend/types.js";
import { FleetManager } from "../src/fleet-manager.js";
import { setLocale } from "../src/locale.js";
import type { RemoteCardOutcome } from "../src/remote-card-answer.js";

const CREDITS = () => claudeUsageCreditsPrompt(readFileSync(new URL("./fixtures/claude-2.1.332-usage-credits-consent-dialog.pane.txt", import.meta.url), "utf8"))!.card;
const question = (over: Partial<RemoteQuestionCard> = {}): RemoteQuestionCard => ({
  kind: "question", identity: "id-1", title: "Question", question: "Which one?", page: "options", freeText: false, cursor: 0, typed: null, rowWidth: 80,
  options: [{ n: 1, title: "First", recommended: false, description: null }, { n: 2, title: "Second", recommended: false, description: null }], ...over,
});
const many = (count: number, over: Partial<RemoteQuestionCard> = {}) =>
  question({ options: Array.from({ length: count }, (_, i) => ({ n: i + 1, title: `choice ${i + 1}`, recommended: false, description: null })), ...over });

let dir: string;
let clock: number;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agend-m5654-"));
  clock = 1_000_000;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
});
afterEach(() => { vi.restoreAllMocks(); setLocale("en"); rmSync(dir, { recursive: true, force: true }); });

type Choice = { id: string; label: string };
function setup(platform: "discord" | "telegram" = "telegram") {
  const id = `${platform}-main`;
  const adapter = {
    id, type: platform,
    sendText: vi.fn().mockResolvedValue({ messageId: "n", chatId: "fleet-group" }),
    notifyAlert: vi.fn().mockResolvedValue({ messageId: "card-msg", chatId: "fleet-group", threadId: "worker-topic" }),
    editAlert: vi.fn().mockResolvedValue(undefined),
    editMessageRemoveButtons: vi.fn().mockResolvedValue(undefined),
    editMessage: vi.fn().mockResolvedValue(undefined),
  } as any;
  const fm = new FleetManager(dir);
  fm.fleetConfig = {
    defaults: {},
    channels: [{ id, type: platform, mode: "topic", group_id: "fleet-group", bot_token_env: "T", access: { mode: "locked", allowed_users: ["alice", "bob"], admin_users: ["alice"] } }],
    instances: { worker: { topic_id: "worker-topic", working_directory: dir } },
  } as any;
  fm.adapter = adapter;
  (fm as any).adapters?.set?.(id, adapter);
  fm.worlds.set(id, { id, adapter, groupId: "fleet-group", channelConfig: fm.fleetConfig!.channels![0], accessManager: { isAllowed: (u: string) => u === "alice" || u === "bob" } } as any);
  vi.spyOn(fm as any, "isFleetAdmin").mockImplementation((user: unknown) => user === "alice");
  vi.spyOn(fm as any, "getInstanceAdapterId").mockReturnValue(id);
  const answer = vi.fn(async (_identity: string, _action: unknown): Promise<RemoteCardOutcome> => ({ outcome: "answered" }));
  fm.lifecycle.daemons.set("worker", { answerRemoteCard: answer, repostRemoteCard: vi.fn() } as any);
  const posted = () => adapter.notifyAlert.mock.calls.at(-1)[1] as { message: string; choices: Choice[] };
  /** What the message shows now: its last edit, or the post. */
  const shown = () => (adapter.editAlert.mock.calls.at(-1)?.[2] ?? posted()) as { message: string; choices: Choice[] };
  const nonce = () => /^card-answer:([0-9a-f]{32}):/.exec(posted().choices[0]!.id)![1]!;
  const press = async (callbackData: string, userId = "alice") => {
    const data = { callbackData, chatId: "fleet-group", threadId: "worker-topic", messageId: "card-msg", userId, username: userId, ack: vi.fn() };
    await (fm as any).receiveAdapterCallback(data, id, adapter, () => true);
    return data;
  };
  const labelled = (label: string) => {
    const hit = shown().choices.find(c => c.label === label);
    if (!hit) throw new Error(`no button "${label}" in ${JSON.stringify(shown().choices.map(c => c.label))}`);
    return hit.id;
  };
  return { fm, adapter, answer, posted, shown, nonce, press, labelled };
}

describe.each(["discord", "telegram"] as const)("M-5654 a choice that spends usage credits, in %s", platform => {
  it("one tap spends nothing: it shows what happens, and the confirm button answers", async () => {
    const { fm, adapter, answer, shown, press, labelled } = setup(platform);
    await fm.postRemoteCard("worker", CREDITS());
    await press(labelled("2. Continue with Fable 5.2"));
    expect(answer).not.toHaveBeenCalled();
    expect(adapter.editMessageRemoveButtons).not.toHaveBeenCalled();
    expect(shown().message).toBe([
      "❓ worker is asking you:",
      "Keep worker on Fable 5.2?",
      "worker's replies may be billed to usage credits, separate from your plan.",
      "Nothing has been chosen yet. Confirm below, or go back to the answers.",
    ].join("\n"));
    expect(shown().choices.map(c => c.label)).toEqual(["Continue on credits", "↩ Back"]);
    clock += 5_000;
    await press(labelled("Continue on credits"));
    expect(answer).toHaveBeenCalledTimes(1);
    expect(answer).toHaveBeenCalledWith(CREDITS().identity, { kind: "option", n: 2 });
    expect(adapter.editMessageRemoveButtons).toHaveBeenCalledWith("fleet-group", "card-msg", expect.stringContaining("✅ alice answered: Continue with Fable 5.2"), "worker-topic");
  });
});

describe("M-5654 Claude's account question", () => {
  it.each([["1. Exit Claude Code", "Exit Claude Code? The agent stops until someone starts it again.", 1],
    ["2. Copy to", "Its history becomes visible to that account", 2]] as const)("%s takes a second tap", async (button, says, n) => {
    const card = claudeAccountOwnerCard(readFileSync(new URL("./fixtures/claude-2.1.339-account-m4238/dialog.pane.txt", import.meta.url), "utf8"))!;
    const { fm, answer, posted, shown, press } = setup();
    await fm.postRemoteCard("worker", card);
    await press(posted().choices.find(c => c.label.startsWith(button))!.id);
    expect(answer).not.toHaveBeenCalled();
    expect(shown().message).toContain(says);
    clock += 5_000;
    await press(shown().choices[0]!.id);
    expect(answer).toHaveBeenCalledWith(card.identity, { kind: "option", n });
  });
});

describe("M-5660 Claude's upgrade choice", () => {
  it("takes a second tap", async () => {
    const card = CREDITS();
    card.options.push({ n: 3, title: "Upgrade to Max or Ultra", recommended: false, description: null, row: 2, role: "upgrade" });
    const { fm, answer, shown, press, labelled } = setup();
    await fm.postRemoteCard("worker", card);
    await press(labelled("3. Upgrade to Max or Ultra"));
    expect(answer).not.toHaveBeenCalled();
    expect(shown().message).toContain("A bigger plan costs more");
    clock += 5_000;
    await press(labelled("Go to upgrade"));
    expect(answer).toHaveBeenCalledWith(card.identity, { kind: "option", n: 3 });
  });
});

describe.each([["discord", 2000], ["telegram", 4096]] as const)("M-5654 an approval too long for one message, in %s", (platform, limit) => {
  const confirmation = { title: "Sure?", message: "This matters.", confirmLabel: "Do it" };
  const approval = (over: Partial<RemoteQuestionCard> = {}) => question({
    approval: true, question: "rm " + "x".repeat(limit), freeText: true, options: [
      { n: 1, title: "Yes", recommended: false, description: null, confirmation },
      { n: 2, title: "Always", recommended: false, description: null },
      { n: 3, title: "No", recommended: false, description: null, confirmation },
    ], ...over });

  it("the first post offers only the refusal; no hidden answer, confirm or typed-answer button works, and the dashboard keeps them all", async () => {
    const { fm, adapter, answer, posted, nonce, press } = setup(platform);
    await fm.postRemoteCard("worker", approval());
    expect(posted()).toMatchObject({ clippedApproval: true, choices: [{ label: "3. No" }] });
    for (const action of ["opt-1", "yes-1", "opt-2", "words", "skip"]) {
      await press(`card-answer:${nonce()}:${action}`);
      clock += 5_000;
    }
    expect(adapter.editAlert).not.toHaveBeenCalled();
    expect(answer).not.toHaveBeenCalled();
    expect(fm.listWebPrompts()[0]!.actions.map(a => a.id)).toEqual(expect.arrayContaining(["opt-1", "opt-2", "opt-3"]));
  });

  it("the refusal's own confirm step and the way back stay limited, and it can still be chosen", async () => {
    const { fm, answer, shown, press, labelled } = setup(platform);
    await fm.postRemoteCard("worker", approval());
    await press(labelled("3. No"));
    expect(shown().choices.map(c => c.label)).toEqual(["Do it", "↩ Back"]);
    await press(labelled("↩ Back"));
    expect(shown()).toMatchObject({ clippedApproval: true, choices: [{ label: "3. No" }] });
    await press(labelled("3. No"));
    clock += 5_000;
    await press(labelled("Do it"));
    expect(answer).toHaveBeenCalledWith("id-1", { kind: "option", n: 3 });
  });

  it("with more than 20 options, the refusal on page 2 can be reached, and no page offers another answer", async () => {
    const options = Array.from({ length: 25 }, (_, i) => ({ n: i + 1, title: i === 24 ? "No" : `Allow ${i + 1}`, recommended: false, description: null }));
    const { fm, answer, posted, shown, nonce, press, labelled } = setup(platform);
    await fm.postRemoteCard("worker", approval({ options }));
    expect(posted()).toMatchObject({ clippedApproval: true, choices: [{ label: "21–25 ▶" }] });
    await press(labelled("21–25 ▶"));
    expect(shown()).toMatchObject({ clippedApproval: true });
    expect(shown().choices.map(c => c.label)).toEqual(["25. No", "◀ 1–20"]);
    clock += 5_000;
    for (const action of ["opt-1", "opt-22", "words", "skip"]) await press(`card-answer:${nonce()}:${action}`);
    expect(answer).not.toHaveBeenCalled();
    await press(labelled("25. No"));
    expect(answer).toHaveBeenCalledWith("id-1", { kind: "option", n: 25 });
  });

  it("a confirm step that is itself too long offers no confirm button, and a forged confirm answers nothing", async () => {
    const card = approval({ question: "Run it?" });
    card.options[0]!.confirmation = { ...confirmation, message: "y".repeat(limit) };
    const { fm, answer, posted, shown, nonce, press, labelled } = setup(platform);
    await fm.postRemoteCard("worker", card);
    expect(posted()).not.toHaveProperty("clippedApproval");
    await press(labelled("1. Yes"));
    expect(shown()).toMatchObject({ clippedApproval: true, choices: [{ label: "↩ Back" }] });
    clock += 5_000;
    await press(`card-answer:${nonce()}:yes-1`);
    expect(answer).not.toHaveBeenCalled();
    await press(labelled("↩ Back"));
    expect(shown().choices.map(c => c.label)).toEqual(["3. No"]);
    await press(`card-answer:${nonce()}:opt-2`);
    expect(answer).not.toHaveBeenCalled();
  });

  it("a hint that makes the chat's text too long counts too", async () => {
    const card = approval({ question: "?" });
    card.options[1]!.hint = "uses your plan";
    const { fm, posted } = setup(platform);
    await fm.postRemoteCard("worker", card);
    const spare = limit - fm.listWebPrompts()[0]!.text.length;
    await fm.postRemoteCard("worker", { ...card, identity: "id-2", question: "z".repeat(spare + 1) });
    expect(fm.listWebPrompts().at(-1)!.text.length).toBe(limit);          // the card's own text fits exactly
    expect(posted().message.length).toBeGreaterThan(limit);
    expect(posted().choices.map(c => c.label)).toEqual(["3. No"]);
  });

  it("a short approval, and a long question that approves nothing, keep every button", async () => {
    const { fm, posted } = setup(platform);
    await fm.postRemoteCard("worker", approval({ question: "Run it?" }));
    expect(posted().choices.map(c => c.label)).toEqual(expect.arrayContaining(["1. Yes", "2. Always", "3. No"]));
    await fm.postRemoteCard("worker", approval({ identity: "id-2", approval: undefined }));
    expect(posted().choices.map(c => c.label)).toEqual(expect.arrayContaining(["1. Yes", "2. Always", "3. No"]));
  });
});

describe("M-5654 the confirm step", () => {
  it("Back shows the answers again, as posted; the plan's choice still takes one tap", async () => {
    const { fm, answer, posted, shown, press, labelled } = setup();
    await fm.postRemoteCard("worker", CREDITS());
    await press(labelled("2. Continue with Fable 5.2"));
    clock += 5_000;
    await press(labelled("↩ Back"));
    expect(shown().message).toBe(posted().message);
    expect(shown().choices).toEqual(posted().choices);
    expect(answer).not.toHaveBeenCalled();
    await press(labelled("1. Switch to Opus 5.5 and continue"));
    expect(answer).toHaveBeenCalledWith(CREDITS().identity, { kind: "option", n: 1 });
  });

  it("a double tap that lands on the confirm button as it appears does not confirm", async () => {
    const { fm, answer, press, labelled } = setup();
    await fm.postRemoteCard("worker", CREDITS());
    await press(labelled("2. Continue with Fable 5.2"));
    clock += 200;
    await press(labelled("Continue on credits"));
    expect(answer).not.toHaveBeenCalled();
    clock += 2_000;
    await press(labelled("Continue on credits"));
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it("a confirm press without its step on the message answers nothing: it shows the step", async () => {
    const { fm, adapter, answer, shown, nonce, press } = setup();
    await fm.postRemoteCard("worker", CREDITS());
    await press(`card-answer:${nonce()}:yes-2`);
    expect(answer).not.toHaveBeenCalled();
    expect(shown().choices.map(c => c.label)).toEqual(["Continue on credits", "↩ Back"]);
    adapter.editAlert.mockClear();
    // A confirm press for a choice that has no confirmation is not one of ours.
    await press(`card-answer:${nonce()}:yes-1`);
    expect(answer).not.toHaveBeenCalled();
    expect(adapter.editAlert).not.toHaveBeenCalled();
  });

  it("only who may answer can open or confirm it", async () => {
    const { fm, adapter, answer, press, labelled } = setup();
    await fm.postRemoteCard("worker", CREDITS());
    const refused = await press(labelled("2. Continue with Fable 5.2"), "bob");
    expect(refused.ack.mock.calls[0]![0]).toEqual(expect.any(String));
    expect(adapter.editAlert).not.toHaveBeenCalled();
    await press(labelled("2. Continue with Fable 5.2"));
    clock += 5_000;
    await press(labelled("Continue on credits"), "bob");
    expect(answer).not.toHaveBeenCalled();
  });

  it("a step that could not be shown chooses nothing and says so; the card stays answerable", async () => {
    const { fm, adapter, answer, nonce, press, labelled } = setup();
    adapter.editAlert.mockRejectedValueOnce(new Error("rate limited"));
    await fm.postRemoteCard("worker", CREDITS());
    const data = await press(labelled("2. Continue with Fable 5.2"));
    expect(data.ack).toHaveBeenNthCalledWith(1, "Couldn't update this card, so nothing was chosen. Try again, or answer under Needs you in the dashboard.");
    clock += 5_000;
    await press(`card-answer:${nonce()}:yes-2`);
    expect(answer).not.toHaveBeenCalled();
    clock += 5_000;
    await press(`card-answer:${nonce()}:yes-2`);
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it("an adapter that can't edit its message never answers it on one tap", async () => {
    const { fm, adapter, answer, press, labelled } = setup();
    adapter.editAlert = undefined;
    await fm.postRemoteCard("worker", CREDITS());
    const data = await press(`${labelledId(adapter, "2. Continue with Fable 5.2")}`);
    expect(data.ack.mock.calls[0]![0]).toContain("nothing was chosen");
    expect(answer).not.toHaveBeenCalled();
    void labelled;
  });

  it("answered on the dashboard while the step is being shown: the message ends as answered, not as live buttons", async () => {
    const { fm, adapter, answer, nonce, press, labelled } = setup();
    vi.spyOn(fm as any, "projectWebPrompt").mockReturnValue({ kind: "answer" });
    await fm.postRemoteCard("worker", CREDITS());
    let land!: () => void;
    const order: string[] = [];
    adapter.editAlert.mockImplementation(() => new Promise<void>(resolve => { land = () => { order.push("step"); resolve(); }; }));
    adapter.editMessageRemoveButtons.mockImplementation(async () => { order.push("ended"); });
    const pressing = press(labelled("2. Continue with Fable 5.2"));
    await vi.waitFor(() => expect(adapter.editAlert).toHaveBeenCalled());
    await fm.clickWebPrompt("worker", nonce(), "opt-1", undefined, true);
    expect(answer).toHaveBeenCalledWith(CREDITS().identity, { kind: "option", n: 1 });
    land();
    await pressing;
    expect(order.at(-1)).toBe("ended");
    expect(answer).toHaveBeenCalledTimes(1);
  });

  it("a secret in the choice's words is masked on the step too", async () => {
    const { fm, shown, press, labelled } = setup();
    const secret = "sk-ant-api03-" + "a".repeat(40);
    await fm.postRemoteCard("worker", question({ webOnly: true, noSkip: true, options: [{ n: 1, title: "Go on", recommended: false, description: null,
      confirmation: { title: `Use ${secret}`, message: `It uses ${secret}.`, confirmLabel: `Use ${secret}` } }] }));
    await press(labelled("1. Go on"));
    expect(shown().choices).toHaveLength(2);
    expect(JSON.stringify(shown())).not.toContain(secret);
  });

  it("the dashboard keeps its own confirmation, and is never offered the chat's step buttons", async () => {
    const { fm, nonce } = setup();
    await fm.postRemoteCard("worker", CREDITS());
    const web = (fm as any).pendingNonceButtons.get(nonce()).web;
    expect(web.actions.map((a: { id: string }) => a.id)).toEqual(["opt-1", "opt-2"]);
    expect(web.actions[1].confirmation.confirmLabel).toBe("Continue on credits");
    for (const action of ["yes-2", "options", "page-1", "words"]) expect((await fm.clickWebPrompt("worker", nonce(), action, undefined, true)).status).toBe(400);
  });

  it("zh-TW", async () => {
    setLocale("zh-TW");
    const { fm, shown, press, labelled } = setup();
    await fm.postRemoteCard("worker", CREDITS());
    await press(labelled("2. Continue with Fable 5.2"));
    expect(shown().message).toContain("讓 worker 繼續用 Fable 5.2？");
    expect(shown().message).toContain("目前還沒有選擇任何答案。請在下方確認，或返回選項。");
    expect(shown().choices.map(c => c.label)).toEqual(["繼續（用點數）", "↩ 返回"]);
  });
});

const labelledId = (adapter: any, label: string) => (adapter.notifyAlert.mock.calls.at(-1)[1].choices as Choice[]).find(c => c.label === label)!.id;

describe("M-5654 what the chat shows of a card", () => {
  it("each choice says what it means for the plan; the dashboard, which shows it under the button, doesn't repeat it", async () => {
    const { fm, posted, nonce } = setup();
    await fm.postRemoteCard("worker", CREDITS());
    expect(posted().message).toContain("1. Switch to Opus 5.5 and continue — Uses your plan\n2. Continue with Fable 5.2 — Billed to usage credits, separate from your plan");
    expect((fm as any).pendingNonceButtons.get(nonce()).web.text).not.toContain("Uses your plan");
  });

  it.each([["a card with Skip", {}], ["a card without Skip (Muse)", { noSkip: true as const, typeOnRow: true as const }]])("%s that takes a typed answer says how, and its button does too", async (_name, over) => {
    const { fm, adapter, answer, posted, press, labelled } = setup();
    await fm.postRemoteCard("worker", question({ freeText: true, ...over }));
    expect(posted().message).toContain("To answer in your own words, reply to this message. A message that isn't a reply doesn't answer the question.");
    const data = await press(labelled("✍️ Answer in words"));
    expect(data.ack).toHaveBeenNthCalledWith(1, "Reply to the question's message and write your answer there.");
    expect(answer).not.toHaveBeenCalled();
    expect(adapter.editAlert).not.toHaveBeenCalled();
    await press(labelled("1. First"));
    expect(answer).toHaveBeenCalledWith("id-1", { kind: "option", n: 1 });
  });

  it("a card without a typed answer offers no such button", async () => {
    const { fm, posted } = setup();
    await fm.postRemoteCard("worker", question());
    expect(posted().choices.map(c => c.label)).toEqual(["1. First", "2. Second", "⏭ Skip"]);
    expect(posted().message).not.toContain("own words");
  });

  it("more than 20 options come 20 at a time, each answerable, never more than Discord's 25 buttons", async () => {
    const { fm, answer, posted, shown, nonce, press, labelled } = setup("discord");
    await fm.postRemoteCard("worker", many(45, { freeText: true }));
    expect(posted().choices.map(c => c.label)).toEqual([...Array.from({ length: 20 }, (_, i) => `${i + 1}. choice ${i + 1}`), "21–40 ▶", "✍️ Answer in words", "⏭ Skip"]);
    expect(posted().message).toContain("Answers 1–20 of 45");
    expect(posted().message).not.toContain("choice 21");
    await press(labelled("21–40 ▶"));
    expect(shown().choices).toHaveLength(24);
    expect(shown().choices.map(c => c.label)).toEqual(expect.arrayContaining(["◀ 1–20", "41–45 ▶", "21. choice 21", "40. choice 40"]));
    await press(labelled("41–45 ▶"));
    expect(shown().message).toContain("Answers 41–45 of 45");
    await press(labelled("43. choice 43"));
    expect(answer).toHaveBeenCalledWith("id-1", { kind: "option", n: 43 });
    void nonce;
  });

  it("20 options stay on one page; the dashboard offers every option of a longer card", async () => {
    const { fm, posted, nonce } = setup();
    await fm.postRemoteCard("worker", many(20));
    expect(posted().choices).toHaveLength(21);
    expect(posted().message).not.toContain("Answers 1–20");
    await fm.postRemoteCard("worker", many(21));
    expect((fm as any).pendingNonceButtons.get(nonce()).web.actions.map((a: { id: string }) => a.id)).toEqual([...Array.from({ length: 21 }, (_, i) => `opt-${i + 1}`), "skip"]);
  });

  it("Back from the confirm step of an option on a later page returns to that page", async () => {
    const { fm, shown, press, labelled } = setup();
    const card = many(25);
    card.options[21]!.confirmation = { title: "Use 22?", message: "It costs.", confirmLabel: "Use it" };
    await fm.postRemoteCard("worker", card);
    await press(labelled("21–25 ▶"));
    await press(labelled("22. choice 22"));
    expect(shown().choices.map(c => c.label)).toEqual(["Use it", "↩ Back"]);
    await press(labelled("↩ Back"));
    expect(shown().message).toContain("Answers 21–25 of 25");
  });
});
