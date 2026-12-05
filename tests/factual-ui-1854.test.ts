/**
 * #1854 rank 9: factual corrections in the web UI, no policy change.
 * - The stuck timeout shown when none is set is the detector's own default, 10 minutes (DEFAULT_STUCK_TIMEOUT_MS) — in
 *   General, an agent's inherited value, the config default and the hang notification (hang-button-security.test.ts).
 * - Directions: web settings are under Web (not General); the section is "Connections" (no "Connections & Bots");
 *   a loosening change is confirmed in chat (General topic) or on the host, not "in General".
 * - The public-link hint no longer says "No preview exposure": previews get their own temporary tunnel unless
 *   web.preview_on_public_link is false.
 * - Needs you does not promise Discord: a fleet with no chat connection is told only "it shows here".
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { page, h, type AppPage } from "./helpers/app-harness.js";
import { DEFAULT_STUCK_TIMEOUT_MS } from "../src/daemon.js";
import { DEFAULT_HANG_DETECTOR } from "../src/config.js";
// @ts-expect-error — a JS module of the app, with no types
import { HANG_TIMEOUT_DEFAULT_MINUTES, agentForm } from "../src/ui/settings-model.js";

const src = (f: string) => readFileSync(join(process.cwd(), "src", f), "utf8");

describe("#1854 rank 9: the stuck timeout's default is 10 minutes everywhere it is shown", () => {
  it("the UI constant and the config default are the detector's DEFAULT_STUCK_TIMEOUT_MS", () => {
    expect([HANG_TIMEOUT_DEFAULT_MINUTES * 60_000, DEFAULT_HANG_DETECTOR.timeout_minutes * 60_000]).toEqual([DEFAULT_STUCK_TIMEOUT_MS, DEFAULT_STUCK_TIMEOUT_MS]);
    expect(DEFAULT_STUCK_TIMEOUT_MS).toBe(10 * 60_000);
  });
  it("an agent with nothing set shows 10; a fleet default or its own value still wins", () => {
    expect([agentForm({}, {}).hang, agentForm({}, { hang_detector: { timeout_minutes: 7 } }).hang,
      agentForm({ hang_detector: { timeout_minutes: 3 } }, { hang_detector: { timeout_minutes: 7 } }).hang]).toEqual(["10", "7", "3"]);
  });
  it("General's form, its baseline and the agent dialog's inherited display use the constant, not a literal 15", () => {
    const settings = src("ui/panel-settings.js"), dialogs = src("ui/settings-dialogs.js");
    expect([
      /hang: String\(hang\.timeout_minutes \?\? HANG_TIMEOUT_DEFAULT_MINUTES\)/.test(settings),
      /timeout_minutes: hang\.timeout_minutes \?\? HANG_TIMEOUT_DEFAULT_MINUTES \}/.test(settings),
      /hang_detector\.timeout_minutes\) \?\? HANG_TIMEOUT_DEFAULT_MINUTES\)/.test(dialogs),
      /\?\? 15\b/.test(settings + dialogs + src("ui/settings-model.js")),
    ]).toEqual([true, true, true, false]);
  });
});

let p: AppPage;
let i18n: any, app: any, N: any;
beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19280/ui/needs", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });
  i18n = await import("/assets/app-i18n.js");
  app = await import("/assets/app-store.js");
  await import("/ui/js/settings-strings.js");
  await import("/ui/js/panel-log.js");
  N = await import("/ui/js/panel-needs.js");
});
afterAll(() => { i18n.setLang("en"); p.restore(); delete (globalThis as any).fetch; });
beforeEach(async () => { await p.unmount(); i18n.setLang("en"); });

describe("#1854 rank 9: directions and claims in Settings and Log", () => {
  const both = (key: string) => { i18n.setLang("en"); const en = i18n.t(key); i18n.setLang("zh-TW"); const zh = i18n.t(key); i18n.setLang("en"); return [en, zh]; };
  // M-4053 (Ridge #5): Help named retired sections (Connections for keys, General, Web), "Apply changes" and a wait "in
  // chat". It names today's sections, Save, what saves at once, and that loosening access waits for a Fleet admin.
  it("Settings help names the current sections and Save, never the retired ones", () => {
    const help = (lang: string) => { i18n.setLang(lang); const all = ["help1", "help2", "help3", "help4", "help5", "help6"].map((k) => i18n.t(`settings.${k}`)).join("\n"); i18n.setLang("en"); return all; };
    const en = help("en"), zh = help("zh-TW");
    for (const word of ["AI accounts & keys", "Chat & connections", "Access & security", "Web dashboard", "Save", "Fleet admin", "save at once"]) expect(en).toContain(word);
    for (const word of ["Connections:", "General:", "Web:", "Apply changes", "Review changes", "in chat", "web chat"]) expect(en).not.toContain(word);
    expect(en).toMatch(/Access & security: .*public link/);
    for (const word of ["AI 帳號與金鑰", "聊天與連線", "存取與安全", "網頁儀表板", "「儲存」", "Fleet 管理員", "立即儲存"]) expect(zh).toContain(word);
    expect(zh).not.toMatch(/(^|\n|。)(連線|一般|網頁)：/);   // a retired section named at the start of an item or sentence
    for (const word of ["套用變更", "檢查變更", "在聊天中確認", "網頁聊天", "管理者"]) expect(zh).not.toContain(word);
    expect(zh).toMatch(/存取與安全：.*公開連結/);
  });
  it("the access hint names the Connections section that exists", () => {
    const [en, zh] = both("settings.accessMovedHint");
    expect([en.includes("Connections & Bots"), en.includes("under Connections."), zh.includes("連線與機器人"), zh.includes("「連線」")]).toEqual([false, true, false, true]);
  });
  // #3326 D1 (decision 721ca0c3, "never guide users to type a host command"): where it waits is General in Telegram or
  // Discord, or the dashboard's own card (Apply now, or the authenticator code) — never "on the host".
  it("a loosening change waits for a fleet admin in General or on the dashboard's card, never \"on the host\" — Web's lead and the Log's wait", () => {
    const [lead, leadZh] = both("settings.webLead"), [wait, waitZh] = both("log.enabling");
    expect([lead.includes("in General in Telegram or Discord, or here on the dashboard where its card offers that"), wait.includes("the confirmation card says where")]).toEqual([true, true]);
    expect([leadZh.includes("在 Telegram 或 Discord 的 General，或在儀表板上卡片提供確認的地方"), waitZh.includes("確認卡片上有說明確認方式")]).toEqual([true, true]);
    expect([lead, wait, leadZh, waitZh].some(s => /on the host|主機上確認/.test(s))).toBe(false);
    // #3354 review F1: the card is at the top on a desk but at the bottom on a phone — no position in the words.
    expect([wait, waitZh].some(s => /above|below|上方|下方/.test(s))).toBe(false);
  });
  it("the public-link hint says previews get their own tunnel (no false \"No preview exposure\")", () => {
    const [en, zh] = both("settings.publicLinkHint");
    expect([en.includes("No preview exposure"), en.includes("web.preview_on_public_link"), zh.includes("不公開 preview"), zh.includes("web.preview_on_public_link")]).toEqual([false, true, false, true]);
  });
  it("M-4051: the public-link hint says what each signed-in role can do, never that every link user is a full admin", () => {
    const [en, zh] = both("settings.publicLinkHint");
    // Prism #4686: the admin's tools over the link stop short of what stays on the AgEnD computer or needs its own address,
    // and a fixed address may reopen the link by itself after a restart.
    expect([/full web-admin|link users have|same rights/.test(en), en.includes("a fleet admin gets the dashboard's admin tools"),
      en.includes("except a few that stay on the AgEnD computer or need the dashboard's own address"), en.includes("by itself after a restart when the fixed address is set to reopen"),
      en.includes("a guest (only while guest sign-in is on) gets only the chats guest access allows"),
      /登入者具有完整網頁管理權限|權限和在這裡相同/.test(zh), zh.includes("Fleet 管理員可使用儀表板的管理功能"), zh.includes("但少數操作須在 AgEnD 電腦上或從儀表板本身的網址進行"),
      zh.includes("重新啟動後也會自行開啟"), zh.includes("訪客（須開啟訪客登入）只能使用訪客權限允許的聊天")]).toEqual([false, true, true, true, true, false, true, true, true, true]);
  });
});

describe("#1854 rank 9: Needs you, empty, with and without a chat connection", () => {
  it("the phone note names no single platform, and a web-only fleet is told to keep this page", () => {
    const pick = (k: string) => { i18n.setLang("en"); const en = i18n.t(k); i18n.setLang("zh-TW"); const zh = i18n.t(k); i18n.setLang("en"); return en + " | " + zh; };
    expect([pick("needs.notifyMobile").includes("Discord"), pick("needs.notifyMobileWeb")]).toEqual([false,
      "On a phone, open this page to see what needs you. | 在手機上請打開這個頁面查看等你處理的事。"]);
    expect(/tn\(connections > 0 \? "notifyMobile" : "notifyMobileWeb"\)/.test(src("ui/panel-needs.js"))).toBe(true);
  });
  const mount = () => p.mount(h(N.NeedsPanel, { route: { panel: "needs" }, navKey: "needs:|1|en" }));
  const hint = () => (p.root.querySelector(".empty") as any)?.textContent ?? "";
  for (const [connections, want, wantZh] of [
    [0, "When an agent waits for you, it shows here.", "Agent 在等你時，會出現在這裡。"],
    [null, "When an agent waits for you, it shows here.", "Agent 在等你時，會出現在這裡。"],
    [2, "When an agent waits for you, it shows here — and in your chat app's General.", "Agent 在等你時，會出現在這裡——也會出現在聊天 app 的 General。"],
  ] as const) {
    it(`connections: ${connections} → ${connections ? "points at General" : "only here"}, never "Discord"`, async () => {
      app.appStore.set({ ready: true, needsLoaded: true, needs: [], instances: [], connections });
      await mount();
      const en = hint();
      await p.unmount(); i18n.setLang("zh-TW"); await mount();     // a standalone panel reads the language when it renders
      const zh = hint();
      expect([en.includes(want), en.includes("Discord"), zh.includes(wantZh), zh.includes("Discord")]).toEqual([true, false, true, false]);
    });
  }
});
