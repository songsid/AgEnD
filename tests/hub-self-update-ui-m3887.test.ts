/**
 * M-3887 S2: Administration → Overview → "AgEnD on this Hub" (hub-self-update.js). The versions, the pre-flight line, the
 * read-only "Don't update during" windows with where they are set, the outage before any press, and the card's answers:
 * only the configured administrator (canPress) sees buttons; Update now asks first and sends now + confirm (when-idle on a
 * Hub-only host); a refused pre-flight shows the failing check; nothing is drawn on an older Hub or client. en and zh-TW.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
let ui: any, words: any, C: any;
const pages: AppPage[] = [];
beforeAll(async () => {
  const p = page(); ui = await import("/ui/js/hub-self-update.js"); words = await import("/assets/app-i18n.js"); C = await import("/assets/ui-confirm.js"); p.restore();
});
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } C.confirmStore.set({ queue: [] }); vi.restoreAllMocks(); });
const OK_PREFLIGHT = { ok: true, class: "self", checks: [] };
const offered = { state: "offered", version: "2.4.3" };
const view = (over: any = {}) => ({ ok: true, canPress: true, current: "2.4.2", offer: { version: "2.4.3", channel: "beta" }, recommended: null, checkedAt: Date.UTC(2026, 11, 6, 2),
  checkFailed: false, preflight: OK_PREFLIGHT, progress: null, card: offered, hubOnly: false, pause: [], ...over });
async function mount(language = "en", client: any = {}) {
  const p = page({ url: "http://127.0.0.1/ui/hub/admin", storage: { agend_lang: language } }); pages.push(p); words.setLang(language, { store: false });
  (globalThis as any).confirm = undefined;                  // the tests answer the app's own question themselves
  const c = { hubSelfUpdateV1: true, hubUpdate: vi.fn(async () => view()), checkHubUpdate: vi.fn(async () => view()), answerHubUpdate: vi.fn(async (b: any) => ({ ok: true, card: { ...offered, state: "waiting-idle" }, body: b })), ...client };
  await p.mount(h(ui.HubSelfUpdateCard, { client: c })); await settle(10);
  return { p, c };
}
const text = (p: AppPage, sel: string) => p.root.querySelector(sel)?.textContent ?? null;
const buttons = (p: AppPage) => [...p.root.querySelectorAll(".hub-self-update-actions button")].map((b: any) => b.textContent);
const press = async (p: AppPage, label: string) => {
  const b = [...p.root.querySelectorAll(".hub-self-update-actions button")].find((x: any) => x.textContent === label);
  expect(b).toBeTruthy(); fire(b, "click"); await settle(6);
};

it.each([
  ["en", "AgEnD on this Hub", "v2.4.3 (beta line)", "Don't update during", "Mon, Wed 09:00–18:00", "Sat 22:00–06:00", "Change these times on the Hub's computer, in its own AgEnD Settings → Update.", ["Update now", "Update when idle", "Pick a time", "Not now"]],
  ["zh-TW", "這個 Hub 上的 AgEnD", "v2.4.3（beta 版本線）", "這些時段不更新", "週一、週三 09:00–18:00", "週六 22:00–06:00", "要修改這些時段，請到 Hub 這台電腦自己的 AgEnD「設定 → 更新」。", ["立即更新", "閒置時更新", "選擇時間", "稍後再說"]],
])("%s: the versions, the pause windows read-only with where they are set, the outage, and the buttons", async (language, title, available, pauseTitle, first, second, where, labels) => {
  const pause = [{ days: [3, 1], from: "09:00", to: "18:00" }, { days: [6], from: "22:00", to: "06:00" }];
  const { p } = await mount(language, { hubUpdate: vi.fn(async () => view({ pause })) });
  expect(text(p, "h3")).toBe(title);
  expect(text(p, ".hub-self-update-versions")).toContain("v2.4.2");
  expect(text(p, ".hub-self-update-versions")).toContain(available);
  expect(text(p, ".hub-self-update-pause")).toContain(pauseTitle);
  expect([...p.root.querySelectorAll(".hub-self-update-pause-list li")].map((li: any) => li.textContent)).toEqual([first, second]);
  expect(text(p, ".hub-self-update-pause-title")).toBe(pauseTitle);
  expect(text(p, ".hub-self-update-pause-where")).toBe(where);
  expect(p.root.querySelector(".hub-self-update-pause input, .hub-self-update-pause select, .hub-self-update-pause button")).toBeNull();   // read-only
  expect(p.root.querySelector(".hub-self-update-outage")).not.toBeNull();
  expect(buttons(p)).toEqual(labels);
  expect(p.root.querySelector(".hub-self-update-readonly")).toBeNull();
});

it.each([["en", "None"], ["zh-TW", "沒有"]])("%s: no pause windows says so", async (language, none) => {
  const { p } = await mount(language);
  expect(text(p, ".hub-self-update-pause-title")).not.toMatch(/[:：]$/);
  expect(text(p, ".hub-self-update-pause-none")).toBe(none);
  expect(p.root.querySelector(".hub-self-update-pause-list")).toBeNull();
});

it.each([["en", "Only the Hub's first administrator can update it."], ["zh-TW", "只有 Hub 的第一位管理員可以更新。"]])("%s: another Hub administrator (canPress false) reads it: no buttons, no Check, no \"can update itself\", and the read-only line where the buttons would be", async (language, line) => {
  const { p } = await mount(language, { hubUpdate: vi.fn(async () => view({ canPress: false, pause: [{ days: [0], from: "08:00", to: "09:00" }] })) });
  expect(buttons(p)).toEqual([]);
  expect(p.root.querySelector(".hub-self-update-checked button")).toBeNull();
  expect(p.root.querySelector(".hub-self-update-preflight")).toBeNull();
  expect(text(p, ".hub-self-update-readonly")).toBe(line);
  // Directly after the outage note (the actions row's place), before the pause list.
  const kids = [...p.root.querySelector(".hub-self-update-card").childNodes].filter((n: any) => n.nodeType === 1).map((n: any) => n.className);
  const ro = kids.findIndex((k: string) => k.includes("hub-self-update-readonly"));
  expect(kids[ro - 1]).toContain("hub-self-update-outage");
  expect(kids[ro + 1]).toContain("hub-self-update-pause");
  expect(text(p, ".hub-self-update-pause-list li")).toBe(language === "en" ? "Sun 08:00–09:00" : "週日 08:00–09:00");
});

it("a reader still sees a failing pre-flight (only the all-clear line is the presser's)", async () => {
  const preflight = { ok: false, class: "self", pressHere: true, checks: [{ id: "P5", ok: false, code: "disk-low", detail: "1 GB free" }] };
  const { p } = await mount("en", { hubUpdate: vi.fn(async () => view({ canPress: false, preflight })) });
  expect(p.root.querySelector(".hub-self-update-preflight.warn")).not.toBeNull();
});

it("while an update runs, Check for updates is disabled", async () => {
  const { p } = await mount("en", { hubUpdate: vi.fn(async () => view({ progress: { stage: "downloading", version: "2.4.3" }, card: { ...offered, state: "updating" } })) });
  expect(text(p, ".hub-self-update-status")).toBe("Downloading v2.4.3…");
  expect(p.root.querySelector(".hub-self-update-checked button").disabled).toBe(true);
});

it("nothing running: Check for updates is enabled", async () => {
  const { p } = await mount("en");
  expect(p.root.querySelector(".hub-self-update-checked button").disabled).toBe(false);
});

it("Update now asks first; No sends nothing, Yes sends now + confirm with a fresh key", async () => {
  const { p, c } = await mount();
  await press(p, "Update now");
  let q = C.confirmStore.get().queue;
  expect(q).toHaveLength(1);
  expect(q[0].title).toBe("Update the Hub to v2.4.3?");
  expect(q[0].confirmLabel).toBe("Update the Hub");
  expect(q[0].message.endsWith("Agents' work on other Fleets is not affected.")).toBe(true);
  C.answerConfirm(q[0].id, false); await settle(6);
  expect(c.answerHubUpdate).not.toHaveBeenCalled();
  await press(p, "Update now");
  q = C.confirmStore.get().queue; C.answerConfirm(q[0].id, true); await settle(10);
  expect(c.answerHubUpdate).toHaveBeenCalledTimes(1);
  const body = c.answerHubUpdate.mock.calls[0][0];
  expect(body).toMatchObject({ action: "now", confirm: "update-agend" });
  expect(body.key).toMatch(/^hu-/);
});

it("on a Hub-only host Update now is the card's when-idle (it starts at once) and Update when idle is not offered", async () => {
  const { p, c } = await mount("en", { hubUpdate: vi.fn(async () => view({ hubOnly: true })) });
  expect(buttons(p)).toEqual(["Update now", "Pick a time", "Not now"]);
  await press(p, "Update now");
  // It starts at once, so it asks in Update now's words and button, though it sends when-idle (Fable #4867 note 2).
  const q = C.confirmStore.get().queue;
  expect(q[0].confirmLabel).toBe("Update the Hub");
  expect(q[0].message.startsWith("The Hub restarts now.")).toBe(true);
  C.answerConfirm(q[0].id, true); await settle(10);
  expect(c.answerHubUpdate.mock.calls[0][0]).toMatchObject({ action: "when-idle" });
  expect(c.answerHubUpdate.mock.calls[0][0].confirm).toBeUndefined();
});

it("Not now needs no question; a refused pre-flight shows the failing check in the card", async () => {
  const preflight = { ok: false, class: "self", pressHere: true, checks: [{ id: "P5", ok: false, code: "disk-low", detail: "1 GB free" }] };
  let reads = 0;   // the read after the refusal stays open, so what is shown is the refusal's own pre-flight
  const { p, c } = await mount("en", { hubUpdate: vi.fn(() => (reads++ ? new Promise(() => {}) : Promise.resolve(view()))),
    answerHubUpdate: vi.fn(async () => ({ ok: false, status: 412, code: "preflight", preflight })) });
  await press(p, "Not now");
  expect(C.confirmStore.get().queue).toHaveLength(0);
  expect(c.answerHubUpdate.mock.calls[0][0]).toMatchObject({ action: "not-now" });
  await settle(10);
  expect(p.root.querySelector(".hub-self-update-preflight.warn")).not.toBeNull();
});

it.each([
  ["a 404 (an older Hub)", { hubUpdate: vi.fn(async () => ({ ok: false, status: 404 })) }],
  ["a 403 (not a Hub administrator)", { hubUpdate: vi.fn(async () => ({ ok: false, status: 403 })) }],
  ["an older client", { hubSelfUpdateV1: undefined }],
])("nothing is drawn: %s", async (_why, client) => {
  const { p } = await mount("en", client);
  expect(p.root.querySelector(".hub-self-update")).toBeNull();
});

it("the module is served by the Hub, and imports nothing from the fleet dashboard", async () => {
  const { readFileSync } = await import("node:fs");
  const compose = readFileSync(new URL("../src/hub/http/compose.ts", import.meta.url), "utf8");
  expect(compose.slice(compose.indexOf("HUB_UI_MODULES ="), compose.indexOf("]);", compose.indexOf("HUB_UI_MODULES =")))).toContain('"hub-self-update.js"');
  const src = readFileSync(new URL("../src/ui/hub-self-update.js", import.meta.url), "utf8");
  for (const m of src.matchAll(/from\s+"([^"]+)"/g)) expect(m[1].startsWith("/assets/") || m[1].startsWith("./hub-")).toBe(true);
});

it.each([["en", "v2.4.2 · Up to date", "agend rollback <version>", "Settings → Update"], ["zh-TW", "v2.4.2 · 已是最新版本", "agend rollback <版本>", "「設定 → 更新」"]])(
  "%s: nothing pending is one line with an expander; the rest is inside, the command as code, the menu path kept on one line", async (language, summary, cmd, path) => {
    const { p } = await mount(language, { hubUpdate: vi.fn(async () => view({ offer: null, card: null, pause: [{ days: [0], from: "01:00", to: "02:00" }] })) });
    expect(p.root.querySelector(".hub-self-update").getAttribute("data-pending")).toBe("no");
    expect(text(p, ".hub-self-update-compact > summary")).toBe(summary);
    expect(p.root.querySelector(".hub-self-update-compact .hub-self-update-versions")).not.toBeNull();
    expect(p.root.querySelector(".hub-self-update-outage")).toBeNull();
    expect(buttons(p)).toEqual([]);
    expect(text(p, ".hub-self-update-help code")).toBe(cmd);
    expect(text(p, ".hub-self-update-help")).not.toContain("\u0001");
    expect(text(p, ".hub-self-update-path")).toBe(path);
  });

it("an update offered is the full card (not folded); the pre-flight mark is the app's check icon; a saved recommendation is its own row", async () => {
  const { p } = await mount("en", { hubUpdate: vi.fn(async () => view({ recommended: "2.4.3" })) });
  expect(p.root.querySelector(".hub-self-update").getAttribute("data-pending")).toBe("yes");
  expect(p.root.querySelector(".hub-self-update-compact")).toBeNull();
  expect(p.root.querySelector(".hub-self-update-preflight.ok .hub-self-update-mark svg")).not.toBeNull();
  expect(text(p, ".hub-self-update-preflight")).toBe("AgEnD can update itself here.");
  expect(text(p, ".hub-self-update-versions")).toContain("Recommended for Fleets");
  expect(text(p, ".hub-self-update-versions")).toContain("v2.4.3");
});

it.each([
  ["en", { ok: false, status: 409, code: "card_changed", error: "pinned" }, "Updates are pinned to one version on this Hub's computer."],
  ["en", { ok: false, status: 409, code: "update_running" }, "An update is already running."],
  ["en", { ok: false, status: 409, code: "card_changed", error: "nothing_offered" }, "The offer changed. Here is the current one."],
  ["en", { ok: false, status: 412, code: "preflight", preflight: { checks: [{ id: "P5", ok: false, code: "linger-off" }] } }, "AgEnD can't update here right now: "],
  ["zh-TW", { ok: false, status: 409, code: "card_changed", error: "pinned" }, "這個 Hub 的電腦已把更新固定在某個版本。"],
  ["zh-TW", { ok: false, status: 409, code: "update_running" }, "已有更新正在進行。"],
])("%s: a refusal as the real client returns it (Fable #4867 F1) is said in its own words: %j", async (language, r, said) => {
  const p = page({ storage: { agend_lang: language } }); pages.push(p); words.setLang(language, { store: false });
  expect(ui.refusalText(r, "2.4.3").startsWith(said)).toBe(true);
});

it.each([["en", "The Hub restarts once the agents on its computer are idle."], ["zh-TW", "等 Hub 這台電腦上的 Agent 都閒置後，Hub 會重新啟動。"]])("%s: Update when idle asks in its own words, not \"restarts now\" (Fable #4867 F2)", async (language, idle) => {
  const { p, c } = await mount(language);
  await press(p, language === "en" ? "Update when idle" : "閒置時更新");
  const q = C.confirmStore.get().queue;
  expect(q[0].message.startsWith(idle)).toBe(true);
  expect(q[0].confirmLabel).toBe(language === "en" ? "Update when idle" : "閒置時更新");
  expect(q[0].message.endsWith(language === "en" ? "Agents' work on other Fleets is not affected." : "其他 Fleet 上 Agent 的工作不受影響。")).toBe(true);
  C.answerConfirm(q[0].id, true); await settle(10);
  expect(c.answerHubUpdate.mock.calls[0][0]).toMatchObject({ action: "when-idle" });
});

describe("the mount on Administration → Overview (Fable #4867 F3)", () => {
  let panel: any, clients: any;
  beforeAll(async () => { const p = page(); panel = await import("/ui/js/panel-hub.js"); clients = await import("/ui/js/hub-client.js"); p.restore(); });
  afterEach(() => { panel.resetHubSession(); clients.setHubClient(null); vi.unstubAllGlobals(); });
  async function overview(features: string[], v1 = true) {
    const p = page({ url: "https://hub.example.test/ui/hub/admin", storage: { agend_lang: "en" } }); pages.push(p); words.setLang("en", { store: false });
    const session = { ok: true, signedIn: true, displayName: "Ada", login: "ada", admin: true, csrf: "c", features };
    const c: any = { stub: false, web: true, onSignedOut: () => () => {}, session: vi.fn(async () => session), rooms: async () => ({ ok: true, rooms: [] }), catalog: async () => ({ ok: true, askable: [] }),
      adminOverview: vi.fn(async () => ({ ok: true, fleets: [], pairings: [] })), adminDashboard: vi.fn(async () => ({ ok: false, status: 503 })), hubUpdate: vi.fn(async () => view()),
      ...(v1 ? { hubSelfUpdateV1: true } : {}) };
    clients.setHubClient(c);
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })));
    await p.mount(h(panel.HubPanel, { route: { panel: "hub", tab: "admin" } })); await settle(40);
    return { p, c };
  }
  it("a Hub that offers hub-self-update-v1 and a client that can ask: the card is drawn at the top of Overview", async () => {
    const { p, c } = await overview(["admin-dashboard-v1", "hub-self-update-v1"]);
    for (let i = 0; i < 60 && !p.root.querySelector(".hub-self-update h3"); i++) await settle(5);
    expect(p.root.querySelector(".hub-self-update h3")?.textContent).toBe("AgEnD on this Hub");
    expect(c.hubUpdate).toHaveBeenCalled();
  });
  it.each([["a Hub without the feature", ["admin-dashboard-v1"], true], ["an older client", ["admin-dashboard-v1", "hub-self-update-v1"], false]])("%s: no card and no read", async (_why, features, v1) => {
    const { p, c } = await overview(features as string[], v1 as boolean);
    await settle(40);
    expect(p.root.querySelector(".hub-self-update")).toBeNull();
    expect(c.hubUpdate).not.toHaveBeenCalled();
  });
});

it.each([
  { zone: "UTC", now: "2026-12-11T00:01:00Z", checked: "2026-12-11T00:00:49Z", en: "Last checked 12:00 AM", zh: "上次檢查：00:00" },
  { zone: "UTC", now: "2026-12-11T00:01:00Z", checked: "2026-12-10T23:59:49Z", en: "Last checked Dec 10, 11:59 PM", zh: "上次檢查：12月10日 23:59" },
  // Across UTC midnight, both instants are still on the same day in Taipei.
  { zone: "Asia/Taipei", now: "2026-12-11T00:01:00Z", checked: "2026-12-10T23:59:49Z", en: "Last checked 07:59 AM", zh: "上次檢查：07:59" },
  // Taipei's own midnight falls on the same UTC date for both instants.
  { zone: "Asia/Taipei", now: "2026-12-11T16:01:00Z", checked: "2026-12-11T15:59:49Z", en: "Last checked Dec 11, 11:59 PM", zh: "上次檢查：12月11日 23:59" },
].flatMap(({ zone, now, checked, en, zh }) => [
  { zone, now, checked, language: "en", label: en },
  { zone, now, checked, language: "zh-TW", label: zh },
]))("$language in $zone at $now formats the check at $checked relative to local midnight", async ({ zone, now, checked, language, label }) => {
  vi.stubEnv("TZ", zone);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(now));
  try {
    const { p } = await mount(language, { hubUpdate: vi.fn(async () => view({ checkedAt: Date.parse(checked) })) });
    expect(text(p, ".hub-self-update-checked .note")).toBe(label);
  } finally {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  }
});

it("the pause label is a plain label (not bold), and the folded line opens with the app's chevron icon", async () => {
  const { p } = await mount("zh-TW", { hubUpdate: vi.fn(async () => view({ offer: null, card: null })) });
  expect(p.root.querySelector(".hub-self-update-pause-title strong")).toBeNull();
  expect(p.root.querySelector(".hub-self-update-compact > summary .hub-self-update-chevron svg")).not.toBeNull();
});

it.each([
  ["en", [1, 2, 3, 4, 5], "Mon–Fri 09:00–18:00"], ["zh-TW", [1, 2, 3, 4, 5], "週一至週五 09:00–18:00"],
  ["en", [6, 0], "Sat, Sun 09:00–18:00"], ["zh-TW", [0, 6], "週六、週日 09:00–18:00"],
  ["en", [5, 6, 0, 1], "Mon, Fri–Sun 09:00–18:00"], ["en", [1, 2, 4, 5, 6], "Mon, Tue, Thu–Sat 09:00–18:00"],
  ["zh-TW", [0, 1, 2, 3, 4, 5, 6], "每天 09:00–18:00"], ["en", [6, 5, 4, 3, 2, 1, 0], "Every day 09:00–18:00"], ["zh-TW", [1, 2, 3, 4, 5, 6], "週一至週六 09:00–18:00"], ["en", [3, 3, 9, -1, 1.5], "Wed 09:00–18:00"],
])("%s: pause days %j read as %s (a run of three or more is a range, Monday first; all seven is every day)", async (language, days, line) => {
  const p = page({ storage: { agend_lang: language } }); pages.push(p); words.setLang(language, { store: false });
  expect(ui.pauseLine({ days, from: "09:00", to: "18:00" })).toBe(line);
});

it.each([
  ["en", [0, 1, 2, 3, 4, 5, 6], "00:00", "Every day 00:00–End of day"], ["zh-TW", [0, 1, 2, 3, 4, 5, 6], "00:00", "每天 00:00 到一天結束"],
  ["en", [6, 0], "18:00", "Sat, Sun 18:00–End of day"], ["zh-TW", [1, 2, 3, 4, 5], "22:00", "週一至週五 22:00 到一天結束"],
])("%s: a window ending 23:59 reads as the end of the day (M-4196; zh-TW joins words with 到, Lumen #4888 note 1): %j from %s → %s", async (language, days, from, line) => {
  const p = page({ storage: { agend_lang: language } }); pages.push(p); words.setLang(language, { store: false });
  expect(ui.pauseLine({ days, from, to: "23:59" })).toBe(line);
  expect(ui.pauseLine({ days, from: "23:59", to: "06:00" })).not.toContain(language === "en" ? "End of day" : "一天結束");   // only an end
  expect(ui.pauseLine({ days, from, to: "18:30" })).toMatch(new RegExp(`${from}–18:30$`));                                   // numeric ends keep the dash
});

it.each([
  ["en", "Pick a time", "When should the Hub update?", "The Hub updates at that time, once the agents on its computer are idle and outside any \"Don't update during\" window. If it can't start within the \"Longest wait for idle\" (24 hours by default), it asks again. Choose a time within the next 7 days."],
  ["zh-TW", "選擇時間", "要在什麼時候更新？", "Hub 會在那個時間更新，但要等這台電腦上的 Agent 都閒置，且不在「這些時段不更新」內。如果超過「等 Agent 閒下來的上限」（預設 24 小時）還無法開始，會再詢問。請選擇 7 天內的時間。"],
])("%s: Pick a time on the Hub says the Hub's own words, its pause windows included (M-3887 follow-up, Lumen #4867 note 3)", async (language, label, title, note) => {
  const { p } = await mount(language);
  await press(p, label);
  const hint = p.root.querySelector(".uc-pick-hint") ?? p.document.querySelector(".uc-pick-hint");
  expect(hint?.textContent).toBe(note);
  expect((p.root.querySelector("dialog .dlg-title") ?? p.document.querySelector("dialog .dlg-title"))?.textContent).toBe(title);
});

it.each([["en", "Pick a time", /^That time is in a "Don't update during" window, so the update can start at .*06:00 at the earliest\.$/], ["zh-TW", "選擇時間", /^這個時間在「這些時段不更新」內，所以最快 .*06:00 才會開始更新。$/]])
("%s: Pick a time on the Hub says when a time inside the host's window really starts (M-4194)", async (language, label, line) => {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { p } = await mount(language, { hubUpdate: vi.fn(async () => view({ pause: [{ days: [0, 1, 2, 3, 4, 5, 6], from: "22:00", to: "06:00" }], maxIdleWait: 24, timeZone: zone })) });
  await press(p, label);
  expect((p.root.querySelector(".uc-pick-paused") ?? p.document.querySelector(".uc-pick-paused"))?.textContent).toMatch(line);
});
