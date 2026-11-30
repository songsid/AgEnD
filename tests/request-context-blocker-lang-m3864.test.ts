// M-3864 R3: a blocker that names agents ("Finish the current work for these agents first: m1") rendered the whole
// request-based approvals section blank — request-context-control.js joined the names with lang() it never imported.
import { describe, expect, it } from "vitest";
import { h, page } from "./helpers/app-harness.js";

const { setLang } = await import("/assets/app-i18n.js") as any;
const { RequestContextBlocked, requestContextBlockerText, requestContextBlockerLines } = await import("/ui/js/request-context-control.js") as any;

const working = { id: "busy", kind: "owners", ownerCause: "work", labels: ["m1", "m2"], agents: [{ id: "m1", label: "m1" }, { id: "m2", label: "m2" }], action: "inspect" };

describe("M-3864 R3: the turn-on's blockers name their agents", () => {
  it("in each language, with its own list separator", () => {
    setLang("en");
    expect(requestContextBlockerText(working)).toBe("Finish the current work for these agents first: m1, m2. Wait for them to finish, or restart an agent that stays busy.");
    setLang("zh-TW");
    expect(requestContextBlockerText(working)).toContain("m1、m2");
    setLang("en");
  });

  it("S-272: before the first attempt the section says what an On would wait for (it showed nothing)", async () => {
    setLang("en");
    const p = page();
    await p.mount(h(RequestContextBlocked, { state: { phase: "blocked", attempted: false, everActivated: false, blockers: [working] }, onCheck: () => {} }));
    expect(p.root.textContent).toContain("Turning this on has to wait for these first:");
    expect(p.root.textContent).toContain("Wait for them to finish, or restart an agent that stays busy.");
    await p.unmount();
    await p.mount(h(RequestContextBlocked, { state: { phase: "blocked", attempted: false, everActivated: false, blockers: [{ id: "legacy-pending", kind: "legacy", labels: ["R1"], action: "inspect" }, working] }, onCheck: () => {} }));
    expect(p.root.querySelectorAll('a[href="/ui/fleet/authorizations"]').length).toBe(1);   // one link, for the earlier requests only
    await p.unmount();
    await p.mount(h(RequestContextBlocked, { state: { phase: "blocked", attempted: false, everActivated: false, blockers: [working] }, onCheck: () => {} }));
    expect(p.root.querySelectorAll('a[href="/ui/fleet/authorizations"]').length).toBe(0);   // busy agents: their own links, not Authorizations
    await p.unmount();
    await p.mount(h(RequestContextBlocked, { state: { phase: "off", attempted: false, everActivated: false, blockers: [] }, onCheck: () => {} }));
    expect(p.root.textContent).toBe("");                                                   // nothing in the way: nothing shown
    await p.unmount();
  });
  it("S-272: each earlier-ticket blocker says what settles it, in both languages; an older server's plain legacy keeps its line", () => {
    setLang("en");
    expect(requestContextBlockerText({ id: "legacy-pending", kind: "legacy", labels: ["R1"] })).toBe("Decide these earlier contact requests first, in Fleet → Authorizations: R1.");
    expect(requestContextBlockerText({ id: "legacy-inflight", kind: "legacy", labels: ["R2"] })).toMatch(/^These earlier approved messages are still being delivered: R2\. This clears by itself/);
    expect(requestContextBlockerText({ id: "legacy-unsettled", kind: "legacy", labels: ["R4", "R5"] })).toMatch(/can't tell whether they happened: R4, R5\. They can't be settled from this page yet/);
    expect(requestContextBlockerText({ id: "legacy-deliveries", kind: "legacy", labels: ["lead → worker"] })).toMatch(/^These earlier messages are being sent right now: lead → worker\./);
    expect(requestContextBlockerText({ id: "legacy", kind: "legacy", labels: ["R9"] })).toBe("Resolve these earlier held messages first: R9.");
    setLang("zh-TW");
    expect(requestContextBlockerText({ id: "legacy-unsettled", kind: "legacy", labels: ["R4", "R5"] })).toContain("R4、R5");
    expect(requestContextBlockerText({ id: "legacy-pending", kind: "legacy", labels: ["R1"] })).toBe("請先在「Fleet → 授權」決定這些先前的聯絡申請：R1。");
    setLang("en");
  });
  it("M-3897: Retire, Withdraw and Acknowledge each name their item; being sent waits", async () => {
    setLang("en");
    expect(requestContextBlockerText({ id: "legacy-retire:R4", kind: "legacy", labels: ["R4"], action: "retire" })).toBe("This earlier request has no readable delivery record, so AgEnD can't tell whether it happened: R4. Retire it to stop waiting for it.");
    expect(requestContextBlockerText({ id: "legacy-withdraw:d1", kind: "legacy", labels: ["lead → worker"], action: "withdraw" })).toBe("This earlier message is still waiting to be sent: lead → worker. Withdraw it, or wait until it is delivered.");
    expect(requestContextBlockerText({ id: "legacy-deliveries", kind: "legacy", labels: ["lead → worker"] })).toMatch(/^These earlier messages are being sent right now: lead → worker\. This clears by itself/);
    const uncertain = { id: "legacy-uncertain:d2:" + "a".repeat(64), kind: "legacy", labels: ["lead → worker"], action: "acknowledge" };
    expect(requestContextBlockerText(uncertain)).toBe("Earlier messages AgEnD couldn't confirm: lead → worker.");
    const p = page();
    await p.mount(h(RequestContextBlocked, { state: { phase: "blocked", attempted: false, everActivated: false, canChange: true,
      blockers: [{ id: "legacy-retire:R4", kind: "legacy", labels: ["R4"], action: "retire" }, { id: "legacy-withdraw:d1", kind: "legacy", labels: ["lead → worker"], action: "withdraw" }, uncertain] },
      onCheck: () => {}, onResolve: () => {} }));
    expect([...p.root.querySelectorAll("button")].map((b: any) => b.textContent.trim())).toEqual(["Acknowledge", "Retire", "Withdraw", "Check again"]);   // M-3963: the unconfirmed list keeps its button on its row
    await p.unmount();
    setLang("zh-TW");
    expect(requestContextBlockerText(uncertain)).toBe("無法確認是否送達的先前訊息：lead → worker。");
    await p.mount(h(RequestContextBlocked, { state: { phase: "blocked", attempted: true, everActivated: false, canChange: true,
      blockers: [uncertain] }, onCheck: () => {}, onResolve: () => {} }));
    expect([...p.root.querySelectorAll("button")].map((b: any) => b.textContent.trim())).toEqual(["確認已看過", "重新檢查"]);
    await p.unmount();
    expect(requestContextBlockerText({ id: "legacy-retire:R4", kind: "legacy", labels: ["R4"], action: "retire" })).toBe("這筆先前的申請沒有可讀取的送出紀錄，AgEnD 無法判斷是否已經發生：R4。選「不再等候」就不會再等它。");
    setLang("en");
  });
  it("M-3963: a busy agent's line names what it is still doing, and 'previous rules' says what that means", async () => {
    const busy = { ...working, labels: ["Lead", "Worker"], agents: [{ id: "lead", label: "Lead", reasons: ["turn"] }, { id: "worker", label: "Worker", reasons: ["not-running", "queued-input"] }] };
    setLang("en");
    // A stopped agent has nothing to finish: its own line, not "wait for these agents to finish".
    setLang("en");
    expect(requestContextBlockerLines(busy)).toEqual(["Finish the current work for these agents first: Lead (working on a reply). Wait for them to finish, or restart an agent that stays busy.",
      "Not running: Worker. Start it, or confirm you don't need it."]);
    setLang("zh-TW");
    expect(requestContextBlockerLines(busy)).toEqual(["請先等這些 Agent 完成目前的工作：Lead（正在回覆）。請等它們完成，或重新啟動一直忙碌的 Agent。", "未在執行：Worker（啟動它，或確認不需要它）。"]);
    // Only stopped agents: no "wait for these agents" line at all; one starting up still waits.
    expect(requestContextBlockerLines({ ...busy, agents: [busy.agents[1]] })).toEqual(["未在執行：Worker（啟動它，或確認不需要它）。"]);
    expect(requestContextBlockerLines({ ...busy, agents: [{ id: "w", label: "Worker", reasons: ["not-running", "starting"] }] })).toEqual(["請先等這些 Agent 完成目前的工作：Worker（未在執行、啟動中）。請等它們完成，或重新啟動一直忙碌的 Agent。"]);
    const p = page();
    await p.mount(h(RequestContextBlocked, { state: { phase: "blocked", attempted: false, everActivated: false, blockers: [busy] }, onCheck: () => {} }));
    expect(p.root.textContent).toContain("未在執行：Worker（啟動它，或確認不需要它）。");
    expect(p.root.textContent).toContain("開啟之前不會有任何變更：Agent 之間的聯絡仍照你現在的聯絡設定。");
    await p.unmount();
    setLang("en");
  });
  it("M-3963: earlier unconfirmed results render as one neutral list, a row per pair with its count, and one Acknowledge all", async () => {
    const all = { id: "legacy-uncertain-all:" + "a".repeat(64), kind: "legacy", labels: [], count: 4, action: "acknowledge" };
    const pairs = [{ id: "legacy-uncertain:0123456789abcdef:" + "b".repeat(64), kind: "legacy", labels: ["Juniper → Beacon"], count: 1, latestAt: "2026-11-25T00:00:00.000Z", action: "acknowledge" },
      { id: "legacy-uncertain:fedcba9876543210:" + "c".repeat(64), kind: "legacy", labels: ["Atlas → Beacon"], count: 3, latestAt: "2026-11-20T08:30:00.000Z", action: "acknowledge" }];
    const resolved: any[] = [];
    for (const language of ["en", "zh-TW"]) {
      setLang(language);
      const p = page();
      await p.mount(h(RequestContextBlocked, { state: { phase: "blocked", attempted: false, everActivated: false, canChange: true, blockers: [all, ...pairs] }, onCheck: () => {}, onResolve: (b: any) => resolved.push(b.id) }));
      const rows = [...p.root.querySelectorAll(".request-context-uncertain-list > li")].map((li: any) => li.querySelector("span").textContent);
      expect(rows).toHaveLength(2);   // the count and newest end sit on their own line under the pair
      expect(p.root.querySelectorAll(".request-context-uncertain-when")).toHaveLength(2);
      expect(rows[0]).toMatch(language === "en" ? /^Juniper → Beacon1 message · latest / : /^Juniper → Beacon1 則 · 最近 /);
      expect(rows[1]).toMatch(language === "en" ? /^Atlas → Beacon3 messages · latest / : /^Atlas → Beacon3 則 · 最近 /);
      expect(p.root.textContent).toContain(language === "en" ? "AgEnD couldn't confirm the agent received them. Nothing is resent" : "AgEnD 無法確認 Agent 已收到。不會重送");
      expect(p.root.textContent).not.toMatch(/unknown result|結果不明/);
      expect([...p.root.querySelectorAll("button")].map((b: any) => b.textContent.trim())).toEqual(language === "en"
        ? ["Acknowledge all (4)", "Acknowledge", "Acknowledge", "Check again"] : ["全部確認已看過（4 則）", "確認已看過", "確認已看過", "重新檢查"]);
      (p.root.querySelector(".request-context-uncertain .request-context-actions button") as any).click();
      (p.root.querySelectorAll(".request-context-uncertain-list button")[1] as any).click();
      await p.unmount();
    }
    expect(resolved).toEqual([all.id, pairs[1].id, all.id, pairs[1].id]);
    setLang("en");
  });
  it("Prism #4638: past 32 pairs, a 'more pairs' row says how many pairs and messages it covers, with its own Acknowledge", async () => {
    const more = { id: "legacy-uncertain-more:" + "d".repeat(64), kind: "legacy", labels: [], count: 8, pairs: 8, latestAt: "2026-11-01T00:07:00.000Z", action: "acknowledge" };
    const pair = { id: "legacy-uncertain:0123456789abcdef:" + "b".repeat(64), kind: "legacy", labels: ["Atlas → Beacon"], count: 3, action: "acknowledge" };
    for (const [language, text] of [["en", /^8 more pairs \(shown after you acknowledge the ones above\)8 messages · latest /], ["zh-TW", /^另外 8 組（確認上面的之後會列出）8 則 · 最近 /]] as const) {
      setLang(language);
      const p = page();
      await p.mount(h(RequestContextBlocked, { state: { phase: "blocked", attempted: false, everActivated: false, canChange: true, blockers: [pair, more] }, onCheck: () => {}, onResolve: () => {} }));
      const rows = [...p.root.querySelectorAll(".request-context-uncertain-list > li")];
      expect(rows).toHaveLength(2);expect((rows[1] as any).querySelector("span").textContent).toMatch(text);
      expect((rows[1] as any).querySelector("button")).toBeTruthy();
      await p.unmount();
    }
    setLang("en");
  });
  it("the blocked section renders them (it was blank)", async () => {
    setLang("en");
    const p = page();
    await p.mount(h(RequestContextBlocked, { state: { phase: "blocked", attempted: true, everActivated: false, blockers: [working] }, onCheck: () => {} }));
    expect(p.root.textContent).toContain("Finish the current work for these agents first: m1, m2.");
    await p.unmount();
  });
});
