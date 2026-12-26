/**
 * M-5665: kiro questions with more than 20 options, on real 3.3.0 and 3.14.0 screens
 * (tests/fixtures/kiro-long-question-5665). The chat's pages are tests/chat-costly-choice-confirm-m5654.test.ts.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readKiroQuestionCard } from "../src/backend/kiro.js";
import { remoteCardAction, remoteCardChatView, remoteCardPrompt } from "../src/remote-card-prompt.js";

const pane = (name: string) => readFileSync(new URL(`./fixtures/kiro-long-question-5665/${name}.pane.txt`, import.meta.url), "utf8");
const numbered = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix} ${String(i + 1).padStart(2, "0")}`);

describe.each(["3.3.0", "3.14.0"])("kiro %s", version => {
  it.each([["options-25-rows-120", "host", 25], ["options-45-rows-120", "file", 45]] as const)("%s: every option is read, its title without kiro's column spacing", (name, prefix, count) => {
    const card = readKiroQuestionCard(pane(`${version}-${name}`))!;
    expect(card.options.map(o => o.title)).toEqual(numbered(prefix, count));
    expect(card).toMatchObject({ page: "options", cursor: 0, freeText: true });
  });

  it("45 options: the third page of the chat offers 41 to 45, each its own answer", () => {
    const view = remoteCardChatView(remoteCardPrompt("x", readKiroQuestionCard(pane(`${version}-options-45-rows-120`))!, "x"), { page: 3 });
    const answers = view.choices.filter(c => c.action.startsWith("opt-"));
    expect(answers.map(c => c.label)).toEqual([41, 42, 43, 44, 45].map(n => `${n}. file ${n}`));
    expect(answers.map(c => remoteCardAction(c.action))).toEqual([41, 42, 43, 44, 45].map(n => ({ kind: "option", n })));
  });

  it("25 sub-options fit AgEnD's default window, and come in pages too", () => {
    const card = readKiroQuestionCard(pane(`${version}-suboptions-25-rows-36`))!;
    expect(card.page).toBe("suboptions");
    expect(card.options.map(o => [o.title, o.checked])).toEqual(numbered("part", 25).map(title => [title, true]));
    const view = remoteCardChatView(remoteCardPrompt("x", card, "x"), { page: 2 });
    expect(view.choices.some(c => c.action === "sub-23" && c.label.endsWith("part 23"))).toBe(true);
    expect(view.choices.length).toBeLessThanOrEqual(25);
  });

  it("a list cut by the window is not read: no buttons on a part of the question", () => {
    expect(readKiroQuestionCard(pane(`${version}-options-25-rows-36`))).toBeNull();
  });
});
