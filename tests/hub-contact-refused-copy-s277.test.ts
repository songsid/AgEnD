import { describe, expect, it } from "vitest";
import { tForLocale } from "../src/locale.js";

// S-277 / M-3983 (the user's wording decision): the Hub answer turn's contact refusal states only what is enforced, a
// per-turn fence on contact tools. It never claims that what the asker shared stays with this agent (not data isolation).
describe("S-277: the Hub-turn contact refusal says only what is enforced", () => {
  it("en and zh-TW: the user's wording, without the isolation claim", () => {
    expect(tForLocale("en", "hub.contactRefused")).toBe("Not sent: this turn is answering a Hub question, so it can't contact other agents. Messages to other agents work again once this answer turn ends, or, if background work is still running, once that work and the turn after it end.");
    expect(tForLocale("zh-TW", "hub.contactRefused")).toBe("沒有送出：這一輪正在回答 Hub 提問，所以不能聯絡其他 Agent。這一輪回答結束後，就能再聯絡其他 Agent。如果還有背景工作在跑，要等那份工作和下一輪都結束。");
    const en = tForLocale("en", "hub.contactRefusedFor", "q-7"), zh = tForLocale("zh-TW", "hub.contactRefusedFor", "q-7");
    expect(en).toContain("Not sent: this turn is answering Hub question q-7, so it can't contact other agents.");
    expect(zh).toContain("沒有送出：這一輪正在回答 Hub 提問 q-7，所以不能聯絡其他 Agent。");
    // M-4281: since #5011 the limit outlasts a turn that left background work running: no "from your next turn" promise.
    expect(en).toContain("If background work for this question is still running, it lifts when that work and the turn after it end.");
    expect(zh).toContain("如果這個提問還有背景工作在跑，要等那份工作和下一輪都結束才會解除。");
    expect(en).not.toContain("from your next turn");
    expect(zh).not.toMatch(/從下一輪起|；/);
    for (const s of [en, zh, tForLocale("en", "hub.contactRefused"), tForLocale("zh-TW", "hub.contactRefused")]) {
      expect(s).not.toMatch(/stays with this agent|只留在這個 Agent/);
    }
  });
});
