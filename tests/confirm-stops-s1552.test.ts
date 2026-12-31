/** S-1552: what can't be taken back asks once. Needs you's Discard deletes a sub-topic's folder; every "Stop agent" asks in the same words. */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
let p: AppPage, app: any, panel: any, i18n: any, confirmation: any;
beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19280/ui/needs", storage: { agend_tour_done: "1" } });
  (globalThis as any).confirm = undefined;
  app = await import("/assets/app-store.js" as string);
  i18n = await import("/assets/app-i18n.js" as string);
  panel = await import("/ui/js/panel-needs.js" as string);
  confirmation = await import("/assets/ui-confirm.js" as string);
  const nav: any = await import("/assets/app-nav.js" as string); nav.startRouter(p.window);
});
afterAll(async () => { await p.unmount(); p.restore(); delete (globalThis as any).fetch; i18n.setLang("en"); });

const queue = () => confirmation.confirmStore.get().queue;
const button = (label: string) => ([...p.root.querySelectorAll("button")] as any[]).find(b => b.textContent.trim() === label);
async function card(lang: string, over: object = {}) {
  const fetch = vi.fn(async (_url: string, _init: { body: string }) => ({ ok: true, json: async () => ({ ok: true }) })); (globalThis as any).fetch = fetch;
  await p.unmount(); i18n.setLang(lang); panel.claims.set({ acks: {}, prompts: {} });
  app.appStore.set({ ready: true, needsLoaded: true, proposals: [], instances: [], needs: [{ id: "sub-topic:dev-sub1", type: "prompt", instance: "dev", reason: "sub_topic_uncommitted", detail: "", since: Date.now(),
    subTopicPending: { child: "dev-sub1", parent: "dev", title: "Plan", path: "/w/dev-sub1", branch: "sub/dev/plan", files: ["a.txt"], id: "card1", ...over } }] });
  await p.mount(h(panel.NeedsPanel, { route: { panel: "needs" }, navKey: `needs:s1552:${lang}:${JSON.stringify(over)}` })); await settle(4);
  return { fetch, sent: () => fetch.mock.calls.map(([url, init]) => [url, JSON.parse(init.body)]) };
}

it.each([
  ["en", "Discard", "Discard the changes in sub-topic Plan?", "The folder /w/dev-sub1 and its uncommitted changes will be deleted. This can't be undone.", "Discard changes"],
  ["zh-TW", "捨棄", "要捨棄子主題 Plan 的變更嗎？", "資料夾 /w/dev-sub1 和裡面尚未提交的變更都會刪除，無法復原。", "捨棄變更"],
])("%s: Discard asks; Cancel sends nothing, the button sends this card's discard once", async (lang, label, title, message, confirmLabel) => {
  const { sent } = await card(lang);
  fire(button(label), "click"); await settle();
  expect(queue()).toHaveLength(1);
  expect(queue()[0]).toMatchObject({ title, message, confirmLabel, danger: true });
  expect(sent()).toEqual([]);
  confirmation.answerConfirm(queue()[0].id, false); await settle(4);
  expect(sent()).toEqual([]);
  expect(button(label).disabled).toBe(false);
  fire(button(label), "click"); await settle();
  confirmation.answerConfirm(queue()[0].id, true); await settle(4);
  expect(sent()).toEqual([["/ui/sub-topics/pending", { child: "dev-sub1", id: "card1", action: "discard" }]]);
});

it("Keep and Commit act at once: they delete nothing that isn't saved", async () => {
  for (const [label, action] of [["Keep", "keep"], ["Commit to the branch", "commit"]] as const) {
    const { sent } = await card("en", { note: action });
    fire(button(label), "click"); await settle(4);
    expect(queue()).toHaveLength(0);
    expect(sent()).toEqual([["/ui/sub-topics/pending", { child: "dev-sub1", id: "card1", action }]]);
  }
});

// S-1575: the server checks such a folder again and deletes only a clean one, so the question promises no more than that.
it.each([
  ["en", "Discard", "Delete the folder of sub-topic Plan if no changes are left?", "AgEnD couldn't check what /w/dev-sub1 holds, so it checks again first. If changes are left, the folder stays. If not, it's deleted, and this can't be undone.", "Delete if clean"],
  ["zh-TW", "捨棄", "子主題 Plan 的資料夾沒有變更時，要刪除嗎？", "AgEnD 先前無法檢查 /w/dev-sub1 的內容，所以會先再檢查一次。如果還有變更，資料夾會保留。如果沒有，資料夾就會刪除，無法復原。", "沒有變更才刪除"],
])("%s: a folder AgEnD couldn't check: the question says when it is deleted; Cancel sends nothing", async (lang, label, title, message, confirmLabel) => {
  const { sent } = await card(lang, { unchecked: true });
  fire(button(label), "click"); await settle();
  expect(queue()[0]).toMatchObject({ title, message, confirmLabel, danger: true });
  confirmation.answerConfirm(queue()[0].id, false); await settle(4);
  expect(sent()).toEqual([]);
  fire(button(label), "click"); await settle();
  confirmation.answerConfirm(queue()[0].id, true); await settle(4);
  expect(sent()).toEqual([["/ui/sub-topics/pending", { child: "dev-sub1", id: "card1", action: "discard" }]]);
});

it("the three Stop agent places share one question", () => {
  for (const file of ["panel-settings", "panel-chat", "panel-details"]) {
    const src = readFileSync(new URL(`../src/ui/${file}.js`, import.meta.url), "utf8");
    expect(src, file).toContain('import { confirmStopAgent } from "./stop-agent.js";');
    expect(src, file).toMatch(/await confirmStopAgent\(/);
  }
});

it("the Command view's button ends a reply, and says so in the chat's own words", async () => {
  await import("/ui/js/fleet-task-command.js" as string); await import("/ui/js/chat-strings.js" as string);
  for (const [lang, word] of [["en", "Stop reply"], ["zh-TW", "停止回覆"]]) {
    i18n.setLang(lang);
    expect(i18n.t("taskcmd.stop")).toBe(word);
    expect(i18n.t("chat.stopReply")).toBe(word);
  }
});
